#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   install-hooks.js —— 把 pm-design / 需求清单的 hooks 装进任意工作目录（2026-11-30 建）
   为什么：hooks 原来只注册在 ai-rules 仓库自己的 .claude/settings.json，用 ${CLAUDE_PROJECT_DIR} 指路。
          用户在别的目录（如 D:\AI）打开 Claude Code 时一个都不生效——四问提醒、需求清单、原型交付守门、
          禁一次性脚本全部失灵，规矩只剩文字。本工具用【绝对路径】把它们装进目标目录，在哪个目录工作都受约束。
   用法：node install-hooks.js <目标目录>            安装或更新（只动带 [pm-design] 标记的条目，其余设置原样保留）
        node install-hooks.js <目标目录> --remove   卸载这些条目
        node install-hooks.js <目标目录> --check    只检查是否已装、脚本是否都在
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path');
const [target, mode] = process.argv.slice(2);
if (!target) { console.error('用法：node install-hooks.js <目标目录> [--remove|--check]'); process.exit(2); }
const ROOT = path.resolve(__dirname, '..', '..');               // ai-rules 根目录
const abs = rel => path.join(ROOT, rel).split(path.sep).join('/');
const TAG = '[pm-design] ';
const H = (rel, timeout, msg) => ({ type: 'command', command: `node "${abs(rel)}"`, shell: 'powershell', timeout, statusMessage: TAG + msg });
const WANT = {
  UserPromptSubmit: [{ hooks: [
    H('skills/pm-design/qa/_userprompt-ask-ui-hook.js', 15, '画原型意图检测·开画前四问提醒'),
    H('skills/_shared/qa/_userprompt-ledger-hook.js', 15, '需求清单提醒(先记清单再动手)')] }],
  PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [
    H('skills/_shared/qa/_no-throwaway-script-hook.js', 15, '禁写一次性脚本闸')] }],
  PostToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [
    H('skills/pm-design/qa/_posttooluse-ui-check.js', 180, '原型UI改动·浏览器回归自检')] }],
  Stop: [{ hooks: [
    H('skills/prd/qa/_stop-hook-check.js', 120, '交付快闸自检(PRD结构/字段/系统归属/改名/原型漂移)'),
    H('skills/pm-design/qa/_stop-hook-prototype-check.js', 60, '原型交付守门人'),
    H('skills/_shared/qa/_stop-ledger-check.js', 15, '需求清单核对(还有「本轮·待做」不准收工)'),
    H('skills/pm-design/qa/_stop-shared-diff-check.js', 15, '共用件截图对比(改了共用件且交付件已重建·必须全页截图对比PASS)'),
    H('skills/_shared/qa/_stop-speed-budget.js', 15, '交付预算闸(改了源没重建交付件=白改)'),
    /* 2026-12-04 加·用户明令「时刻删除」：每轮收工自动清临时文件／RPA 旧浏览器档案／旧更新备份。
       不加这条，AI 手工写进临时根的截图和中间文件没有任何东西会清，实测一台机器堆到 6.7GB。 */
    H('skills/_shared/qa/_tmp-reaper.js', 30, '临时文件清道夫(每轮收工清掉，硬盘不越用越小)')] }]
};
const scripts = [].concat(...Object.values(WANT).map(a => [].concat(...a.map(g => g.hooks)))).map(h => h.command.match(/"(.+)"/)[1]);
const missing = scripts.filter(s => !fs.existsSync(s));
const file = path.join(path.resolve(target), '.claude', 'settings.json');
const cur = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') || '{}') : {};
const isOurs = g => (g.hooks || []).some(h => String(h.statusMessage || '').startsWith(TAG));
if (mode === '--check') {
  const have = Object.keys(WANT).every(ev => (cur.hooks && cur.hooks[ev] || []).some(isOurs));
  console.log((have ? '✓ 已安装' : '✗ 未安装 / 不完整') + '：' + file);
  if (missing.length) console.log('✗ 缺脚本：' + missing.join(', '));
  process.exit(have && !missing.length ? 0 : 1);
}
if (missing.length && mode !== '--remove') { console.error('✗ 这些 hook 脚本不存在，先 git pull ai-rules：\n  ' + missing.join('\n  ')); process.exit(1); }
cur.hooks = cur.hooks || {};
for (const ev of Object.keys(WANT)) {
  const kept = (cur.hooks[ev] || []).filter(g => !isOurs(g));
  cur.hooks[ev] = mode === '--remove' ? kept : kept.concat(WANT[ev]);
  if (!cur.hooks[ev].length) delete cur.hooks[ev];
}
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(cur, null, 2) + '\n');
console.log((mode === '--remove' ? '✓ 已卸载 pm-design hooks：' : '✓ 已安装 pm-design hooks（' + scripts.length + ' 个，绝对路径指向 ' + ROOT + '）：') + file);
