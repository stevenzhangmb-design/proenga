#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   compare-report.js —— 「我方截图 vs 真值截图」逐页对照报告（2026-11-30 建，配 prototype-quality-gate Q5）
   为什么：机器闸只能证明"页面能打开"，证明不了"像不像真系统、对不对业务"。
          每批原型交付时，用户要的是逐页并排看：左边我们画的，右边真系统 / 竞品截图，下面写明照搬了什么、改了什么。
   输入：project-data._sources[页id] = { kind, ref, note }（ref = 真值截图路径，相对 project-data 所在目录或绝对路径，或 URL）
   用法：node compare-report.js <project-data.json> [--shoot] [--pages a,b] [--out 对照报告.html]
        --shoot  先调 p.js shot 给每页截我方图（存 _shots/p-<页id>.png；已有且比 project-data 新就不重截）
   产出：<project-data 目录>/对照报告.html（每页一节 data-page="<页id>"），双击即开；图片用相对路径引用。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const argv = process.argv.slice(2);
const pd = argv[0];
if (!pd || !fs.existsSync(pd)) { console.error('用法：node compare-report.js <project-data.json> [--shoot] [--pages a,b] [--out 对照报告.html]'); process.exit(2); }
const flag = k => { const i = argv.indexOf(k); return i < 0 ? null : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const dir = path.dirname(path.resolve(pd));
const d = JSON.parse(fs.readFileSync(pd, 'utf8').replace(/^﻿/, ''));
const S = d._sources || {}, P = d.pagecfg || {};
const only = flag('--pages'); const want = only && only !== true ? String(only).split(',') : null;
const ids = Object.keys(S).filter(id => P[id] && /^(replica|reference)$/.test(S[id].kind) && (!want || want.includes(id)));
if (!ids.length) { console.error('没有需要对照的页（_sources 里 kind=replica/reference 的页为 0）'); process.exit(1); }
const zh = v => (v && typeof v === 'object') ? (v.zh || '') : String(v || '');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const shotDir = path.join(dir, '_shots');
const pdTime = fs.statSync(pd).mtimeMs;
if (flag('--shoot')) {
  const pjs = path.join(__dirname, '..', 'p.js');
  for (const id of ids) {
    const f = path.join(shotDir, 'p-' + id + '.png');
    if (fs.existsSync(f) && fs.statSync(f).mtimeMs > pdTime) continue;
    process.stdout.write('  截图 ' + id + ' … ');
    try { execFileSync(process.execPath, [pjs, pd, 'shot', id], { stdio: 'ignore', timeout: 180000 }); console.log(fs.existsSync(f) ? 'ok' : '未生成'); }
    catch (e) { console.log('失败'); }
  }
}
const rel = p => path.relative(dir, p).split(path.sep).join('/');
const missing = [];
const secs = ids.map(id => {
  const s = S[id], cfg = P[id];
  const title = zh(cfg.listTitle) || zh(cfg.banner) || zh(cfg.pageForm && cfg.pageForm.title) || id;
  const ours = path.join(shotDir, 'p-' + id + '.png');
  const oursTag = fs.existsSync(ours) ? `<img src="${esc(rel(ours))}">` : (missing.push(id), '<div class="none">还没截图（加 --shoot 重跑）</div>');
  const refAbs = s.ref && !/^https?:/.test(s.ref) ? path.resolve(dir, s.ref) : null;
  const refTag = !s.ref ? '<div class="none">没写 ref</div>' : /^https?:/.test(s.ref) ? `<a href="${esc(s.ref)}" target="_blank">${esc(s.ref)}</a>`
    : /\.(png|jpe?g|webp|gif)$/i.test(s.ref) && fs.existsSync(refAbs) ? `<img src="${esc(rel(refAbs))}">` : `<a href="${esc(rel(refAbs))}" target="_blank">${esc(s.ref)}</a>`;
  return `<section data-page="${esc(id)}"><h2>${esc(title)} <small>${esc(id)} · ${s.kind === 'replica' ? '结构照对方页面 · 样式按默认规范' : '参考竞品'}${s.system ? ' · ' + esc(s.system) : ''}</small></h2>
<div class="pair"><figure><figcaption>我方原型</figcaption>${oursTag}</figure><figure><figcaption>真值 / 竞品</figcaption>${refTag}</figure></div>
${s.note ? `<p class="note">${esc(s.note)}</p>` : ''}</section>`;
});
const out = path.resolve(dir, flag('--out') && flag('--out') !== true ? flag('--out') : (d._compareReport || '对照报告.html'));
fs.writeFileSync(out, `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>原型对照报告</title>
<style>body{margin:0;padding:16px;background:#f5f6f8;font:14px/1.6 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:#1f2329}
h1{font-size:20px;margin:0 0 4px}section{background:#fff;border-radius:8px;padding:16px;margin:16px 0}h2{font-size:16px;margin:0 0 12px}small{color:#8a8f99;font-weight:400}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}figure{margin:0}figcaption{font-weight:600;margin-bottom:6px}img{width:100%;border:1px solid #e5e6eb;border-radius:4px}
.none{padding:40px;text-align:center;color:#c45656;border:1px dashed #e5a5a5;border-radius:4px}.note{background:#f0f5ff;border-left:3px solid #3363ff;padding:8px 12px;margin:12px 0 0}
@media(max-width:900px){.pair{grid-template-columns:1fr}}</style></head><body>
<h1>原型对照报告</h1><div>${esc(zh(d.title) || '')} · ${ids.length} 页 · 生成于 ${new Date().toLocaleString('zh-CN')}</div>
${secs.join('\n')}</body></html>`);
console.log('✓ 对照报告：' + out + '（' + ids.length + ' 页' + (missing.length ? '，' + missing.length + ' 页缺我方截图：' + missing.join(', ') : '') + '）');
process.exit(missing.length ? 1 : 0);
