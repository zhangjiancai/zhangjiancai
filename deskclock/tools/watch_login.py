#!/usr/bin/env python3
"""小米运动健康（手表/手环）扫码登录。

用 mi-fitness SDK 走二维码登录，把二维码落盘给网页展示，登录成功后保存 token。
不读取任何健康数据，只完成授权。数据读取由调用方另行发起。

用法:
    python tools/watch_login.py            # 开始/复用授权
    python tools/watch_login.py --status   # 只查状态
"""

import asyncio
import json
import os
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RUNTIME = os.path.join(ROOT, 'runtime')
STATE = os.path.join(RUNTIME, 'watch-login.json')
QR = os.path.join(RUNTIME, 'watch-qr.png')
TOKEN = os.path.join(RUNTIME, 'watch-token.json')

MAX_WAIT = float(os.environ.get('WATCH_LOGIN_WAIT', '300'))


def write_state(obj):
    os.makedirs(RUNTIME, exist_ok=True)
    tmp = STATE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False)
    os.replace(tmp, STATE)


def read_state():
    try:
        with open(STATE, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def status_only():
    state = read_state() or {}
    token_exists = os.path.exists(TOKEN)
    state['token'] = token_exists
    print(json.dumps(state, ensure_ascii=False))
    return 0 if token_exists else 1


async def run():
    from mi_fitness import XiaomiAuth

    auth = XiaomiAuth()

    # 已有 token 就直接复用
    if os.path.exists(TOKEN):
        try:
            if auth.load_token(TOKEN) and auth.is_authenticated:
                try:
                    await auth.refresh()
                except Exception:
                    pass
                if auth.is_authenticated:
                    write_state({'phase': 'authenticated', 'userId': auth.token.user_id, 'at': time.time()})
                    print(json.dumps({'ok': True, 'authenticated': True, 'reused': True}))
                    return 0
        except Exception as exc:
            print('load token failed: %s' % exc, file=sys.stderr)

    write_state({'phase': 'starting', 'at': time.time()})

    async def on_qr(qr_url, login_url):
        os.makedirs(RUNTIME, exist_ok=True)
        try:
            urllib.request.urlretrieve(qr_url, QR)
        except Exception as exc:
            print('download qr failed: %s' % exc, file=sys.stderr)
        write_state(
            {
                'phase': 'pending',
                'at': time.time(),
                'qrAt': time.time(),
                'loginUrl': login_url,
            }
        )
        print(json.dumps({'ok': True, 'phase': 'pending'}), flush=True)

    try:
        token = await auth.login_qr(qr_callback=on_qr, max_wait=MAX_WAIT)
    except Exception as exc:
        write_state({'phase': 'error', 'at': time.time(), 'message': str(exc)[:300]})
        print(json.dumps({'ok': False, 'error': str(exc)[:300]}))
        return 1

    auth.save_token(TOKEN)
    write_state({'phase': 'authenticated', 'userId': token.user_id, 'at': time.time()})
    print(json.dumps({'ok': True, 'authenticated': True, 'userId': token.user_id}))
    return 0


def main():
    if '--status' in sys.argv:
        return status_only()
    return asyncio.run(run())


if __name__ == '__main__':
    sys.exit(main())
