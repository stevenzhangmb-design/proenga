#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   交付件自检闸 · deliverable-verify-gate.js · 2026-09-16
   ────────────────────────────────────────────────────────────────────────
   根治「改了源/骨架，只验 _bld.html 预览、没重建用户实际打开的离线交付件，
   就说做完了」事故。约束标准 = "打开用户实际给的那个文件，逐页看"。
   本闸：① 新旧检查——交付件比 源project-data / 骨架标准件 旧 = 红(=没重建)；
        ② 机器【逐页】打开交付件渲染——每页有 JS 报错 / 没渲染出内容 = 红。
   用法：node deliverable-verify-gate.js <交付件.html> [project-data.json] [--pages a,b,c] [--jobs N]
        传 project-data 才做新旧检查(读它的 _deliverable 校验路径一致)。
        --pages 只验这几页（迭代期提速·2026-09-16：37 页全验要 29 秒，占重建总耗时的 7 成）；
        **不传就是全量**——默认永远安全；增量跑完会明确标注"未全量"，交付前必须再全量跑一次。
        --jobs N（或环境变量 DV_TABS）并行窗口数：一个浏览器开 N 个窗口同时验（默认核数一半、2～8）；--jobs 1 串行。
        --no-mark 通过了也不记“上次验过”的基线（changed-pages.js 用它算改动页）。
   红了 exit 1 —— 禁说"做完了"。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { spawn, execFileSync } = require('child_process');
const { findChrome } = require('./_gate-env');
const CHROME = process.env.CHROME_PATH || findChrome();
const sleep = ms => new Promise(z => setTimeout(z, ms));

/* §2026-11-13 端口不再写死（根治后台自检一直假红）：
   以前每片固定 9760+分片×2（Chrome 调试口再 +1000），端口一被残留进程或另一个同时在跑的自检占住，
   listen 抛 EADDRINUSE、分片 0.6 秒就崩，整份报告 FAIL（11-12 的残留进程占住 9760～9766 后，每次都红）。
   现在：本地服务 listen(0) 由系统分配空闲端口（被占重试一次）；Chrome 用 --remote-debugging-port=0，
   从它用户目录里的 DevToolsActivePort 读实际端口（起不来重启一次）。
   verify-gate-health-gate.js 静态卡死，禁改回写死端口。 */
const MARK = '--dv-verify-gate-owned';          // 本工具起的 Chrome 都带这个标记，清残留时只认它
const STALE_MIN = Math.max(1, +process.env.DV_STALE_MIN || 20);   // 超过这么久还没结束的本工具进程 = 残留
function listenFree(server) {
  return new Promise((res, rej) => {
    const attempt = left => {
      const onErr = e => { if (e.code === 'EADDRINUSE' && left > 0) setTimeout(() => attempt(left - 1), 200); else rej(e); };
      server.once('error', onErr);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', onErr); res(server.address().port); });
    };
    attempt(1);
  });
}
async function launchChrome(ud) {
  for (let t = 0; t < 2; t++) {                 // 起不来重启一次
    const portFile = path.join(ud, 'DevToolsActivePort');
    try { fs.rmSync(portFile, { force: true }); } catch (_) {}
    const ch = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--window-size=1680,1050',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--remote-debugging-port=0', '--user-data-dir=' + ud, MARK, 'about:blank']);
    ch.on('error', () => {});
    for (let i = 0; i < 75; i++) {
      await sleep(200);
      let dport = 0;
      try { dport = parseInt(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0], 10) || 0; } catch (_) {}
      if (!dport) continue;
      try {
        const tab = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find(x => x.type === 'page');
        if (tab) return { ch, tab };
      } catch (_) {}
    }
    await new Promise(r => { const tm = setTimeout(r, 3000); ch.once('exit', () => { clearTimeout(tm); r(); }); try { ch.kill(); } catch (_) { r(); } });
  }
  throw new Error('Chrome 未就绪（已重试一次）');
}
/* 启动时只清【本工具自己】超时的残留：命令行含 deliverable-verify-gate.js 的 node、
   带 MARK 标记（或旧版 dv-xxxxxx 用户目录）的 Chrome，且已活过 STALE_MIN 分钟。别的工具的 Chrome 一个不碰。 */
function reapStale() {
  const me = new Set([process.pid, process.ppid]);
  let rows = [];
  try {
    if (process.platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process -Filter \"Name='node.exe' or Name='chrome.exe'\" | ForEach-Object { '' + $_.ProcessId + '|' + [int]((Get-Date) - $_.CreationDate).TotalSeconds + '|' + $_.CommandLine }";
      rows = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20000, windowsHide: true })
        .split(/\r?\n/).map(l => { const m = /^(\d+)\|(-?\d+)\|(.*)$/.exec(l.trim()); return m && { pid: +m[1], age: +m[2], cmd: m[3] }; }).filter(Boolean);
    } else {
      rows = execFileSync('ps', ['-eo', 'pid=,etimes=,args='], { encoding: 'utf8', timeout: 10000 })
        .split('\n').map(l => { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l); return m && { pid: +m[1], age: +m[2], cmd: m[3] }; }).filter(Boolean);
    }
  } catch (_) { return; }
  const ours = r => (/deliverable-verify-gate\.js/.test(r.cmd) && /node/i.test(r.cmd))
    || r.cmd.includes(MARK) || /[\\/]dv-[A-Za-z0-9]{6}[\\/]ud(\s|"|$)/.test(r.cmd);
  const stale = rows.filter(r => !me.has(r.pid) && r.age > STALE_MIN * 60 && ours(r));
  for (const r of stale) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(r.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else process.kill(r.pid, 'SIGKILL');
    } catch (_) {}
  }
  if (stale.length) console.log('  🧹 清掉本工具的残留进程 ' + stale.length + ' 个（超过 ' + STALE_MIN + ' 分钟没结束）：pid ' + stale.map(r => r.pid).join(', '));
}

const ARGV = process.argv.slice(2);
const pagesArgI = ARGV.findIndex(a => a === '--pages' || a.startsWith('--pages='));
let ONLY = null;
if (pagesArgI >= 0) {
  const raw = ARGV[pagesArgI].includes('=') ? ARGV[pagesArgI].split('=')[1] : ARGV[pagesArgI + 1];
  ONLY = String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
  ARGV.splice(pagesArgI, ARGV[pagesArgI].includes('=') ? 1 : 2);
}
/* §2026-12-14 并行方式改为【一个浏览器 · N 个窗口(标签页)】（根治「上千页的全量体检一跑十几分钟」）：
   原来是父进程把页按下标切成 N 片、起 N 个子进程、各起一个浏览器，按 idx%N 静态分片——
   哪一片碰上重页就拖住整体，进程间还要来回转发输出。现在：
     · 一个进程、一个浏览器，开 N 个窗口（newWindow，每个窗口都是前台可见，不是后台标签页）；
     · 页面放进一个共享队列，哪个窗口空了就领下一页（动态分配，不会一片闲一片忙）；
     · 每个窗口自己导航、自己等挂载、自己收报错，互不串；第一页真实冷加载，其余页内切换（同以前）；
     · 判定不依赖 CSS 过渡/动画：只看 #app 挂载、正文文字长度稳定、readyState、JS 报错、乱码字样。
       另外浏览器带 --disable-renderer-backgrounding 等三个参数，防止任何窗口被当成后台降速。
   参数：--jobs N 或环境变量 DV_TABS=N（默认按核数：核数一半、2～8 个），1～8；--jobs 1 = 串行。
   旧参数 --shard / --cdp-port 已废弃，传了也忽略（兼容老调用）。 */
function takeFlag(name) {
  const i = ARGV.findIndex(a => a === '--' + name || a.startsWith('--' + name + '='));
  if (i < 0) return null;
  const eq = ARGV[i].includes('=');
  const v = eq ? ARGV[i].split('=')[1] : ARGV[i + 1];
  ARGV.splice(i, eq ? 1 : 2);
  return String(v || '');
}
const JOBS_RAW = takeFlag('jobs');
takeFlag('shard'); takeFlag('cdp-port');          // 已废弃，吞掉
/* --no-mark：通过了也不记"上次验过"的基线（后台重建时装配体检没过，由调用方传，免得把没过体检的版本记成已验） */
const NO_MARK = ARGV.includes('--no-mark');
if (NO_MARK) ARGV.splice(ARGV.indexOf('--no-mark'), 1);
/* §2026-12-14 已全绿就不重跑：--force 或 GATE_FORCE=1 强制重跑（判定见下方"已全绿就不重跑"一段） */
const FORCE = ARGV.includes('--force') || process.env.GATE_FORCE === '1';
if (ARGV.includes('--force')) ARGV.splice(ARGV.indexOf('--force'), 1);
try { require('../../_shared/qa/_stop-check-time-budget.js').track('deliverable-verify-gate'); } catch (_) {}
/* --mark-file <文件>：通过了不直接记，而是把“自检开始时的快照 + 验了哪些页”写进这个文件，
   由调用方在别的检查（例如同时跑的装配体检）也通过后再用 changed-pages.js --apply-mark 记下 */
const MARK_FILE = takeFlag('mark-file');
const CPUS = os.cpus().length;
/* 全量默认窗口数按机器核数定：核数一半、2～8 个（18 核实测 4 窗口全量 7.2 分钟、8 窗口见 perf-baseline.md）；增量按页数少开 */
const autoTabs = (ONLY && ONLY.length) ? Math.min(4, Math.max(1, Math.ceil(ONLY.length / 4))) : Math.min(8, Math.max(2, Math.floor(CPUS / 2)));
const TABS = Math.max(1, Math.min(8, parseInt(JOBS_RAW || process.env.DV_TABS || '', 10) || Math.min(autoTabs, Math.max(1, CPUS - 1))));
let VERIFY_SNAP = null;
let REPORT_DSA = null;                              // 打印默认规范全页实测结果（在 ①.6 里定义）
let DSA_P = null;                                   // 默认规范全页实测（后台子进程）的结果
/* ② 逐页渲染期间先把输出攒着，等默认规范全页实测出结果、补打完 ①.6 的那一行，再按原顺序打出来 */
const REAL_LOG = console.log;
let LOG_BUF = null;
function flushLog() { if (!LOG_BUF) return; const b = LOG_BUF; LOG_BUF = null; console.log = REAL_LOG; b.forEach(l => REAL_LOG(l)); }
async function settleDsa() {
  if (!DSA_P) return;
  const r = await DSA_P; DSA_P = null;
  const b = LOG_BUF; LOG_BUF = null; console.log = REAL_LOG;
  REPORT_DSA(r);
  if (b) b.forEach(l => REAL_LOG(l));
}                             // 自检开始时源数据的快照（通过后记为"上次验过"的基线）

const DELIV = ARGV[0];
const PDATA = ARGV[1];
if (!DELIV) { console.log('用法: node deliverable-verify-gate.js <交付件.html> [project-data.json]'); process.exit(2); }
if (!fs.existsSync(DELIV)) { console.log('❌ 交付件不存在: ' + DELIV + ' —— 先跑 rebuild-deliverable.ps1 重建'); process.exit(1); }

/* §2026-12-14 已全绿就不重跑（用户明令「检查反复跑、跑太久」·程序卡死，不靠自觉）
   复用现成的两样记录，不另造标记：
     · <交付件>.gate-report.txt：rebuild-deliverable.ps1 后台 / 收工钩子 --self-check 写的报告，第一行 PASS = 上次通过；
     · <project-data>.verified-base.json：自检通过时记下的源数据快照（changed-pages.js）。
   直接放行（打印"已全绿…无需重跑"、退出码 0）须同时满足：
     ① 报告第一行 PASS，且报告不比交付件旧；
     ② 传了 project-data：它不比交付件新，且和"上次验过"的快照逐页比一页都没变（changed-pages 判 NONE、基线是 verified）；
        没传 project-data：报告必须是全量通过（不是"只验改过的页"）；
     ③ 骨架/标注层/host-shell/page-renderer、默认规范、本闸和它调用的各项检查脚本、配对 PRD，都不比报告新；
     ④ 没带 --force、没设 GATE_FORCE=1。
   任一不满足 → 照常跑，并打印为什么要跑。 */
{
  const why = (() => {
    if (FORCE) return '带了 --force 或 GATE_FORCE=1，强制重跑';
    const rp = DELIV + '.gate-report.txt';
    let line = '';
    try { line = (fs.readFileSync(rp, 'utf8').replace(/^﻿/, '').split(/\r?\n/)[0] || '').trim(); } catch (_) { return '没有逐页自检报告'; }
    if (!/^PASS\b/.test(line)) return '报告第一行不是 PASS（' + line.slice(0, 30) + '）';
    const rpAt = fs.statSync(rp).mtimeMs, dAt = fs.statSync(DELIV).mtimeMs;
    if (rpAt < dAt) return '报告比交付件旧（交付件之后又改过）';
    if (PDATA) {
      if (!fs.existsSync(PDATA)) return 'project-data 不存在';
      if (fs.statSync(PDATA).mtimeMs > dAt + 1500) return 'project-data 比交付件新（改了源没重建）';
    } else if (/只验改过的页/.test(line)) return '报告是只验改过的页，且没传 project-data 无法核对其余页';
    const C = path.join(__dirname, '..', 'components'), PRDQA = path.join(__dirname, '..', '..', 'prd', 'qa');
    const watch = ['prototype-skeleton.html', 'annotation-layer.html', 'host-shell.html', 'page-renderer.html'].map(f => path.join(C, f))
      .concat([path.join(__dirname, '..', 'system-design-spec.md'), __filename, path.join(__dirname, 'changed-pages.js'), path.join(__dirname, '_gate-env.js'),
        path.join(__dirname, 'proto-copy-writing-gate.js'), path.join(__dirname, 'form-field-spec-gate.js'), path.join(__dirname, 'list-standard-gate.js'),
        path.join(__dirname, 'default-spec-allpages-gate.js'), path.join(PRDQA, 'prd-prototype-field-gate.js'), path.join(PRDQA, '_find-paired-prd.js')]);
    try { const fp = require(path.join(PRDQA, '_find-paired-prd.js')).findPairedPrd({ proto: DELIV, projectData: PDATA }); if (fp && fp.file) watch.push(fp.file); } catch (_) {}
    const newer = watch.filter(f => { try { return fs.statSync(f).mtimeMs > rpAt; } catch (_) { return false; } });
    if (newer.length) return '报告之后改过 ' + newer.map(f => path.basename(f)).join('、');
    if (PDATA) {
      let r; try { r = require('./changed-pages').changedPages(PDATA); } catch (e) { return '算改动页出错（' + e.message + '）'; }
      if (r.mode !== 'NONE' || r.base !== 'verified') return '和上次验过的源数据比有改动或没有已验基线（' + String(r.why || r.mode).slice(0, 60) + '）';
    }
    return '';
  })();
  if (!why) {
    const rpAt = fs.statSync(DELIV + '.gate-report.txt').mtimeMs;
    const p = n => String(n).padStart(2, '0'), d = new Date(rpAt);
    console.log('✅ 交付件自检：已全绿，之后没有改动，无需重跑（上次全绿时间 ' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '）');
    console.log('   交付件: ' + DELIV + '\n   要强制重跑：加 --force，或设环境变量 GATE_FORCE=1');
    process.exit(0);
  }
  if (process.env.GATE_SKIP_PROBE === '1') { console.log('PROBE RUN ' + why); process.exit(10); }   // 只判要不要跑（green-skip-gate.js 自测用）
  console.log('  ▶ 交付件自检需要跑：' + why);
}

{
  reapStale();
  console.log('\n════════ 交付件自检闸 deliverable-verify-gate ════════');
  console.log('  标准 = 打开用户实际给的那个文件·逐页看');
  console.log('  交付件: ' + DELIV);
}

let red = 0;
const delivMtime = fs.statSync(DELIV).mtimeMs;

/* ── ① 新旧检查：交付件必须比 源 + 标准件 都新（否则=没重建）── */
{
const comp = [];
const skelDir = path.join(__dirname, '..', 'components');
for (const f of ['prototype-skeleton.html', 'annotation-layer.html', 'host-shell.html', 'page-renderer.html']) {
  const p = path.join(skelDir, f); if (fs.existsSync(p)) comp.push(p);
}
if (PDATA && fs.existsSync(PDATA)) {
  comp.push(PDATA);
  try {
    const pd = JSON.parse(fs.readFileSync(PDATA, 'utf8').replace(/^\uFEFF/, ''));
    /* §2026-12-14 顺手拍下自检开始时的源数据快照（顶层配置 + 每页哈希），通过后记为“上次验过”的基线 */
    try { VERIFY_SNAP = require('./changed-pages').snapshotOf(pd); } catch (_) { VERIFY_SNAP = null; }
    if (pd._deliverable && path.resolve(pd._deliverable) !== path.resolve(DELIV)) {
      console.log('  ⚠ project-data 的 _deliverable 与传入交付件路径不一致：\n      _deliverable=' + pd._deliverable + '\n      传入=' + DELIV);
    }
    if (!pd._deliverable) { console.log('  ⚠ project-data 未声明 _deliverable（建议加，供 rebuild-deliverable.ps1 用）'); }
  } catch (_) {}
}
console.log('\n── ① 新旧检查（交付件是否比源/骨架新）──');
let stale = 0;
for (const f of comp) {
  const m = fs.statSync(f).mtimeMs;
  if (m > delivMtime + 1500) { stale++; console.log('    ✗ 交付件比【' + path.basename(f) + '】旧 —— 改过却没重建交付件'); }
}
if (stale) { red++; console.log('    ❌ 交付件过期：改了源/骨架但没重建 —— 跑 rebuild-deliverable.ps1'); }
else console.log('    ✓ 交付件比所有源/标准件都新（已重建）');

/* ── ①.6 §2026-11-20 内容规范检查：
   【注释更正·2026-12-15】这里原来写「静态·不开浏览器·约 1 秒」，是错的，照着它判断会误以为这一节很轻。
   实际上本节四件里前三件（文案占位、表单字段、快捷筛选）确实是静态解析不开浏览器；
   第四件 default-spec-allpages-gate.js 要开浏览器逐页实测，上千页时它才是整轮体检的大头。
   12-14 已把它改成后台启动、和下面 ② 的逐页渲染同时跑，两次浏览器冷启动重叠，所以报告里看起来才像不花时间。
   【铁律】原型按默认规范、原型遵守 PRD 字段规范和用例规则模版。交付件自检（快速模式的后台报告、全量重建）都会跑这两项，红了交付件自检就红：
     a) 文案书面用语 + 占位不许光秃秃写“请输入/请选择”（proto-copy-writing-gate.js）；
     b) 原型和配对 PRD 的字段一致：字段名、必填星号、占位、没填提示（prd/qa/prd-prototype-field-gate.js）。
        配对 PRD = 交付件或 project-data 同目录的 prd-data.json，且 system_name 和原型一致；找不到就跳过并写明。 */
console.log('\n── ①.6 内容规范（文案、占位、PRD 字段一致）──');
const runGate = (file, args) => {
  try { return { c: 0, out: execFileSync(process.execPath, [file, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { c: e.status == null ? 2 : e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
};
const showRed = out => out.split(/\r?\n/).filter(l => /❌|⚠|FAIL|- /.test(l)).slice(0, 12).forEach(l => console.log('      ' + l.trim()));
{
  const r = runGate(path.join(__dirname, 'proto-copy-writing-gate.js'), [DELIV]);
  if (r.c === 0) console.log('    ✓ 文案书面用语、占位文字合规');
  else { red++; console.log('    ✗ 文案或占位不合规（proto-copy-writing-gate.js）：'); showRed(r.out); }
}
{
  /* §2026-11-22 表单字段规范（form-field-spec-gate.js）：表单下拉没默认值却被自动选第一项、表单下拉里有“全部”选项、编辑弹窗不回显原值。
     现阶段只提示不拦（--warn）：存量原型修干净后再改成硬拦，改之前要先通知还在维护存量原型的人。 */
  const r = runGate(path.join(__dirname, 'form-field-spec-gate.js'), [DELIV, '--warn']);
  if (!/⚠/.test(r.out)) console.log('    ✓ 表单下拉默认值、选项、编辑回显合规');
  else { console.log('    ⚠ 表单字段规范有待改项（现阶段只提示，不算红；form-field-spec-gate.js）：'); showRed(r.out); }
}
{
  /* §2026-12-02 默认 UI 不用快捷筛选（规范 system-design-spec.md §⑤a）：选了默认 UI 的原型，project-data 任何页面
     （含 byStatus / statusTabs / subTabs 覆盖项）出现非空 quickFilters 判红；复刻模式、自定义 UI 不查。
     只查这一件（--only-quickfilters），列表标配的其它四件仍由交付总闸 ㊿ 管。 */
  if (!PDATA || !fs.existsSync(PDATA)) console.log('    ⚠ 快捷筛选检查未跑（不算通过）：没传 project-data。');
  else {
    const r = runGate(path.join(__dirname, 'list-standard-gate.js'), [PDATA, '--only-quickfilters']);
    if (r.c === 0) console.log('    ✓ 没有用快捷筛选（默认 UI 按状态细分用二级页签；非默认 UI 不查）');
    else { red++; console.log('    ✗ 默认 UI 规范不用快捷筛选，列表按状态细分请用二级页签（subTabs）（list-standard-gate.js）：'); r.out.split(/\r?\n/).filter(l => /🔴/.test(l)).slice(0, 12).forEach(l => console.log('      ' + l.trim())); }
  }
}
{
  /* §2026-12-15 改动范围核对（七个提速方案的方案 F）：
     把【实际改了哪几页】（changed-pages.js）和【清单里点名允许改哪几页】（「只改：…」）一比，
     改到点名范围外 = 红。这是「改共用件只动点名位置」铁律（用户 2026-12-02 定）的机器版。
     清单没写「只改」、没有已验基线、本轮按全量算 —— 这几种一律跳过不拦，不误伤。 */
  if (!PDATA || !fs.existsSync(PDATA)) console.log('    ⚠ 改动范围核对未跑（不算通过）：没传 project-data');
  else {
    const r = runGate(path.join(__dirname, 'scope-match-gate.js'), [PDATA]);
    const 正文 = r.out.split(/\r?\n/).filter(l => l.trim() && !/^──/.test(l.trim()));
    正文.slice(0, 8).forEach(l => console.log(l));
    if (r.c !== 0) red++;
  }
}

{
  /* §2026-12-06 选了默认 UI 规范就只能是默认规范（SKILL.md 同名铁律）：交付件【全部页面 + 每页配置的弹窗】逐个实测，
     对照 system-design-spec.md 判红（筛选按钮末行右对齐、日期“至”和宽、表头、分页、行操作图标、状态药丸、空值“--”、
     弹窗宽/圆角/控件高、整页表单 label 在上和列宽）。复刻模式、自定义 UI 自动跳过。--pages 时只验这几页。 */
  /* §2026-12-14 这一道自己也改成了一个浏览器多窗口并行（--jobs 跟 ② 用同一个窗口数），上千页时它才是整轮体检的大头。 */
  /* §2026-12-07 试过把这道挪去和下面 ② 的逐页渲染并行跑（想让两次浏览器冷启动重叠），实测反而慢得多：
     示例数据 4 页，全量从 14.9 秒变成 38.9 秒、再跑一次 105.7 秒。
     原因是 ② 本来就开 4 个浏览器分片，再并一个进来就是 5 个同时跑，本机扛不住、互相拖慢，
     而且残留进程会越积越多（所以第二次更慢）。并行不等于快，这里瓶颈是机器而不是等待。
     已回退成串行。真要省这 2.9 秒冷启动，得把它并进 ② 的分片进程里复用同一个浏览器，那是另一件事。 */
  /* §2026-12-14 改为【后台启动、和下面 ② 逐页渲染同时跑】，结果在 ② 打印之前补打在本节末尾（报告里的位置和内容不变）。
     和 12-07 那次不同：现在两边都是"一个浏览器多窗口"，同时跑只多一个浏览器进程；
     只验改过的几页时，两次冷加载交付件（各十几秒）完全重叠，实测见 perf-baseline.md。 */
  DSA_P = new Promise(res => {
    const p = spawn(process.execPath, [path.join(__dirname, 'default-spec-allpages-gate.js'), DELIV, ...(PDATA ? [PDATA] : []), ...(ONLY && ONLY.length ? ['--pages', ONLY.join(',')] : []), '--jobs', String(TABS)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('error', e => res({ c: 2, out: out + String(e.message) }));
    p.on('close', c => res({ c: c == null ? 2 : c, out }));
  });
}
REPORT_DSA = function (r) {
  /* §2026-12-06 判红按设计选择：choice.ui 是默认 UI 规范才红；参考/复刻/没记录只提示（闸自己判，退出码 0） */
  if (r.c === 0 && /未选默认 UI 规范，仅提示（共/.test(r.out)) console.log('    ⓘ 默认 UI 规范全页实测：' + ((r.out.split(/\r?\n/).find(l => /未选默认 UI 规范，仅提示（共/.test(l)) || '').trim().replace(/^ⓘ\s*/, '')) + '（完整清单：node skills/pm-design/qa/default-spec-allpages-gate.js "' + DELIV + '"）');
  else if (r.c === 0) console.log('    ✓ 默认 UI 规范全页实测通过' + (/⊘/.test(r.out) ? '（' + (r.out.split(/\r?\n/).find(l => /⊘/.test(l)) || '').trim().replace(/^⊘\s*/, '') + '）' : ''));
  else {
    red++;
    console.log('    ✗ 选了默认 UI 规范，有页面或弹窗偏离 system-design-spec.md（default-spec-allpages-gate.js）：');
    const ls = r.out.split(/\r?\n/);
    ls.filter(l => /验了|按规则汇总|异常/.test(l)).forEach(l => console.log('      ' + l.trim()));
    ls.filter(l => /^\s*✗ /.test(l)).slice(0, 15).forEach(l => console.log('      ' + l.trim()));
    console.log('      完整清单：node skills/pm-design/qa/default-spec-allpages-gate.js "' + DELIV + '"');
  }
};
{
  // 配对 PRD：project-data 的 _prd → 同目录 → 按项目名在上级目录模糊匹配（skills/prd/qa/_find-paired-prd.js）
  const fp = require(path.join(__dirname, '..', '..', 'prd', 'qa', '_find-paired-prd.js')).findPairedPrd({ proto: DELIV, projectData: PDATA });
  const prdFile = fp && fp.file;
  if (fp && fp.error) { red++; console.log('    ✗ ' + fp.error); }
  else if (!prdFile) console.log('    ⚠ PRD 字段一致性未检查（不算通过）：没找到配对的 PRD。可以在 project-data 顶层写 _prd（PRD 的 .md 路径，相对 project-data 所在目录或绝对路径）；或把 PRD 放在原型同目录、上级目录的 PRD 文件夹里，文件名带项目名。还没写 PRD 可以先交付原型，写好后重跑自检。');
  else {
    const r = runGate(path.join(__dirname, '..', '..', 'prd', 'qa', 'prd-prototype-field-gate.js'), [DELIV, prdFile]);
    if (r.c === 0) console.log('    ✓ 原型字段和 PRD 字段规范、用例规则一致（' + path.basename(prdFile) + '·' + fp.how + '）');
    else { red++; console.log('    ✗ 原型和 PRD 字段规范、用例规则不一致（prd-prototype-field-gate.js）：'); showRed(r.out); }
  }
}
}

/* ── ② 逐页渲染检查：一个浏览器 · TABS 个窗口 · 共享队列 ── */
(async () => {
  const t0 = Date.now();
  if (DSA_P) { LOG_BUF = []; console.log = (...a) => { LOG_BUF.push(a.map(String).join(' ')); }; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-'));
  const local = path.join(dir, 'deliv.html');
  fs.copyFileSync(DELIV, local);
  const server = http.createServer((rq, rs) => {
    const f = path.join(dir, decodeURIComponent(rq.url.split('?')[0]));
    fs.readFile(f, (e, d) => { if (e) { rs.writeHead(404); rs.end(); return; } rs.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }); rs.end(d); });
  });
  const ud = path.join(dir, 'ud');
  let ch = null, dport = 0, gen = 0, relaunches = 0, relaunching = null;
  const tabs = [];
  /* 自身看门狗：最多跑 STALE_MIN 分钟，超时关浏览器自行退出，不再留下卡死进程占端口/占资源 */
  const wd = setTimeout(() => { flushLog(); console.log('    ✗ 自检超时（' + STALE_MIN + ' 分钟）自行退出'); try { ch && ch.kill(); } catch (_) {} process.exit(2); }, STALE_MIN * 60000);
  wd.unref();
  try {
    const port = await listenFree(server);          // 系统分配空闲端口，不写死
    const startBrowser = async () => {
      if (ch) { const old = ch; ch = null; await new Promise(r => { const tm = setTimeout(r, 3000); old.once('exit', () => { clearTimeout(tm); r(); }); try { old.kill(); } catch (_) { r(); } }); }
      const L = await launchChrome(ud); ch = L.ch;
      dport = parseInt(fs.readFileSync(path.join(ud, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0], 10) || 0;
      gen++;
      return L.tab;
    };
    /* 浏览器中途被杀（例如别的工具清僵尸 Chrome）时：所有窗口的调用立刻失败；
       第一个发现的窗口负责重开浏览器（全程最多 2 次），其余窗口等它重开完，各自重开窗口、重验当前页。 */
    const relaunch = async seenGen => {
      if (relaunching) return relaunching;
      if (gen !== seenGen) return;                  // 别的窗口已经重开过了
      if (relaunches >= 2) throw new Error('浏览器已重开 2 次仍断开，放弃');
      relaunches++;
      relaunching = startBrowser().finally(() => { relaunching = null; });
      return relaunching;
    };
    /* 开一个窗口：newWindow = 独立前台窗口（后台标签页 CSS 过渡/定时器会被降速，判定虽不依赖它们，也不冒这个险） */
    const newWindowWs = async () => {
      const ver = await (await fetch(`http://127.0.0.1:${dport}/json/version`)).json();
      const bws = new WebSocket(ver.webSocketDebuggerUrl);
      await new Promise((r, j) => { bws.onopen = r; bws.onerror = () => j(new Error('浏览器连接已断开，开不了新窗口')); });
      const tid = await new Promise((r, j) => {
        const tm = setTimeout(() => j(new Error('浏览器 30 秒没响应：Target.createTarget')), 30000);
        bws.onmessage = m => { const d = JSON.parse(m.data); if (d.id === 1) { clearTimeout(tm); d.error ? j(new Error('开窗口失败：' + d.error.message)) : r(d.result.targetId); } };
        bws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank', newWindow: true } }));
      });
      try { bws.close(); } catch (_) {}
      return `ws://127.0.0.1:${dport}/devtools/page/${tid}`;
    };
    /* 一个窗口 = 一条独立调试连接 + 自己的报错收集，互不串 */
    const openTab = async wsUrl => {
      const t = { ws: null, id: 0, pend: {}, errors: [], closed: true, gen, navigatedOnce: false };
      const sock = new WebSocket(wsUrl);
      await new Promise((r, j) => { sock.onopen = r; sock.onerror = () => j(new Error('浏览器连接已断开，连不上窗口')); });
      t.ws = sock; t.closed = false;
      const failAll = why => { for (const k of Object.keys(t.pend)) { const f = t.pend[k]; delete t.pend[k]; f({ __err: why }); } };
      t.send = (m, p = {}) => new Promise((r, j) => {
        if (t.closed) return j(new Error('浏览器连接已断开，无法继续验'));
        const i = ++t.id;
        const tm = setTimeout(() => { if (t.pend[i]) { delete t.pend[i]; j(new Error('浏览器 30 秒没响应：' + m)); } }, 30000);
        t.pend[i] = d => { clearTimeout(tm); if (d && d.__err) j(new Error(d.__err)); else r(d); };
        sock.send(JSON.stringify({ id: i, method: m, params: p }));
      });
      t.evalv = async e => (await t.send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value;
      sock.onmessage = m => {
        const d = JSON.parse(m.data);
        if (d.id && t.pend[d.id]) { t.pend[d.id](d); delete t.pend[d.id]; }
        if (d.method === 'Runtime.exceptionThrown') { t.errors.push('EXC: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text || '').split('\n')[0]); }
        if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') { t.errors.push('ERR: ' + (d.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 120)); }
      };
      sock.onclose = () => { if (t.ws !== sock) return; t.closed = true; failAll('浏览器连接断开（Chrome 被关掉或被别的工具清理时误杀）'); };
      await t.send('Page.enable'); await require('./_anno-isolate').isolateAnnoServer(t.send); /* 隔离真 anno-server(3799)：防标注层 /anno-persist 改写用户真实原型 */ await t.send('Runtime.enable');
      await t.send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 1050, deviceScaleFactor: 1, mobile: false });
      await t.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      return t;
    };
    const closeTab = t => { try { const s = t.ws; t.ws = null; t.closed = true; s && s.close(); } catch (_) {} };
    const LOST = /浏览器连接|没响应|开不了新窗口|连不上窗口/;
    /* 在窗口 slot 上跑 fn；浏览器断了就重开浏览器 + 重开这个窗口 + 重跑（最多重开 2 次） */
    const withRelaunch = async (slot, fn) => {
      for (;;) {
        try { return await fn(tabs[slot]); } catch (e) {
          if (!LOST.test(e.message)) throw e;
          console.log('    ⚠ 浏览器中途断开（' + e.message + '），重开浏览器重验这一页');
          await relaunch(tabs[slot].gen);
          closeTab(tabs[slot]);
          tabs[slot] = await openTab(await newWindowWs());
        }
      }
    };

    const firstTab = await startBrowser();
    tabs[0] = await openTab(firstTab.webSocketDebuggerUrl);

    // 先加载一次拿页面清单
    /* §2026-11-13 盲区根治：机器忙时 37MB 交付件 18 秒内没加载完，拿到空清单，一页没验却照样算通过。
       现在最多等 45 秒、没拿到再重载一次，仍为空 = 红。 */
    let allPages = [];
    for (let t = 0; t < 2 && !allPages.length; t++) {
      allPages = await withRelaunch(0, async T => {
        await T.send('Page.navigate', { url: `http://127.0.0.1:${port}/deliv.html` });
        for (let i = 0; i < 300; i++) { await sleep(150); if (await T.evalv(`!!(window.PAGECFG&&Object.keys(window.PAGECFG).length)`) === true) break; }
        await sleep(600);
        T.navigatedOnce = true;
        return await T.evalv(`Object.keys(window.PAGECFG||{})`) || [];
      });
    }
    if (!allPages.length) { red++; console.log('    ✗ 没取到页面清单（PAGECFG 为空，重载一次仍为空），等于一页没验 —— 判红'); }
    let pages = allPages;
    if (ONLY && ONLY.length) {
      /* 支持「页id」和「页id@面板」两种写法；对不上的页名要报出来，免得静默少验 */
      const want = ONLY.map(s => String(s).split('@')[0]);
      pages = allPages.filter(p => want.includes(p));
      const missing = want.filter(w => !allPages.includes(w));
      if (missing.length) { console.log('\n  ★ --pages 指定了不存在的页：' + missing.join(', ')); red++; }
    }
    const nTabs = Math.max(1, Math.min(TABS, pages.length || 1));
    console.log('\n── ② 逐页渲染（' + (ONLY ? '增量 ' + pages.length + ' / 共 ' + allPages.length : '全量 ' + pages.length) + ' 页·'
      + (nTabs > 1 ? '一个浏览器 ' + nTabs + ' 个窗口并行' : '串行') + '）──');
    for (let s = 1; s < nTabs; s++) tabs[s] = await openTab(await newWindowWs());

    /* 单页检查：照旧——已加载过就页内切换，切不过去退回真实加载；等正文稳定；量挂载/正文/报错/乱码 */
    const checkPage = async (T, pg) => {
      T.errors = [];
      /* §2026-12-07：每个窗口的第一页真实冷加载（保住"整份文件能从零打开"这个判据），其余页页内切换
         （交付件是单页应用，用户也是页内切换）；切不过去退回重新加载，绝不静默少验。
         取 Vue 根 setupState 的写法照抄 _shared/qa/cdp-run.js 的 ROOT_S。 */
      let switched = false;
      if (T.navigatedOnce) {
        try {
          switched = await T.evalv(`(()=>{try{
            const A=document.getElementById('app')||document.querySelector('[data-v-app]');
            if(!A) return false;
            const S=(A._vnode&&A._vnode.component&&A._vnode.component.setupState)
                  ||(A.__vue_app__&&A.__vue_app__._instance&&A.__vue_app__._instance.setupState)||null;
            if(!S) return false;
            if(typeof S.go==='function'){ S.go(${JSON.stringify(pg)}); return true; }
            if('currentPage' in S){ S.currentPage=${JSON.stringify(pg)}; return true; }
            return false;
          }catch(e){return false}})()`) === true;
        } catch (e) { if (LOST.test(e.message)) throw e; switched = false; }
      }
      if (!switched) { await T.send('Page.navigate', { url: `http://127.0.0.1:${port}/deliv.html?page=${encodeURIComponent(pg)}` }); T.navigatedOnce = true; }
      /* §2026-12-04 判据：#app 已挂 + 页面加载完 + 文字长度连续三次采样不再变化（约 360ms 不动）。
         不依赖 CSS 过渡/动画（并行窗口里也一样可靠）。 */
      let lastLen = -1, stable = 0;
      for (let i = 0; i < 100; i++) {
        await sleep(120);
        const st = await T.evalv(`(()=>{const a=document.querySelector('#app');
          return {n:a?a.childElementCount:0,len:(document.body.innerText||'').replace(/\\s/g,'').length,
                  ready:document.readyState==='complete'};})()`) || {};
        if (!st.n) { lastLen = -1; stable = 0; continue; }
        if (st.len === lastLen) { stable++; if (stable >= 3 && st.ready) break; }
        else { lastLen = st.len; stable = 0; }
      }
      /* §2026-09-24：页面上渲染出 [object Object] / undefined / NaN = 红 */
      const info = await T.evalv(`(()=>{const app=document.querySelector('#app');const pc=document.querySelector('.panel-content,main,.page-form,.list-wrap,.el-table,.page-body');
        const tx=(document.body.innerText||'');
        const junk=[]; if(/\\[object Object\\]/.test(tx)) junk.push('[object Object]');
        if(/\\bundefined\\b/.test(tx)) junk.push('undefined'); if(/\\bNaN\\b/.test(tx)) junk.push('NaN');
        return{mounted:!!(app&&app.childElementCount>0),content:!!(pc&&pc.textContent&&pc.textContent.replace(/\\s/g,'').length>10),len:tx.replace(/\\s/g,'').length,junk:junk};})()`) || {};
      return { info, errs: [...new Set(T.errors)].slice(0, 3) };
    };

    /* 共享队列：哪个窗口空了就领下一页；结果按页面原顺序打印（和串行时一模一样） */
    const results = new Array(pages.length);
    let next = 0;
    await Promise.all(Array.from({ length: nTabs }, (_, s) => (async () => {
      for (;;) {
        const k = next++;
        if (k >= pages.length) return;
        results[k] = await withRelaunch(s, T => checkPage(T, pages[k]));
      }
    })()));
    pages.forEach((pg, k) => {
      const { info, errs } = results[k];
      const junk = info.junk || [];
      const bad = !info.mounted || !info.content || errs.length || junk.length;
      if (bad) { red++; console.log('    ✗ ' + pg + (info.mounted ? '' : ' [未挂载]') + (info.content ? '' : ' [无内容]') + (junk.length ? ' [页面上印出了:' + junk.join(' / ') + ']' : '') + (errs.length ? ' [报错:' + errs.join(' | ') + ']' : '')); }
      else console.log('    ✓ ' + pg + ' （渲染 ok·有内容·无报错·文字' + info.len + '字）');
    });
    if (results.filter(Boolean).length !== pages.length) { red++; console.log('    ✗ 有页没拿到结果（' + results.filter(Boolean).length + ' / ' + pages.length + '），等于没验 —— 判红'); }
    tabs.forEach(closeTab);
  } finally { try { server.close(); } catch (_) {}
    /* 2026-10-27 修：先等 Chrome 真退出再删用户目录，删不掉重试（否则每跑一次在 Temp 留 ~390MB） */
    await new Promise(r => { let done = false; const fin = () => { if (!done) { done = true; r(); } }; if (!ch) return fin(); try { ch.once('exit', fin); ch.kill(); } catch (_) { fin(); } setTimeout(fin, 5000); });
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); } catch (e) { console.log('  ⚠ 临时目录没删掉：' + dir + '（' + e.message + '）'); } }

  /* 逐页渲染已结束，看门狗只管它；默认规范全页实测是另一个进程，等它不受这 20 分钟限制（串行跑上千页会超过） */
  clearTimeout(wd);
  await settleDsa();
  console.log('──────────────────────────────────');
  console.log('  （' + (TABS > 1 ? '并行 ' + TABS + ' 个窗口' : '串行') + '·耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's）');
  if (red) { console.log('  ❌ 交付件自检未过（' + red + ' 项）—— 禁说"做完了"，先重建/修到全绿再在【交付件本身】复验'); process.exit(1); }
  /* §2026-12-14 通过 → 记"上次验过"的基线（changed-pages.js 优先拿它比，下次只验真改过的页）。
     记的是自检【开始时】拍的快照；--no-mark 时不记（例如后台装配体检没过）。 */
  if (PDATA && VERIFY_SNAP && !NO_MARK && MARK_FILE) {
    try { fs.writeFileSync(MARK_FILE, JSON.stringify({ snap: VERIFY_SNAP, pages: ONLY && ONLY.length ? ONLY : null }), 'utf8'); console.log('  📌 自检通过，待其它检查也通过后记为已验'); }
    catch (e) { console.log('  ⚠ 没写下待记的已验快照（' + e.message + '），下次照常比，不影响本次结论'); }
  } else if (PDATA && VERIFY_SNAP && !NO_MARK) {
    try {
      const m = require('./changed-pages').markVerified(PDATA, VERIFY_SNAP, { pages: ONLY && ONLY.length ? ONLY : null });
      console.log('  ' + (m.written ? '📌 ' : 'ⓘ ') + m.how);
    } catch (e) { console.log('  ⚠ 没记下"上次验过"的基线（' + e.message + '），下次照常比，不影响本次结论'); }
  }
  if (ONLY) {
    console.log('  ⚠️ 增量自检通过（只验了 ' + ONLY.join(', ') + '）—— **这不等于"做完了"**：');
    console.log('     交付给用户前必须不带 --pages 再跑一次全量，确认没改坏别的页。');
    process.exit(0);
  }
  console.log('  ✅ 交付件自检 PASS（已重建·逐页渲染有内容·无报错）—— 这才叫"做完了"');
  process.exit(0);
})().catch(async e => { try { await settleDsa(); } catch (_) {} flushLog(); console.error('闸异常:', e.message); process.exit(2); });
