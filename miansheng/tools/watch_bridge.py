#!/usr/bin/env python3
"""Mi Fitness 自己的睡眠记录桥（只读）。

不经过「亲友」接口：直接调用 Mi Fitness App 使用的自身数据端点
    POST https://hlth.io.mi.com/app/v1/data/get_fitness_data_by_time
    key = sleep

凭证来自已有的 watch-token.json（小米账号扫码登录后生成）。
输出归一化 JSON，供本地 Node 服务读取。
"""

import argparse
import asyncio
import json
import os
import sys
import time
from datetime import datetime, timezone

# 只输出 JSON；SDK 默认的 loguru INFO 日志会污染 stdout。
try:
    from loguru import logger
    logger.remove()
except Exception:
    pass

# 实测 Mapping：2=深睡，3=浅睡，4=REM，5=清醒。
# 这套顺序与 Mi Fitness 的 sleep_deep_duration/sleep_light_duration 汇总字段一致。
STATE_NAMES = {1: "unknown", 2: "deep", 3: "light", 4: "rem", 5: "awake"}


def emit(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False, default=str))
    return code


def as_int(v, default=0):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return default


def parse_value(raw):
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str):
        return {}
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def normalize(item):
    v = parse_value(item.get("value"))
    if not v:
        return None

    start = as_int(v.get("bedtime"))
    end = as_int(v.get("wake_up_time") or v.get("device_wake_up_time") or v.get("protoTime"))
    if not start or not end or end <= start:
        return None

    bed = as_int(v.get("bed_timestamp"), start) or start
    out_bed = as_int(v.get("out_bed_timestamp"), end) or end
    awake_min = as_int(v.get("sleep_awake_duration"))
    if awake_min < 0:
        awake_min = 0

    duration = as_int(v.get("duration"))
    if duration <= 0:
        duration = max(0, round((end - start) / 60) - awake_min)

    window_min = max(1, round((end - start) / 60))
    efficiency = as_int(v.get("sleep_efficiency"))
    if efficiency <= 0:
        efficiency = round(duration / window_min * 100)

    segments = []
    for s in v.get("items") or []:
        if not isinstance(s, dict):
            continue
        a = as_int(s.get("start_time"))
        b = as_int(s.get("end_time"))
        if not a or not b or b <= a:
            continue
        state = as_int(s.get("state"))
        segments.append({
            "start": a,
            "end": b,
            "state": state,
            "stage": STATE_NAMES.get(state, "unknown"),
            "durationMin": round((b - a) / 60, 1),
        })
    segments.sort(key=lambda x: x["start"])

    by_stage = {"deep": 0.0, "light": 0.0, "rem": 0.0, "awake": 0.0, "unknown": 0.0}
    for s in segments:
        by_stage[s["stage"]] = by_stage.get(s["stage"], 0) + s["durationMin"]

    # 优先用 App 的汇总字段，segments 只作为兜底/画图。
    stages = {
        "deep": as_int(v.get("sleep_deep_duration")) or round(by_stage["deep"]),
        "light": as_int(v.get("sleep_light_duration")) or round(by_stage["light"]),
        "rem": as_int(v.get("sleep_rem_duration")) or round(by_stage["rem"]),
        "awake": awake_min or round(by_stage["awake"]),
    }

    wake_dt = datetime.fromtimestamp(end, tz=timezone.utc).astimezone()
    return {
        "source": "mi_fitness",
        "sid": str(item.get("sid") or ""),
        "day": wake_dt.date().isoformat(),
        "bedtime": start,
        "wakeUp": end,
        "bedTimestamp": bed,
        "outBedTimestamp": out_bed,
        "durationMin": duration,
        "efficiency": min(100, max(0, efficiency)),
        "latencyMin": max(0, round((start - bed) / 60)),
        "awakeMin": awake_min,
        "awakeCount": as_int(v.get("awake_count")),
        "sleepScore": as_int(v.get("sleep_score")) or None,
        "stages": stages,
        "segments": segments,
        "avgHr": as_int(v.get("avg_hr")) or None,
        "minHr": as_int(v.get("min_hr")) or None,
        "maxHr": as_int(v.get("max_hr")) or None,
        "avgSpo2": as_int(v.get("avg_spo2")) or None,
        "minSpo2": as_int(v.get("min_spo2")) or None,
        "avgBreath": as_int(v.get("avg_breath")) or None,
        "updatedAt": as_int(item.get("update_time")) or end,
        "zoneOffset": as_int(item.get("zone_offset")) or None,
    }


async def run(args):
    token_path = os.path.abspath(args.token)
    if not os.path.exists(token_path):
        return emit({"ok": False, "code": "needs_auth", "error": "没有 watch-token.json，请先做一次 Mi Fitness 扫码登录"}, 1)

    try:
        from mi_fitness import MiHealthClient, XiaomiAuth
    except Exception as exc:
        return emit({"ok": False, "code": "sdk_missing", "error": "mi_fitness SDK 不可用: %s" % exc}, 1)

    now = int(time.time())
    if args.start or args.end:
        end = as_int(args.end, now)
        start = as_int(args.start, end - args.days * 86400)
        if end > 10_000_000_000:
            end //= 1000
        if start > 10_000_000_000:
            start //= 1000
    else:
        end = now
        start = now - max(1, args.days) * 86400

    auth = XiaomiAuth()
    try:
        if not auth.load_token(token_path):
            return emit({"ok": False, "code": "needs_auth", "error": "token 文件无效"}, 1)
        async with MiHealthClient(auth) as client:
            resp = await client._request(
                "POST",
                "/app/v1/data/get_fitness_data_by_time",
                params={"start_time": start, "end_time": end, "key": "sleep"},
            )
            try:
                auth.save_token(token_path)
            except Exception:
                pass
    except Exception as exc:
        msg = str(exc)
        code = "api_error"
        if "401" in msg or "auth" in msg.lower() or "token" in msg.lower():
            code = "needs_auth"
        return emit({"ok": False, "code": code, "error": msg[:500]}, 1)

    if not isinstance(resp, dict) or resp.get("code") != 0:
        return emit({"ok": False, "code": "api_error", "error": str(resp)[:500]}, 1)

    data_list = (resp.get("result") or {}).get("data_list") or []
    records = []
    for item in data_list:
        rec = normalize(item)
        if rec:
            records.append(rec)

    # 同一个 bedtime 只保留一条（云端偶发重复）。
    dedup = {}
    for r in records:
        dedup[(r["bedtime"], r["wakeUp"])] = r
    records = sorted(dedup.values(), key=lambda r: r["bedtime"], reverse=True)

    return emit({
        "ok": True,
        "source": "mi_fitness",
        "count": len(records),
        "window": {"start": start, "end": end},
        "records": records,
        "fetchedAt": now,
    })


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--token", required=True)
    p.add_argument("--days", type=int, default=7)
    p.add_argument("--start", default="")
    p.add_argument("--end", default="")
    args = p.parse_args()
    return asyncio.run(run(args))


if __name__ == "__main__":
    sys.exit(main())
