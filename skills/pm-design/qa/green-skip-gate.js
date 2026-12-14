#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   已全绿就不重跑 · 自测 · green-skip-gate.js（2026-12-14 加）
   ────────────────────────────────────────────────────────────────────────
   用户明令「检查反复跑、跑太久」：deliver-gate.js（整套 / --only-changed）和 deliverable-verify-gate.js
   上次同模式已跑绿、之后相关文件都没改过 → 打印"已全绿，之后没有改动，无需重跑（上次全绿时间 …）"并以退出码 0 秒退；
   --force 或 GATE_FORCE=1 才强制重跑。判定写在那两个脚本里，本文件只验判定对不对。

   怎么验（不真跑任何一道闸）：两个脚本都支持 GATE_SKIP_PROBE=1 —— 只判"要不要跑"就退出：
   放行 = 退出码 0 且打印"已全绿…无需重跑"；要跑 = 退出码 10 且打印 "PROBE RUN <原因>"。
   总闸的绿标记用 DELIVER_MARK_FILE 指到临时文件，不碰真标记；交付件、报告、project-data 都是临时目录里现造的。
   用时账本用 CHECK_TIME_LEDGER 指到临时文件，不往真账本里记。

   用法：node green-skip-gate.js（无参 = 自测；--self-test 同）
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
require('../../_shared/qa/_tmp-sandbox');
const fs = require('fs'), path = require('path'), os = require('os');
const { spawnSync } = require('child_process');
const QA = __dirname;
const DG = path.join(QA, 'deliver-gate.js'), DV = path.join(QA, 'deliverable-verify-gate.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'green-skip-'));
const mark = path.join(dir, 'mark.json');
const baseEnv = Object.assign({}, process.env, { GATE_SKIP_PROBE: '1', DELIVER_MARK_FILE: mark, CHECK_TIME_LEDGER: path.join(dir, 'ledger.jsonl') });
delete baseEnv.GATE_FORCE; delete baseEnv.DELIVER_STRESS; delete baseEnv.DELIVER_SELFTEST;
const run = (script, args, extra) => {
  const t = Date.now();
  const r = spawnSync(process.execPath, [script, ...args], { cwd: path.join(QA, '..'), env: Object.assign({}, baseEnv, extra || {}), encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), ms: Date.now() - t };
};
let fail = 0;
const ok = (c, m, r) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) { fail++; if (r) console.log('      ' + String(r.out).trim().split(/\r?\n/).slice(-3).join('\n      ')); } };
const SKIP_TXT = /已全绿，之后没有改动，无需重跑（上次.*全绿时间 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/;
const writeMark = o => fs.writeFileSync(mark, JSON.stringify(o), 'utf8');

/* ── 一、交付总闸 deliver-gate.js ── */
console.log('── 交付总闸 deliver-gate.js ──');
const html = path.join(dir, 'proto-offline.html');
fs.writeFileSync(html, '<html></html>', 'utf8');
try { fs.unlinkSync(mark); } catch (_) {}
let r = run(DG, [html]);
ok(r.code === 10 && /没有绿标记/.test(r.out), '没有绿标记 → 要跑', r);
const fp = (/fp=([0-9a-f]{40})/.exec(r.out) || [])[1];
ok(!!fp, '探到本轮检查对象指纹', r);
const now = Date.now();
writeMark({ at: now, mode: 'full', fullAt: now, inputFp: fp });
r = run(DG, [html]);
ok(r.code === 0 && SKIP_TXT.test(r.out), '整套全绿、之后没改动 → 直接放行，打印"已全绿…无需重跑（上次全绿时间 …）"（' + r.ms + ' 毫秒）', r);
ok(r.ms < 3000, '放行要秒退：本次 ' + r.ms + ' 毫秒（含起 node 进程）', r);
r = run(DG, [html, '--force']);
ok(r.code === 10 && /--force/.test(r.out), '带 --force → 照跑', r);
r = run(DG, [html], { GATE_FORCE: '1' });
ok(r.code === 10 && /GATE_FORCE/.test(r.out), '设 GATE_FORCE=1 → 照跑', r);
r = run(DG, [html], { DELIVER_STRESS: '1' });
ok(r.code === 10, '设 DELIVER_STRESS=1（要多跑压力闸）→ 照跑', r);
writeMark({ at: now, mode: 'changed', fullAt: now - 1000, inputFp: fp });
r = run(DG, [html]);
ok(r.code === 10 && /按改动分族/.test(r.out), '上次跑绿的是分族、这次要整套 → 照跑（同模式才认）', r);
r = run(DG, ['--only-changed', html]);
ok(r.code === 0 && SKIP_TXT.test(r.out), '上次分族跑绿、这次也是 --only-changed、之后没改动 → 放行', r);
writeMark({ at: now, mode: 'full', fullAt: now, inputFp: fp });
r = run(DG, ['--only-changed', html]);
ok(r.code === 0, '上次整套跑绿、这次 --only-changed、之后没改动 → 放行（整套覆盖分族）', r);
writeMark({ at: now, mode: 'full', fullAt: now });
r = run(DG, [html]);
ok(r.code === 10 && /旧版/.test(r.out), '旧版绿标记没记检查对象指纹 → 照跑', r);
writeMark({ at: now, mode: 'full', fullAt: now, inputFp: '0'.repeat(40) });
r = run(DG, [html]);
ok(r.code === 10 && /检查对象/.test(r.out), '检查对象指纹不同（换了原型 / project-data / PRD）→ 照跑', r);
const dgAt = fs.statSync(DG).mtimeMs;
writeMark({ at: dgAt - 5000, mode: 'full', fullAt: dgAt - 5000, inputFp: fp });
r = run(DG, [html]);
ok(r.code === 10 && /改过/.test(r.out), '上次绿之后标准件 / 检查脚本改过 → 照跑', r);
writeMark({ at: now, mode: 'full', fullAt: now, inputFp: fp });
const later = new Date(Date.now() + 5000); fs.utimesSync(html, later, later);
r = run(DG, [html]);
ok(r.code === 10 && /检查对象/.test(r.out), '命令行传入的交付件之后被改过 → 照跑', r);

/* ── 二、交付件逐页自检 deliverable-verify-gate.js ── */
console.log('── 交付件逐页自检 deliverable-verify-gate.js ──');
const sub = path.join(dir, 'proj');
fs.mkdirSync(sub);
const deliv = path.join(sub, 'demo-offline.html');
const rp = deliv + '.gate-report.txt';
const pd = path.join(sub, 'demo-project-data.json');
const setT = (f, ms) => { const d = new Date(ms); fs.utimesSync(f, d, d); };
const T0 = Date.now();
fs.writeFileSync(deliv, '<html></html>', 'utf8'); setT(deliv, T0);
const report = (line, at) => { fs.writeFileSync(rp, line + '\n日志', 'utf8'); setT(rp, at); };
r = run(DV, [deliv]);
ok(r.code === 10 && /没有逐页自检报告/.test(r.out), '没有报告 → 要跑', r);
report('PASS 12:00:00 通过：全量体检和逐页自检全绿', T0 + 60000);
r = run(DV, [deliv]);
ok(r.code === 0 && SKIP_TXT.test(r.out), '报告 PASS、比交付件新、检查脚本和骨架都没再改 → 直接放行（' + r.ms + ' 毫秒）', r);
r = run(DV, [deliv, '--force']);
ok(r.code === 10 && /--force/.test(r.out), '带 --force → 照跑', r);
r = run(DV, [deliv], { GATE_FORCE: '1' });
ok(r.code === 10, '设 GATE_FORCE=1 → 照跑', r);
report('FAIL 12:00:00 未通过：逐页自检未过', T0 + 60000);
r = run(DV, [deliv]);
ok(r.code === 10 && /不是 PASS/.test(r.out), '报告 FAIL → 照跑', r);
report('RUNNING 12:00:00 pid=1 后台检查进行中', T0 + 60000);
r = run(DV, [deliv]);
ok(r.code === 10, '报告 RUNNING → 照跑', r);
report('PASS 12:00:00 通过：全量体检和逐页自检全绿', T0 - 60000);
r = run(DV, [deliv]);
ok(r.code === 10 && /比交付件旧/.test(r.out), '报告比交付件旧（交付件之后又改过）→ 照跑', r);
report('PASS 12:00:00 通过：全量装配体检全绿，改过的页（a）逐页自检全绿（只验改过的页）', T0 + 60000);
r = run(DV, [deliv]);
ok(r.code === 10 && /只验改过的页/.test(r.out), '报告只验了改过的页、又没传 project-data → 照跑', r);
/* 传 project-data：要和"上次验过"的快照逐页一致 */
fs.writeFileSync(pd, JSON.stringify({ _deliverable: deliv, title: 'demo', pagecfg: { a: { x: 1 }, b: { x: 2 } } }), 'utf8'); setT(pd, T0 - 30000);
const cp = require('./changed-pages');
cp.markVerified(pd, null, {});
r = run(DV, [deliv, pd]);
ok(r.code === 0 && SKIP_TXT.test(r.out), '传 project-data：和上次验过的快照一页都没变 + 报告 PASS（只验改过的页也认）→ 放行', r);
fs.writeFileSync(pd, JSON.stringify({ _deliverable: deliv, title: 'demo', pagecfg: { a: { x: 1 }, b: { x: 3 } } }), 'utf8'); setT(pd, T0 - 30000);
r = run(DV, [deliv, pd]);
ok(r.code === 10 && /有改动/.test(r.out), '传 project-data：有一页和上次验过的不同 → 照跑', r);
setT(pd, T0 + 30000);
r = run(DV, [deliv, pd]);
ok(r.code === 10 && /比交付件新/.test(r.out), 'project-data 比交付件新（改了源没重建）→ 照跑', r);

try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
console.log(fail ? '❌ 已全绿不重跑自测 ' + fail + ' 项未过' : '✅ 已全绿不重跑自测全过');
process.exit(fail ? 1 : 0);
