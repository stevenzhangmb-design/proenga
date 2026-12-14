#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════════
   Stop 钩子 · 原型交付守门人（2026-07-13 加）

   【为什么有它】
   死规矩「present 给用户前最后一步必跑 deliver-gate 全绿」原本只写在 skill 里，
   靠 AI 自觉执行 —— 而自觉是会失效的：
   2026-07-13 我把总闸报的红判成"环境抖动"，**只补跑了红的那一道**就交付了。
   "只补跑红的那道" ≠ "跑全绿"。用户震怒："严禁你这样的做事方式"。

   【机制】不跑重活（钩子超时 60s），只比时间戳 + 读报告首行。按"改了什么"自动分流：

     ① 标准件（公共件：骨架/标注层/host-shell/page-renderer/规范/qa 下所有 .js）
        —— 改了影响【所有】原型 → 必须跑完整 deliver-gate（它查的是工具链本身：fixture 原型/样例 PRD）。
        判定：任一标准件 mtime 比 .deliver-gate-green 新 → 拦住，逼跑 deliver-gate。
        §2026-12-14 按改动分族：一般只要求 `deliver-gate.js --only-changed`（只跑依赖这些改动的闸 + 快闸）；
        改了总闸 / _gate-deps.js / 本钩子、或从没跑绿过 → 要求整套全量。发布前的整套全量由发布脚本把关。

     ② 交付件（project-data 里 "_deliverable" 声明的、用户实际打开的离线 .html）
        §2026-11-13 改：只改项目内容（project-data → 重建交付件）时，完整 deliver-gate 根本不查
        这份内容（它查的是 fixture），逼它跑 8～9 分钟是白等；真正查这份内容的是
        【逐页自检 deliverable-verify-gate + 布局体检】，rebuild-deliverable.ps1 -Quick 已在后台跑、
        结果写到 <交付件>.gate-report.txt。所以这里改成要【那份报告】：
          · 交付件比 .deliver-gate-green 新（= 上次全闸之后又动过）时，必须满足：
              报告存在 + 第一行以 PASS 开头 + 报告比交付件新；
          · 报告 RUNNING 且后台进程还活着 → 最多等 40 秒，等不到就拦（说"等它跑完"）；
          · 报告 RUNNING 但进程已不在 / FAIL / 比交付件旧 / 不存在 → 拦；
          · project-data 比交付件新（改了源没重建）→ 拦（交付件重建纪律）。
        红绝不放行：FAIL 一律拦；报告读不出来一律当"没验过"拦。

     ③ archive 下没在任何 project-data 里声明的 *-offline.html（老流程原型，没有逐页自检的源）
        —— 沿用旧判定：不比 max(.deliver-gate-green, .assemble-check-green) 新就放行。

   手动补报告（不想重建、只想验当前交付件时）：
     node qa/_stop-hook-prototype-check.js --self-check <project-data.json>
     = 全量装配体检(布局+保真) + 逐页自检，按 rebuild-deliverable 后台同一格式写 <交付件>.gate-report.txt。

   退出码：0=放行（静默）；2 + stderr = 拦截并把理由喂回给 AI。
   ══════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');

const QA = __dirname;
const PM = path.join(QA, '..');                 // skills/pm-design
/* STOPHOOK_* 环境变量仅供自测指向临时文件，平时不用 */
const MARK = process.env.STOPHOOK_MARK || path.join(QA, '.deliver-gate-green');       // 总闸全绿标记
const AMARK = path.join(QA, '.assemble-check-green');    // 装配器快闸(layout+fidelity)全绿标记
const LEDGERS = process.env.STOPHOOK_LEDGERS || path.resolve(QA, '..', '..', '..', '.claude', 'ledgers.txt');
const STATE = process.env.STOPHOOK_STATE || path.join(QA, '.stop-hook-last-block.json');   // 上次拦截的改动指纹
const LOCK = process.env.STOPHOOK_LOCK || path.join(QA, '.deliver-gate.lock');           // 总闸正在跑时的锁

const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } };
const markAt = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')).at || 0; } catch (_) { return 0; } };
const sleepSync = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {} };
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/* §2026-12-14 同一批改动只拦一次（用户：不要一直不停地循环）。
   以前共用件改了而总闸没跑绿时，每次收尾都拦、内容一模一样，逼出一轮又一轮重复回复。
   现在：拦截理由涉及的文件集合 + 各自修改时间算一个指纹；和上次拦截的指纹相同 → 这一批已经提醒过，放行。
   有新改动（文件多了 / 任一文件时间变了）才再拦一次。真正交付出去前由发布脚本的整套全量把关。
   另外：总闸正在跑（锁里的进程还活着）→ 不拦，等它跑完。 */
const fingerprint = (kind, files) => kind + '|' + files.map(f => path.normalize(f).toLowerCase() + '@' + Math.floor(mtime(f))).sort().join(';');
/* 记最近拦过的若干个指纹（不止最后一个）：否则 ①、② 两类拦截会交替出现、又变成循环 */
function blockedFps() { try { const j = JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, '')); return Array.isArray(j.fps) ? j.fps : []; } catch (_) { return []; } }
function gateRunning() {
  try { const j = JSON.parse(fs.readFileSync(LOCK, 'utf8').replace(/^﻿/, '')); return !!(j.pid && pidAlive(j.pid)); } catch (_) { return false; }
}
/* 拦截出口：同指纹已拦过 → 返回 false（调用方放行）；否则记下指纹、打印理由、退出码 2 */
function blockOnce(kind, files, message) {
  const fp = fingerprint(kind, files);
  const fps = blockedFps();
  if (fps.includes(fp)) return false;
  try { fs.writeFileSync(STATE, JSON.stringify({ fps: fps.concat(fp).slice(-20), at: Date.now(), iso: new Date().toISOString() }), 'utf8'); } catch (_) {}
  console.error(message + '\n\n  （同一批改动只拦这一次：不再有新改动的话，下次收尾不会重复拦。）');
  process.exit(2);
}

/* ── --self-test：同指纹连续两次调用，第二次放行；有新改动再拦；总闸在跑不拦 ── */
if (process.argv[2] === '--self-test') {
  require('../../_shared/qa/_tmp-sandbox');
  const os = require('os'), { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stophook-st-'));
  const fake = path.join(dir, 'fake-component.html');
  fs.writeFileSync(fake, 'x', 'utf8');
  const empty = path.join(dir, 'ledgers.txt'); fs.writeFileSync(empty, '', 'utf8');
  const mark = path.join(dir, 'mark.json'); fs.writeFileSync(mark, JSON.stringify({ at: Date.now() + 60000 }), 'utf8');   // 绿标记比所有文件都新：只测 STOPHOOK_TEST_STALE 这一项
  const env = extra => Object.assign({}, process.env, { STOPHOOK_MARK: mark, STOPHOOK_LEDGERS: empty, STOPHOOK_STATE: path.join(dir, 'state.json'),
    STOPHOOK_LOCK: path.join(dir, 'lock.json'), STOPHOOK_TEST_STALE: fake, ANNO_ARCHIVE_DIR: dir, PROTO_DIRS: dir }, extra || {});
  const run = extra => spawnSync(process.execPath, [__filename], { env: env(extra), encoding: 'utf8' }).status;
  let fail = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fail++; };
  ok(run() === 2, '第一次：共用件改了没跑总闸 → 拦');
  ok(run() === 0, '第二次：同一批改动（指纹相同）→ 放行，不重复拦');
  const t = new Date(Date.now() + 5000); fs.utimesSync(fake, t, t);
  ok(run() === 2, '文件又改了（修改时间变了）→ 再拦一次');
  ok(run() === 0, '再下一次：同指纹 → 放行');
  const fake2 = path.join(dir, 'fake-2.js'); fs.writeFileSync(fake2, 'y', 'utf8');
  ok(run({ STOPHOOK_TEST_STALE: fake2 }) === 2, '另一批改动 → 拦一次');
  ok(run() === 0, '回到前一批（已拦过）→ 仍放行，两批不会交替循环拦');
  fs.writeFileSync(path.join(dir, 'state.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(dir, 'lock.json'), JSON.stringify({ pid: process.pid }), 'utf8');
  ok(run() === 0, '总闸正在跑（锁里的进程活着）→ 不拦');
  console.log(fail ? '❌ 收工钩子去重自测 ' + fail + ' 项未过' : '✅ 收工钩子去重自测全过');
  process.exit(fail ? 1 : 0);
}

/* ① 标准件：骨架/标注层/host-shell/page-renderer/规范 + qa 下所有 .js。
   §2026-12-14 清单挪到 _gate-deps.js，与总闸的"按改动分族跑"共用同一份，免得两处口径漂移。 */
const gateDeps = require('./_gate-deps');
const standardComponents = gateDeps.standardComponents;

/* 读 project-data 的 _deliverable：文件可能有几十 MB 且字段在末尾 → 先读头尾 256KB，找不到再全读 */
function readDeliverableField(pd) {
  const re = /"_deliverable"\s*:\s*"((?:[^"\\]|\\.)*)"/;
  let fd;
  try {
    const size = fs.statSync(pd).size, N = 256 * 1024;
    fd = fs.openSync(pd, 'r');
    const chunks = size <= 2 * N ? [[0, size]] : [[0, N], [size - N, N]];
    for (const [pos, len] of chunks) {
      const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos);
      const m = re.exec(b.toString('utf8'));
      if (m) return JSON.parse('"' + m[1] + '"');
    }
    if (size > 2 * N) { const m = re.exec(fs.readFileSync(pd, 'utf8')); if (m) return JSON.parse('"' + m[1] + '"'); }
  } catch (_) {} finally { try { if (fd !== undefined) fs.closeSync(fd); } catch (_) {} }
  return '';
}

/* 已声明的交付件：ledgers.txt 登记的各原型目录里的 project-data*.json → _deliverable */
function declaredDeliverables() {
  const out = [];
  let lines = [];
  try { lines = fs.readFileSync(LEDGERS, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')); } catch (_) {}
  const dirs = [...new Set(lines.map(l => path.dirname(l)))];
  for (const dir of dirs) {
    let ents; try { ents = fs.readdirSync(dir); } catch (_) { continue; }
    for (const f of ents) {
      if (!/project-data.*\.json$/i.test(f) || /\.(audit-base|annotations|anno-map|bak|backup)\.json$/i.test(f)) continue;
      const pd = path.join(dir, f);
      const d = readDeliverableField(pd);
      if (d) out.push({ pd, deliv: d });
    }
  }
  return out;
}

/* 交付原型：archive 下的 *-offline.html（排除分享版/备份） */
function archiveDeliverables() {
  const dirs = require('./_archive-dir').archiveDirs();
  const ok = f => /offline/i.test(f) && f.endsWith('.html') && !/分享版|备份|\.bak/i.test(f);
  const out = [];
  for (const d of dirs) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      if (e.isFile() && ok(e.name)) out.push(path.join(d, e.name));
      else if (e.isDirectory() && !/^_|^\.|node_modules|screenshots|images/i.test(e.name)) {
        try { for (const f of fs.readdirSync(path.join(d, e.name))) if (ok(f)) out.push(path.join(d, e.name, f)); } catch (_) {}
      }
    }
    if (out.length) break;
  }
  return out;
}

/* 读报告首行：{ state: PASS|FAIL|RUNNING|NONE|BAD, line, pid, at } */
function readReport(deliv) {
  const rp = deliv + '.gate-report.txt';
  let raw;
  try { raw = fs.readFileSync(rp, 'utf8').replace(/^﻿/, ''); } catch (_) { return { state: 'NONE', rp }; }
  const line = (raw.split(/\r?\n/)[0] || '').trim();
  const m = /^(PASS|FAIL|RUNNING)\b/.exec(line);
  const pm = /pid=(\d+)/.exec(line);
  return { state: m ? m[1] : 'BAD', line, rp, pid: pm ? +pm[1] : 0, at: mtime(rp) };
}

/* ── --self-check <project-data>：手动补一份报告（与 rebuild-deliverable -Quick 后台同口径） ── */
if (process.argv[2] === '--self-check') {
  require('../../_shared/qa/_tmp-sandbox');      // 临时文件铁律：本分支用到临时目录，退出整目录自动删
  const { spawnSync } = require('child_process');
  const os = require('os');
  const pd = process.argv[3];
  const deliv = pd && readDeliverableField(pd);
  if (!deliv || !fs.existsSync(deliv)) { console.error('用法：--self-check <project-data.json>（须声明 _deliverable 且文件存在）'); process.exit(1); }
  const rp = deliv + '.gate-report.txt';
  fs.writeFileSync(rp, 'RUNNING ' + new Date().toTimeString().slice(0, 8) + ' pid=' + process.pid + ' 手动检查进行中', 'utf8');
  const tmp = path.join(os.tmpdir(), '_selfchk_' + process.pid + '.html');
  const a = spawnSync(process.execPath, [path.join(QA, 'assemble-prototype.js'), pd, tmp], { encoding: 'utf8', maxBuffer: 64 << 20 });
  try { fs.unlinkSync(tmp); } catch (_) {}
  const v = spawnSync(process.execPath, [path.join(QA, 'deliverable-verify-gate.js'), deliv, pd], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const why = [];
  if (a.status !== 0) why.push('全量装配体检未过（退出码 ' + a.status + '）');
  if (v.status !== 0) why.push('逐页自检未过（退出码 ' + v.status + '）');
  const st = why.length ? 'FAIL' : 'PASS';
  const msg = why.length ? '未通过：' + why.join('；') + '，详见下方日志' : '通过：全量体检和逐页自检全绿';
  const log = [a.stdout, a.stderr, v.stdout, v.stderr].filter(Boolean).join('\n');
  fs.writeFileSync(rp, st + ' ' + new Date().toTimeString().slice(0, 8) + ' ' + msg + '\n' + log, 'utf8');
  console.log(st + ' ' + msg + '\n报告：' + rp);
  process.exit(why.length ? 1 : 0);
}

const greenAt = markAt(MARK);       // 完整总闸全绿时间；0 = 从没跑绿过
const assembleAt = markAt(AMARK);   // 装配器快闸全绿时间；0 = 从没装配体检过

/* ── ① 标准件：改过却没跑全闸 → 影响所有原型 → 逼跑完整 deliver-gate ──
   §2026-12-04 根治「全新安装被无限拦」（用户发截图逮到）：
   原来只按时间判断 —— mtime(标准件) > greenAt 就算改过。可全新装好的包里
   .deliver-gate-green 根本不存在，greenAt 取到 0，于是【每一个】标准件都比 0 新，
   全部被判成「改过没跑闸」。表现：使用者刚装完、一个字都没动，每次收工都被拦，
   而且怎么都解不掉（他没改过任何东西，自然也不知道要跑什么）。
   正确的判据是【内容有没有变】，不是【文件时间】—— 解压、拷贝、git clone 都会
   刷新 mtime，但内容还是出厂的那一份。
   所以先比出厂基线 .standard-baseline.json（发布时生成，记录每个标准件的 sha1）：
   内容和出厂一致 = 没人改过 = 放行；对不上的那几个才是真改过，照旧拦。
   基线缺失（例如本仓库自己开发时）才退回原来的时间判断，行为不变。 */
const stdComps = standardComponents().filter(f => mtime(f) > 0);
let baseline = null;
try { baseline = JSON.parse(fs.readFileSync(path.join(QA, '.standard-baseline.json'), 'utf8').replace(/^﻿/, '')).files || null; } catch (_) {}
/* 算哈希前先把换行符归一化成 \n：这些标准件都是文本，git clone 会按 .gitattributes 转成 CRLF，
   按原始字节算的话同一份内容在两边是两个哈希，全新安装照样会被全部判成「改过」。
   必须和发布脚本 writeStandardBaseline() 里的算法逐字一致，否则基线永远对不上。 */
const sha1 = f => { try { return require('crypto').createHash('sha1')
  .update(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'), 'utf8').digest('hex'); } catch (_) { return ''; } };
const staleStd = process.env.STOPHOOK_TEST_STALE ? process.env.STOPHOOK_TEST_STALE.split(';') : baseline
  ? stdComps.filter(f => { const k = path.basename(f); return !baseline[k] || baseline[k] !== sha1(f); })
  : stdComps.filter(f => mtime(f) > greenAt);

/* 总闸正在跑（锁里的进程活着）→ 不拦：它跑完会刷新绿标记 */
const _gateBusy = gateRunning();
if (staleStd.length && !_gateBusy) {
  const list = staleStd.slice(0, 8).map(f => '     · ' + path.basename(f)).join('\n');
  const more = staleStd.length > 8 ? `\n     …另有 ${staleStd.length - 8} 个` : '';
  /* §2026-12-14 按改动分族：改了总闸自己/分族逻辑/本钩子、或从没跑绿过 → 整套全量；
     其余只跑依赖这些改动的闸 + 全部快闸（总闸 --only-changed 自己算，判定见 _gate-deps.js）。 */
  const trig = staleStd.filter(f => gateDeps.FULL_TRIGGERS.includes(path.basename(f)));
  const full = !greenAt || trig.length > 0;
  blockOnce('std', staleStd,
`🚫 【禁止收工】原型交付守门人拦截（标准件改动 → 必须${full ? '整套全量回归' : '跑受影响的那几族闸'}）

  ${greenAt
    ? '以下【标准件/公共件】在 deliver-gate 上次跑绿【之后】被改过，改完没重跑总闸：'
    : 'deliver-gate 从未跑绿（没有绿标记），但以下【标准件/公共件】已被改动：'}
${list}${more}

  标准件（骨架/标注层/host-shell/page-renderer/规范/qa 闸）影响【所有】原型，
  死规矩：**present 给用户前，最后一步必须跑 deliver-gate 全绿**（涉 UI 还要截图眼验）。
  ⚠️ "只补跑报红的那一道" 不算数 —— 哪些闸要跑由总闸按依赖机械算，不由人挑。
${full
  ? `  ${trig.length ? '改了验收机制本身（' + trig.map(f => path.basename(f)).join('、') + '）' : '从没跑绿过'} → 必须整套全量。请执行（约 5～8 分钟，放后台跑）：
    cd skills/pm-design && node qa/deliver-gate.js "<你要交付的 offline 原型路径>"`
  : `  请执行（只跑依赖这些改动的闸 + 全部快闸，放后台跑）：
    cd skills/pm-design && node qa/deliver-gate.js --only-changed "<你要交付的 offline 原型路径>"
  用户明确要求整套、或要发布到 GitHub 时，去掉 --only-changed 跑整套。`}

  全绿后会自动刷新绿标记，本拦截自动解除。红的先修，别交付。`);
}

/* ── ② 已声明的交付件：只改内容 → 要逐页自检报告 PASS（不要完整总闸） ── */
const declared = declaredDeliverables();
const declaredSet = new Set(declared.map(x => path.normalize(x.deliv).toLowerCase()));
const problems = [];
const problemFiles = [];                                // 去重指纹用：涉及的源、交付件和报告
for (const { pd, deliv } of declared) {
  const dm = mtime(deliv);
  if (!dm) continue;                                    // 交付件还没生成过 → 不归本钩子管
  const pm = mtime(pd);
  const name = path.basename(deliv);
  /* 改了源没重建：源比交付件新 2 秒以上，且是上次全闸之后改的（远古的不追溯） */
  if (pm > dm + 2000 && pm > greenAt) {
    problemFiles.push(pd, deliv);
    problems.push(`· ${name}\n      project-data 比交付件新（改了源还没重建交付件）→ 跑 rebuild-deliverable.ps1 -ProjectData "${pd}" -Quick`);
    continue;
  }
  if (dm <= greenAt) continue;                          // 上次完整总闸之后没动过
  const r = readReport(deliv);
  /* §2026-12-14 后台逐页自检还在跑 → 不拦、也不干等（以前最多等 40 秒再拦）；它跑完写报告，下次收尾再看 */
  if (r.state === 'RUNNING' && r.pid && pidAlive(r.pid)) continue;
  const fresh = r.at && r.at >= dm;
  if (r.state === 'PASS' && fresh) continue;            // ✅ 逐页自检全绿且晚于交付件
  let why;
  if (r.state === 'NONE') why = '没有逐页自检报告';
  else if (r.state === 'FAIL') why = '逐页自检报告是 FAIL（真红，先修）：' + r.line.slice(0, 120);
  else if (r.state === 'RUNNING') why = '报告停在 RUNNING 但后台进程已不在（检查被中断，必须重跑）';
  else if (r.state === 'PASS') why = '报告是 PASS，但比交付件旧（交付件之后又被改过，没再验）';
  else why = '报告首行读不出状态：' + r.line.slice(0, 80);
  problems.push(`· ${name}\n      ${why}`);
  problemFiles.push(deliv, deliv + '.gate-report.txt');
}

if (problems.length) {
  blockOnce('deliv', problemFiles,
`🚫 【禁止收工】原型交付守门人拦截（交付件内容改了，逐页自检没 PASS）

  下面的交付件在上次全闸之后被改过（这类改动不需要完整 deliver-gate），
  必须有一份比它新、第一行为 PASS 的逐页自检报告（<交付件>.gate-report.txt）：
${problems.slice(0, 8).join('\n')}

  怎么补（任选其一）：
    · 重建并后台自检（约 1 秒更新 + 约 40 秒后台）：
        skills/pm-design/rebuild-deliverable.ps1 -ProjectData <project-data.json> -Quick
    · 不重建、只验当前交付件：
        node skills/pm-design/qa/_stop-hook-prototype-check.js --self-check <project-data.json>
  报告第一行 PASS 后本拦截自动解除。FAIL 是真红，先修再收工。`);
}

/* ── ③ 没声明 _deliverable 的老 archive 原型：沿用装配器快闸覆盖判定 ── */
const coveredBy = Math.max(greenAt, assembleAt);
const bypassed = archiveDeliverables()
  .filter(f => !declaredSet.has(path.normalize(f).toLowerCase()))
  .filter(f => mtime(f) > 0 && mtime(f) > coveredBy);

if (bypassed.length) {
  const list = bypassed.slice(0, 8).map(f => '     · ' + path.basename(f)).join('\n');
  const more = bypassed.length > 8 ? `\n     …另有 ${bypassed.length - 8} 个` : '';
  blockOnce('archive', bypassed,
`🚫 【禁止收工】原型交付守门人拦截（交付原型未经任何快闸）

  以下交付原型比装配器快闸标记(.assemble-check-green)【和】总闸绿标记都新，
  说明它是被手改 / 绕过装配器产生的，没跑过 layout+fidelity 快闸、也不在上次全绿里：
${list}${more}

  请二选一让它经过校验后再收工：
    · 首选（秒级）：改源头 project-data 后重新装配 →
        cd skills/pm-design && node qa/assemble-prototype.js <project-data.json> <输出原型.html>
      装配器会当场跑 layout+fidelity 并刷新 .assemble-check-green，本拦截自动解除；
    · 或跑完整总闸：
        cd skills/pm-design && node qa/deliver-gate.js "<该 offline 原型路径>"`);
}

/* 标准件没改、交付件都有新鲜 PASS 报告（或纯聊天回合）→ 放行（静默） */
process.exit(0);
