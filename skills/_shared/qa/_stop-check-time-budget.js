#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   收工钩子 · 本轮检查用时上限 · _stop-check-time-budget.js（2026-12-14 加）
   ────────────────────────────────────────────────────────────────────────
   为什么有它：用户明令「检查反复跑、跑太久」要程序卡死、不靠自觉。
     每轮（自用户上一条消息起）花在检查上的总时长不许超过 2 分钟；超了要在回复里明写，
     让用户看得见，而不是悄悄耗掉十几分钟。

   做法（两半）：
     ① 记账：检查脚本（deliver-gate.js、deliverable-verify-gate.js、p.js 的渲染/截图/点验、
        rebuild-deliverable.ps1 的后台体检）每次运行结束时往本机账本追加一行
        {"start":毫秒,"end":毫秒,"script":"…"}。
        账本 = skills/pm-design/qa/.check-time-ledger.jsonl（本机运行记录，已进 .gitignore）。
        node 脚本：require 本文件后调 track('<名字>')，进程退出时自动记一行；
        PowerShell 后台：node 本文件 --record <开始毫秒> <结束毫秒> <名字>。
     ② 收工时合计：从会话记录（Stop 钩子 stdin 给的 transcript_path）里找用户上一条真消息的时间 = 本轮起点，
        把账本里落在本轮内的运行区间【取并集】合计（同时在跑的、嵌套调用的不重复算），
        超过上限就让 AI 在回复里明写「本轮检查用时 X 秒，超过 2 分钟上限」。
        · 不阻断收工：同一轮只提示一次（记在 .check-time-budget-state.json），提示过的那一轮再收尾直接放行；
          用的是 Stop 钩子唯一能让 AI 看到文字的办法（退出码 2 + stderr），所以第一次会让 AI 多写一句话再收工。
        · 上限：环境变量 CHECK_TIME_BUDGET_SEC（秒），默认 120。
        · 找不到会话记录 / 读不出本轮起点 → 静默放行（宁可漏提示，不误拦）。

   命令行：
     node _stop-check-time-budget.js                      Stop 钩子模式（stdin = 钩子 JSON）
     node _stop-check-time-budget.js --record <开始> <结束> <名字>   追加一行账（PowerShell 用）
     node _stop-check-time-budget.js --self-test          自测（交付总闸登记）
   环境变量（只供自测把文件指到临时目录）：CHECK_TIME_LEDGER、CHECK_TIME_STATE
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');

const PMQA = path.resolve(__dirname, '..', '..', 'pm-design', 'qa');
const LEDGER = process.env.CHECK_TIME_LEDGER || path.join(PMQA, '.check-time-ledger.jsonl');
const STATE = process.env.CHECK_TIME_STATE || path.join(PMQA, '.check-time-budget-state.json');
const LIMIT_SEC = Math.max(1, Number(process.env.CHECK_TIME_BUDGET_SEC) || 120);
const KEEP_MS = 2 * 24 * 3600 * 1000;                  // 账本只留两天

function append(rec) {
  try { fs.appendFileSync(LEDGER, JSON.stringify(rec) + '\n', 'utf8'); } catch (_) {}
}
/* 检查脚本开头调一次：进程退出时记一行 {start,end,script}（被强杀记不上，宁可少记不误记） */
function track(script) {
  if (track._on) return;
  track._on = true;
  const start = Date.now();
  process.on('exit', () => append({ start, end: Date.now(), script: String(script || path.basename(process.argv[1] || '')), pid: process.pid }));
}

function readLedger() {
  let raw = '';
  try { raw = fs.readFileSync(LEDGER, 'utf8'); } catch (_) { return []; }
  const out = [];
  for (const l of raw.split(/\r?\n/)) {
    if (!l.trim()) continue;
    try { const j = JSON.parse(l.replace(/^﻿/, '')); if (+j.start > 0 && +j.end >= +j.start) out.push({ start: +j.start, end: +j.end, script: String(j.script || '') }); } catch (_) {}
  }
  return out;
}
/* 账本超过 256KB 时只留最近两天 */
function prune(recs) {
  try {
    if (fs.statSync(LEDGER).size < 256 * 1024) return;
    const keep = recs.filter(r => r.end > Date.now() - KEEP_MS);
    fs.writeFileSync(LEDGER, keep.map(r => JSON.stringify(r)).join('\n') + (keep.length ? '\n' : ''), 'utf8');
  } catch (_) {}
}

/* 本轮内的检查用时：区间裁到本轮起点之后，取并集合计；另按脚本给明细（各自取并集） */
function roundUsage(recs, since, now) {
  const clip = recs.filter(r => r.end > since).map(r => ({ s: Math.max(r.start, since), e: Math.min(r.end, now || Infinity), script: r.script }))
    .filter(r => r.e > r.s);
  const union = list => {
    const a = list.slice().sort((x, y) => x.s - y.s);
    let tot = 0, cs = -1, ce = -1;
    for (const r of a) {
      if (r.s > ce) { if (ce > cs) tot += ce - cs; cs = r.s; ce = r.e; }
      else if (r.e > ce) ce = r.e;
    }
    if (ce > cs) tot += ce - cs;
    return tot;
  };
  const by = {};
  for (const r of clip) (by[r.script] = by[r.script] || []).push(r);
  const detail = Object.keys(by).map(k => ({ script: k, ms: union(by[k]), n: by[k].length })).sort((a, b) => b.ms - a.ms);
  return { ms: union(clip), detail };
}

/* 会话记录里用户上一条真消息的时间（排除工具结果、钩子回灌的 isMeta、后台任务通知） */
function isRealPrompt(j) {
  if (!j || j.type !== 'user' || j.isMeta || j.isSidechain) return false;
  const c = j.message && j.message.content;
  const txt = typeof c === 'string' ? c : Array.isArray(c) ? (c.some(x => x && x.type === 'tool_result') ? null : c.filter(x => x && x.type === 'text').map(x => x.text).join('\n')) : null;
  if (txt == null || !txt.trim()) return false;
  if (/^\s*<task-notification>/.test(txt)) return false;
  return true;
}
function roundStartFromTranscript(tp) {
  let fd, size;
  try { size = fs.statSync(tp).size; fd = fs.openSync(tp, 'r'); } catch (_) { return 0; }
  try {
    /* 从尾部往前按块读，找到最后一条真消息就停（会话记录可能几十 MB） */
    const CH = 1 << 20;
    let pos = size, carry = '';
    while (pos > 0) {
      const len = Math.min(CH, pos);
      pos -= len;
      const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, pos);
      const text = b.toString('utf8') + carry;
      const lines = text.split('\n');
      carry = pos > 0 ? lines.shift() : '';
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i];
        if (!l.includes('"user"')) continue;
        let j; try { j = JSON.parse(l); } catch (_) { continue; }
        if (isRealPrompt(j)) { const t = Date.parse(j.timestamp); return t > 0 ? t : 0; }
      }
    }
    if (carry) { try { const j = JSON.parse(carry); if (isRealPrompt(j)) return Date.parse(j.timestamp) || 0; } catch (_) {} }
  } catch (_) {} finally { try { fs.closeSync(fd); } catch (_) {} }
  return 0;
}

function readState() { try { const j = JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^﻿/, '')); return Array.isArray(j.warned) ? j.warned : []; } catch (_) { return []; } }

module.exports = { track, append, readLedger, roundUsage, roundStartFromTranscript, isRealPrompt, LEDGER, LIMIT_SEC };

if (require.main !== module) return;

const arg = process.argv[2];

if (arg === '--record') {
  const [s, e, ...name] = process.argv.slice(3);
  if (+s > 0 && +e >= +s) append({ start: +s, end: +e, script: name.join(' ') || '?' });
  process.exit(0);
}

if (arg === '--self-test') {
  require('./_tmp-sandbox');
  const os = require('os'), { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctb-st-'));
  const led = path.join(dir, 'ledger.jsonl'), st = path.join(dir, 'state.json'), tp = path.join(dir, 't.jsonl');
  let fail = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fail++; };
  const now = Date.now(), round = now - 10 * 60000;
  const iso = t => new Date(t).toISOString();
  /* 会话记录：老消息、本轮用户消息、之后的工具结果 / 钩子回灌 / 后台通知（都不算新一轮） */
  fs.writeFileSync(tp, [
    { type: 'user', timestamp: iso(now - 3600000), message: { role: 'user', content: '旧的一轮' } },
    { type: 'user', timestamp: iso(round), message: { role: 'user', content: [{ type: 'text', text: '本轮的要求' }] } },
    { type: 'assistant', timestamp: iso(round + 1000), message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] } },
    { type: 'user', timestamp: iso(round + 2000), message: { role: 'user', content: [{ type: 'tool_result', content: 'r' }] } },
    { type: 'user', isMeta: true, timestamp: iso(round + 3000), message: { role: 'user', content: 'Stop hook feedback:\nxx' } },
    { type: 'user', timestamp: iso(round + 4000), message: { role: 'user', content: '<task-notification>\n<task-id>1</task-id>' } },
  ].map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  ok(roundStartFromTranscript(tp) === round, '本轮起点 = 用户上一条真消息（工具结果、钩子回灌、后台通知都不算）');
  /* 并集：两段重叠 + 一段嵌套 + 一段在本轮之前（不算）+ 一段跨本轮起点（只算起点之后） */
  const recs = [
    { start: round + 60000, end: round + 120000, script: 'deliver-gate' },
    { start: round + 90000, end: round + 150000, script: 'deliverable-verify-gate' },
    { start: round + 100000, end: round + 110000, script: 'p.js render' },
    { start: round - 500000, end: round - 400000, script: 'old' },
    { start: round - 30000, end: round + 30000, script: 'cross' },
  ];
  const u = roundUsage(recs, round, now);
  ok(u.ms === 90000 + 30000, '本轮用时取并集：重叠和嵌套不重复算、本轮之前的不算、跨起点只算起点之后（得 ' + u.ms / 1000 + ' 秒，应为 120 秒）');
  /* 钩子整体：超限 → 退出码 2 + 提示；同一轮再收尾 → 放行；新一轮 → 重新算 */
  const env = extra => Object.assign({}, process.env, { CHECK_TIME_LEDGER: led, CHECK_TIME_STATE: st }, extra || {});
  const hook = (extra) => spawnSync(process.execPath, [__filename], { input: JSON.stringify({ session_id: 'st', transcript_path: tp }), env: env(extra), encoding: 'utf8' });
  fs.writeFileSync(led, '', 'utf8');
  spawnSync(process.execPath, [__filename, '--record', String(round + 1000), String(round + 31000), 'deliver-gate'], { env: env(), encoding: 'utf8' });
  let r = hook();
  ok(r.status === 0, '本轮检查 30 秒（未超 2 分钟）→ 放行');
  spawnSync(process.execPath, [__filename, '--record', String(round + 40000), String(round + 170000), 'deliverable-verify-gate'], { env: env(), encoding: 'utf8' });
  r = hook();
  ok(r.status === 2 && /本轮检查用时 160 秒，超过 2 分钟上限/.test(r.stderr), '本轮检查 160 秒 → 提示 AI 在回复里明写「本轮检查用时 160 秒，超过 2 分钟上限」');
  r = hook();
  ok(r.status === 0, '同一轮再收尾 → 不重复提示，放行');
  fs.writeFileSync(st, '{}', 'utf8');
  r = hook({ CHECK_TIME_BUDGET_SEC: '600' });
  ok(r.status === 0, '上限可用 CHECK_TIME_BUDGET_SEC 调整：设 600 秒、清掉已提示记录 → 160 秒不提示');
  r = hook();
  ok(r.status === 2, '同一状态下恢复默认 120 秒 → 照样提示（证明上一条是上限起作用，不是别的原因放行）');
  /* track()：子进程 require 后退出，账本多一行 */
  fs.writeFileSync(led, '', 'utf8');
  spawnSync(process.execPath, ['-e', 'require(' + JSON.stringify(__filename) + ').track("probe")'], { env: env(), encoding: 'utf8' });
  const got = readLedgerFrom(led);
  ok(got.length === 1 && got[0].script === 'probe' && got[0].end >= got[0].start, 'track()：脚本退出时自动记一行 {start,end,script}');
  /* 没有会话记录 → 静默放行 */
  r = spawnSync(process.execPath, [__filename], { input: '{}', env: env(), encoding: 'utf8' });
  ok(r.status === 0, '钩子没给会话记录 → 放行');
  console.log(fail ? '❌ 本轮检查用时上限自测 ' + fail + ' 项未过' : '✅ 本轮检查用时上限自测全过');
  process.exit(fail ? 1 : 0);
}
function readLedgerFrom(f) { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l)); } catch (_) { return []; } }

/* ── Stop 钩子模式 ── */
let input = '';
try { input = fs.readFileSync(0, 'utf8'); } catch (_) {}
let hk = {};
try { hk = JSON.parse(input.replace(/^﻿/, '') || '{}'); } catch (_) { hk = {}; }
const tp = hk.transcript_path;
if (!tp || !fs.existsSync(tp)) process.exit(0);
const since = roundStartFromTranscript(tp);
if (!since) process.exit(0);
const recs = readLedger();
prune(recs);
const u = roundUsage(recs, since, Date.now());
const sec = Math.round(u.ms / 1000);
if (sec <= LIMIT_SEC) process.exit(0);
const key = String(hk.session_id || '') + '|' + since;
const warned = readState();
if (warned.includes(key)) process.exit(0);
try { fs.writeFileSync(STATE, JSON.stringify({ warned: warned.concat(key).slice(-50), at: new Date().toISOString() }), 'utf8'); } catch (_) {}
const limTxt = LIMIT_SEC % 60 === 0 ? (LIMIT_SEC / 60) + ' 分钟' : LIMIT_SEC + ' 秒';
const det = u.detail.slice(0, 6).map(d => '     · ' + d.script + '：' + Math.round(d.ms / 1000) + ' 秒（' + d.n + ' 次）').join('\n');
console.error(
`⏱ 本轮检查用时 ${sec} 秒，超过 ${limTxt}上限（自用户上一条消息起合计，同时在跑的只算一次）：
${det}

  请在给用户的回复里原样写明一句：「本轮检查用时 ${sec} 秒，超过 ${limTxt}上限」，并简要说明为什么花了这么久。
  以后同类改动先想清楚只验改动的那部分：总闸用 --only-changed、交付件用 -Quick 增量；已全绿且没改动的检查会自动跳过，不要加 --force 重跑。
  （这只是提示，不拦收工；本轮只提示这一次。上限可用环境变量 CHECK_TIME_BUDGET_SEC 调整。）`);
process.exit(2);
