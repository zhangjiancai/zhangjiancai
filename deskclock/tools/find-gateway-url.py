#!/usr/bin/env python3
"""从 Chrome 最近访问记录里找出中枢网关「米家自动化极客版」的地址。

只读、只挑极客版/中枢相关的地址，不输出其它浏览记录。

用法:
    python tools/find-gateway-url.py
"""

import os
import re
import shutil
import sqlite3
import sys
import tempfile
import time

PROFILES = [
    os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\User Data\Default\History"),
    os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\User Data\Profile 1\History"),
    os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\History"),
]

# 只关心这几类：极客版、米家、小米
WANT_TITLE = re.compile(r"极客|中枢|米家|mijia|xiaomi|小米", re.IGNORECASE)
WANT_URL = re.compile(r"mijia|xiaomi|mi\.com|:8081|:8080", re.IGNORECASE)


def chrome_time_to_unix(value):
    """Chrome 的 last_visit_time 是从 1601-01-01 起的微秒数。"""
    if not value:
        return 0
    return value / 1_000_000 - 11644473600


def find():
    results = []
    for src in PROFILES:
        if not os.path.exists(src):
            continue
        tmp = os.path.join(tempfile.gettempdir(), "dsh-history-%d" % time.time().__int__())
        try:
            shutil.copy2(src, tmp)
        except OSError:
            # 文件被占用时试着只读打开
            tmp = None
        db_path = tmp or src
        try:
            uri = "file:%s?mode=ro" % db_path.replace("\\", "/")
            con = sqlite3.connect(uri, uri=True, timeout=3)
            rows = con.execute(
                "SELECT url, title, last_visit_time FROM urls ORDER BY last_visit_time DESC LIMIT 400"
            ).fetchall()
            con.close()
        except Exception as exc:  # noqa: BLE001
            print("读取失败 %s: %s" % (src, exc), file=sys.stderr)
            continue
        finally:
            if tmp:
                try:
                    os.remove(tmp)
                except OSError:
                    pass

        for url, title, visited in rows:
            if WANT_TITLE.search(title or "") or WANT_URL.search(url or ""):
                ts = chrome_time_to_unix(visited)
                results.append((ts, url, title))

    seen = set()
    out = []
    for ts, url, title in sorted(results, reverse=True):
        key = (url, title)
        if key in seen:
            continue
        seen.add(key)
        out.append((ts, url, title))
    return out


def main():
    rows = find()
    if not rows:
        print("没找到极客版/米家相关访问记录。")
        return
    for ts, url, title in rows[:15]:
        stamp = time.strftime("%m-%d %H:%M", time.localtime(ts)) if ts else "?"
        print("%s  %s  |  %s" % (stamp, url, title))

    # 顺手猜一下本地网关地址
    local = [u for _, u, _ in rows if re.match(r"^https?://(\d{1,3}\.){3}\d{1,3}", u)]
    if local:
        print("\n本地地址候选：")
        for u in dict.fromkeys(local):
            print("  " + u)


if __name__ == "__main__":
    main()
