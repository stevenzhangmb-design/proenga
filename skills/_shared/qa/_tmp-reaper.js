#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   临时文件清道夫 · _tmp-reaper.js（2026-12-04 建·用户明令「时刻删除」）
   ────────────────────────────────────────────────────────────────────────
   为什么要有它：
     原来只有 _tmp-sandbox.js，它只删【工具自己建的 run-<pid>-* 目录】。
     可 AI 在干活时会直接往临时根里写截图、中间 HTML、版本快照、一次性脚本，
     这些不叫 run-*，于是【没有任何东西会清它们】。实测一台机器堆到：
       临时根 2.3GB / 11000 个文件（63 个大 HTML 995MB、4222 张截图 348MB）
       RPA 浏览器档案 4.4GB / 66 个目录（按端口号建，端口一换就新建，只有 3 个在用）
     而 ㊼闸只静态扫代码（查工具有没有接沙盒），从来不看磁盘实际堆了多少，所以一直是绿的。
     用户的要求原话：「我不希望安装了 proenga 智能体后，电脑的空间越来越小，我要求，时刻删除！」

   它清三样（都有保护，绝不碰用户的真东西）：
     ① 临时根里超过宽限期没动过的文件和目录 + 进程已不在的 run-* 目录
     ② RPA 浏览器档案 rpa-profiles/rpa-chrome-*：只留最近 N 个（登录态要留着，不能全删）
     ③ 更新备份 proenga-备份-*：只留最近 1 个

   为什么宽限期不是 0（这点必须说清楚，不是打折扣）：
     同一轮工作里前一步写的图／中间文件，后一步要读。宽限期设 0 等于边写边删，活干不成。
     宽限期的作用不是「留着」，是「别删正在用的」——Stop 钩子每轮收工都跑一次，
     所以机器上任何时刻只会存在最近这点时间的临时文件，不会越积越多，这就是「时刻删除」的工程落法。
     嫌久可以改小：在仓库根 .proenga-tmp 的第二行写分钟数，例如写 5 就是 5 分钟。

   §2026-12-07 用户明令「用完第一时间自动删，不能占用户硬盘空间」，这里做了三件：
     ① 默认宽限期 30 分钟 → 10 分钟（仍够一轮工作里前后两步接得上，又把驻留时间砍掉三分之二）；
     ② 工具自己的 run-* 目录不受宽限期约束：进程一结束就删，这部分在 _tmp-sandbox.js 里已是「立刻」；
     ③ 清完若临时根空了，连根目录一起删，不留空壳。
     真正占空间的大头是下面第 ② 项 RPA 浏览器登录档案（实测一台机器 4.4GB）：它是故意留的，
     删掉以后每次抓真系统都要重新登录并过验证码。所以只留最近 KEEP_PROFILES 个，不全删；
     要不要连这个也清光，属于「省空间」和「免重复登录」的取舍，由用户定。

   用法：
     node _tmp-reaper.js                 清理（静默，只在真清掉东西时才输出一行）
     node _tmp-reaper.js --report        只看不删，打印各处占用
     node _tmp-reaper.js --all           忽略宽限期，临时根全清（收工时确定不再用了才用）
     node _tmp-reaper.js --minutes 10    本次用 10 分钟宽限期
     node _tmp-reaper.js --dry-run       整条流程照走但一个文件都不删（检查工具用它冒烟）
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path');
const { tmpRoot, dropRootIfEmpty } = require('./_tmp-root');

const argv = process.argv.slice(2);
const REPORT = argv.includes('--report');
const ALL = argv.includes('--all');
const DRY = argv.includes('--dry-run');   // 只跑流程不删东西（冒烟检查用，防止检查自己把别处正在用的文件清掉）
const KEEP_PROFILES = 3;              // RPA 浏览器档案留最近几个（登录态在里面，不能全删）
const KEEP_BACKUPS = 1;               // 更新备份留最近几个
const DEFAULT_MINUTES = 10;           // §2026-12-07 用户明令「用完第一时间删」：30 → 10

/* 宽限期：命令行 --minutes > .proenga-tmp 第二行 > 默认 30 分钟 */
function graceMinutes() {
  const i = argv.indexOf('--minutes');
  if (i >= 0 && +argv[i + 1] >= 0) return +argv[i + 1];
  try {
    const line2 = fs.readFileSync(path.join(__dirname, '..', '..', '..', '.proenga-tmp'), 'utf8')
      .replace(/^﻿/, '').split(/\r?\n/)[1];
    if (line2 && +line2.trim() >= 0) return +line2.trim();
  } catch (_) {}
  return DEFAULT_MINUTES;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/* 算目录大小。超过 maxFiles 个文件就停下来估算，避免清道夫自己把机器拖慢 */
function sizeOf(p, budget = { n: 0 }) {
  let total = 0;
  let st; try { st = fs.lstatSync(p); } catch (_) { return 0; }
  if (!st.isDirectory()) { budget.n++; return st.size; }
  let names = []; try { names = fs.readdirSync(p); } catch (_) { return 0; }
  for (const n of names) { if (budget.n > 60000) break; total += sizeOf(path.join(p, n), budget); }
  return total;
}

function rm(p) {
  if (DRY) return true;                // --dry-run：整条流程照走、一个文件都不删（给冒烟检查用）
  try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 }); return true; }
  catch (_) { return false; }          // 被进程锁住的下次再清，不报错不中断
}

const MB = b => (b / 1024 / 1024);

/* ① 临时根 ───────────────────────────────────────────────────────────── */
function reapTmpRoot(graceMs) {
  const root = tmpRoot();
  let names = []; try { names = fs.readdirSync(root); } catch (_) { return { freed: 0, n: 0, root }; }
  const now = Date.now();
  let freed = 0, n = 0;
  for (const name of names) {
    const p = path.join(root, name);
    let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
    const runPid = /^run-(\d+)-/.exec(name);
    /* run-* 目录：进程还活着就留着（它正在用），进程没了立刻删，不看时间 */
    if (runPid) { if (alive(+runPid[1])) continue; }
    else if (!ALL && now - st.mtimeMs < graceMs) continue;   // 还在宽限期内 = 可能正在用
    const sz = sizeOf(p);
    if (rm(p)) { freed += sz; n++; }
  }
  return { freed, n, root };
}

/* ② RPA 浏览器档案 ──────────────────────────────────────────────────── */
function profilesDir() {
  /* 跟 rpa/launch.js 同一个约定：仓库父目录下的 rpa-profiles */
  return path.join(path.resolve(__dirname, '..', '..', '..', '..'), 'rpa-profiles');
}
function reapProfiles(graceMs) {
  const dir = profilesDir();
  let names = []; try { names = fs.readdirSync(dir); } catch (_) { return { freed: 0, n: 0, dir, kept: 0 }; }
  const items = names.filter(x => /^rpa-chrome-/.test(x)).map(x => {
    const p = path.join(dir, x);
    let m = 0; try { m = fs.lstatSync(p).mtimeMs; } catch (_) {}
    return { p, name: x, m };
  }).sort((a, b) => b.m - a.m);
  const now = Date.now();
  let freed = 0, n = 0;
  items.forEach((it, i) => {
    if (i < KEEP_PROFILES) return;                     // 最近 N 个留着（登录态）
    if (now - it.m < graceMs) return;                  // 刚动过的也留着（可能正开着）
    const sz = sizeOf(it.p);
    if (rm(it.p)) { freed += sz; n++; }
  });
  return { freed, n, dir, kept: Math.min(items.length, KEEP_PROFILES), total: items.length };
}

/* ③ 更新备份 ────────────────────────────────────────────────────────── */
function reapBackups() {
  /* update-proenga.ps1 把备份放在【包目录的父目录】下，名字形如 proenga-备份-20261204-132800 */
  const parent = path.resolve(__dirname, '..', '..', '..', '..');
  let names = []; try { names = fs.readdirSync(parent); } catch (_) { return { freed: 0, n: 0 }; }
  const items = names.filter(x => /备份-\d{8}-\d{6}$/.test(x) || /^proenga-backup-\d/.test(x))
    .map(x => { const p = path.join(parent, x); let m = 0, d = false;
      try { const st = fs.lstatSync(p); m = st.mtimeMs; d = st.isDirectory(); } catch (_) {}
      return { p, m, d }; })
    .filter(x => x.d).sort((a, b) => b.m - a.m);
  let freed = 0, n = 0;
  items.slice(KEEP_BACKUPS).forEach(it => { const sz = sizeOf(it.p); if (rm(it.p)) { freed += sz; n++; } });
  return { freed, n, kept: Math.min(items.length, KEEP_BACKUPS), total: items.length };
}

/* ── 跑 ───────────────────────────────────────────────────────────────── */
const grace = graceMinutes();
const root = tmpRoot();        // 两条分支都要用（2026-12-07：原先只在 --report 分支里取，正常清理路径上是未定义的）
if (REPORT) {
  const pdir = profilesDir();
  console.log('临时根      ' + root + '：' + MB(sizeOf(root)).toFixed(1) + ' MB');
  console.log('RPA 档案    ' + pdir + '：' + MB(sizeOf(pdir)).toFixed(1) + ' MB');
  console.log('宽限期      ' + grace + ' 分钟（改仓库根 .proenga-tmp 第二行可调）');
  process.exit(0);
}
const graceMs = grace * 60 * 1000;
const a = reapTmpRoot(graceMs), b = reapProfiles(graceMs), c = reapBackups();
const freed = a.freed + b.freed + c.freed, n = a.n + b.n + c.n;
if (n) {
  const bits = [];
  if (a.n) bits.push('临时文件 ' + a.n + ' 项');
  if (b.n) bits.push('RPA 旧浏览器档案 ' + b.n + ' 个（留最近 ' + b.kept + ' 个）');
  if (c.n) bits.push('旧更新备份 ' + c.n + ' 个（留最近 ' + c.kept + ' 个）');
  console.log('🧹 已清理 ' + bits.join('、') + '，释放 ' + MB(freed).toFixed(0) + ' MB');
}
if (!DRY) dropRootIfEmpty(root);   // §2026-12-07 清完空了连根删，不留空壳目录（--dry-run 下也不删）
process.exit(0);
