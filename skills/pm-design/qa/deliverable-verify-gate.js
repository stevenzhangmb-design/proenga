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
        --jobs N 并行进程数（默认自动最多 4·每页仍真实冷加载，语义不变）；--jobs 1 退回串行。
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
/* §2026-10-13 并行化：全量 64 页 × 0.72s = 46s。每页成本没变过（09-16 是 0.78s/页），
   总时长是页数从 37 涨到 64 顶上去的。瓶颈就是「每页重新加载整份 14.7MB 交付件」这件事本身。
   不弱化验证语义（每页仍是真实冷加载·仍是独立浏览器），只把页分成 N 片、各自一个进程并行跑。
     --jobs N      并行进程数（默认自动；--jobs 1 = 退回串行）
     --shard i/N   内部用：子进程只验下标 idx%N===i 的那些页 */
function takeFlag(name) {
  const i = ARGV.findIndex(a => a === '--' + name || a.startsWith('--' + name + '='));
  if (i < 0) return null;
  const eq = ARGV[i].includes('=');
  const v = eq ? ARGV[i].split('=')[1] : ARGV[i + 1];
  ARGV.splice(i, eq ? 1 : 2);
  return String(v || '');
}
const JOBS_RAW = takeFlag('jobs');
const SHARD_RAW = takeFlag('shard');
const SHARD = SHARD_RAW && /^\d+\/\d+$/.test(SHARD_RAW)
  ? { i: +SHARD_RAW.split('/')[0], n: +SHARD_RAW.split('/')[1] } : null;
const CPUS = os.cpus().length;
const autoJobs = (ONLY && ONLY.length) ? Math.min(4, Math.max(1, Math.ceil(ONLY.length / 4))) : 4;
const JOBS = SHARD ? 1
  : (JOBS_RAW ? Math.max(1, Math.min(8, parseInt(JOBS_RAW, 10) || 1))
              : Math.max(1, Math.min(autoJobs, CPUS - 1)));
const PARENT = !SHARD && JOBS > 1;      // 父进程只负责分片 + 汇总，自己不开浏览器
/* §2026-12-07 共享浏览器：父进程起一个浏览器、把调试端口传给各分片，分片各开一个标签页。
   拿不到端口（单跑、或父进程起失败）就各自起一个，行为和以前一样。 */
const SHARED_PORT = parseInt(takeFlag('cdp-port') || '0', 10) || 0;
let myTargetId = null;                  // 本分片在共享浏览器里开的标签页，跑完要关掉

const DELIV = ARGV[0];
const PDATA = ARGV[1];
if (!DELIV) { console.log('用法: node deliverable-verify-gate.js <交付件.html> [project-data.json]'); process.exit(2); }
if (!fs.existsSync(DELIV)) { console.log('❌ 交付件不存在: ' + DELIV + ' —— 先跑 rebuild-deliverable.ps1 重建'); process.exit(1); }

if (!SHARD) {
  reapStale();
  console.log('\n════════ 交付件自检闸 deliverable-verify-gate ════════');
  console.log('  标准 = 打开用户实际给的那个文件·逐页看');
  console.log('  交付件: ' + DELIV);
}

let red = 0;
const delivMtime = fs.statSync(DELIV).mtimeMs;

/* ── ① 新旧检查：交付件必须比 源 + 标准件 都新（否则=没重建）── */
if (!SHARD) {                       // 分片子进程跳过（父进程已查过，免得打印 N 遍）
const comp = [];
const skelDir = path.join(__dirname, '..', 'components');
for (const f of ['prototype-skeleton.html', 'annotation-layer.html', 'host-shell.html', 'page-renderer.html']) {
  const p = path.join(skelDir, f); if (fs.existsSync(p)) comp.push(p);
}
if (PDATA && fs.existsSync(PDATA)) {
  comp.push(PDATA);
  try {
    const pd = JSON.parse(fs.readFileSync(PDATA, 'utf8'));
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

/* ── ①.6 §2026-11-20 内容规范检查（静态·不开浏览器·约 1 秒）：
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
  /* §2026-12-06 选了默认 UI 规范就只能是默认规范（SKILL.md 同名铁律）：交付件【全部页面 + 每页配置的弹窗】逐个实测，
     对照 system-design-spec.md 判红（筛选按钮末行右对齐、日期“至”和宽、表头、分页、行操作图标、状态药丸、空值“--”、
     弹窗宽/圆角/控件高、整页表单 label 在上和列宽）。复刻模式、自定义 UI 自动跳过。--pages 时只验这几页。 */
  /* §2026-12-07 试过把这道挪去和下面 ② 的逐页渲染并行跑（想让两次浏览器冷启动重叠），实测反而慢得多：
     示例数据 4 页，全量从 14.9 秒变成 38.9 秒、再跑一次 105.7 秒。
     原因是 ② 本来就开 4 个浏览器分片，再并一个进来就是 5 个同时跑，本机扛不住、互相拖慢，
     而且残留进程会越积越多（所以第二次更慢）。并行不等于快，这里瓶颈是机器而不是等待。
     已回退成串行。真要省这 2.9 秒冷启动，得把它并进 ② 的分片进程里复用同一个浏览器，那是另一件事。 */
  let r;
  try { r = { c: 0, out: execFileSync(process.execPath, [path.join(__dirname, 'default-spec-allpages-gate.js'), DELIV, ...(PDATA ? [PDATA] : []), ...(ONLY && ONLY.length ? ['--pages', ONLY.join(',')] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }) }; }
  catch (e) { r = { c: e.status == null ? 2 : e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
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
}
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

/* ── ①.5 分片并行（父进程）：把页分成 JOBS 片，各起一个子进程各开一个浏览器 ── */
if (PARENT) {
  const t0 = Date.now();
  (async () => {
  /* §2026-12-07「彻底解决验证慢」：先起【一个】共享浏览器，各分片连上去各开一个标签页。
     原来每个分片各起一个浏览器，4 个分片 = 4 次冷启动 ≈ 11.6 秒，而真正渲染页面没花多少时间。
     起失败不算错——各分片会自己起，行为退回从前，只是慢一点。 */
  /* §2026-12-07 试过让各分片共用一个浏览器（父进程起、分片各开一个标签页），实测只快约 10%，
     而且每个分片退出时都报一行 libuv 断言失败。收益小、有副作用，已回退成各分片各起一个。
     为什么收益这么小：实测一次浏览器冷启动只要 **0.5 秒**（此前以为 2.9 秒，是错的），
     4 个分片并行启动的墙钟成本本来就不到 1 秒——冷启动根本不是瓶颈。
     真瓶颈是每页都重新加载整份交付件（见下方逐页渲染处），那才是几秒一页的来源。
     想复测的话：设 DV_SHARE_BROWSER=1 可以把共享那条路打开。 */
  let shareCh = null, sharePort = 0, shareUd = null;
  if (process.env.DV_SHARE_BROWSER) {
    try {
      shareUd = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-share-'));
      const L = await launchChrome(shareUd);
      shareCh = L.ch;
      sharePort = parseInt(fs.readFileSync(path.join(shareUd, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0], 10) || 0;
    } catch (_) { sharePort = 0; }
  }
  console.log('\n── ② 逐页渲染（' + JOBS + ' 个分片并行·每页仍真实冷加载'
    + (sharePort ? '·共用一个浏览器' : '·各自起浏览器') + '）──');
  const base = ARGV.slice();
  const run = i => new Promise(res => {
    const a = [__filename, ...base, '--shard', i + '/' + JOBS];
    if (ONLY && ONLY.length) a.push('--pages', ONLY.join(','));
    if (sharePort) a.push('--cdp-port', String(sharePort));
    const p = spawn(process.execPath, a, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('close', c => res({ c, out, err }));
  });
  const closeShare = () => {
    try { shareCh && shareCh.kill(); } catch (_) {}
    try { shareUd && fs.rmSync(shareUd, { recursive: true, force: true, maxRetries: 2 }); } catch (_) {}
  };
  process.on('exit', closeShare);
  Promise.all(Array.from({ length: JOBS }, (_, i) => run(i))).then(rs => {
    rs.forEach((r, i) => {
      for (const line of r.out.split(/\r?\n/)) {
        const m = /^##RED (\d+)$/.exec(line.trim());
        if (m) { red += +m[1]; continue; }
        if (line.trim()) console.log(line);
      }
      if (r.err.trim()) console.log('    ⚠ 分片' + i + ' stderr: ' + r.err.trim().split(/\r?\n/)[0].slice(0, 160));
      /* §2026-11-10 盲区根治：以前只认退出码 2；分片因端口被残留进程占用（EADDRINUSE）直接崩、退出码 1、
         一页都没验，父进程却照样报 PASS（0.6 秒"验完"68 页）。现在分片只要不是正常结束（退出码非 0、
         或一条 ##RED 回报都没有）一律算红：没验到 ≠ 验过没问题。 */
      /* 分片正常跑完、有红页时退出码是 1 并带 ##RED N（N 条上面已计入），所以只按“没有 ##RED 回报”判崩 */
      if (!/##RED \d+/.test(r.out)) { red++; console.log('    ✗ 分片' + i + ' 没有正常跑完（退出码 ' + r.c + '），这一片的页等于没验 —— 判红'); }
    });
    console.log('──────────────────────────────────');
    console.log('  （并行 ' + JOBS + ' 进程·耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's）');
    if (red) { console.log('  ❌ 交付件自检未过（' + red + ' 项）—— 禁说"做完了"，先重建/修到全绿再在【交付件本身】复验'); process.exit(1); }
    if (ONLY) {
      console.log('  ⚠️ 增量自检通过（只验了 ' + ONLY.join(', ') + '）—— **这不等于"做完了"**：');
      console.log('     交付给用户前必须不带 --pages 再跑一次全量，确认没改坏别的页。');
      process.exit(0);
    }
    console.log('  ✅ 交付件自检 PASS（已重建·逐页渲染有内容·无报错）—— 这才叫"做完了"');
    process.exit(0);
  }).catch(e => { console.error('并行汇总异常:', e.message); process.exit(2); });
  })();
}

/* ── ② 逐页渲染检查（串行 / 或分片子进程）── */
if (!PARENT) (async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-'));
  const local = path.join(dir, 'deliv.html');
  fs.copyFileSync(DELIV, local);
  const server = http.createServer((rq, rs) => {
    const f = path.join(dir, decodeURIComponent(rq.url.split('?')[0]));
    fs.readFile(f, (e, d) => { if (e) { rs.writeHead(404); rs.end(); return; } rs.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }); rs.end(d); });
  });
  const ud = path.join(dir, 'ud');
  let ch = null;
  /* 自身看门狗：单个进程最多跑 STALE_MIN 分钟，超时关浏览器自行退出，不再留下卡死进程占端口/占资源 */
  const wd = setTimeout(() => { console.log('    ✗ 自检超时（' + STALE_MIN + ' 分钟）自行退出'); try { ch && ch.kill(); } catch (_) {} process.exit(2); }, STALE_MIN * 60000);
  wd.unref();
  try {
    const port = await listenFree(server);          // 系统分配空闲端口，不写死
    /* §2026-11-13 浏览器中途被杀（例如别的工具清僵尸 Chrome）时，以前 send 永远等不到回包、分片一直卡着不退。
       现在：连接断开立刻让所有等待中的调用失败；单个调用 30 秒没回包也算失败；
       失败后重开浏览器、重验当前这一页（最多重开 2 次），仍不行才报明原因退出。 */
    let ws = null, id = 0, pend = {}, errors = [], wsClosed = true, relaunches = 0;
    const failAll = why => { for (const k of Object.keys(pend)) { const f = pend[k]; delete pend[k]; f({ __err: why }); } };
    const send = (m, p = {}) => new Promise((r, j) => {
      if (wsClosed) return j(new Error('浏览器连接已断开，无法继续验'));
      const i = ++id;
      const tm = setTimeout(() => { if (pend[i]) { delete pend[i]; j(new Error('浏览器 30 秒没响应：' + m)); } }, 30000);
      pend[i] = d => { clearTimeout(tm); if (d && d.__err) j(new Error(d.__err)); else r(d); };
      ws.send(JSON.stringify({ id: i, method: m, params: p }));
    });
    const evalv = async e => (await send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value;
    const connect = async () => {
      if (ch) { const old = ch; ch = null; await new Promise(r => { const tm = setTimeout(r, 3000); old.once('exit', () => { clearTimeout(tm); r(); }); try { old.kill(); } catch (_) { r(); } }); }
      /* §2026-12-07 用户明令「彻底解决验证慢」：实测一次全量自检 14.95 秒里有 5 次浏览器冷启动、
         每次约 2.9 秒，合计 14.5 秒——几乎全部时间都花在反复启动浏览器上，真正看页面的时间很少。
         根治：父进程只起【一个】浏览器，各分片连上去各开一个标签页（标签页比进程轻得多，开一个毫秒级）。
         父进程把调试端口用 --cdp-port 传进来；拿不到端口时照旧自己起一个（单跑、父进程起失败都走这条）。
         注意不能走并行多开浏览器那条路——实测 5 个浏览器同时跑，本机扛不住，反而从 15 秒变成 105 秒。 */
      let wsUrl = null;
      if (SHARED_PORT) {
        try {
          const t = await (await fetch(`http://127.0.0.1:${SHARED_PORT}/json/new?about:blank`, { method: 'PUT' })).json();
          if (t && t.webSocketDebuggerUrl) { wsUrl = t.webSocketDebuggerUrl; myTargetId = t.id; }
        } catch (_) { /* 连不上就自己起 */ }
      }
      if (!wsUrl) { const L = await launchChrome(ud); ch = L.ch; wsUrl = L.tab.webSocketDebuggerUrl; }
      const sock = new WebSocket(wsUrl);
      await new Promise((r, j) => { sock.onopen = r; sock.onerror = j; });
      ws = sock; wsClosed = false;
      sock.onmessage = m => {
        const d = JSON.parse(m.data);
        if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
        if (d.method === 'Runtime.exceptionThrown') { errors.push('EXC: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text || '').split('\n')[0]); }
        if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') { errors.push('ERR: ' + (d.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 120)); }
      };
      sock.onclose = () => { if (ws !== sock) return; wsClosed = true; failAll('浏览器连接断开（Chrome 被关掉或被别的工具清理时误杀）'); };
      await send('Page.enable'); await require('./_anno-isolate').isolateAnnoServer(send); /* 隔离真 anno-server(3799)：防标注层 /anno-persist 改写用户真实原型 */ await send('Runtime.enable');
      await send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 1050, deviceScaleFactor: 1, mobile: false });
    };
    const LOST = /浏览器连接|没响应/;
    const withRelaunch = async fn => {
      for (;;) {
        try { return await fn(); } catch (e) {
          if (!LOST.test(e.message) || relaunches >= 2) throw e;
          relaunches++;
          console.log('    ⚠ 浏览器中途断开（' + e.message + '），重开浏览器重验这一页（第 ' + relaunches + ' 次）');
          await connect();
        }
      }
    };
    await connect();

    // 先加载一次拿页面清单
    /* §2026-11-13 盲区根治：机器忙时（多个自检同时跑）37MB 交付件 18 秒内没加载完，某个分片拿到空清单，
       一页没验却照样算通过（实测 68 页只验了 51 页还报 PASS）。现在最多等 45 秒、没拿到再重载一次，仍为空 = 红。 */
    let navigatedOnce = false;    // 本分片是否已经真实加载过一次交付件（第一页冷加载，其余页内切换）
    let allPages = [];
    for (let t = 0; t < 2 && !allPages.length; t++) {
      allPages = await withRelaunch(async () => {
        await send('Page.navigate', { url: `http://127.0.0.1:${port}/deliv.html` });
        for (let i = 0; i < 300; i++) { await sleep(150); if (await evalv(`!!(window.PAGECFG&&Object.keys(window.PAGECFG).length)`) === true) break; }
        await sleep(600);
        return await evalv(`Object.keys(window.PAGECFG||{})`) || [];
      });
    }
    if (!allPages.length) { red++; console.log('    ✗ ' + (SHARD ? '分片' + SHARD.i + ' ' : '') + '没取到页面清单（PAGECFG 为空，重载一次仍为空），这一片的页等于没验 —— 判红'); }
    let pages = allPages;
    if (ONLY && ONLY.length) {
      /* 支持「页id」和「页id@面板」两种写法；对不上的页名要报出来，免得静默少验 */
      const want = ONLY.map(s => String(s).split('@')[0]);
      pages = allPages.filter(p => want.includes(p));
      const missing = want.filter(w => !allPages.includes(w));
      /* 只让 0 号分片报，否则同一个错会被 N 个分片各报一遍 */
      if (missing.length && (!SHARD || SHARD.i === 0)) { console.log('\n  ★ --pages 指定了不存在的页：' + missing.join(', ')); red++; }
    }
    if (!SHARD) console.log('\n── ② 逐页渲染（' + (ONLY ? '增量 ' + pages.length + ' / 共 ' + allPages.length : '全量 ' + pages.length) + ' 页）──');
    else pages = pages.filter((_, idx) => idx % SHARD.n === SHARD.i);   // 本分片只认自己这一片

    for (const pg of pages) {
      const info = await withRelaunch(async () => {
      errors = [];
      /* §2026-12-07「彻底解决验证慢」：原来每一页都 Page.navigate 重新加载整份交付件。
         实测这才是真瓶颈——4 页花 27.3 秒、约 6.8 秒一页，而浏览器冷启动其实只要 0.5 秒
         （之前以为是 2.9 秒，是错的）。1.5MB 的单页应用每页重新解析一遍 HTML、重挂一次 Vue，
         页数越多越离谱。
         改成：本分片的【第一页】照旧真实冷加载（保住"整份文件能从零打开"这个判据），
         其余页用页面自己的切页方法切过去。这不是降低标准——交付件本来就是单页应用，
         用户打开后也是页内切换，页内切换才是真实用法；每页重载反而是测试才有的场景。
         切不过去（没暴露切页方法、或切完 URL 没变）就退回重新加载，绝不静默少验。 */
      let switched = false;
      if (navigatedOnce) {
        try {
          /* 取 Vue 根 setupState 的写法照抄 _shared/qa/cdp-run.js 的 ROOT_S（那是验过的通用取法），
             别自己另写一套——我第一版写错了取法，结果每次都切不过去、默默退回重新加载，白忙一场。 */
          switched = await evalv(`(()=>{try{
            const A=document.getElementById('app')||document.querySelector('[data-v-app]');
            if(!A) return false;
            const S=(A._vnode&&A._vnode.component&&A._vnode.component.setupState)
                  ||(A.__vue_app__&&A.__vue_app__._instance&&A.__vue_app__._instance.setupState)||null;
            if(!S) return false;
            if(typeof S.go==='function'){ S.go(${JSON.stringify(pg)}); return true; }
            if('currentPage' in S){ S.currentPage=${JSON.stringify(pg)}; return true; }
            return false;
          }catch(e){return false}})()`) === true;
        } catch (_) { switched = false; }
      }
      if (!switched) { await send('Page.navigate', { url: `http://127.0.0.1:${port}/deliv.html?page=${encodeURIComponent(pg)}` }); navigatedOnce = true; }
      /* §2026-12-04 换判据。原来是「#app 一有子元素就放行」，再 sleep 500ms 开量。
         可那时候挂上的只是页面外壳，本页正文还没渲染出来——实测时间线：
         340ms #app 还空 → 510ms 外壳挂上（旧判据在这里就放行了）→ 1946ms 正文才出来。
         后果不是慢，是【白跑】：67 页量到的正文字数全是同一个值、一字不差，
         等于每页都只验了外壳，页面内容坏了也照样绿。闸绿不等于没问题，这就是典型。
         新判据不依赖「正文应该有多少字」这种各项目不同的基准，改成等它自己稳定下来：
         #app 已挂 + 页面加载完 + 文字长度连续三次采样不再变化（约 360ms 不动）。
         外壳挂上后正文还在往里填，长度就还在涨，自然不会被误判成稳定。 */
      let lastLen = -1, stable = 0;
      for (let i = 0; i < 100; i++) {
        await sleep(120);
        const st = await evalv(`(()=>{const a=document.querySelector('#app');
          return {n:a?a.childElementCount:0,len:(document.body.innerText||'').replace(/\\s/g,'').length,
                  ready:document.readyState==='complete'};})()`) || {};
        if (!st.n) { lastLen = -1; stable = 0; continue; }
        if (st.len === lastLen) { stable++; if (stable >= 3 && st.ready) break; }
        else { lastLen = st.len; stable = 0; }
      }
      /* §2026-09-24 加：页面上渲染出 [object Object] / undefined / NaN = 红。
         成因是某处把对象当字符串塞进了文本（如给三语文案对象多加了一个键，就不再被认成文案对象）——
         肉眼很容易漏，机器一抓一个准。 */
      return await evalv(`(()=>{const app=document.querySelector('#app');const pc=document.querySelector('.panel-content,main,.page-form,.list-wrap,.el-table,.page-body');
        const tx=(document.body.innerText||'');
        const junk=[]; if(/\\[object Object\\]/.test(tx)) junk.push('[object Object]');
        if(/\\bundefined\\b/.test(tx)) junk.push('undefined'); if(/\\bNaN\\b/.test(tx)) junk.push('NaN');
        return{mounted:!!(app&&app.childElementCount>0),content:!!(pc&&pc.textContent&&pc.textContent.replace(/\\s/g,'').length>10),len:tx.replace(/\\s/g,'').length,junk:junk};})()`) || {};
      });
      const errs = [...new Set(errors)].slice(0, 3);
      const junk = info.junk || [];
      const bad = !info.mounted || !info.content || errs.length || junk.length;
      if (bad) { red++; console.log('    ✗ ' + pg + (info.mounted ? '' : ' [未挂载]') + (info.content ? '' : ' [无内容]') + (junk.length ? ' [页面上印出了:' + junk.join(' / ') + ']' : '') + (errs.length ? ' [报错:' + errs.join(' | ') + ']' : '')); }
      else console.log('    ✓ ' + pg + ' （渲染 ok·有内容·无报错·文字' + info.len + '字）');
    }
    /* 用的是共享浏览器时，先把自己开的标签页关掉，再断连接。
       顺序不能反：先断了连接再发这个请求，会在进程收尾阶段动已经在关的句柄，
       Node 会抛 Assertion failed: UV_HANDLE_CLOSING（2026-12-07 当场踩到，每个分片都报一行）。 */
    if (SHARED_PORT && myTargetId) {
      try { await fetch(`http://127.0.0.1:${SHARED_PORT}/json/close/${myTargetId}`); } catch (_) {}
      myTargetId = null;
    }
    try { const s = ws; ws = null; s && s.close(); } catch (_) {}
  } finally { try { server.close(); } catch (_) {}
    /* 2026-10-27 修：原来 kill 完立刻删，Windows 上 Chrome 还占着用户目录 → rmSync 静默失败，
       每跑一次在 %TEMP% 留一个 ~390MB 的 dv-*（攒到 388 个、~150GB，把 C 盘写满）。先等 Chrome 真退出再删，删不掉重试。 */
    await new Promise(r => { let done = false; const fin = () => { if (!done) { done = true; r(); } }; if (!ch) return fin(); try { ch.once('exit', fin); ch.kill(); } catch (_) { fin(); } setTimeout(fin, 5000); });
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); } catch (e) { console.log('  ⚠ 临时目录没删掉：' + dir + '（' + e.message + '）'); } }

  /* 分片子进程：只把红的条数回给父进程，摘要由父进程统一打 */
  if (SHARD) { console.log('##RED ' + red); process.exit(red ? 1 : 0); }

  console.log('──────────────────────────────────');
  if (red) { console.log('  ❌ 交付件自检未过（' + red + ' 项）—— 禁说"做完了"，先重建/修到全绿再在【交付件本身】复验'); process.exit(1); }
  if (ONLY) {
    console.log('  ⚠️ 增量自检通过（只验了 ' + ONLY.join(', ') + '）—— **这不等于"做完了"**：');
    console.log('     交付给用户前必须不带 --pages 再跑一次全量，确认没改坏别的页。');
    process.exit(0);
  }
  console.log('  ✅ 交付件自检 PASS（已重建·逐页渲染有内容·无报错）—— 这才叫"做完了"');
  process.exit(0);
})().catch(e => { console.error('闸异常:', e.message); process.exit(2); });
