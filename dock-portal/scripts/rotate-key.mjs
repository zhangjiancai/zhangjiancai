import { ensureRuntime, rotateAccessKey, getAccessKey } from '../src/store.mjs';

ensureRuntime();
const key = rotateAccessKey();
if (!getAccessKey()) throw new Error('access key rotation failed');

console.log('已生成新的访问口令。旧的登录会话已全部失效。');
console.log(`新口令保存在 data/access-key.txt（不在此处打印）。`);
console.log('请重新运行 scripts\\create-shortcut.ps1 更新桌面快捷方式与 data/access-links.txt。');
void key;
