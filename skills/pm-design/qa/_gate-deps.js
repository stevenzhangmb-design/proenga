#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   交付总闸·按改动分族 · _gate-deps.js（2026-12-14 加）
   ────────────────────────────────────────────────────────────────────────
   为什么有它：
     原来只要任一标准件（骨架/标注层/host-shell/page-renderer/规范/qa 下的 .js）在上次总闸
     跑绿之后改过，收工钩子就要求把整条 deliver-gate 全部重跑（实测每次 5～8 分钟），
     哪怕只改了骨架里一行模板。大部分闸跟这次改的文件毫无关系，重跑它们只是白等。

   做法（每道闸标"依赖哪些标准件"，只跑相关的）：
     ① 依赖关系【机械扫源码】算出来，不靠人工名单：从闸脚本出发，扫它正文里出现的
        文件名（require 的、spawn 的、path.join 拼出来的、注释里点名的都算），
        在 pm-design/qa、pm-design/components、pm-design 顶层、prd/qa、prd、_shared/qa、
        anno-server 里能对上的就继续往下扫，一直到闭包。闭包 ∩ 标准件 = 这道闸的依赖。
        注释里点名的也算依赖 —— 多跑不漏跑。
     ② 拿不准的一律归"总是跑"：
        · 闸脚本本身找不到；
        · 闭包里有按目录整批读文件的写法（readdirSync 读 qa 目录 / components 目录），
          读哪些文件只有运行时才知道；
        · 快闸：上次实测耗时 < 2 秒（.deliver-gate-timings.json，总闸每次跑完记录，含红和超时的耗时）；
          还没有耗时记录时，纯静态闸（不开浏览器、不起子进程，总闸里的 S 跑道）也当快闸。
          纯静态但实测很慢的（例如扫的原型目录很大、跑到超时）不算快闸，照依赖判。
     ③ 下列任一情况直接整套全量，不分族：
        · 改了总闸自己（deliver-gate.js）、本文件、收工钩子（_stop-hook-prototype-check.js）；
        · 从没跑绿过（没有绿标记）；
        · 不带 --only-changed 调用总闸（默认就是全量：用户明确要求、发布前都走这条）。

   命令行：
     node qa/_gate-deps.js --list                 打印每道闸的依赖和"总是跑"原因
     node qa/_gate-deps.js --plan <文件>…         模拟这些文件改动时会跑哪些闸
     node qa/_gate-deps.js --self-test            自测（已登记进 deliver-gate 自测列表）
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');

const QA = __dirname;
const PM = path.resolve(QA, '..');                    // skills/pm-design
const SKILLS = path.resolve(PM, '..');                // skills
const ROOT = path.resolve(SKILLS, '..');              // 工具包根
/* DELIVER_MARK_FILE 只供实测/自测把绿标记指到临时文件，不碰真标记 */
const MARK = process.env.DELIVER_MARK_FILE || path.join(QA, '.deliver-gate-green');
const TIMINGS = path.join(QA, '.deliver-gate-timings.json');
const FAST_MS = 2000;

/* 改了这几个 = 改了验收机制本身 → 必须整套全量 */
const FULL_TRIGGERS = ['deliver-gate.js', '_gate-deps.js', '_stop-hook-prototype-check.js'];

const COMPONENTS = ['prototype-skeleton.html', 'annotation-layer.html', 'host-shell.html', 'page-renderer.html'];
const SPECS = ['system-design-spec.md', 'system-design-spec-mobile.md'];

/* 标准件清单：与收工钩子的判断口径一致（钩子直接调这里） */
function standardComponents() {
  const list = COMPONENTS.map(f => path.join(PM, 'components', f)).concat(SPECS.map(f => path.join(PM, f)));
  try { for (const f of fs.readdirSync(QA)) if (f.endsWith('.js')) list.push(path.join(QA, f)); } catch (_) {}
  return list;
}

const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } };
function readMark() {
  try { return JSON.parse(fs.readFileSync(MARK, 'utf8').replace(/^﻿/, '')); } catch (_) { return null; }
}

/* 上次绿之后改过的标准件（按文件修改时间，与钩子无出厂基线时的口径一致） */
function staleSince(at) {
  return standardComponents().filter(f => { const m = mtime(f); return m > 0 && m > (at || 0); });
}

/* ── 依赖扫描 ── */
let _index = null;
function fileIndex() {
  if (_index) return _index;
  const idx = new Map();
  const add = (dir, re) => {
    let ents = []; try { ents = fs.readdirSync(dir); } catch (_) { return; }
    for (const f of ents) if (re.test(f)) {
      const p = path.join(dir, f);
      try { if (!fs.statSync(p).isFile()) continue; } catch (_) { continue; }
      if (!idx.has(f)) idx.set(f, []);
      idx.get(f).push(p);
    }
  };
  add(QA, /\.js$/i);
  add(path.join(PM, 'components'), /\.html$/i);
  add(PM, /\.(js|ps1|md)$/i);
  add(path.join(SKILLS, 'prd', 'qa'), /\.js$/i);
  add(path.join(SKILLS, 'prd'), /\.(js|ps1)$/i);
  add(path.join(SKILLS, '_shared', 'qa'), /\.js$/i);
  add(path.join(ROOT, 'anno-server'), /\.js$/i);
  _index = idx;
  return idx;
}
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let _nameRe = null;
function nameRe() {
  if (_nameRe) return _nameRe;
  /* 文件名 + 组件/规范的不带扩展名写法（有的脚本写成 'prototype-skeleton' + '.html'）；长的优先 */
  const names = [...fileIndex().keys()];
  const stems = COMPONENTS.concat(SPECS).map(f => f.replace(/\.\w+$/, ''));
  const all = [...new Set(names.concat(stems))].sort((a, b) => b.length - a.length).map(esc);
  _nameRe = new RegExp('(?<![\\w-])(' + all.join('|') + ')(?![\\w-])', 'g');
  return _nameRe;
}
/* 按目录整批读的写法：读哪些文件运行时才知道 → 拿不准 */
const DIR_SCAN = /readdirSync\(\s*(?:QA|__dirname|qaDir|QA_DIR|COMP|COMPONENTS|compDir|path\.join\(\s*(?:PM|__dirname)[^)]*components)/;

/* 去掉注释再扫：注释里点名的文件不是真依赖（只去块注释和行首/空白后的 // 注释，网址里的 // 不动） */
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/[^\n]*/g, '$1');

/* _gate-env.js 是公共探测工具：被几乎所有闸 require，但各闸只用其中几个函数。按【实际用到的导出】接依赖，
   不按整个文件 —— 否则只为拿 findChrome 的闸也会被算成依赖骨架（_gate-env 的 findPrototypes 在用户原型目录为空时
   会现装随包样例，样例由骨架装配）。用到 findPrototypes / primaryTarget → 接上随包样例那条链；
   用到 ANNOTATION_LAYER → 依赖标注层；其余导出（findChrome / findArchive / findPrdData / REFERENCE_PROTOTYPE）不碰标准件。
   全仓库对 _gate-env 都是解构取用或只为副作用（接临时目录沙盒）引入，没有按变量名动态取导出的写法。 */
const GATE_ENV = '_gate-env.js';
const USES_PROTO = /\b(?:findPrototypes|primaryTarget)\b/;
const USES_ANNO = /\bANNOTATION_LAYER\b/;

/* 只测工具自身逻辑的自测（逐个核过：判定不看骨架/标注层/规范长什么样）。
   不在这里的自测照常按依赖判（例如默认规范全页实测自测要核骨架默认写法合规，仍算依赖骨架和规范）。 */
const TOOL_SELFTEST = new Set([
  'shared-change-diff.js',          // 共用件截图对比：比的是同一份样例改前改后，工具逻辑与骨架内容无关
  '_stop-shared-diff-check.js',     // 收工钩子：读报告判拦不拦
  '_kill-report-pid.js',            // 结束旧后台体检进程
  'verify-gate-health-gate.js',     // 逐页自检的端口/残留/编码链路健康
  'prototype-quality-gate.js',      // 判定逻辑 9 例
  'changed-pages.js',               // 算改动页
  '_stop-ledger-check.js',          // 需求清单收工钩子
  '_stop-hook-prototype-check.js',  // 本收工钩子
  '_gate-deps.js',                  // 分族逻辑自测
]);

const _depCache = new Map();
/* gateFile：相对 qa 目录的路径（与总闸登记写法一致） */
function depsOf(gateFile) {
  if (_depCache.has(gateFile)) return _depCache.get(gateFile);
  const start = path.resolve(QA, gateFile);
  const std = new Set(standardComponents().map(f => path.normalize(f).toLowerCase()));
  const deps = new Set();
  let always = '';
  if (!fs.existsSync(start)) always = '闸脚本找不到';
  const seen = new Set(), stack = [start];
  const idx = fileIndex(), re = nameRe();
  let envSeen = false, envProto = false, envAnno = false, protoAdded = false, annoAdded = false;
  for (;;) {
  while (!always && stack.length) {
    const f = stack.pop();
    const key = path.normalize(f).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (std.has(key)) deps.add(f);
    if (!/\.(js|ps1)$/i.test(f)) continue;                 // html / md 只算依赖，不往里扫
    if (path.basename(f) === GATE_ENV && path.dirname(f) === QA) { envSeen = true; continue; }   // 按用到的导出接，见上
    /* 总闸 / 本文件 / 收工钩子：改了它们本来就整套全量；别的闸正文里点名它们（多是说明或拼命令行）不往里扫，
       否则总闸登记的全部闸都会被算进来 */
    if (f !== start && FULL_TRIGGERS.includes(path.basename(f))) continue;
    let src; try { src = fs.readFileSync(f, 'utf8'); } catch (_) { always = '读不到 ' + path.basename(f); break; }
    src = stripComments(src);
    if (USES_PROTO.test(src)) envProto = true;
    if (USES_ANNO.test(src)) envAnno = true;
    if (DIR_SCAN.test(src)) { always = path.basename(f) + ' 按目录整批读文件'; break; }
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) {
      let nm = m[1];
      if (!/\.\w+$/.test(nm)) {                              // 不带扩展名的组件/规范写法
        const hit = COMPONENTS.concat(SPECS).find(x => x.replace(/\.\w+$/, '') === nm);
        if (!hit) continue; nm = hit;
      }
      for (const p of idx.get(nm) || []) stack.push(p);
    }
    /* require('./x') 不带扩展名的写法上面对不上，按真实路径补上 */
    const rq = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    while ((m = rq.exec(src))) {
      let p = path.resolve(path.dirname(f), m[1]);
      if (!fs.existsSync(p) && fs.existsSync(p + '.js')) p += '.js';
      if (fs.existsSync(p) && /\.js$/i.test(p)) stack.push(p);
    }
  }
  /* 闭包扫完后再按用到的导出把 _gate-env 的依赖补进来（补进来的文件也照样往下扫） */
  if (always || !envSeen) break;
  let more = false;
  if (envAnno && !annoAdded) { annoAdded = more = true; stack.push(path.join(PM, 'components', 'annotation-layer.html')); }
  if (envProto && !protoAdded) { protoAdded = more = true; stack.push(path.join(QA, '_sample-deliverable.js')); }
  if (!more) break;
  }
  /* 检查工具的自测：测的是工具自己的判定逻辑，随包样例原型只是载体 → 只算工具自己那条代码链，不算骨架/标注层/规范。
     骨架、标注层改坏了样例，由直接测样例原型的那些闸（布局体检、真实交付物冒烟、全量交互回归、标注功能真机等）抓；
     发布前的整套全量也会再跑这些自测。 */
  if (TOOL_SELFTEST.has(path.basename(gateFile))) for (const f of [...deps]) if (!/\.js$/i.test(f)) deps.delete(f);
  const r = { deps, always };
  _depCache.set(gateFile, r);
  return r;
}

function readTimings() {
  try { return JSON.parse(fs.readFileSync(TIMINGS, 'utf8').replace(/^﻿/, '')); } catch (_) { return {}; }
}
function writeTimings(rows) {
  /* rows: [{file, ms}]；同一脚本以最近一次为准 */
  const t = readTimings();
  for (const r of rows) if (r.ms > 0) t[r.file] = r.ms;               // 红和超时也记：超时的闸是慢闸，不能当快闸每次都跑
  try { fs.writeFileSync(TIMINGS, JSON.stringify(t, null, 1), 'utf8'); } catch (_) {}
}

/* 算这一轮跑哪些闸
   gateFiles：总闸本轮全部任务的脚本（相对 qa）
   changed：上次绿之后改过的标准件（绝对路径）；null = 没有绿标记 = 全量
   isStatic(file)：总闸的纯静态判定（S 跑道）
   返回 { mode:'full'|'changed', why, run:Set(file), reasons:Map(file→原因) } */
function plan({ gateFiles, changed, isStatic, timings }) {
  const reasons = new Map();
  const all = new Set(gateFiles);
  if (changed == null) { gateFiles.forEach(g => reasons.set(g, '全量')); return { mode: 'full', why: '没有绿标记（从没跑绿过）', run: all, reasons }; }
  const trig = changed.filter(f => FULL_TRIGGERS.includes(path.basename(f)));
  if (trig.length) { gateFiles.forEach(g => reasons.set(g, '全量')); return { mode: 'full', why: '改了验收机制本身：' + trig.map(f => path.basename(f)).join('、'), run: all, reasons }; }
  const ch = new Set(changed.map(f => path.normalize(f).toLowerCase()));
  const tm = timings || readTimings();
  const run = new Set();
  for (const g of gateFiles) {
    const d = depsOf(g);
    let why = '';
    if (d.always) why = '总是跑：' + d.always;
    else if (tm[g] && tm[g] < FAST_MS) why = '总是跑：上次耗时 ' + (tm[g] / 1000).toFixed(1) + ' 秒';
    else if (!tm[g] && isStatic && isStatic(g)) why = '总是跑：纯静态闸（还没有耗时记录）';
    else {
      const hit = [...d.deps].filter(f => ch.has(path.normalize(f).toLowerCase()));
      if (hit.length) why = '依赖本轮改动：' + hit.map(f => path.basename(f)).join('、');
    }
    if (why) { run.add(g); reasons.set(g, why); }
  }
  return { mode: 'changed', why: '只跑依赖本轮改动的闸 + 快闸', run, reasons };
}

/* 从总闸源码里取全部闸脚本（自测和 --list 用，免得两处各写一份清单） */
function gateFilesFromDeliverGate() {
  const src = fs.readFileSync(path.join(QA, 'deliver-gate.js'), 'utf8');
  const out = new Set();
  const re = /"((?:\.\.\/)*[\w./-]+\.js)"/g;
  let m;
  while ((m = re.exec(src))) {
    const f = m[1];
    if (f === 'deliver-gate.js' || /^_gate-env|^_archive-dir/.test(f)) continue;
    if (fs.existsSync(path.resolve(QA, f))) out.add(f);
  }
  return [...out];
}

/* §2026-12-14 已全绿就不重跑（用户明令「检查反复跑、跑太久」·程序卡死不靠自觉）：
   总闸 / 交付件逐页自检开跑前先判"上次同模式跑绿之后，相关文件有没有改过"，没改过直接退出码 0。
   watchFiles = 标准件 + 依赖扫描能对上的全部脚本（pm-design 顶层、prd、prd/qa、_shared/qa、anno-server），
   比收工钩子只看标准件更宽：宁可多跑一次，不可漏掉一处改动就判"无需重跑"。
   stamp 用和收工钩子指纹同一写法：小写规范路径@修改时间（取整毫秒）。
   强制重跑：命令行 --force 或环境变量 GATE_FORCE=1。 */
function watchFiles() {
  const s = new Map();
  for (const f of standardComponents()) s.set(path.normalize(f).toLowerCase(), f);
  for (const arr of fileIndex().values()) for (const p of arr) s.set(path.normalize(p).toLowerCase(), p);
  return [...s.values()];
}
function newerThan(files, t) { return files.filter(f => { const m = mtime(f); return m > 0 && m > (t || 0); }); }
function stamp(f) { return path.normalize(f).toLowerCase() + '@' + Math.floor(mtime(f)); }
function forced(argv) { return (argv || process.argv).includes('--force') || process.env.GATE_FORCE === '1'; }
const fmtTime = ms => { const d = new Date(ms); const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };

module.exports = { MARK, FULL_TRIGGERS, FAST_MS, standardComponents, staleSince, readMark, depsOf, plan, readTimings, writeTimings, gateFilesFromDeliverGate,
  watchFiles, newerThan, stamp, forced, fmtTime };

/* ── 命令行 ── */
if (require.main === module) {
  const arg = process.argv[2];
  if (arg === '--list') {
    for (const g of gateFilesFromDeliverGate()) {
      const d = depsOf(g);
      console.log((d.always ? '[总是跑] ' : '          ') + g + '\n            ' +
        (d.always || ([...d.deps].map(f => path.basename(f)).filter(n => n !== path.basename(g)).join('、') || '（只依赖自己）')));
    }
    process.exit(0);
  }
  if (arg === '--plan') {
    const changed = process.argv.slice(3).map(f => path.resolve(f));
    const p = plan({ gateFiles: gateFilesFromDeliverGate(), changed });
    console.log(p.mode + '：' + p.why + '；跑 ' + p.run.size + ' / ' + gateFilesFromDeliverGate().length);
    for (const [g, w] of p.reasons) console.log('  ' + g + '  ← ' + w);
    process.exit(0);
  }
  if (arg === '--self-test') {
    let fail = 0;
    const ok = (c, msg) => { console.log((c ? '  ✓ ' : '  ✗ ') + msg); if (!c) fail++; };
    const gates = gateFilesFromDeliverGate();
    const skel = path.join(PM, 'components', 'prototype-skeleton.html');
    const anno = path.join(PM, 'components', 'annotation-layer.html');
    const noTimings = {};
    ok(gates.length >= 30, '从总闸源码取到全部闸脚本（' + gates.length + ' 道）');

    /* ① 只改骨架：只跑骨架相关族，且确实少跑了一些 */
    const p1 = plan({ gateFiles: gates, changed: [skel], timings: noTimings });
    ok(p1.mode === 'changed', '只改骨架 → 分族模式（不是全量）');
    ok(p1.run.size < gates.length, '只改骨架 → 跑 ' + p1.run.size + ' / ' + gates.length + ' 道，少于全量');
    /* 防漏判：这几道是拿当前骨架现装测试原型的（经 _fixture-proto / _sample-deliverable / assemble-prototype），必须算依赖骨架 */
    for (const g of ['skeleton-spec-sync-gate.js', 'css-provenance-gate.js', 'share-export-behavior-gate.js', 'full-interaction-regression-gate.js', 'layout-sanity-gate.js', 'default-spec-allpages-gate.js'])
      if (gates.includes(g)) ok(p1.run.has(g), '只改骨架 → 必跑 ' + g);
    const badWhy = [...p1.run].filter(g => { const r = p1.reasons.get(g); return !/^总是跑/.test(r) && !/prototype-skeleton\.html/.test(r); });
    ok(!badWhy.length, '只改骨架 → 选中的闸要么依赖骨架、要么属"总是跑"' + (badWhy.length ? '（不符：' + badWhy.join('、') + '）' : ''));
    const skipped = gates.filter(g => !p1.run.has(g));
    ok(skipped.every(g => { const d = depsOf(g); return !d.always && ![...d.deps].some(f => path.basename(f) === 'prototype-skeleton.html'); }),
       '只改骨架 → 被跳过的 ' + skipped.length + ' 道闸一个都不依赖骨架、也没有拿不准的');

    /* ② 改总闸 / 分族逻辑 / 收工钩子 → 全量 */
    for (const f of FULL_TRIGGERS) {
      const p = plan({ gateFiles: gates, changed: [skel, path.join(QA, f)], timings: noTimings });
      ok(p.mode === 'full' && p.run.size === gates.length, '改了 ' + f + ' → 整套全量');
    }
    /* ③ 没有绿标记 → 全量 */
    const p3 = plan({ gateFiles: gates, changed: null, timings: noTimings });
    ok(p3.mode === 'full' && p3.run.size === gates.length, '没有绿标记 → 整套全量');
    /* ④ 改标注层 → 标注层相关闸都在 */
    const p4 = plan({ gateFiles: gates, changed: [anno], timings: noTimings });
    const annoDeps = gates.filter(g => [...depsOf(g).deps].some(f => path.basename(f) === 'annotation-layer.html'));
    ok(annoDeps.length > 0 && annoDeps.every(g => p4.run.has(g)), '只改标注层 → ' + annoDeps.length + ' 道依赖标注层的闸全部在跑');
    /* ⑤ 改某道闸自己 → 那道闸一定跑 */
    const one = gates.find(g => /^[\w-]+\.js$/.test(g) && !depsOf(g).always);
    if (one) { const p5 = plan({ gateFiles: gates, changed: [path.join(QA, one)], timings: noTimings }); ok(p5.run.has(one), '改了 ' + one + ' → 它自己一定跑'); }
    /* ⑥ 拿不准的永远跑：找不到的脚本 */
    const p6 = plan({ gateFiles: gates.concat(['__not-exist__.js']), changed: [skel], timings: noTimings });
    ok(p6.run.has('__not-exist__.js'), '闸脚本找不到 → 归"总是跑"');
    /* ⑦ 快闸永远跑 */
    const slow = gates.find(g => !p1.run.has(g));
    if (slow) { const p7 = plan({ gateFiles: gates, changed: [skel], timings: { [slow]: 800 } }); ok(p7.run.has(slow), '上次耗时 < 2 秒的闸（' + slow + '）→ 总是跑'); }

    /* ⑧ 纯静态但实测很慢（跑到超时）→ 不当快闸，照依赖判 */
    const stat = g => g === 'function-name-gate.js';
    if (gates.includes('function-name-gate.js')) {
      const p8a = plan({ gateFiles: gates, changed: [skel], isStatic: stat, timings: {} });
      const p8b = plan({ gateFiles: gates, changed: [skel], isStatic: stat, timings: { 'function-name-gate.js': 300000 } });
      ok(p8a.run.has('function-name-gate.js') && !p8b.run.has('function-name-gate.js'), '纯静态闸：没耗时记录时总是跑；实测 300 秒且不依赖骨架时只改骨架不跑');
    }

    console.log(fail ? '❌ 分族自测 ' + fail + ' 项未过' : '✅ 分族自测全过');
    process.exit(fail ? 1 : 0);
  }
  console.log('用法：--list | --plan <文件>… | --self-test');
}
