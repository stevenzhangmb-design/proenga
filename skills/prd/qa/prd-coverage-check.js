#!/usr/bin/env node
/* PRD 漏写检查（生成 Word 前·make-doc.ps1 调用·零依赖）
   2026-12-11：不圈选、直接在对话框让 AI 生成 PRD 时，原来没有任何检查能发现漏写的功能。
   auto-anno-map.js 会把“PRD 写到的页面上，原型有、PRD 没写的按钮”记在 <PRD 去掉 .md>.coverage.json。
   这里在生成 Word 前读它：每个漏写的按钮，要么 PRD 里已补写（某个标题里出现了这个按钮名），
   要么用户确认不写、PRD 里写了 <!-- 不写：按钮名、按钮名 -->。还剩没处理的 → 退出码 5，不出 Word。
   没有 .coverage.json：只提示（只有文字需求、没有原型的 PRD 不需要这项检查）。
   用法：node prd-coverage-check.js <PRD.md> */
'use strict';
const fs = require('fs');
const md = process.argv[2];
if (!md || !fs.existsSync(md)) { console.log('用法：node prd-coverage-check.js <PRD.md>'); process.exit(1); }
const stamp = md.replace(/\.md$/i, '') + '.coverage.json';
if (!fs.existsSync(stamp)) {
  /* 2026-12-15 用户定「两条路都要过覆盖检查」：以前这里无条件 exit 0，
     于是圈选那条路（从不跑 auto-anno-map.js、不产生 .coverage.json）永远静默通过，
     等于只有对话框那条路在受检。现在先判断这份 PRD 到底有没有配对原型：
       有原型却没有覆盖记录 = 该跑没跑 → 判红，不出 Word；
       没有原型（纯文字需求的 PRD）= 本来就不需要这项检查 → 放过。 */
  let proto = null;
  try { proto = require('./_find-paired-prd').findPairedProto({ prd: md }); } catch (_) {}
  if (!proto || !proto.file) {
    console.log('ℹ 没有漏写检查记录，也没找到配对原型 —— 当成「只有文字需求、没有原型」的 PRD，跳过这项检查。');
    process.exit(0);
  }
  console.log('❌ 漏写检查没跑：这份 PRD 有配对原型（' + proto.how + '：' + proto.file + '），却没有覆盖记录，没处理前不出 Word。');
  console.log('  先跑一次（圈选、对话框两条路都要跑；PRD 只写一两页时加 --pages 十几秒出结果）：');
  console.log('    node skills/prd/auto-anno-map.js "' + md + '" "' + proto.file + '" <映射.json> [--pages <页id,页id>]');
  console.log('  它会把「原型有、PRD 没写的按钮」记进 ' + require('path').basename(stamp) + '；');
  console.log('  漏的逐个补写；圈选时本来就不在范围内、问过用户确定不写的，在 PRD 里加一行 <!-- 不写：按钮名、按钮名 -->（Word 里不显示）。');
  process.exit(5);
}
const N = s => String(s || '').replace(/[▾⌄›﹀▼\s]/g, '').trim();
const text = fs.readFileSync(md, 'utf8').replace(/^\uFEFF/, '');
const lines = text.split(/\r?\n/);
const heads = [];
lines.forEach((l, i) => {
  const h = /^#{1,6}\s+(.+)$/.exec(l); if (h) heads.push(N(h[1]));
  if (/^:::\s*\{custom-style="Heading \d"\}\s*$/.test(l) && lines[i + 1]) heads.push(N(lines[i + 1]));
});
const skip = new Set();
(text.match(/<!--\s*不写[:：]([^>]*)-->/g) || []).forEach(c => c.replace(/<!--\s*不写[:：]/, '').replace(/-->/, '').split(/[、,，\s]+/).forEach(t => t && skip.add(N(t))));
const { miss = {} } = JSON.parse(fs.readFileSync(stamp, 'utf8'));
const left = [];
for (const [page, names] of Object.entries(miss)) for (const n of names) {
  const k = N(n); if (skip.has(k) || heads.some(h => h.includes(k))) continue;
  left.push(page + '：' + n);
}
if (!left.length) { console.log('✅ 漏写检查：原型有的按钮 PRD 都写到了（或已确认不写）'); process.exit(0); }
console.log('❌ 漏写检查：原型有、PRD 没写的按钮 ' + left.length + ' 个，没处理前不出 Word：');
left.forEach(x => console.log('    - ' + x));
console.log('  逐个补写进 PRD；问过用户确定不写的，在 PRD 里加一行 <!-- 不写：按钮名、按钮名 -->（Word 里不显示）。');
process.exit(5);
