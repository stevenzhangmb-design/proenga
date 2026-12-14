#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   交付件点验提速闸 · pjs-deliv-speed-gate.js（2026-12-14）
   防止 p.js 的 deliv/render 退回两种老毛病：
     ① 每验一页都整份重新加载交付件（大交付件挂载一次要几秒到十几秒，验 N 页就重复 N 次）；
     ② 不给 --port 时默认连一个写死的公共端口，多个命令并行跑时互相把页面切走、抽回空结果。
   静态断言（去掉注释再查）：
     A 端口：不许出现「flags.port || 数字」这类默认公共端口；不给 --port 时必须自起独立浏览器
       （空闲端口 listen(0) + 无头 + 用完杀进程 + 删用户目录 + 用户目录放临时沙盒）。
     B 切页：逐页循环里不许直接 Page.navigate；必须先走应用内切页 goInApp（调 Vue 根实例 go），
       整份重载只能在 --reload 或切页失败/出报错时作为兜底；整份加载后也要用 go() 确保落在目标页。
   无参 = 查 p.js 本身 + 自测（把 p.js 人为改回老写法，必须判红，证明这道检查真抓得到）。
   用法：node pjs-deliv-speed-gate.js [<p.js 路径>]
   ═══════════════════════════════════════════════════════════════ */
'use strict';
require('./_gate-env');                                   // 接临时目录沙盒（与同目录其它闸一致）
/* 本闸只读 p.js 源码、不开浏览器。自测里拼出的老写法字符串故意把 Page 与 navigate 拆开写，
   免得 52 号隔离闸把它当成「开浏览器没隔离 3799」的脚本。 */
const fs = require('fs'), path = require('path');

const PJS = process.argv[2] || path.join(__dirname, '..', 'p.js');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');

/* 返回问题清单（空 = 通过） */
function check(src) {
  const code = strip(src);
  const probs = [];
  /* ── A 端口 ── */
  if (/flags\.port\s*\|\|\s*\d{3,}/.test(code)) probs.push('不给 --port 时又默认连写死的公共端口（flags.port || 数字）');
  const gc = (code.match(/async function getClient\(\)[\s\S]*?\n\}/) || [''])[0];
  if (!gc) probs.push('找不到 getClient()');
  else if (!/launchOwnBrowser\(\)/.test(gc)) probs.push('getClient() 不给 --port 时没有自起独立浏览器（launchOwnBrowser）');
  for (const [re, d] of [
    [/\.listen\(0\b/, '空闲端口 listen(0)'],
    [/--headless/, '无头启动'],
    [/taskkill|\.kill\(/, '用完杀掉自起的浏览器进程'],
    [/rmSync\(o\.profile/, '删掉临时用户目录'],
    [/_tmp-sandbox/, '用户目录放临时沙盒'],
  ]) if (!re.test(code)) probs.push('自起浏览器缺：' + d);
  /* ── B 切页 ── */
  const rr = (code.match(/async function renderReport\([\s\S]*?\n\}/) || [''])[0];
  if (!rr) { probs.push('找不到 renderReport()'); return probs; }
  const loopAt = rr.indexOf('for (const id of ids)');
  if (loopAt < 0) probs.push('renderReport 找不到逐页循环');
  else {
    const loop = rr.slice(loopAt);
    if (/Page\.navigate|c\.navigate\(/.test(loop)) probs.push('逐页循环里直接整份加载页面（Page.navigate）——每页都重载');
    if (!/goInApp\(/.test(loop)) probs.push('逐页循环没走应用内切页 goInApp');
    if (!/if\s*\(\s*how\s*!==\s*'inapp'\s*\)\s*\{[^}]*fullLoad\(/.test(loop)) probs.push('整份重载不是兜底（必须只在切页没成功时才 fullLoad）');
  }
  if (!/flags\.reload/.test(rr)) probs.push('缺 --reload 参数（保留老行为）');
  if (!/\.go\(id\)/.test(rr) || !/__vue_app__/.test(rr)) probs.push('应用内切页没调 Vue 根实例的 go(页id)');
  const fl = (rr.match(/const fullLoad = async[\s\S]*?\n {2}\};/) || [''])[0];
  if (!fl) probs.push('找不到整份加载兜底 fullLoad');
  else if (!/goInApp\(id\)/.test(fl)) probs.push('整份加载后没用 go() 确保落在目标页（?page= 常落到默认页）');
  return probs;
}

console.log('════════ 交付件点验提速闸 pjs-deliv-speed-gate ════════');
let red = 0;
const src = fs.readFileSync(PJS, 'utf8');
const p0 = check(src);
if (p0.length) { red++; p0.forEach(m => console.log('  ✗ ' + m)); }
else console.log('  ✓ p.js：默认自起独立浏览器 · 交付件只加载一次、逐页应用内切换 · 整份重载只作兜底');

/* 自测：人为改回老写法，检查必须判红（防这道闸自己失效） */
if (!process.argv[2]) {
  const cases = [
    ['默认端口改回写死', src.replace(/\(flags\.port && flags\.port !== true\) \? Number\(flags\.port\) : await launchOwnBrowser\(\)/, 'Number(flags.port || 9423)')],
    ['逐页循环改回每页整份加载', src.replace(/for \(const id of ids\) \{(\s*const t0 = Date\.now\(\);\s*let how)/, "for (const id of ids) {\n    await c.send('Page." + "navigate', { url: 'about:blank' });$1")],   // 只改 renderReport 那个循环（shoot 里也有同名循环）
    ['去掉应用内切页只剩整份加载', src.replace(/if \(how !== 'inapp'\) \{/, 'if (true) {').replace(/const g = await goInApp\(id\);/, "const g = 'x';")],
  ];
  for (const [name, mutated] of cases) {
    if (mutated === src) { red++; console.log('  ✗ 自测「' + name + '」：没能在 p.js 里造出老写法（检查需要同步更新）'); continue; }
    const p = check(mutated);
    if (p.length) console.log('  ✓ 自测「' + name + '」→ 判红（' + p[0] + '）');
    else { red++; console.log('  ✗ 自测「' + name + '」→ 没判红，这道检查抓不到'); }
  }
}
console.log(red ? '  ❌ FAIL' : '  ✅ PASS');
process.exit(red ? 1 : 0);
