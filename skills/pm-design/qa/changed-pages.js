#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   算改动页 · changed-pages.js（2026-12-07 用户明令「改一处就只扫那个改动点」）
   ────────────────────────────────────────────────────────────────────────
   为什么要有它：
     交付件逐页自检支持 --pages 只验指定页，但那几个页名一直要人手填。
     机器从来不自己算"这次改了哪一页"，所以日常根本吃不到增量——收工自动重建走的是全量。

   基线（§2026-12-14 改·根治「每次重建都判全量、后台体检一跑十几分钟」）：
     · 优先用 <名>.verified-base.json = 【上次逐页自检通过时】的源数据快照。
       由 deliverable-verify-gate.js 在自检 PASS 后调用本文件的 markVerified() 写入。
       只存比对需要的东西：顶层非下划线键原样 + 每页一个哈希（不存页内容全文），文件小、写得快。
     · 没有 verified-base 才退回 <名>.audit-base.json（新增项审计 added-structure-audit.js 维护的
       "上次用户认可的拷贝"）。那份基线是别的审计在用，本文件只读不写、不改它的含义。
       以前只认 audit-base：它很久才更新一次，顶层 systems / home / nav 早就和它不同，
       于是每次都判 ALL，每次重建都全量体检。

   判定（宁可多验，绝不少验）：
     · 没有基线文件        → ALL（第一次跑、或基线被删，一律全量，不能当成"没改"）
     · 顶层除 nav / home 外的键有差异（主题/系统/语言…）→ ALL（全局配置影响每一页）
     · 只有 nav（菜单）变了 → 新增 / 删除 / 改名 / 挪组的菜单项对应的页 + 各系统首页（菜单在首页必然可见）
     · 只有 home（首页）变了 → 新旧首页
     · 只有某几个页的内容变了 → 列出这几个页 id
     · 一个都没变          → NONE（调用方自己决定是跳过还是照跑）
     · 读不了 / 解析失败 / 菜单写法认不出 → ALL（出错就全量，这是安全侧）

   用法：
     node changed-pages.js <project-data.json>            打印：ALL ／ NONE ／ 逗号分隔的页 id
     node changed-pages.js <project-data.json> --why      多打印一行原因，便于排查
     node changed-pages.js <project-data.json> --menu-flag 菜单/首页改了时第二行多打印 MENU
     node changed-pages.js <project-data.json> --smoke     只验部分页时顺带加上各系统首页当冒烟页
     node changed-pages.js <project-data.json> --mark-verified [--pages a,b]
                                                          手动记"这份源数据已验过"（一般由自检闸自动调）
     node changed-pages.js <project-data.json> --apply-mark <文件>  把逐页自检 --mark-file 写下的快照记为已验
     node changed-pages.js --self-test                    自测（交付总闸登记）
     require('./changed-pages').changedPages(src)         → { mode:'ALL'|'NONE'|'PAGES', pages:[], why:'', base:'verified'|'audit'|'' }

   注意：它只回答"数据上实际改了哪几页"。"用户点名允许改哪几页"是另一回事，
   在需求清单的「只改：…」里，由 _scope-from-ledger 负责；两者对不上本身就是该报警的信号。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const SNAP_VER = 1;
const META = /^_/;   // 下划线开头 = 工具自己用的元字段（_deliverable、_prd…），不参与渲染，不比

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; }
}
const verifiedBasePath = src => String(src).replace(/\.json$/i, '') + '.verified-base.json';
const auditBasePath = src => String(src).replace(/\.json$/i, '.audit-base.json');
const hashOf = v => crypto.createHash('sha1').update(v === undefined ? '\u0000undef' : JSON.stringify(v)).digest('hex');

/* 源数据（整份 JSON 对象）→ 比对快照：顶层非下划线键原样（不含 pagecfg）+ 每页哈希 */
function snapshotOf(data) {
  const top = {};
  for (const k of Object.keys(data || {})) if (k !== 'pagecfg' && !META.test(k)) top[k] = data[k];
  const pages = {};
  const pc = (data && data.pagecfg) || {};
  for (const id of Object.keys(pc)) pages[id] = hashOf(pc[id]);
  return { v: SNAP_VER, top, pages };
}
/* 基线文件 → 快照：verified-base 本身就是快照；audit-base 是整份数据，现算 */
function asSnapshot(obj) {
  if (obj && obj.v === SNAP_VER && obj.top && obj.pages && !obj.pagecfg) return obj;
  return snapshotOf(obj);
}

/* 菜单拍平：每个菜单项 → { sys|项key : 签名(所在组路径+名称+附加项) }。认不出的写法返回 null（调用方按 ALL 处理） */
function flattenNav(nav) {
  const out = {};
  let unknown = false;
  const walk = (sys, arr, trail) => {
    if (!Array.isArray(arr)) { unknown = true; return; }
    arr.forEach(it => {
      if (Array.isArray(it)) {
        if (typeof it[0] !== 'string') { unknown = true; return; }
        out[sys + '|' + it[0]] = JSON.stringify([trail, it.slice(1)]);
      } else if (it && typeof it === 'object' && Array.isArray(it.items)) {
        const g = Object.assign({}, it); delete g.items;
        walk(sys, it.items, trail.concat([g]));
      } else if (it && typeof it === 'object' && typeof it.id === 'string') {
        const leaf = Object.assign({}, it); delete leaf.id;
        out[sys + '|' + it.id] = JSON.stringify([trail, leaf]);
      } else unknown = true;
    });
  };
  if (!nav || typeof nav !== 'object' || Array.isArray(nav)) return null;
  for (const sys of Object.keys(nav)) walk(sys, nav[sys], []);
  return unknown ? null : out;
}
const homePages = home => (home == null ? [] : typeof home === 'string' ? [home] : typeof home === 'object' ? Object.values(home).filter(v => typeof v === 'string') : []);
const pageOf = k => String(k).split('@')[0];

/* 核心：两份快照比 */
function diffSnapshots(cur, base) {
  const topKeys = new Set([...Object.keys(cur.top), ...Object.keys(base.top)]);
  const topChanged = [];
  for (const k of topKeys) if (JSON.stringify(cur.top[k]) !== JSON.stringify(base.top[k])) topChanged.push(k);

  /* ① 顶层除 nav / home 外的键（systems、主题、语言…）一变，每一页都受影响 */
  const global = topChanged.filter(k => k !== 'nav' && k !== 'home');
  if (global.length) {
    return { mode: 'ALL', pages: [], why: '全局配置改了（' + global.slice(0, 5).join('、') + (global.length > 5 ? ' 等' : '') + '），每页都受影响' };
  }

  const want = new Set();
  const notes = [];
  const menu = topChanged.includes('nav') || topChanged.includes('home');
  /* ② 菜单：只验改到的菜单项对应的页 + 首页（菜单在首页必然看得见，菜单整体能不能渲染由首页兜） */
  if (topChanged.includes('nav')) {
    const a = flattenNav(cur.top.nav), b = flattenNav(base.top.nav);
    if (!a || !b) return { mode: 'ALL', pages: [], why: '菜单改了，且菜单写法认不出，按全量处理' };
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const hit = [];
    for (const k of keys) if (a[k] !== b[k]) { hit.push(k); want.add(pageOf(k.slice(k.indexOf('|') + 1))); }
    homePages(cur.top.home).forEach(p => want.add(p));
    notes.push('菜单改了 ' + hit.length + ' 项' + (hit.length ? '' : '（只调了顺序）') + '，验对应页 + 首页');
  }
  /* ③ 首页：新旧首页都验 */
  if (topChanged.includes('home')) {
    homePages(cur.top.home).concat(homePages(base.top.home)).forEach(p => want.add(p));
    notes.push('首页设置改了，验新旧首页');
  }
  /* ④ 逐页比哈希 */
  const ids = new Set([...Object.keys(cur.pages), ...Object.keys(base.pages)]);
  const changed = [];
  for (const id of ids) if (cur.pages[id] !== base.pages[id]) changed.push(id);
  changed.forEach(id => want.add(id));

  if (!want.size) return { mode: 'NONE', pages: [], menu, why: '和基线逐页比对，一个页都没变' };
  /* 删掉的页、菜单指向的不存在的页没法再验，只报还存在的 */
  const alive = [...want].filter(id => cur.pages[id] !== undefined);
  const dropped = [...want].filter(id => cur.pages[id] === undefined);
  if (!alive.length) return { mode: 'ALL', pages: [], menu, why: '只有删除页的改动（' + dropped.join('、') + '），按全量复核' };
  return {
    mode: 'PAGES', pages: alive, menu,
    why: (notes.length ? notes.join('；') + '；' : '') + '要验的页：' + alive.join('、') + (dropped.length ? '（另有删除的页，已略）' : ''),
  };
}

/* 读基线：verified-base 优先，没有再退回 audit-base（只读） */
function loadBase(srcPath) {
  const vb = verifiedBasePath(srcPath);
  if (fs.existsSync(vb)) {
    const o = readJson(vb);
    if (o && o.v === SNAP_VER && o.top && o.pages) return { snap: o, kind: 'verified' };
    /* 坏了就当没有，退回 audit-base */
  }
  const ab = auditBasePath(srcPath);
  if (fs.existsSync(ab)) {
    const o = readJson(ab);
    if (!o) return { snap: null, kind: 'audit', broken: true };
    return { snap: asSnapshot(o), kind: 'audit' };
  }
  return null;
}

/* opts.smoke：只验部分页时，顺带把各系统首页当冒烟页一起验（几页而已，防只验改过的页漏掉整体打不开） */
function changedPages(srcPath, opts) {
  opts = opts || {};
  const b = loadBase(srcPath);
  if (!b) return { mode: 'ALL', pages: [], base: '', why: '没有改前基线（第一次跑或基线被删），按全量处理' };
  const cur = readJson(srcPath);
  if (!cur || !b.snap) return { mode: 'ALL', pages: [], base: b.kind, why: '源数据或基线读不出来，按全量处理' };
  const r = diffSnapshots(snapshotOf(cur), b.snap);
  r.base = b.kind;
  if (opts.smoke && r.mode === 'PAGES') {
    const add = homePages(cur.home).filter(p => cur.pagecfg && cur.pagecfg[p] !== undefined && !r.pages.includes(p));
    if (add.length) { r.pages = r.pages.concat(add); r.why += '；冒烟页（各系统首页）：' + add.join('、'); }
  }
  r.why = (b.kind === 'verified' ? '[比上次验过的版本] ' : '[比新增项审计基线] ') + r.why;
  return r;
}

/* 记"这份源数据已验过"。
   snap = 自检【开始时】拍下的快照（自检要跑一阵，期间源数据可能又被改，不能用结束时的）。
   opts.pages：只验了这几页（增量）。规则：
     · 全量（不传 pages）→ 整份快照当新基线。
     · 增量：没有旧的 verified-base → 不写（别的页没验过，不能当成验过）；
             这次验的页覆盖了相对旧基线的全部改动 → 整份快照当新基线；
             否则只把验过的这几页的哈希更新进旧基线，顶层配置保持旧值（下次照样会被算成要验）。
   返回 { written:bool, how:'' } */
function markVerified(srcPath, snap, opts) {
  opts = opts || {};
  if (!snap) { const d = readJson(srcPath); if (!d) return { written: false, how: '源数据读不出来，没记' }; snap = snapshotOf(d); }
  const out = verifiedBasePath(srcPath);
  let next;
  let how;
  if (!opts.pages) { next = snap; how = '全量通过，整份记为已验'; }
  else {
    const old = fs.existsSync(out) ? readJson(out) : null;
    if (!old || old.v !== SNAP_VER || !old.top || !old.pages) return { written: false, how: '只验了部分页、且还没有"上次验过"的基线，不记（下次照常比）' };
    const need = diffSnapshots(snap, old);
    const got = new Set(opts.pages.map(pageOf));
    if (need.mode === 'NONE' || (need.mode === 'PAGES' && need.pages.every(p => got.has(p)))) { next = snap; how = '这次验的页覆盖了全部改动，整份记为已验'; }
    else {
      next = { v: SNAP_VER, top: old.top, pages: Object.assign({}, old.pages) };
      let n = 0;
      for (const p of got) { if (snap.pages[p] !== undefined) { next.pages[p] = snap.pages[p]; n++; } }
      how = '只把验过的 ' + n + ' 页记为已验，其它改动下次照样要验';
    }
  }
  next = Object.assign({}, next, { at: new Date().toISOString() });
  const tmp = out + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next), 'utf8');
  fs.renameSync(tmp, out);
  return { written: true, how, file: out };
}

module.exports = { changedPages, snapshotOf, diffSnapshots, markVerified, flattenNav, verifiedBasePath, auditBasePath };

/* ════════ 自测（交付总闸登记：node changed-pages.js --self-test）════════ */
function selfTest() {
  const os = require('os');
  let root;
  try { root = require('../../_shared/qa/_tmp-root').tmpRoot(); } catch (_) { root = os.tmpdir(); }
  const dir = fs.mkdtempSync(path.join(root, 'cp-selftest-'));
  const bad = [];
  const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) bad.push(msg); };
  const W = (f, o) => fs.writeFileSync(f, JSON.stringify(o), 'utf8');
  const clone = o => JSON.parse(JSON.stringify(o));
  try {
    const base = {
      title: 'T', _deliverable: 'x.html', systems: [{ key: 'a' }], home: { a: 'p_home' },
      nav: { a: [{ id: 'p_home', label: '首页' }, { group: 'G1', items: [['p1', '页一'], ['p2@x', '页二', { count: 1 }]] }, { group: 'G2', items: [['p3', '页三']] }] },
      pagecfg: { p_home: { t: 0 }, p1: { t: 1 }, p2: { t: 2 }, p3: { t: 3 }, p4: { t: 4 } },
    };
    const src = path.join(dir, 'pd.json');
    const ab = auditBasePath(src);
    const vb = verifiedBasePath(src);

    // 1 没有任何基线 → ALL
    W(src, base);
    ok(changedPages(src).mode === 'ALL', '没有任何基线 → ALL');

    // 2 只有 audit-base（旧行为保留）：改一页 → PAGES[p3]
    W(ab, base);
    let c = clone(base); c.pagecfg.p3.t = 33; W(src, c);
    let r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.join() === 'p3' && r.base === 'audit', '只有新增项审计基线时照旧能比：改一页 → 只验这一页');

    // 3 verified-base 优先：audit-base 落后很多（顶层 systems 不同），verified-base 最新 → 不再判 ALL
    const oldAudit = clone(base); oldAudit.systems = [{ key: 'old' }]; W(ab, oldAudit);
    const abBefore = fs.readFileSync(ab, 'utf8');
    const m = markVerified(src, null);
    ok(m.written && fs.existsSync(vb), '全量通过后写出"上次验过"的基线');
    ok(fs.readFileSync(ab, 'utf8') === abBefore, '写"上次验过"的基线不碰新增项审计基线');
    const vbSize = fs.statSync(vb).size, srcSize = fs.statSync(src).size;
    const vbObj = readJson(vb);
    ok(!vbObj.pagecfg && typeof vbObj.pages.p1 === 'string' && vbObj.pages.p1.length === 40, '"上次验过"的基线只存每页哈希，不存页内容全文（' + vbSize + ' / ' + srcSize + ' 字节）');
    ok(changedPages(src).mode === 'NONE', '有"上次验过"的基线就优先用它（新增项审计基线落后也不判全量）');

    // 4 改一页 → PAGES
    c = readJson(src); c.pagecfg.p1.t = 11; W(src, c);
    r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.join() === 'p1' && r.base === 'verified', '比上次验过的版本：改一页 → 只验这一页');
    ok(!r.menu, '只改页内容 → 不带菜单标记');
    { const sm = changedPages(src, { smoke: true }); ok(sm.mode === 'PAGES' && sm.pages.slice().sort().join() === 'p1,p_home', '只验部分页时可顺带加首页当冒烟页（实得 ' + sm.pages.join(',') + '）'); }
    markVerified(src, null);

    // 5 nav 新增 / 删除 / 改名 → 对应页 + 首页
    c = readJson(src); c.nav.a[1].items.push(['p4', '页四']); W(src, c);
    r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.slice().sort().join() === 'p4,p_home', '菜单新增一项 → 验新页 + 首页（实得 ' + r.pages.join(',') + '）');
    ok(r.menu === true && require('child_process').execFileSync(process.execPath, [__filename, src, '--menu-flag'], { encoding: 'utf8' }).split(/\r?\n/)[1] === 'MENU', '菜单改了 → 带菜单标记，命令行第二行打印 MENU');
    c = readJson(src); c.nav.a[1].items.pop(); c.nav.a[1].items = c.nav.a[1].items.filter(x => x[0] !== 'p1'); W(src, c);
    markVerified(src, snapshotOf(Object.assign(readJson(src), { nav: base.nav })));   // 基线 = 原菜单
    r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.slice().sort().join() === 'p1,p_home', '菜单删除一项 → 验删掉的那页 + 首页（实得 ' + r.pages.join(',') + '）');
    c = readJson(src); c.nav = clone(base.nav); c.nav.a[1].items[1][1] = '页二改名'; W(src, c);
    r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.slice().sort().join() === 'p2,p_home', '菜单改名 → 验改名的那页 + 首页（实得 ' + r.pages.join(',') + '）');
    c = readJson(src); c.nav = clone(base.nav); c.nav.a[2].group = 'G2改'; W(src, c);
    r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.slice().sort().join() === 'p3,p_home', '菜单分组改名 → 验组里的页 + 首页（实得 ' + r.pages.join(',') + '）');
    c = readJson(src); c.nav = clone(base.nav); c.nav.a.push({ weird: 1 }); W(src, c);
    ok(changedPages(src).mode === 'ALL', '菜单写法认不出 → ALL（安全侧）');

    // 6 home 改 → 新旧首页
    c = readJson(src); c.nav = clone(base.nav); c.home = { a: 'p3' }; W(src, c);
    r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.slice().sort().join() === 'p3,p_home', '首页改了 → 验新旧首页（实得 ' + r.pages.join(',') + '）');

    // 7 systems / 其它顶层键 → 仍 ALL；下划线键不算
    c = readJson(src); c.home = clone(base.home); c.systems = [{ key: 'a' }, { key: 'b' }]; W(src, c);
    ok(changedPages(src).mode === 'ALL', '系统列表改了 → 仍判全量');
    c = readJson(src); c.systems = clone(base.systems); c.locales = ['zh', 'en']; W(src, c);
    ok(changedPages(src).mode === 'ALL', '语言等其它顶层配置改了 → 仍判全量');
    c = readJson(src); delete c.locales; c._deliverable = 'y.html'; W(src, c);
    ok(changedPages(src).mode === 'NONE', '只改下划线开头的元字段 → 不算改动');

    // 8 增量验证的记账规则
    fs.rmSync(vb);
    c = readJson(src); c.pagecfg.p2.t = 22; W(src, c);
    ok(!markVerified(src, null, { pages: ['p2'] }).written && !fs.existsSync(vb), '只验了部分页、又没有"上次验过"的基线 → 不记（不把没验的页当验过）');
    W(src, base); markVerified(src, null);
    c = clone(base); c.pagecfg.p1.t = 'a'; c.pagecfg.p2.t = 'b'; W(src, c);
    markVerified(src, null, { pages: ['p1'] });
    r = changedPages(src);
    ok(r.mode === 'PAGES' && r.pages.join() === 'p2', '改了两页只验了一页 → 只记验过的那页，另一页下次照样要验');
    c.systems = [{ key: 'z' }]; W(src, c);
    markVerified(src, null, { pages: ['p2'] });
    ok(changedPages(src).mode === 'ALL', '增量验证不会把改过的全局配置记成已验');
    c.systems = clone(base.systems); W(src, c);
    markVerified(src, null, { pages: ['p2'] });
    ok(changedPages(src).mode === 'NONE', '这次验的页覆盖了全部改动 → 整份记为已验');

    // 8b 逐页自检 --mark-file 写的待记文件 → --apply-mark 记下（快照是自检开始时的，之后源数据再改也不算验过）
    { W(src, base); markVerified(src, null);
      const c2 = clone(base); c2.pagecfg.p3.t = 'm'; W(src, c2);
      const mf = path.join(dir, 'mark.json');
      fs.writeFileSync(mf, JSON.stringify({ snap: snapshotOf(c2), pages: ['p3'] }), 'utf8');
      const c3 = clone(c2); c3.pagecfg.p4.t = 'later'; W(src, c3);           // 自检开始后又改了 p4
      require('child_process').execFileSync(process.execPath, [__filename, src, '--apply-mark', mf], { encoding: 'utf8' });
      const r8 = changedPages(src);
      ok(!fs.existsSync(mf) && r8.mode === 'PAGES' && r8.pages.join() === 'p4', '--apply-mark 记下自检开始时的快照（之后又改的页下次照样要验）（实得 ' + r8.pages.join(',') + '）');
      W(src, c); }   // 还原成第 8 步的状态，给第 9 步用
    // 9 坏掉的 verified-base → 退回 audit-base
    fs.writeFileSync(vb, '{坏', 'utf8');
    W(ab, c);
    r = changedPages(src);
    ok(r.mode === 'NONE' && r.base === 'audit', '"上次验过"的基线坏了 → 退回新增项审计基线');
  } catch (e) { bad.push('自测异常：' + e.message); console.log('  ✗ 自测异常：' + e.stack); }
  finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
  console.log(bad.length ? '❌ 算改动页自测未过（' + bad.length + ' 项）' : '✅ 算改动页自测通过');
  return bad.length ? 1 : 0;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) process.exit(selfTest());
  const src = argv[0];
  if (!src) { process.stderr.write('用法: node changed-pages.js <project-data.json> [--why] [--mark-verified [--pages a,b]] | --self-test\n'); process.exit(1); }
  /* --apply-mark <文件>：把逐页自检 --mark-file 写下的“自检开始时快照 + 验了哪些页”记为已验，然后删掉该文件 */
  if (argv.includes('--apply-mark')) {
    const mf = argv[argv.indexOf('--apply-mark') + 1];
    let o = null; try { o = JSON.parse(fs.readFileSync(mf, 'utf8')); } catch (_) {}
    try { fs.rmSync(mf, { force: true }); } catch (_) {}
    if (!o || !o.snap) { process.stdout.write('没记：待记文件读不出来\n'); process.exit(0); }
    const r = markVerified(src, o.snap, { pages: o.pages || null });
    process.stdout.write((r.written ? '已记为验过：' : '没记：') + r.how + '\n');
    process.exit(0);
  }
  if (argv.includes('--mark-verified')) {
    const pi = argv.indexOf('--pages');
    const pages = pi >= 0 ? String(argv[pi + 1] || '').split(',').map(s => s.trim()).filter(Boolean) : null;
    const r = markVerified(src, null, { pages });
    process.stdout.write((r.written ? '已记为验过：' : '没记：') + r.how + '\n');
    process.exit(0);
  }
  const why = argv.includes('--why');
  const r = changedPages(src, { smoke: argv.includes('--smoke') });
  process.stdout.write((r.mode === 'PAGES' ? r.pages.join(',') : r.mode) + '\n');
  /* --menu-flag：菜单或首页改了时第二行打印 MENU（rebuild-deliverable.ps1 据此在提示里说明是菜单改动；验证范围同样是这几页） */
  if (argv.includes('--menu-flag') && r.mode === 'PAGES' && r.menu) process.stdout.write('MENU\n');
  if (why) process.stdout.write('# ' + r.why + '\n');
  process.exit(0);
}
