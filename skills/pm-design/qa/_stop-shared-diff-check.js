#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════════════
   Stop 钩子 · 改共用件必须有截图对比（2026-12-03 用户批准的约束办法之二·随包·跨机器通用）

   铁律「改共用件只动点名位置」第 3 步：改完把其它位置逐个打开截图确认没变。
   这里把它变成机器拦：
     · 共用件 = 骨架 / 标注层 / host-shell / page-renderer / 默认规范（system-design-spec*.md）；
     · 工作区里这些文件有未提交的改动（git status 看得到），且某份已登记的交付件
       （.claude/ledgers.txt → 同目录 project-data*.json 的 "_deliverable"）是在改动之后重建的
       —— 说明这份交付件已经带上了共用件改动；
     · 这份交付件旁边必须有 <交付件>.shared-diff.txt，第一行 PASS，且记录的交付件时间戳 = 当前交付件时间戳
       （shared-change-diff.js after 写的；交付件又重建过就要重跑）。
   不满足 = 拦住收工，告诉 AI 怎么补（before/after 两步，或 compare）。

   不拦的情况（静默放行）：不是 git 仓库、共用件没有未提交改动、没登记交付件、交付件还没用改过的共用件重建
   （那时交付件里还没有这次改动，交付件重建纪律由别的检查管）。
   防死循环：同一次收工第二次触发（stop_hook_active=true）只提示不拦。
   自测：node _stop-shared-diff-check.js --self-test
   ══════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');
const SHARED = [
  'skills/pm-design/components/prototype-skeleton.html',
  'skills/pm-design/components/annotation-layer.html',
  'skills/pm-design/components/host-shell.html',
  'skills/pm-design/components/page-renderer.html',
  'skills/pm-design/system-design-spec.md',
  'skills/pm-design/system-design-spec-mobile.md',
];
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } };

/* 工作区里有未提交改动的共用件（相对路径）；不是 git 仓库返回 null */
function changedShared(repo) {
  try {
    const out = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--', ...SHARED], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 });
    return out.split(/\r?\n/).filter(Boolean).map(l => l.slice(3).trim().replace(/^"|"$/g, '')).filter(f => SHARED.includes(f));
  } catch (_) { return null; }
}

function readDeliverableField(pd) {
  try {
    const txt = fs.readFileSync(pd, 'utf8');
    const m = /"_deliverable"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(txt);
    if (!m) return '';
    const v = JSON.parse('"' + m[1] + '"');
    return path.isAbsolute(v) ? v : path.resolve(path.dirname(pd), v);
  } catch (_) { return ''; }
}
function declaredDeliverables(ledgerFiles) {
  const out = [], seen = new Set();
  for (const reg of ledgerFiles) {
    let lines = [];
    try { lines = fs.readFileSync(reg, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')); } catch (_) { continue; }
    for (const dir of new Set(lines.map(l => path.dirname(l)))) {
      let ents; try { ents = fs.readdirSync(dir); } catch (_) { continue; }
      for (const f of ents) {
        if (!/project-data.*\.json$/i.test(f) || /\.(audit-base|annotations|anno-map|bak|backup)\.json$/i.test(f)) continue;
        const d = readDeliverableField(path.join(dir, f));
        const k = d && path.normalize(d).toLowerCase();
        if (d && !seen.has(k)) { seen.add(k); out.push({ pd: path.join(dir, f), deliv: d }); }
      }
    }
  }
  return out;
}

/* 核心判定：返回问题清单（空 = 放行） */
function check(repo, ledgerFiles) {
  const changed = changedShared(repo);
  if (!changed || !changed.length) return [];
  const times = changed.map(f => mtime(path.join(repo, f))).filter(Boolean);
  if (!times.length) return [];
  const changeStart = Math.min(...times);
  const problems = [];
  for (const { pd, deliv } of declaredDeliverables(ledgerFiles)) {
    const dm = mtime(deliv);
    if (!dm || dm < changeStart) continue;               // 交付件还没用改过的共用件重建
    const rp = deliv + '.shared-diff.txt';
    let first = '';
    try { first = (fs.readFileSync(rp, 'utf8').replace(/^﻿/, '').split(/\r?\n/)[0] || '').trim(); } catch (_) {}
    const m = /deliv_mtime=(\d+)/.exec(first);
    let why = '';
    if (!first) why = '没有截图对比报告';
    else if (/^FAIL/.test(first)) why = '截图对比是 FAIL（范围外有页面变了）：' + first.slice(0, 160);
    else if (!/^PASS/.test(first)) why = '报告第一行读不出结果';
    else if (!m || Math.abs(+m[1] - Math.round(dm)) > 2) why = '报告对应的不是当前这份交付件（交付件之后又重建过），要重跑对比';
    if (why) problems.push({ name: path.basename(deliv), pd, deliv, why });
  }
  if (problems.length) problems.changed = changed;
  return problems;
}

function ledgerRegs() {
  const regs = [path.join(REPO, '.claude', 'ledgers.txt')];
  if (process.env.CLAUDE_PROJECT_DIR) regs.unshift(path.join(process.env.CLAUDE_PROJECT_DIR, '.claude', 'ledgers.txt'));
  return [...new Set(regs.map(r => path.normalize(r)))];
}

function message(problems) {
  const list = problems.slice(0, 8).map(p => '· ' + p.name + '\n      ' + p.why
    + '\n      补：node skills/pm-design/qa/shared-change-diff.js after "' + p.pd + '" --scope "<用户点名的页面>"'
    + '（或 --scope-ledger <原型改动清单.md> --item <条目号>）').join('\n');
  return '改了共用件（' + problems.changed.join('、') + '），下面的交付件已经带上这次改动，但没有通过的全页截图对比：\n' + list
    + '\n  没截改前基线时：先只暂存共用件改动（git stash push -- ' + problems.changed.join(' ') + '），重建交付件后跑 before，再恢复改动（git stash pop）、重建、跑 after；'
    + '或手里有改前、改后两份交付件时跑 compare <改前.html> <改后.html> --scope …。'
    + '\n  范围外有页面变了 = 先问用户，或改成只对点名位置生效的写法，不许先改后报（铁律「改共用件只动点名位置」）。';
}

/* ── 自测：临时 git 仓库 + 临时清单，红/绿各若干 ── */
function selfTest() {
  require('../../_shared/qa/_tmp-sandbox');
  const os = require('os');
  const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { stdio: 'ignore' });
  const mk = () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-st-'));
    g(repo, 'init', '-q'); g(repo, 'config', 'user.email', 't@t'); g(repo, 'config', 'user.name', 't');
    const sk = path.join(repo, SHARED[0]); fs.mkdirSync(path.dirname(sk), { recursive: true }); fs.writeFileSync(sk, 'v1');
    g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'init');
    const proj = path.join(repo, 'proj'); fs.mkdirSync(proj);
    const deliv = path.join(proj, 'x-offline.html');
    fs.writeFileSync(path.join(proj, 'x-project-data.json'), JSON.stringify({ _deliverable: deliv }));
    fs.writeFileSync(path.join(proj, '原型改动清单.md'), '|#|\n');
    const reg = path.join(repo, 'ledgers.txt'); fs.writeFileSync(reg, path.join(proj, '原型改动清单.md') + '\n');
    return { repo, sk, deliv, reg };
  };
  const touch = (f, t) => fs.utimesSync(f, t / 1000, t / 1000);
  const T = Date.now() - 60000;
  const cases = [];
  { const c = mk(); fs.writeFileSync(c.deliv, 'x'); cases.push(['绿：共用件没有改动', check(c.repo, [c.reg]).length === 0]); }
  { const c = mk(); fs.writeFileSync(c.sk, 'v2'); touch(c.sk, T + 10000); fs.writeFileSync(c.deliv, 'x'); touch(c.deliv, T); cases.push(['绿：改了骨架但交付件还没重建（交付件比改动旧）', check(c.repo, [c.reg]).length === 0]); }
  { const c = mk(); fs.writeFileSync(c.sk, 'v2'); touch(c.sk, T); fs.writeFileSync(c.deliv, 'x'); touch(c.deliv, T + 10000); cases.push(['红：改了骨架、交付件已重建、没有对比报告', check(c.repo, [c.reg]).length === 1]); }
  { const c = mk(); fs.writeFileSync(c.sk, 'v2'); touch(c.sk, T); fs.writeFileSync(c.deliv, 'x'); touch(c.deliv, T + 10000);
    fs.writeFileSync(c.deliv + '.shared-diff.txt', 'PASS 2026-12-03 deliv_mtime=' + Math.round(mtime(c.deliv)) + ' 共 3 页');
    cases.push(['绿：有 PASS 报告且对应当前交付件', check(c.repo, [c.reg]).length === 0]); }
  { const c = mk(); fs.writeFileSync(c.sk, 'v2'); touch(c.sk, T); fs.writeFileSync(c.deliv, 'x'); touch(c.deliv, T + 10000);
    fs.writeFileSync(c.deliv + '.shared-diff.txt', 'FAIL 2026-12-03 deliv_mtime=' + Math.round(mtime(c.deliv)) + ' 范围外变了 2 页');
    cases.push(['红：报告是 FAIL', check(c.repo, [c.reg]).length === 1]); }
  { const c = mk(); fs.writeFileSync(c.sk, 'v2'); touch(c.sk, T); fs.writeFileSync(c.deliv, 'x'); touch(c.deliv, T + 10000);
    fs.writeFileSync(c.deliv + '.shared-diff.txt', 'PASS 2026-12-03 deliv_mtime=' + Math.round(T) + ' 共 3 页');
    cases.push(['红：PASS 报告对应的是重建前的交付件', check(c.repo, [c.reg]).length === 1]); }
  let fail = 0;
  for (const [label, ok] of cases) { console.log((ok ? '  ✓ ' : '  ✘ ') + label); if (!ok) fail++; }
  console.log(fail ? '自测：' + fail + ' 例不符 ✘' : '自测：全部符合 ✓');
  process.exit(fail ? 1 : 0);
}

if (process.argv[2] === '--self-test') selfTest();
else {
  let input = '';
  process.stdin.on('data', c => { input += c; });
  process.stdin.on('end', () => {
    let payload = {};
    try { payload = JSON.parse(String(input || '{}').replace(/^﻿/, '').trim() || '{}'); } catch (_) {}
    let problems = [];
    try { problems = check(REPO, ledgerRegs()); } catch (_) { return; }
    if (!problems.length) return;
    const msg = message(problems);
    if (payload.stop_hook_active) { process.stdout.write(JSON.stringify({ systemMessage: '⚠ ' + msg })); return; }
    process.stdout.write(JSON.stringify({ decision: 'block', reason: '收工检查没过（改共用件必须做全页截图对比）：' + msg }));
  });
}
