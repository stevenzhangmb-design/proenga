#!/usr/bin/env node
/*
 * 推送前查账号：用户让 AI 把原型、文档等资料推送到 GitHub 前，先运行本脚本，
 * 把“这台电脑上保存的 GitHub 登录账号”和“要推送到的仓库”告诉用户，用户确认是本人后才推。
 * 只读：只显示账号名和仓库地址，不读取、不显示密码或令牌，不改任何配置。
 *
 * 用法：node skills/_shared/github-account-check.js [仓库目录]
 * 退出码：0 = 查到了账号（仍须用户确认是本人）；3 = 没查到保存的登录（让用户自己登录）；
 *         4 = 不许推送：登录的是工具包作者的账号，或目标是工具包仓库
 */
const { execFileSync } = require('child_process');
const path = require('path');

const dir = path.resolve(process.argv[2] || '.');
const run = (cmd, args, opt = {}) => {
  try { return execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, ...opt }).trim(); }
  catch (e) { return ''; }
};

const accounts = new Set();

// 1) GitHub 官方命令行工具 gh（任何系统）
const gh = run('gh', ['auth', 'status']) || '';
for (const m of gh.matchAll(/account\s+(\S+)/g)) accounts.add(m[1]);
for (const m of gh.matchAll(/Logged in to github\.com as (\S+)/g)) accounts.add(m[1]);

// 2) 系统保存的 git 登录
if (process.platform === 'win32') {
  // 中文 Windows 默认按 GBK 输出，先切到 UTF-8 再读，避免“用户”两字乱码匹配不上
  const out = run('cmd', ['/d', '/c', 'chcp 65001>nul & cmdkey /list']) || run('cmdkey', ['/list']);
  // 按条目切开，找目标里带 github.com 的那一条的用户名
  for (const block of out.split(/\r?\n\s*\r?\n/)) {
    if (!/github\.com/i.test(block)) continue;
    const m = block.match(/(?:User|用户)\s*[:：]\s*(\S+)/i);
    if (m) accounts.add(m[1]);
  }
} else if (process.platform === 'darwin') {
  const out = run('security', ['find-internet-password', '-s', 'github.com']);
  const m = out.match(/"acct"<blob>="([^"]+)"/);
  if (m) accounts.add(m[1]);
} else {
  const out = run('sh', ['-c', 'cat ~/.git-credentials 2>/dev/null']);
  for (const m of out.matchAll(/https:\/\/([^:@\s]+)(?::[^@\s]*)?@github\.com/g)) accounts.add(m[1]);
}

const remote = run('git', ['remote', 'get-url', 'origin']) || run('git', ['remote', 'get-url', '--push', 'origin']);
const owner = (remote.match(/github\.com[/:]([^/]+)\//) || [])[1] || '';

// 工具包仓库（下载、更新工具包的那个仓库）和它的所有者，从工具包根目录的更新脚本里读，不写死
const fs = require('fs');
let kitRepo = '', kitOwner = '';
for (const f of ['update-proenga.ps1', 'update-proenga.sh']) {
  try {
    const s = fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
    const m = s.match(/github\.com\/([^/'"\s]+)\/([^/'"\s]+)\/archive/);
    if (m) { kitOwner = m[1]; kitRepo = m[2]; break; }
  } catch (e) { /* 没有更新脚本就跳过这项检查 */ }
}
const repoName = ((remote.match(/github\.com[/:][^/]+\/([^/\s]+?)(?:\.git)?$/) || [])[1]) || '';
const isAuthor = kitOwner && [...accounts].some((a) => a.toLowerCase() === kitOwner.toLowerCase());
const isKitRepo = kitOwner && owner.toLowerCase() === kitOwner.toLowerCase() && repoName.toLowerCase() === kitRepo.toLowerCase();

console.log('这台电脑保存的 GitHub 登录账号：' + (accounts.size ? [...accounts].join('、') : '没查到'));
console.log('要推送到的仓库：' + (remote ? remote.replace(/\/\/[^@/]+@/, '//') : '这个目录还没有设置推送仓库') + (owner ? '（仓库所有者：' + owner + '）' : ''));
console.log('');
console.log('请把上面两行告诉用户，问清楚“这是不是你本人的账号和仓库”，用户确认后才能推送。');
console.log('不是本人的：让用户先删掉这台电脑保存的旧登录（Windows：控制面板 › 凭据管理器 › Windows 凭据 › git:https://github.com › 删除），再推送时在弹出的登录页用自己的账号登录。');
console.log('不许向用户要密码或令牌，不许把密码、令牌写进命令或文件，不许借用别人的账号。');
if (isAuthor || isKitRepo) {
  console.log('');
  if (isAuthor) console.log('✗ 不许推送：这台电脑保存的是工具包作者的账号（' + kitOwner + '），不是你本人的。请先删掉这份旧登录，推送时用你自己的 GitHub 账号登录。');
  if (isKitRepo) console.log('✗ 不许推送：目标是工具包仓库（' + kitOwner + '/' + kitRepo + '），你自己的原型和文档要推到你本人的仓库。');
  console.log('（工具包作者本人维护工具包时不走这个检查。）');
  process.exit(4);
}
process.exit(accounts.size ? 0 : 3);
