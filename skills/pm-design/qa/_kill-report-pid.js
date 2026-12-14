#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   结束旧的后台体检 · _kill-report-pid.js（2026-12-14）
   ────────────────────────────────────────────────────────────────────────
   为什么：rebuild-deliverable.ps1 -Quick 每次都在后台开一轮全量体检，报告第一行写
     「RUNNING 时间 pid=<后台进程号> …」。连续重建几次，旧的那几轮还在跑——
     几轮体检叠在一起抢机器、互相拖慢，最后谁先写报告还说不准（旧的一轮可能把新一轮的结果盖掉）。
   做什么：重建交付件前调用本脚本。报告第一行是 RUNNING 且带 pid 时，
     只结束【那个 pid 及其子进程】（Windows：taskkill /T；其它系统：结束进程组），然后在报告里写明已被新的重建取代。
   防误杀：
     · 只认报告里记录的那一个 pid，不按名字批量杀；
     · 结束前核对这个 pid 的命令行确实是后台体检脚本（含 _deliv_bg_）——
       进程号会被系统回收复用，旧 pid 现在可能是别的程序，对不上就一个都不动；
     · 报告不是 RUNNING（PASS / FAIL / SKIPPED）、没有 pid、进程已经不在 → 什么都不做。
   用法：
     node _kill-report-pid.js <交付件>.gate-report.txt     结束旧的后台体检（若有）
     node _kill-report-pid.js --self-test                  自测（交付总闸登记）
   退出码恒为 0（这一步失败不该挡住重建），结果打印一行。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs'), path = require('path');
const { execFileSync, spawn } = require('child_process');

const MARK = '_deliv_bg_';     // rebuild-deliverable.ps1 写的后台脚本文件名前缀

function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function cmdlineOf(pid) {
  try {
    if (process.platform === 'win32') {
      return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        "(Get-CimInstance Win32_Process -Filter \"ProcessId=" + (+pid) + "\").CommandLine"],
        { encoding: 'utf8', timeout: 20000, windowsHide: true }).trim();
    }
    return execFileSync('ps', ['-o', 'args=', '-p', String(+pid)], { encoding: 'utf8', timeout: 10000 }).trim();
  } catch (_) { return ''; }
}

function killTree(pid) {
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (_) {}
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch (_) { try { process.kill(pid, 'SIGKILL'); } catch (_) {} }
  }
}

/* 返回 { killed:bool, pid, why } */
function stopOld(report) {
  let s = '';
  try { s = fs.readFileSync(report, 'utf8').replace(/^\uFEFF/, ''); } catch (_) { return { killed: false, why: '没有报告，不用结束' }; }
  const first = (s.split(/\r?\n/)[0] || '').trim();
  if (!/^RUNNING\b/.test(first)) return { killed: false, why: '上一轮后台体检不在跑（' + (first.split(' ')[0] || '空') + '）' };
  const m = /\bpid=(\d+)/.exec(first);
  if (!m) return { killed: false, why: '报告是 RUNNING 但没记进程号，不动' };
  const pid = +m[1];
  if (pid === process.pid || pid === process.ppid) return { killed: false, pid, why: '报告里的进程号是自己，不动' };
  if (!alive(pid)) return { killed: false, pid, why: '上一轮后台体检（pid ' + pid + '）已经不在了' };
  const cmd = cmdlineOf(pid);
  if (!cmd.includes(MARK)) return { killed: false, pid, why: 'pid ' + pid + ' 现在不是后台体检进程（进程号已被别的程序复用），不动' };
  killTree(pid);
  for (let i = 0; i < 25 && alive(pid); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  const ok = !alive(pid);
  if (ok) {
    try {
      const t = new Date().toTimeString().slice(0, 8);
      fs.writeFileSync(report, 'CANCELLED ' + t + ' 上一轮后台体检（pid ' + pid + '）已结束：被新的重建取代，以新一轮的报告为准', 'utf8');
    } catch (_) {}
  }
  return { killed: ok, pid, why: ok ? '已结束上一轮还在跑的后台体检（pid ' + pid + ' 及其子进程）' : '想结束 pid ' + pid + ' 但没结束掉' };
}

module.exports = { stopOld };

/* ════════ 自测：造一个"假后台体检"（命令行带 _deliv_bg_，下面挂一个子进程）+ 一个无关进程 ════════ */
async function selfTest() {
  const os = require('os');
  let root; try { root = require('../../_shared/qa/_tmp-root').tmpRoot(); } catch (_) { root = os.tmpdir(); }
  const dir = fs.mkdtempSync(path.join(root, 'krp-selftest-'));
  const bad = [];
  const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) bad.push(m); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const procs = [];
  try {
    const rep = path.join(dir, 'x.html.gate-report.txt');
    const kidFile = path.join(dir, 'kid.pid');
    /* 假后台体检：node 跑一个文件名带 _deliv_bg_ 的脚本，脚本再起一个子进程并把子进程 pid 写下来 */
    const fakeBg = path.join(dir, '_deliv_bg_selftest.js');
    fs.writeFileSync(fakeBg, "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(" + JSON.stringify(kidFile) + ",String(c.pid));setInterval(()=>{},1000);");
    const bg = spawn(process.execPath, [fakeBg], { stdio: 'ignore', detached: process.platform !== 'win32' }); procs.push(bg.pid);
    const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }); procs.push(other.pid);
    for (let i = 0; i < 50 && !fs.existsSync(kidFile); i++) await sleep(100);
    const kid = +fs.readFileSync(kidFile, 'utf8'); procs.push(kid);

    // 1 报告 PASS → 不动
    fs.writeFileSync(rep, 'PASS 12:00:00 通过', 'utf8');
    ok(!stopOld(rep).killed && alive(bg.pid), '报告是 PASS → 什么都不动');
    // 2 报告 RUNNING 但 pid 指向无关进程（模拟进程号被复用）→ 不动
    fs.writeFileSync(rep, 'RUNNING 12:00:00 pid=' + other.pid + ' 后台检查进行中', 'utf8');
    ok(!stopOld(rep).killed && alive(other.pid), 'pid 已被别的程序复用（命令行不是后台体检）→ 不误杀');
    // 3 报告 RUNNING、pid 已不在 → 不动
    fs.writeFileSync(rep, 'RUNNING 12:00:00 pid=999999 后台检查进行中', 'utf8');
    ok(!stopOld(rep).killed, 'pid 已经不在 → 什么都不做');
    // 4 报告 RUNNING、pid 是假后台体检 → 结束它和子进程，无关进程还活着，报告改成 CANCELLED
    fs.writeFileSync(rep, '\uFEFFRUNNING 12:00:00 pid=' + bg.pid + ' 后台检查进行中', 'utf8');   // 带 BOM（PowerShell 写的报告常带）
    const r = stopOld(rep);
    await sleep(500);
    ok(r.killed && !alive(bg.pid), '报告里记录的后台体检进程被结束');
    ok(!alive(kid), '它的子进程（逐页自检、浏览器）一起结束');
    ok(alive(other.pid), '别的进程一个没碰');
    ok(/^CANCELLED /.test(fs.readFileSync(rep, 'utf8')), '报告第一行改成 CANCELLED，写明被新的重建取代');
    // 5 rebuild-deliverable.ps1 在开新一轮之前调用了本脚本
    const ps1 = fs.readFileSync(path.join(__dirname, '..', 'rebuild-deliverable.ps1'), 'utf8');
    const iKill = ps1.indexOf('_kill-report-pid.js'), iBg = ps1.indexOf("Start-Process powershell");
    ok(iKill > 0 && iBg > 0 && iKill < iBg, 'rebuild-deliverable.ps1 开新的后台体检之前先结束旧的');
  } catch (e) { bad.push('自测异常：' + e.message); console.log('  ✗ 自测异常：' + e.stack); }
  finally {
    for (const p of procs) if (p && alive(p)) killTree(p);
    await sleep(300);
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) {}
  }
  console.log(bad.length ? '❌ 结束旧后台体检自测未过（' + bad.length + ' 项）' : '✅ 结束旧后台体检自测通过');
  return bad.length ? 1 : 0;
}

if (require.main === module) {
  const a = process.argv.slice(2);
  if (a.includes('--self-test')) { selfTest().then(c => process.exit(c)); }
  else if (!a[0]) { console.log('用法: node _kill-report-pid.js <交付件>.gate-report.txt | --self-test'); process.exit(0); }
  else { const r = stopOld(a[0]); console.log('   ' + r.why); process.exit(0); }
}
