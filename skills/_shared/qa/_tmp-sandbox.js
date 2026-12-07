/* 临时目录沙盒 · _tmp-sandbox.js（2026-10-27 根治：检查工具残留把 C 盘 Temp 撑满约 150GB·1467 个目录）
   用法：工具文件顶部 require 一行即可，原有的 os.tmpdir() / mkdtempSync 写法一个字不用改。
     ① 本进程专属目录 <根>/run-<pid>-<随机>，并把 TEMP/TMP/TMPDIR 指过去
        → os.tmpdir()、它开的后台浏览器（Chrome 自己的 scoped_dir 等）全落进这里；
     ② 进程退出（含 Ctrl+C）整目录删掉；
     ③ 启动时顺手清掉【进程已不在】的旧 run-* 目录（被超时强杀、文件被浏览器锁住没删成的，下次兜底）。
   根目录见 _tmp-root.js（没写配置 = 工具包自己目录下的 .tmp，不占用户别的盘）。
   铁律见 skills/_shared/fix-and-upstream-protocol.md「临时文件铁律」。

   §2026-12-07 用户明令「用完第一时间自动删，不能占用户硬盘空间」，这里补三件：
     ④ 退出时清完自己的目录，顺手再 sweep 一遍（同批并发跑的工具先退的那个帮后退的兜底）；
     ⑤ 根目录空了连根删掉，不留空壳目录占位；
     ⑥ 非正常退出（未捕获异常）也走同一套清理，不再只靠 exit 事件。 */
const fs = require('fs'), path = require('path');
const { tmpRoot, dropRootIfEmpty } = require('./_tmp-root');

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function sweep(root) {
  let names = [];
  try { names = fs.readdirSync(root); } catch (_) { return; }
  for (const n of names) {
    const m = /^run-(\d+)-/.exec(n);
    if (!m || alive(+m[1])) continue;
    try { fs.rmSync(path.join(root, n), { recursive: true, force: true }); } catch (_) {}
  }
}

let dir = null;
function enter() {
  if (dir) return dir;
  const root = tmpRoot();
  process.env.PROENGA_TMP = root;                 // 子进程沿用同一个根
  sweep(root);
  dir = fs.mkdtempSync(path.join(root, 'run-' + process.pid + '-'));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = dir;
  let cleaned = false;
  /* 用完第一时间删：只删【自己这一个目录】，然后试着把空了的根目录收掉。
     ⚠️ 退出时不许再去扫别人留下的目录（2026-12-07 踩过）：多个检查工具并行跑时，
     谁退出谁顺手清别人，判断「那个进程还在不在」有竞态窗口，会把别人正在用的删掉。
     别人留下的交给收工时的清道夫——它是串行跑的，那时没人在用。 */
  const clean = () => {
    if (cleaned) return; cleaned = true;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (_) {}
    dropRootIfEmpty(root);   // 非递归，非空自动跳过，不会误删并行进程的目录
  };
  process.on('exit', clean);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
    try { process.once(sig, () => { clean(); process.exit(130); }); } catch (_) {}
  }
  /* 崩了也要删（原来只挂 exit，未捕获异常时 Node 先打栈再退，某些路径下清理跑不到） */
  process.on('uncaughtException', e => { clean(); throw e; });
  return dir;
}

enter();
module.exports = { tmpRoot, sandboxDir: () => dir, sweep };
