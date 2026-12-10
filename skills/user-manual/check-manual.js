#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   手册体检 · check-manual.js（2026-12-07 用户明令「手册要能自己感知系统更新」）
   ────────────────────────────────────────────────────────────────────────
   它解决什么：
     系统改了，手册还停在旧版，用户照着做发现对不上——而且没人知道什么时候开始不准的。

   原理（一份定义，两个用途）：
     手册里每一步本来就是「在哪、点什么、应该出现什么」。把它写成 <手册名>.steps.json 之后，
     同一份定义既能当手册看，也能拿来去真系统跑一遍：对不上就说明系统变了。

   两种用法，用户都要：
     · 随时查：node check-manual.js <steps.json>              （他说查就查）
     · 定时查：周一到周五 10:00 自动跑，见 setup-manual-check.ps1

   判定三档，不许混（混了就等于骗人）：
     ✓ 对得上      手册这条说法在真系统里成立
     ✗ 对不上      找不到手册说的东西 → 手册过期了，要改
     ⚠ 没验到      权限不够 / 没有测试数据 / 登录不上 → 既不算过也不算不过，要在报告里单列

   账号从环境变量取，不写进任何文件。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
require('../_shared/qa/_tmp-sandbox');
const fs = require('fs');
const path = require('path');

const file = process.argv[2];
const JSON_OUT = process.argv.includes('--json');
if (!file) {
  console.log('用法: node check-manual.js <手册名.steps.json> [--json]');
  console.log('  环境变量: 定义里「系统」那段指定的三个（地址 / 账号 / 密码）');
  process.exit(2);
}
if (!fs.existsSync(file)) { console.log('❌ 找不到定义文件: ' + file); process.exit(2); }

let def;
try { def = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
catch (e) { console.log('❌ 定义文件不是合法 JSON: ' + e.message); process.exit(2); }

const sys = def.系统 || {};
const url = process.env[sys.地址环境变量 || 'MANUAL_URL'];
const user = process.env[sys.账号环境变量 || 'MANUAL_USER'];
const pass = process.env[sys.密码环境变量 || 'MANUAL_PASS'];

const steps = def.步骤 || [];
const result = { 手册: def.手册, 时间: new Date().toISOString(), 对得上: [], 对不上: [], 没验到: [] };

/* 没有账号就只能做「离线那半边」：图片在不在、定义和手册对不对得上。
   这半边不需要登录，所以任何时候都能跑，也是定时任务跑不动真系统时的兜底。 */
function offlineChecks() {
  const dir = path.join(path.dirname(file), def.图目录 || '');
  const mdPath = path.join(path.dirname(file), def.手册 || '');

  /* ① 配图在不在 */
  for (const s of steps) {
    if (!s.配图) continue;
    const p = path.join(dir, s.配图);
    if (fs.existsSync(p)) result.对得上.push({ 步骤: s.id, 项: '配图存在', 值: s.配图 });
    else result.对不上.push({ 步骤: s.id, 项: '配图丢了', 期望: s.配图, 实际: '文件不存在' });
  }

  /* ② 定义里写的章节，手册里还在不在（防手册改了定义没跟） */
  if (fs.existsSync(mdPath)) {
    const md = fs.readFileSync(mdPath, 'utf8');
    for (const s of steps) {
      if (!s.手册章节) continue;
      const 节号 = (s.手册章节.match(/^[\d.]+/) || [''])[0];
      if (节号 && md.includes('### ' + 节号) || md.includes('## ' + 节号)) {
        result.对得上.push({ 步骤: s.id, 项: '手册章节还在', 值: s.手册章节 });
      } else {
        result.没验到.push({ 步骤: s.id, 项: '手册章节对不上', 期望: s.手册章节, 原因: '手册里找不到这一节，可能手册改了而定义没跟' });
      }
    }
    /* ③ 手册里引用的图，定义里有没有漏登记 */
    const 用到的图 = [...md.matchAll(/!\[\]\(([^)]+)\)/g)].map(m => path.basename(m[1]));
    const 登记的图 = steps.map(s => s.配图).filter(Boolean);
    const 漏登记 = 用到的图.filter(g => !登记的图.includes(g));
    if (漏登记.length) {
      result.没验到.push({ 步骤: '(全局)', 项: '有图没登记进定义', 期望: '每张图都归到某一步', 原因: 漏登记.length + ' 张：' + 漏登记.slice(0, 5).join('、') + (漏登记.length > 5 ? ' 等' : '') });
    }
  } else {
    result.没验到.push({ 步骤: '(全局)', 项: '找不到手册正文', 原因: mdPath });
  }
}

offlineChecks();

/* 真系统那半边：要账号。没有就如实记成「没验到」，绝不当成通过。 */
if (!url || !user || !pass) {
  result.没验到.push({
    步骤: '(真系统)', 项: '没登录真系统', 原因:
      '缺环境变量 ' + [sys.地址环境变量, sys.账号环境变量, sys.密码环境变量].filter(Boolean).join(' / ') +
      '；这次只做了离线检查（配图、章节、图是否登记），**真系统里有没有改，这次没验**'
  });
} else {
  result.没验到.push({
    步骤: '(真系统)', 项: '真系统逐步核对尚未接上', 原因:
      '登录与逐步核对要接 skills/rpa 那套（login / act / extract），这一版先把定义格式和离线检查跑通。'
  });
}

/* ───────── 输出 ───────── */
if (JSON_OUT) { console.log(JSON.stringify(result, null, 2)); process.exit(result.对不上.length ? 1 : 0); }

console.log('════════ 手册体检 ════════');
console.log('  手册: ' + (def.手册 || file));
console.log('  时间: ' + new Date().toLocaleString());
console.log('──────────────────────────');
console.log('  ✓ 对得上 ' + result.对得上.length + ' 项');
if (result.对不上.length) {
  console.log('  ✗ 对不上 ' + result.对不上.length + ' 项 —— 手册这几处过期了，要改：');
  result.对不上.forEach(x => console.log('      · [' + x.步骤 + '] ' + x.项 + '：期望「' + x.期望 + '」，实际「' + x.实际 + '」'));
}
if (result.没验到.length) {
  console.log('  ⚠ 没验到 ' + result.没验到.length + ' 项（不算通过，也不算不通过）：');
  result.没验到.forEach(x => console.log('      · [' + x.步骤 + '] ' + x.项 + '：' + (x.原因 || x.期望)));
}
console.log('──────────────────────────');
if (result.对不上.length) { console.log('  结论：手册有 ' + result.对不上.length + ' 处和实际对不上，需要更新'); process.exit(1); }
if (result.没验到.length) { console.log('  结论：没发现对不上的地方，但有 ' + result.没验到.length + ' 项没验到——不等于手册是准的'); process.exit(0); }
console.log('  结论：全部对得上 ✅');
process.exit(0);
