#!/usr/bin/env python3
"""读取小米运动健康里最近一晚的睡眠记录（只读）。

依赖 tools/watch_login.py 先完成授权（runtime/watch-token.json）。

用法:
    python tools/watch_sleep.py            # 打最近两天，JSON
    python tools/watch_sleep.py --raw      # 额外输出原始记录，便于确认字段
"""

import asyncio
import json
import os
import sys
from datetime import date, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RUNTIME = os.path.join(ROOT, 'runtime')
TOKEN = os.path.join(RUNTIME, 'watch-token.json')


def emit(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False, default=str))
    return code


async def main():
    if not os.path.exists(TOKEN):
        return emit({'ok': False, 'error': '还没有授权，请先扫码登录'}, 1)

    from mi_fitness import MiHealthClient, XiaomiAuth

    auth = XiaomiAuth()
    try:
        loaded = auth.load_token(TOKEN)
    except Exception as exc:
        return emit({'ok': False, 'error': '读取 token 失败: %s' % exc}, 1)
    if not loaded:
        return emit({'ok': False, 'error': 'token 无效'}, 1)

    raw = '--raw' in sys.argv

    try:
        async with MiHealthClient.from_token(TOKEN) as client:
            uid = auth.token.user_id
            days = {}
            for delta in range(2):
                d = date.today() - timedelta(days=delta)
                try:
                    records = await client.get_sleep(uid, d, days=1)
                except Exception as exc:
                    days[d.isoformat()] = {'error': str(exc)[:300]}
                    continue
                days[d.isoformat()] = [r.model_dump(mode='json') for r in (records or [])]
    except Exception as exc:
        return emit({'ok': False, 'error': str(exc)[:300]}, 1)

    # 归一化：找最近一条有 segment 的记录，取出「入睡/起床」
    summary = None
    for day, recs in sorted(days.items()):
        if not isinstance(recs, list) or not recs:
            continue
        for rec in recs:
            segs = rec.get('segment_details') or []
            if not segs:
                continue
            times = []
            for s in segs:
                for key in ('start', 'start_time', 'begin', 'end', 'end_time', 'stop'):
                    v = s.get(key) if isinstance(s, dict) else None
                    if isinstance(v, (int, float)) and v > 1_000_000_000:
                        times.append(int(v))
            summary = {
                'day': day,
                'totalMinutes': rec.get('total_duration'),
                'score': rec.get('sleep_score'),
                'segments': len(segs),
                'sleepIn': min(times) if times else None,
                'sleepOut': max(times) if times else None,
            }
            break
        if summary:
            break

    out = {'ok': True, 'uid': uid, 'summary': summary}
    if raw:
        out['raw'] = days
    else:
        out['days'] = {k: (v if isinstance(v, dict) else len(v)) for k, v in days.items()}
    return emit(out)


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
