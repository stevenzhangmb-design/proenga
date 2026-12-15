#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════════
   shared-change-diff.js —— 改共用件前后·全页截图对比（随包·零依赖·2026-12-03 用户批准的约束办法之二）

   为什么：铁律「改共用件只动点名位置」第 3 步要求改完把其它位置逐个打开截图确认没变。
          靠 AI 自己挑几页看 = 抽查，必漏。本工具把交付件的【每一页】改前改后各截一张，像素对比，
          列出画面变了的页面；变了却不在用户点名范围内 = 红。

   两步用法（推荐）：
     ① 改共用件之前（或改了但交付件还没重建之前）截基线：
          node shared-change-diff.js before <project-data.json | 交付件.html> [--pages a,b] [--width 1440 --height 900]
     ② 改完、重建交付件之后对比：
          node shared-change-diff.js after  <同上> --scope "页面id或页面名,…"
          node shared-change-diff.js after  <同上> --scope-ledger <原型改动清单.md> --item <条目号>
            （从该条的「只改：…」里认页面：页面id或菜单名出现在“只改”那半句里的，算点名范围）
          不给范围 = 一页都不许变。
   一步用法（手里有改前、改后两份交付件时）：
          node shared-change-diff.js compare <改前.html> <改后.html> --scope "…"
   自测：node shared-change-diff.js --self-test（随包样例交付件：同一份对比必须 0 变化；改一页的标题后，范围内=绿、范围外=红）

   其它参数：--keep <目录>  把变了的页的 改前/改后/差异标红 三张图存到这个目录（给人看；不给就不留任何图）
            --tol <像素数>  每页允许的差异像素数（默认 0）

   判定：
     · 每页：两张图字节相同 = 没变；否则解码逐像素比（任一通道差 > 16 算一个变化像素），变化像素 > --tol = 变了；
       尺寸不同 = 变了；改后多出 / 少了的页 = 变了。
     · 变了的页全部在范围内 = 绿（PASS）；有一页不在范围内 = 红（FAIL）。
     · after 模式还会拦两种无效对比：交付件比骨架/标注层旧（改了共用件没重建）、交付件在 before 之后没重建过。
   结果：写 <交付件>.shared-diff.txt（第一行 PASS/FAIL + 交付件时间戳），收工钩子 _stop-shared-diff-check.js 读它。

   为求稳定：页面里 new Date() 固定成同一时刻、Math.random 用固定种子、关掉 CSS 动画和过渡、隐藏输入光标；
            一次只起一个浏览器，打开一次交付件后用 go(页面) 切页（不重复加载大文件）。
   临时文件：截图放 _tmp-sandbox 本进程临时目录（退出整目录删）；before 基线放临时根下 shared-diff/，对比 PASS 后删除，
            FAIL 时保留（修完可直接再跑 after），超过 3 天的旧基线启动时自动清。
   ══════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { sandboxDir, tmpRoot } = require('../../_shared/qa/_tmp-sandbox');
const { launch } = require('../../_shared/qa/cdp-run');
const { isolateAnnoServer } = require('./_anno-isolate');

const PM = path.join(__dirname, '..');
const SHARED_BUILD_INPUTS = ['prototype-skeleton.html', 'annotation-layer.html', 'host-shell.html', 'page-renderer.html'].map(f => path.join(PM, 'components', f));
const CH_TOL = 16;

/* ── 参数 ── */
const argv = process.argv.slice(2);
const opt = {}; const pos = [];
for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2); if (['self-test'].includes(k)) opt[k] = true; else opt[k] = argv[++i]; } else pos.push(a); }
const W = +opt.width || 1440, H = +opt.height || 900, TOL = +opt.tol || 0;

const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } };
const now = () => { const d = new Date(); const p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };

function readDeliverableField(pd) {
  const txt = fs.readFileSync(pd, 'utf8');
  const m = /"_deliverable"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(txt);
  if (!m) return '';
  const v = JSON.parse('"' + m[1] + '"');
  return path.isAbsolute(v) ? v : path.resolve(path.dirname(pd), v);
}
function resolveTarget(t) {
  if (!t) return '';
  if (/\.json$/i.test(t)) { const d = readDeliverableField(t); if (!d) { console.error('✘ project-data 没有声明 "_deliverable"：' + t); process.exit(2); } return d; }
  return path.resolve(t);
}

/* ── 页面里固定随机量 ── */
const FREEZE = `(function(){try{
  var RD=Date, FIX=new RD(2026,0,15,10,0,0).getTime();
  function D(){ if(!(this instanceof D)) return new RD(FIX).toString(); var a=[].slice.call(arguments);
    return a.length ? new (Function.prototype.bind.apply(RD,[null].concat(a)))() : new RD(FIX); }
  D.prototype=RD.prototype; D.now=function(){return RD.now();}; D.parse=RD.parse; D.UTC=RD.UTC; window.Date=D;
  var s=20261203; Math.random=function(){ s=(s*1103515245+12345)&0x7fffffff; return s/0x80000000; };
  var css='*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';
  document.addEventListener('DOMContentLoaded',function(){var st=document.createElement('style');st.textContent=css;document.head.appendChild(st);});
}catch(e){}})();`;

/* ── 截全部页面：返回 { pages:[{id,label}], shots:{id:Buffer} } ── */
async function captureAll(html, onlyPages, w, h) {
  const t0 = Date.now();
  const api = await launch({ width: w || W, height: h || H });
  const dir = fs.mkdtempSync(path.join(sandboxDir(), 'shots-'));
  try {
    await isolateAnnoServer(api.send);
    await api.send('Page.addScriptToEvaluateOnNewDocument', { source: FREEZE });
    await api.open(html, { timeout: 120000 });
    /* 菜单 NAV 是骨架脚本里的局部常量，页面里拿不到 → 从交付件文本里取（装配器写成一行 JSON） */
    let navJson = {};
    try { const m = /const NAV=(\{.*?\});\s*$/m.exec(fs.readFileSync(html, 'utf8')); if (m) navJson = JSON.parse(m[1]); } catch (_) {}
    let pages = await api.evaluate(NAVV => {
      const PC = window.PAGECFG || {};
      const ids = Object.keys(PC);
      const pm = (window.__PRD_DATA__ || {}).page_menus || {};
      const zh = v => v && typeof v === 'object' && !Array.isArray(v) ? (v.zh || v['zh-CN'] || Object.values(v)[0] || '') : (v == null ? '' : String(v));
      /* 页面的各种叫法：菜单名（NAV 里的 [id, 名称]）、page_menus 末级、页面标题/列表标题，供点名范围按名字认页 */
      const names = {}; ids.forEach(id => { names[id] = new Set(); });
      const add = (id, v) => { const s = zh(v).trim(); if (s && names[id]) names[id].add(s); };
      (function walk(x, d) { if (!x || d > 8) return; if (Array.isArray(x)) { if (typeof x[0] === 'string' && names[x[0]] && x.length >= 2) add(x[0], x[1]); x.forEach(y => walk(y, d + 1)); } else if (typeof x === 'object') Object.values(x).forEach(y => walk(y, d + 1)); })(NAVV, 0);
      ids.forEach(id => { const m = pm[id] || []; if (m.length) add(id, m[m.length - 1]); const c = PC[id] || {}; add(id, c.title); add(id, c.listTitle); });
      return ids.map(id => ({ id, label: (pm[id] || []).map(zh).join(' › '), names: [...names[id]] }));
    }, navJson);
    if (!pages.length) throw new Error('交付件里没取到页面清单（window.PAGECFG 为空）：' + html);
    if (onlyPages && onlyPages.length) pages = pages.filter(p => onlyPages.includes(p.id));
    const shots = {};
    let i = 0;
    for (const p of pages) {
      try { await api.go(p.id, { timeout: 15000, silent: true }); }
      catch (_) { await api.open('file:///' + html.replace(/\\/g, '/') + '?page=' + encodeURIComponent(p.id), { timeout: 60000, silent: true }); }
      await api.evaluate(() => { try { window.scrollTo(0, 0); document.querySelectorAll('.el-scrollbar__wrap,.main,.page-body').forEach(e => { e.scrollTop = 0; e.scrollLeft = 0; }); } catch (e) {} return 1; });
      const f = path.join(dir, (i++) + '.png');
      await api.shot(f, { full: true });
      shots[p.id] = fs.readFileSync(f);
      try { fs.unlinkSync(f); } catch (_) {}
    }
    console.log('  截图 ' + pages.length + ' 页，用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒' + (api.errors.length ? '（页面 JS 报错 ' + api.errors.length + ' 条，只提示）' : ''));
    return { pages, shots };
  } finally { await api.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

/* ── 最小 PNG 解码/编码（8 位 RGB/RGBA，非隔行；CDP 截图就是这种） ── */
function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p); const type = buf.toString('latin1', p + 4, p + 8); const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error('不支持的 PNG（位深 ' + data[8] + '、隔行 ' + data[12] + '）'); }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 0 ? 1 : ct === 4 ? 2 : 0;
  if (!bpp) throw new Error('不支持的 PNG 颜色类型 ' + ct);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp, out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0, b = y ? out[dst - stride + x] : 0, c = (x >= bpp && y) ? out[dst - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += (pa <= pb && pa <= pc) ? a : pb <= pc ? b : c; }
      out[dst + x] = v & 255;
    }
  }
  return { w, h, bpp, data: out };
}
const CRC_T = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (const x of b) c = CRC_T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); }
function encodePng(img) {
  const { w, h, bpp, data } = img; const stride = w * bpp; const raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) { raw[y * (stride + 1)] = 0; data.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride); }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = bpp === 4 ? 6 : 2; ih[10] = ih[11] = ih[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/* ── 一页对比：{ changed, px, box, why, mark } ── */
function diffShot(a, b, wantMark) {
  if (!a || !b) return { changed: true, why: !a ? '改后新增的页' : '改后没有这一页' };
  if (a.equals(b)) return { changed: false, px: 0 };
  const A = decodePng(a), B = decodePng(b);
  if (A.w !== B.w || A.h !== B.h) return { changed: true, why: '整页尺寸变了 ' + A.w + '×' + A.h + ' → ' + B.w + '×' + B.h };
  let px = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  const mark = wantMark ? { w: B.w, h: B.h, bpp: B.bpp, data: Buffer.from(B.data) } : null;
  const n = Math.min(A.bpp, 3);
  for (let y = 0; y < A.h; y++) for (let x = 0; x < A.w; x++) {
    const i = (y * A.w + x) * A.bpp; let d = 0;
    for (let k = 0; k < n; k++) { const v = Math.abs(A.data[i + k] - B.data[i + k]); if (v > d) d = v; }
    if (d > CH_TOL) { px++; if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; if (mark) { mark.data[i] = 255; mark.data[i + 1] = 0; mark.data[i + 2] = 0; } }
  }
  if (px <= TOL) return { changed: false, px };
  return { changed: true, px, box: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, mark: mark ? encodePng(mark) : null };
}

/* ── 点名范围 ── */
function scopeSet(pages) {
  const inScope = new Set();
  /* 一页的所有叫法：页面 id、菜单全路径、菜单名、页面标题、列表标题 */
  const namesOf = p => [p.id, p.label].concat(p.names || []).filter(Boolean);
  if (opt.scope) {
    const toks = String(opt.scope).split(/[,，、]/).map(s => s.trim()).filter(Boolean);
    for (const p of pages) if (toks.some(t => namesOf(p).includes(t))) inScope.add(p.id);
    const unknown = toks.filter(t => !pages.some(p => namesOf(p).includes(t)));
    if (unknown.length) console.log('  ⚠ --scope 里这些名字对不上任何页面（不算范围）：' + unknown.join('、'));
  }
  if (opt['scope-ledger']) {
    const md = fs.readFileSync(opt['scope-ledger'], 'utf8');
    const row = md.split(/\r?\n/).find(l => { const c = l.split('|').map(s => s.trim()); return /^\s*\|/.test(l) && c[1] === String(opt.item); });
    if (!row) { console.error('✘ 清单里找不到第 ' + opt.item + ' 条：' + opt['scope-ledger']); process.exit(2); }
    /* §2026-12-15 这段解析已抽成共用件 _ledger-scope.js（七个提速方案的方案 F）：
       同一段逻辑原来只长在这里、而且没有导出，别的检查够不着 —— 于是「用户点名允许改哪几页」
       这个信息只有本工具知道。现在改成调共用件，scope-match-gate.js 和这里用同一份解析，
       不会各改各的走偏。 */
    const m0 = require('./_ledger-scope').parseScope(row);
    if (!m0 || !m0.有范围) { console.error('✘ 第 ' + opt.item + ' 条没写「只改：…；不动：…」，先在清单里写明范围'); process.exit(2); }
    let text = m0.只改;
    console.log('  点名范围（清单第 ' + opt.item + ' 条·只改）：' + text.trim());
    /* 长名字先认、认到就从文本里抠掉，免得“订单列表”被“销售订单列表”误命中 */
    const cands = [];
    for (const p of pages) for (const nm of namesOf(p)) cands.push([nm, p.id]);
    cands.sort((a, b) => b[0].length - a[0].length);
    for (const [name, id] of cands) if (name && text.includes(name)) { inScope.add(id); text = text.split(name).join('\u0000'); }
  }
  return inScope;
}

/* ── 对比 + 出报告 ── */
function judge(before, after, reportFile, delivMtime, keepDir) {
  const ids = [...new Set([...before.pages.map(p => p.id), ...after.pages.map(p => p.id)])];
  const label = id => { const p = after.pages.find(x => x.id === id) || before.pages.find(x => x.id === id); return p && p.label ? p.label + '（' + id + '）' : id; };
  const scope = scopeSet([...after.pages, ...before.pages.filter(p => !after.pages.some(q => q.id === p.id))]);
  const changed = [];
  for (const id of ids) {
    const d = diffShot(before.shots[id], after.shots[id], !!keepDir);
    if (d.changed) changed.push(Object.assign({ id }, d));
  }
  const inS = changed.filter(c => scope.has(c.id)), outS = changed.filter(c => !scope.has(c.id));
  const lines = [];
  lines.push('共 ' + ids.length + ' 页，画面变了 ' + changed.length + ' 页（点名范围内 ' + inS.length + '，范围外 ' + outS.length + '）；点名范围：' + (scope.size ? [...scope].join('、') : '（空：一页都不许变）'));
  const desc = c => '    · ' + label(c.id) + ' —— ' + (c.why || ('变化像素 ' + c.px + '，区域 x' + c.box.x + ' y' + c.box.y + ' 宽' + c.box.w + ' 高' + c.box.h));
  if (outS.length) { lines.push('  ✘ 范围外变了（用户没点名，必须先问用户或改成只对点名位置生效）：'); outS.forEach(c => lines.push(desc(c))); }
  if (inS.length) { lines.push('  ✓ 范围内变了（预期）：'); inS.forEach(c => lines.push(desc(c))); }
  if (keepDir && changed.length) {
    fs.mkdirSync(keepDir, { recursive: true });
    const safe = s => String(s).replace(/[\\/:*?"<>|]/g, '_');
    for (const c of changed) {
      if (before.shots[c.id]) fs.writeFileSync(path.join(keepDir, safe(c.id) + '.改前.png'), before.shots[c.id]);
      if (after.shots[c.id]) fs.writeFileSync(path.join(keepDir, safe(c.id) + '.改后.png'), after.shots[c.id]);
      if (c.mark) fs.writeFileSync(path.join(keepDir, safe(c.id) + '.差异标红.png'), c.mark);
    }
    lines.push('  变了的页的 改前/改后/差异标红 图已存到：' + keepDir);
  }
  const ok = outS.length === 0;
  const head = (ok ? 'PASS ' : 'FAIL ') + now() + ' deliv_mtime=' + Math.round(delivMtime || 0) + ' ' + lines[0];
  if (reportFile) fs.writeFileSync(reportFile, head + '\n' + lines.slice(1).join('\n') + '\n', 'utf8');
  return { ok, head, lines, changed, inS, outS };
}

/* ── before 基线存放 ── */
function baseDir(deliv) {
  const root = path.join(tmpRoot(), 'shared-diff');
  try { for (const n of fs.readdirSync(root)) { const p = path.join(root, n); if (Date.now() - mtime(p) > 3 * 864e5) fs.rmSync(p, { recursive: true, force: true }); } } catch (_) {}
  return path.join(root, crypto.createHash('sha1').update(path.resolve(deliv).toLowerCase()).digest('hex').slice(0, 16));
}
function saveBase(deliv, cap) {
  const d = baseDir(deliv);
  fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true });
  const files = {};
  cap.pages.forEach((p, i) => { const f = i + '.png'; fs.writeFileSync(path.join(d, f), cap.shots[p.id]); files[p.id] = f; });
  fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ deliverable: deliv, delivMtime: mtime(deliv), at: Date.now(), width: W, height: H, pages: cap.pages, files }), 'utf8');
  return d;
}
function loadBase(deliv) {
  const d = baseDir(deliv);
  let meta; try { meta = JSON.parse(fs.readFileSync(path.join(d, 'meta.json'), 'utf8')); } catch (_) { return null; }
  const shots = {}; for (const [id, f] of Object.entries(meta.files)) shots[id] = fs.readFileSync(path.join(d, f));
  return { dir: d, meta, cap: { pages: meta.pages, shots } };
}

/* ════════ 入口 ════════ */
async function main() {
  if (opt['self-test']) return selfTest();
  const mode = pos[0];
  if (mode === 'before') {
    const deliv = resolveTarget(pos[1]);
    if (!deliv || !fs.existsSync(deliv)) { console.error('✘ 交付件不存在：' + deliv); process.exit(2); }
    const only = opt.pages ? String(opt.pages).split(',').map(s => s.trim()).filter(Boolean) : null;
    console.log('改前基线 · ' + deliv);
    const cap = await captureAll(deliv, only);
    const d = saveBase(deliv, cap);
    console.log('✓ 已存改前基线 ' + cap.pages.length + ' 页（改完重建交付件后跑 after）：' + d);
    return 0;
  }
  if (mode === 'after') {
    const deliv = resolveTarget(pos[1]);
    if (!deliv || !fs.existsSync(deliv)) { console.error('✘ 交付件不存在：' + deliv); process.exit(2); }
    const base = loadBase(deliv);
    if (!base) { console.error('✘ 没有改前基线：先跑 before（改共用件之前，或改了但交付件还没重建之前）'); process.exit(2); }
    const report = deliv + '.shared-diff.txt';
    const dm = mtime(deliv);
    const staleBy = SHARED_BUILD_INPUTS.filter(f => mtime(f) > dm + 2000).map(f => path.basename(f));
    if (staleBy.length) { fs.writeFileSync(report, 'FAIL ' + now() + ' deliv_mtime=' + Math.round(dm) + ' 交付件比 ' + staleBy.join('、') + ' 旧：改了共用件还没重建交付件，对比无意义\n', 'utf8'); console.log('✘ 交付件比 ' + staleBy.join('、') + ' 旧：先重建交付件（rebuild-deliverable.ps1）再跑 after'); return 1; }
    if (Math.abs(base.meta.delivMtime - dm) < 1) { console.log('✘ 交付件在截改前基线之后没有重建过，前后是同一份文件，对比无意义：先重建交付件再跑 after'); return 1; }
    if (base.meta.width !== W || base.meta.height !== H) console.log('  ⚠ 改前基线的窗口是 ' + base.meta.width + '×' + base.meta.height + '，改后按同样尺寸截');
    console.log('改后对比 · ' + deliv);
    const cap = await captureAll(deliv, null, base.meta.width, base.meta.height);
    const r = judge(base.cap, cap, report, dm, opt.keep);
    console.log(r.lines.join('\n'));
    console.log((r.ok ? '共用件截图对比：PASS ✓' : '共用件截图对比：FAIL ✘（范围外有页面变了）') + '　报告：' + report);
    if (r.ok) { try { fs.rmSync(base.dir, { recursive: true, force: true }); } catch (_) {} }
    else console.log('  改前基线保留在 ' + base.dir + '（修完重建交付件后直接再跑 after）');
    return r.ok ? 0 : 1;
  }
  if (mode === 'compare') {
    const a = path.resolve(pos[1] || ''), b = path.resolve(pos[2] || '');
    if (!fs.existsSync(a) || !fs.existsSync(b)) { console.error('用法：compare <改前.html> <改后.html> [--scope …]'); process.exit(2); }
    console.log('改前：' + a + '\n改后：' + b);
    const ca = await captureAll(a), cb = await captureAll(b);
    const report = b + '.shared-diff.txt';
    const r = judge(ca, cb, report, mtime(b), opt.keep);
    console.log(r.lines.join('\n'));
    console.log((r.ok ? '共用件截图对比：PASS ✓' : '共用件截图对比：FAIL ✘（范围外有页面变了）') + '　报告：' + report);
    return r.ok ? 0 : 1;
  }
  console.error('用法：\n  node shared-change-diff.js before <project-data.json|交付件.html>\n  node shared-change-diff.js after  <同上> --scope "页面id或名,…" | --scope-ledger <清单.md> --item <条目号>\n  node shared-change-diff.js compare <改前.html> <改后.html> --scope "…"\n  node shared-change-diff.js --self-test');
  return 2;
}
/* ════════ 自测（随包样例交付件，不碰任何用户原型） ════════ */
async function selfTest() {
  const { sampleDeliverable } = require('./_sample-deliverable');
  const A = sampleDeliverable();
  if (!A) { console.log('✘ 随包样例交付件装配失败，无法自测'); return 1; }
  const html = fs.readFileSync(A, 'utf8');
  const from = '"listTitle":"客户列表"';
  if (!html.includes(from)) { console.log('✘ 样例交付件里找不到要改的标题（' + from + '），自测样例过时'); return 1; }
  const B = path.join(path.dirname(A), '样例系统-改一页-offline.html');
  fs.writeFileSync(B, html.split(from).join('"listTitle":"客户列表（改动后）"'), 'utf8');
  const ca1 = await captureAll(A), ca2 = await captureAll(A), cb = await captureAll(B);
  let fail = 0;
  const check = (label, cond, extra) => { console.log((cond ? '  ✓ ' : '  ✘ ') + label + (cond ? '' : '  ← 判定不符 ' + (extra || ''))); if (!cond) fail++; };
  opt.scope = ''; delete opt['scope-ledger'];
  let r = judge(ca1, ca2, null, 0, null);
  check('绿：同一份交付件截两次，0 页变化（截图稳定，无噪声）', r.ok && r.changed.length === 0, r.lines.join(' / '));
  opt.scope = 'OMS-customer-list';
  r = judge(ca1, cb, null, 0, null);
  check('绿：只改了客户列表这一页，点名范围 = 这一页', r.ok && r.changed.length === 1 && r.inS.length === 1, r.lines.join(' / '));
  opt.scope = 'OMS-order-list';
  r = judge(ca1, cb, null, 0, null);
  check('红：变的是客户列表，点名的却是订单列表（范围外变了）', !r.ok && r.outS.length === 1 && r.outS[0].id === 'OMS-customer-list', r.lines.join(' / '));
  opt.scope = '';
  const md = path.join(path.dirname(A), '原型改动清单.md');
  fs.writeFileSync(md, '| # | 日期 | 要求 | 状态 | 证据 |\n|---|---|---|---|---|\n| 7 | 2026-12-03 | 改客户列表标题 | 本轮·待做 | 只改：客户列表 › 列表标题；不动：订单列表 |\n', 'utf8');
  opt['scope-ledger'] = md; opt.item = '7';
  r = judge(ca1, cb, null, 0, null);
  check('绿：范围从清单第 7 条的「只改」里认出客户列表（“不动”里的订单列表不算）', r.ok && r.inS.length === 1, r.lines.join(' / '));
  delete opt['scope-ledger'];
  console.log(fail ? '自测：' + fail + ' 例不符 ✘' : '自测：全部符合 ✓');
  return fail ? 1 : 0;
}

main().then(c => process.exit(c || 0)).catch(e => { console.error('✘ 出错：' + (e && e.stack || e)); process.exit(3); });
