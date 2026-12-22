#!/usr/bin/env node
/**
 * 收方向媒体通道的自测：`receiveMedia` 能不能「取引用 → 下载 → AES-128-ECB 解密 → 落盘」。
 *
 * 不发网络请求：用假 fetch 顶掉下载，喂一条**真的用 AES-128-ECB 加密过的**密文进去，
 * 再比对落盘内容与原始明文。这样至少能证明管线是对的；
 * 真实 iLink 的字段名与下载地址只能靠真机收到一条媒体来校准（见日志里的 item 原文）。
 *
 * 用法：node test-receive-media.mjs
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCipheriv, randomBytes } from 'node:crypto'
import { receiveMedia } from './ilink-media.mjs'

const plain = Buffer.from('WEIJI-RECEIVE-MEDIA-SELFTEST-' + 'x'.repeat(40))
const key = randomBytes(16)
const cipher = createCipheriv('aes-128-ecb', key, null)
const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])

let askedUrl = ''
globalThis.fetch = async (url) => {
  askedUrl = String(url)
  return { ok: true, status: 200, arrayBuffer: async () => ciphertext }
}

const msg = {
  item_list: [{
    type: 2,
    image_item: {
      media: {
        encrypt_query_param: 'FAKE-PARAM-123',
        // 与发送侧同一个约定：base64(密钥的十六进制字符串)
        aes_key: Buffer.from(key.toString('hex'), 'utf8').toString('base64'),
        encrypt_type: 1,
      },
      mid_size: ciphertext.length,
    },
  }],
}

const inbox = mkdtempSync(join(tmpdir(), 'wechat-bridge-inbox-'))
let failed = 0
const ok = (name, pass, extra = '') => {
  console.log((pass ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : ''))
  if (!pass) failed++
}

try {
  const out = await receiveMedia({ msg, inboxDir: inbox, log: () => {} })
  ok('落盘 1 个文件', out.length === 1, JSON.stringify(out))
  if (out.length === 1) {
    const got = readFileSync(out[0].path)
    ok('标记为已解密', out[0].decrypted === true)
    ok('明文逐字节一致', got.equals(plain), got.length + ' vs ' + plain.length)
    ok('下载地址用了 CDN /download + encrypt_query_param', askedUrl.includes('/download?encrypted_query_param='), askedUrl)
  }
} finally {
  rmSync(inbox, { recursive: true, force: true })
}

console.log('\n' + (failed === 0 ? '全部通过' : failed + ' 条未通过'))
process.exit(failed === 0 ? 0 : 1)
