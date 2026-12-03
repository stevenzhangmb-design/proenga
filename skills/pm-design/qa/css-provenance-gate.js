#!/usr/bin/env node
/**
 * css-provenance-gate.js — 骨架样式出处闸（机器闸 / 随包发 / 已挂 deliver-gate）
 *
 * 目的（2026-12-03 用户批准的约束办法之一「样式要写出处」）：
 *   骨架 prototype-skeleton.html 里的每条 CSS 规则，都必须在紧邻的注释里写明出处——
 *   规范 system-design-spec.md 的某一节，或 learned-specs/ 下某个实测文件。
 *   根治「凭感觉写样式、改共用样式没有依据」：没出处的样式，就是自由发挥。
 *
 * 出处怎么写（注释里出现即可，可写多个）：
 *   出处：规范§5.3            → system-design-spec.md（或 -mobile.md）里必须真有这一节（§5.3 或标题 “### 5.3 …”）
 *   出处：规范§⑤a             → 同上，规范正文里要真有 “⑤a”
 *   出处：learned-specs/xxx.json → skills/pm-design/learned-specs/ 下必须真有这个文件
 *
 * 出处注释放在哪里算「紧邻」：
 *   ① 规则上方的注释（与上一条规则之间的所有注释都算）；
 *   ② 规则右花括号同一行后面的注释；
 *   ③ 成组：/* 出处组：规范§5.3 *\/ …若干条规则… /* 出处组完 *\/，中间的规则都算有出处；
 *   ④ @media / @supports 前面的出处注释覆盖它里面的全部规则。
 *
 * 存量怎么办（基线）：
 *   css-provenance-baseline.json 记下【建基线那一刻】没有出处的规则（选择器 + 声明内容指纹）。
 *   - 基线里的规则：内容一字未改 → 豁免；
 *   - 新增的规则、或改过声明内容的规则（指纹变了）→ 必须有出处，否则红；
 *   - 基线只许减不许增：和 git 上一版（HEAD）比，多出来的条目 = 红（防止把新写的规则塞进基线洗白）；
 *   - 补了出处或删掉的规则，跑 --prune 从基线里清掉。
 *
 * 用法：
 *   node css-provenance-gate.js                 检查（退出码 0 绿 / 1 红 / 2 读取错）
 *   node css-provenance-gate.js --init-baseline 第一次建基线（基线已存在时拒绝，防洗白）
 *   node css-provenance-gate.js --prune         从基线删掉已不存在或已补出处的条目（只减不增）
 *   node css-provenance-gate.js --self-test     正反样例自测（红/绿各若干）
 *   node css-provenance-gate.js --list          列出所有没出处、靠基线豁免的规则（逐步清理用）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const PM = path.join(__dirname, '..');
const SKELETON = process.env.CSS_PROV_SKELETON || path.join(PM, 'components', 'prototype-skeleton.html');   // 环境变量仅供自测指向临时副本
const SPECS = [path.join(PM, 'system-design-spec.md'), path.join(PM, 'system-design-spec-mobile.md')];
const LEARNED = path.join(PM, 'learned-specs');
const BASELINE = path.join(__dirname, 'css-provenance-baseline.json');

/* ── 取 HTML 里顶层 <style>…</style> 的内容（只认标签开头在行首缩进处的，跳过 JS 字符串里拼的 <style>） ── */
function styleBlocks(html) {
  const out = [];
  const re = /^[ \t]*<style>([\s\S]*?)<\/style>/gm;
  let m;
  while ((m = re.exec(html))) {
    const startLine = html.slice(0, m.index).split('\n').length;
    out.push({ css: m[1], line: startLine });
  }
  return out;
}

const norm = s => String(s).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();
const fp = s => crypto.createHash('sha1').update(norm(s)).digest('hex').slice(0, 12);
const PROV_RE = /出处[:：]/;

/* ── 把一段 CSS 拆成规则：{ sel, body, line, prov:[注释文字…], ctx } ──
   轻量扫描：识别注释、字符串、花括号嵌套；@media/@supports 递归进去，@keyframes/@font-face 整块算一条。 */
function parseRules(css, baseLine) {
  const rules = [];
  let i = 0, line = baseLine || 1;
  const n = css.length;
  function lineAt(k) { return line + (css.slice(0, k).match(/\n/g) || []).length; }
  function walk(from, to, ctx, inheritedProv) {
    let k = from, prelude = '', pending = [], group = null, preStart = -1;
    while (k < to) {
      const c = css[k];
      if (c === '/' && css[k + 1] === '*') {
        const e = css.indexOf('*/', k + 2); const end = e < 0 ? to : e + 2;
        const text = css.slice(k, end);
        if (/出处组完/.test(text)) group = null;
        else if (/出处组[:：]/.test(text)) group = text;
        else if (!prelude.trim()) pending.push(text);
        k = end; continue;
      }
      if (c === '"' || c === "'") { const e = css.indexOf(c, k + 1); prelude += css.slice(k, e < 0 ? to : e + 1); k = e < 0 ? to : e + 1; continue; }
      if (c === '{') {
        // 找配对右括号
        let depth = 1, j = k + 1;
        while (j < to && depth) {
          if (css[j] === '/' && css[j + 1] === '*') { const e = css.indexOf('*/', j + 2); j = e < 0 ? to : e + 2; continue; }
          if (css[j] === '"' || css[j] === "'") { const q = css[j]; const e = css.indexOf(q, j + 1); j = e < 0 ? to : e + 1; continue; }
          if (css[j] === '{') depth++; else if (css[j] === '}') depth--;
          j++;
        }
        const close = j - 1;   // 右花括号位置
        const sel = norm(prelude);
        // 同一行尾随注释
        const nl = css.indexOf('\n', close); const tailEnd = nl < 0 ? to : Math.min(nl, to);
        const tail = (css.slice(close + 1, tailEnd).match(/\/\*[\s\S]*?\*\//g) || []);
        const prov = [].concat(inheritedProv || [], pending, group ? [group] : [], tail).filter(t => PROV_RE.test(t) || /出处组[:：]/.test(t));
        if (/^@(media|supports|layer|container)\b/i.test(sel)) {
          walk(k + 1, close, (ctx ? ctx + ' ' : '') + sel, prov);
        } else if (sel) {
          rules.push({ sel, ctx: ctx || '', body: css.slice(k + 1, close), line: lineAt(preStart < 0 ? k : preStart), prov });
        }
        prelude = ''; pending = []; preStart = -1;
        // 跳过同一行尾随注释，免得算给下一条
        k = close + 1;
        if (tail.length) k = tailEnd;
        continue;
      }
      if (c === ';' && /^\s*@/.test(prelude)) { prelude = ''; pending = []; preStart = -1; k++; continue; }   // @import/@charset
      if (preStart < 0 && !/\s/.test(c)) preStart = k;
      prelude += c; k++;
    }
  }
  walk(0, n, '', null);
  return rules;
}

/* ── 出处是否有效 ── */
let _specText = null;
function specText() {
  if (_specText === null) _specText = SPECS.map(f => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return ''; } }).join('\n');
  return _specText;
}
function learnedHasJson() { try { return fs.readdirSync(LEARNED).some(f => /\.json$/i.test(f)); } catch (_) { return false; } }
function checkCitations(provTexts, env) {
  const text = provTexts.join(' ');
  const cites = [];
  const reSpec = /(?:规范|system-design-spec(?:-mobile)?(?:\.md)?)\s*§\s*([0-9A-Za-z①-⑳][0-9A-Za-z.\-①-⑳]*)/g;
  const reLearn = /learned-specs[\\/]([^\s，,；;）)*]+\.(?:json|md))/g;
  let m;
  while ((m = reSpec.exec(text))) cites.push({ kind: 'spec', v: m[1].replace(/[.\-]+$/, '') });
  while ((m = reLearn.exec(text))) cites.push({ kind: 'learned', v: m[1] });
  if (!cites.length) return { ok: false, why: '注释里写了“出处”，但没写成 规范§节号 或 learned-specs/文件名' };
  const bad = [], warn = [];
  for (const c of cites) {
    if (c.kind === 'spec') {
      const sp = env.spec;
      const esc = c.v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const ok = sp.includes('§' + c.v) || new RegExp('^#{2,5}\\s+' + esc + '(?=[\\s.、）)]|$)', 'm').test(sp) || (/^[①-⑳]/.test(c.v) && sp.includes(c.v));
      if (!ok) bad.push('规范里没有 §' + c.v);
    } else {
      const f = path.join(env.learnedDir, c.v);
      if (!fs.existsSync(f)) {
        /* 公开包不带实测快照（*.json 不随包）：目录里一个 json 都没有时只提示不判红 */
        if (/\.json$/i.test(c.v) && !env.learnedHasJson) warn.push('learned-specs/' + c.v + '（本机没有实测快照，按名登记）');
        else bad.push('learned-specs 下没有 ' + c.v);
      }
    }
  }
  return bad.length ? { ok: false, why: bad.join('；') } : { ok: true, warn };
}

/* ── 核心判定（自测也走这一个函数） ── */
function evaluate(css, baseline, env) {
  const rules = parseRules(css, 1);
  const base = new Map();
  for (const e of (baseline && baseline.entries) || []) { const k = e.key; base.set(k, (base.get(k) || 0) + 1); }
  const reds = [], exempt = [], warns = [], used = new Map();
  for (const r of rules) {
    const key = (r.ctx ? r.ctx + ' ' : '') + r.sel + ' #' + fp(r.body);
    r.key = key;
    if (r.prov.length) {
      const c = checkCitations(r.prov, env);
      if (!c.ok) reds.push({ r, why: '出处写错：' + c.why });
      else if (c.warn && c.warn.length) warns.push({ r, why: c.warn.join('；') });
      continue;
    }
    const left = (base.get(key) || 0) - (used.get(key) || 0);
    if (left > 0) { used.set(key, (used.get(key) || 0) + 1); exempt.push(r); continue; }
    const selOnly = [...base.keys()].some(k => k.replace(/ #[0-9a-f]{12}$/, '') === key.replace(/ #[0-9a-f]{12}$/, ''));
    reds.push({ r, why: selOnly ? '改过声明内容（基线里是旧内容），改了就必须补出处' : '新增规则没有出处' });
  }
  const stale = [];
  for (const [k, cnt] of base) { const u = used.get(k) || 0; for (let x = u; x < cnt; x++) stale.push(k); }
  return { rules, reds, exempt, warns, stale };
}

function readJson(f) { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); }
function realEnv() { return { spec: specText(), learnedDir: LEARNED, learnedHasJson: learnedHasJson() }; }
function skeletonCss() {
  let html;
  try { html = fs.readFileSync(SKELETON, 'utf8'); } catch (_) { console.error('✘ 读不到骨架：' + SKELETON); process.exit(2); }
  const blocks = styleBlocks(html);
  /* 各块分别解析，行号换算回骨架行号 */
  return blocks;
}
function evaluateSkeleton(baseline) {
  const blocks = skeletonCss();
  const env = realEnv();
  const all = { rules: [], reds: [], exempt: [], warns: [], stale: [] };
  // 合并所有块再算（基线计数跨块共享）
  const css = blocks.map(b => b.css).join('\n/*__BLOCK__*/\n');
  const r = evaluate(css, baseline, env);
  // 行号：块内行号 → 骨架行号
  const offsets = []; let acc = 1;
  for (const b of blocks) { offsets.push({ from: acc, base: b.line }); acc += b.css.split('\n').length; }
  const toSk = ln => { let o = offsets[0]; for (const x of offsets) if (ln >= x.from) o = x; return o ? o.base + (ln - o.from) : ln; };
  for (const k of ['rules', 'reds', 'exempt', 'warns']) all[k] = r[k];
  all.stale = r.stale;
  all.toSk = toSk;
  return all;
}

/* git HEAD 版基线（防洗白：基线只许减不许增） */
function headBaseline() {
  try {
    const root = execFileSync('git', ['-C', __dirname, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const rel = path.relative(root, BASELINE).split(path.sep).join('/');
    const txt = execFileSync('git', ['-C', root, 'show', 'HEAD:' + rel], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
    return JSON.parse(txt.replace(/^﻿/, ''));
  } catch (_) { return null; }   // 不是 git 仓库 / HEAD 里还没有基线（第一次建）→ 不比
}

/* ════════ 自测 ════════ */
function selfTest() {
  const env = { spec: '## 5. 导航\n### 5.3 筛选区\n正文 §⑤a 说明\n', learnedDir: path.join(__dirname, '__nope__'), learnedHasJson: true };
  const cases = [
    ['绿：上方注释写了有效出处', `/* 筛选区宽 出处：规范§5.3 */\n.a{width:285px}`, null, 0],
    ['绿：同一行尾随注释', `.a{width:285px}  /* 出处：规范§⑤a */`, null, 0],
    ['绿：出处组覆盖多条', `/* 出处组：规范§5.3 */\n.a{x:1}\n.b{y:2}\n/* 出处组完 */`, null, 0],
    ['绿：@media 前的出处覆盖内部', `/* 出处：规范§5.3 */\n@media (max-width:900px){ .a{x:1} .b{y:2} }`, null, 0],
    ['绿：存量规则内容没改，靠基线豁免', `.old{color:red}`, { entries: [{ key: '.old #' + fp('color:red') }] }, 0],
    ['红：新增规则没有出处', `/* 只是说明 */\n.a{width:285px}`, null, 1],
    ['红：存量规则改了内容（指纹变了）', `.old{color:blue}`, { entries: [{ key: '.old #' + fp('color:red') }] }, 1],
    ['红：出处指向规范里没有的节', `/* 出处：规范§99.9 */\n.a{x:1}`, null, 1],
    ['红：出处指向不存在的实测文件', `/* 出处：learned-specs/none.json */\n.a{x:1}`, null, 1],
    ['红：出处组结束后的规则没有出处', `/* 出处组：规范§5.3 */\n.a{x:1}\n/* 出处组完 */\n.b{y:2}`, null, 1],
    ['红：只写了“出处”没写节号', `/* 出处：设计稿 */\n.a{x:1}`, null, 1],
  ];
  let fail = 0;
  for (const [label, css, base, wantReds] of cases) {
    const r = evaluate(css, base, env);
    const got = r.reds.length;
    const ok = wantReds ? got >= wantReds : got === 0;
    console.log((ok ? '  ✓ ' : '  ✘ ') + label + '（红 ' + got + '）' + (ok ? '' : '  ← 判定不符'));
    if (!ok) { fail++; r.reds.forEach(x => console.log('      ' + x.r.sel + '：' + x.why)); }
  }
  // 防洗白：基线增条目
  const grow = baselineGrowth({ entries: [{ key: 'a' }] }, { entries: [{ key: 'a' }, { key: 'b' }] });
  const okGrow = grow.length === 1; console.log((okGrow ? '  ✓ ' : '  ✘ ') + '红：基线比 git 上一版多出条目（洗白）'); if (!okGrow) fail++;
  const shrink = baselineGrowth({ entries: [{ key: 'a' }, { key: 'b' }] }, { entries: [{ key: 'a' }] });
  const okShrink = shrink.length === 0; console.log((okShrink ? '  ✓ ' : '  ✘ ') + '绿：基线比上一版少（清理存量）'); if (!okShrink) fail++;
  console.log(fail ? `自测：${fail} 例不符 ✘` : '自测：全部符合 ✓');
  process.exit(fail ? 1 : 0);
}
function baselineGrowth(head, cur) {
  const cnt = new Map();
  for (const e of (head && head.entries) || []) cnt.set(e.key, (cnt.get(e.key) || 0) + 1);
  const extra = [];
  for (const e of (cur && cur.entries) || []) { const c = cnt.get(e.key) || 0; if (c > 0) cnt.set(e.key, c - 1); else extra.push(e.key); }
  return extra;
}

/* ════════ 入口 ════════ */
const arg = process.argv[2] || '';
if (arg === '--self-test') selfTest();

if (arg === '--init-baseline') {
  if (fs.existsSync(BASELINE)) { console.error('✘ 基线已存在，拒绝重建（防把新写的规则洗白进基线）。要清理存量用 --prune。'); process.exit(1); }
  const r = evaluateSkeleton({ entries: [] });
  const entries = r.reds.filter(x => !x.r.prov.length).map(x => ({ key: x.r.key, line: r.toSk(x.r.line) }));
  fs.writeFileSync(BASELINE, JSON.stringify({ _note: '骨架里建基线时没有出处的 CSS 规则（只豁免存量；内容一改就必须补出处）。只许减不许增，见 css-provenance-gate.js。', createdAt: new Date().toISOString().slice(0, 10), entries }, null, 1) + '\n', 'utf8');
  console.log('✓ 已建基线：' + entries.length + ' 条存量规则没有出处（共 ' + r.rules.length + ' 条规则）→ ' + BASELINE);
  process.exit(0);
}

let baseline = { entries: [] };
if (fs.existsSync(BASELINE)) { try { baseline = readJson(BASELINE); } catch (e) { console.error('✘ 基线文件读不出：' + e.message); process.exit(2); } }

if (arg === '--prune') {
  const r = evaluateSkeleton(baseline);
  const staleSet = new Map(); for (const k of r.stale) staleSet.set(k, (staleSet.get(k) || 0) + 1);
  const kept = [];
  for (const e of baseline.entries) { const c = staleSet.get(e.key) || 0; if (c > 0) staleSet.set(e.key, c - 1); else kept.push(e); }
  const removed = baseline.entries.length - kept.length;
  baseline.entries = kept;
  fs.writeFileSync(BASELINE, JSON.stringify(baseline, null, 1) + '\n', 'utf8');
  console.log('✓ 基线清理：删掉 ' + removed + ' 条（已补出处或已删除的规则），剩 ' + kept.length + ' 条存量');
  process.exit(0);
}

const r = evaluateSkeleton(baseline);
if (arg === '--list') {
  r.exempt.forEach(x => console.log('  ' + r.toSk(x.r.line) + '  ' + x.r.sel.slice(0, 100)));
  console.log('共 ' + r.exempt.length + ' 条存量规则靠基线豁免，待补出处');
  process.exit(0);
}

console.log('骨架样式出处闸 · 每条 CSS 规则要写出处（规范§节 / learned-specs 实测文件）');
console.log('───────────────────────────────────────');
let red = 0;
for (const x of r.reds.slice(0, 40)) console.log('  ✘ 骨架第 ' + r.toSk(x.r.line) + ' 行  ' + x.r.sel.slice(0, 80) + ' —— ' + x.why);
if (r.reds.length > 40) console.log('  …共 ' + r.reds.length + ' 条');
red += r.reds.length;
for (const x of r.warns.slice(0, 10)) console.log('  ⚠ 骨架第 ' + r.toSk(x.r.line) + ' 行  ' + x.r.sel.slice(0, 80) + ' —— ' + x.why);
const head = headBaseline();
if (head) {
  const extra = baselineGrowth(head, baseline);
  if (extra.length) { red += extra.length; console.log('  ✘ 基线比 git 上一版多了 ' + extra.length + ' 条（基线只许减不许增，新写/改过的规则必须补出处，不许塞进基线）：'); extra.slice(0, 10).forEach(k => console.log('      ' + k.slice(0, 100))); }
}
const withProv = r.rules.length - r.exempt.length - r.reds.filter(x => !x.r.prov.length).length;
console.log('───────────────────────────────────────');
console.log('规则共 ' + r.rules.length + ' 条：有出处 ' + withProv + ' 条，存量靠基线豁免 ' + r.exempt.length + ' 条' + (r.stale.length ? '，基线里有 ' + r.stale.length + ' 条已补出处或已删除（跑 --prune 清掉）' : ''));
if (red) { console.log('骨架样式出处闸：有红 ✘（' + red + ' 项）—— 新增或改过的 CSS 规则必须在紧邻注释里写「出处：规范§节号」或「出处：learned-specs/文件名」'); process.exit(1); }
console.log('骨架样式出处闸：全绿 ✓');
process.exit(0);
