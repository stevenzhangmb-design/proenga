#!/usr/bin/env node
/*
 * 推送前查账号：用户让 AI 把原型、文档等资料推送到 GitHub 前，先运行本脚本，核对“这台电脑保存的
 * GitHub 登录”是不是用户本人说的账号。只读：不读取、不显示密码或令牌，也不显示这台电脑保存的账号名
 * （共用电脑上那可能是别人的账号，不该给当前用户看）。
 *
 * 用法：
 *   第一次推送：AI 先问用户“你的 GitHub 账号是什么、要推到哪个仓库”，再运行
 *     node skills/_shared/github-account-check.js <要推送的目录> --expect <用户说的账号> [--remember]
 *     --remember：核对通过后把这个账号记在本机用户目录（~/.proenga/push-account.json），以后不用再问
 *   以后推送：node skills/_shared/github-account-check.js <要推送的目录>（自动用记下的账号核对）
 *
 * 退出码：0 = 核对通过，可以推送
 *         3 = 这台电脑还没有保存 GitHub 登录：推送时让用户在弹出的登录页用自己的账号登录
 *         4 = 不许推送：保存的登录不是用户本人的账号，或目标是工具包仓库
 *         5 = 还不知道用户本人的账号：先问用户，再带 --expect 运行
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? (args[i + 1] || '') : ''; };
const dir = path.resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--expect') || '.');
const remember = args.includes('--remember');
const RECORD = path.join(os.homedir(), '.proenga', 'push-account.json');

const run = (cmd, argv) => {
  try { return execFileSync(cmd, argv, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); }
  catch (e) { return ''; }
};

// 用户本人的账号：命令行 --expect 优先，其次本机记下的
let expect = opt('--expect').trim();
let fromRecord = false;
if (!expect) {
  try { expect = (JSON.parse(fs.readFileSync(RECORD, 'utf8')).account || '').trim(); fromRecord = !!expect; } catch (e) { /* 没记过 */ }
}

// 这台电脑保存的 GitHub 登录（只在内部比对，不显示）
const saved = new Set();
const gh = run('gh', ['auth', 'status']);
for (const m of gh.matchAll(/account\s+(\S+)/g)) saved.add(m[1]);
for (const m of gh.matchAll(/Logged in to github\.com as (\S+)/g)) saved.add(m[1]);
if (process.platform === 'win32') {
  // 中文 Windows 默认按 GBK 输出，先切到 UTF-8 再读
  const out = run('cmd', ['/d', '/c', 'chcp 65001>nul & cmdkey /list']) || run('cmdkey', ['/list']);
  for (const block of out.split(/\r?\n\s*\r?\n/)) {
    if (!/github\.com/i.test(block)) continue;
    const m = block.match(/(?:User|用户)\s*[:：]\s*(\S+)/i);
    if (m) saved.add(m[1]);
  }
} else if (process.platform === 'darwin') {
  const m = run('security', ['find-internet-password', '-s', 'github.com']).match(/"acct"<blob>="([^"]+)"/);
  if (m) saved.add(m[1]);
} else {
  const out = run('sh', ['-c', 'cat ~/.git-credentials 2>/dev/null']);
  for (const m of out.matchAll(/https:\/\/([^:@\s]+)(?::[^@\s]*)?@github\.com/g)) saved.add(m[1]);
}

// 目标仓库（这是用户自己设置的，可以显示）
const remote = run('git', ['remote', 'get-url', 'origin']).replace(/\/\/[^@/]+@/, '//');
const owner = (remote.match(/github\.com[/:]([^/]+)\//) || [])[1] || '';
const repoName = (remote.match(/github\.com[/:][^/]+\/([^/\s]+?)(?:\.git)?$/) || [])[1] || '';

// 工具包仓库（下载、更新工具包的那个仓库），从工具包根目录的更新脚本里读，不写死
let kitOwner = '', kitRepo = '';
for (const f of ['update-proenga.ps1', 'update-proenga.sh']) {
  try {
    const m = fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8').match(/github\.com\/([^/'"\s]+)\/([^/'"\s]+)\/archive/);
    if (m) { kitOwner = m[1]; kitRepo = m[2]; break; }
  } catch (e) { /* 没有更新脚本就跳过这项检查 */ }
}
const isKitRepo = kitOwner && owner.toLowerCase() === kitOwner.toLowerCase() && repoName.toLowerCase() === kitRepo.toLowerCase();
const RULE = '不许向用户要密码或令牌，不许把密码、令牌写进命令或文件，不许借用别人的账号。';

console.log('要推送到的仓库：' + (remote || '这个目录还没有设置推送仓库'));

if (isKitRepo) {
  console.log('✗ 不许推送：目标是工具包仓库。你自己的原型和文档要推到你本人的仓库，请告诉 AI 你自己的仓库地址。');
  process.exit(4);
}
if (!expect) {
  console.log('还不知道你本人的 GitHub 账号（第一次推送）。');
  console.log('AI：先问用户“你的 GitHub 账号是什么？要推到哪个仓库？”，用户回答后带上 --expect <账号> --remember 再运行本脚本。不要把这台电脑保存的登录告诉用户。');
  console.log(RULE);
  process.exit(5);
}
if (!saved.size) {
  console.log('这台电脑还没有保存 GitHub 登录。推送时会弹出 GitHub 登录页，请用你本人的账号（' + expect + '）登录。');
  console.log(RULE);
  process.exit(3);
}
const match = [...saved].some((a) => a.toLowerCase() === expect.toLowerCase());
if (!match) {
  console.log('✗ 不许推送：这台电脑保存的 GitHub 登录不是你的账号（' + expect + '）。');
  console.log('请先删掉这台电脑保存的旧登录（Windows：控制面板 › 凭据管理器 › Windows 凭据 › git:https://github.com › 删除；Mac：钥匙串访问里删 github.com），再推送时在弹出的登录页用你本人的账号登录。');
  console.log(RULE);
  process.exit(4);
}
if (remember && !fromRecord) {
  try { fs.mkdirSync(path.dirname(RECORD), { recursive: true }); fs.writeFileSync(RECORD, JSON.stringify({ account: expect, at: new Date().toISOString() }, null, 2)); } catch (e) { /* 记不下来下次再问 */ }
}
console.log('✓ 核对通过：这台电脑保存的登录就是你的账号（' + expect + '），可以推送。' + (remember && !fromRecord ? '已记下，以后推送不再问。' : ''));
process.exit(0);
