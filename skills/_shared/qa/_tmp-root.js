/* 临时目录根 · _tmp-root.js（取根·不删东西）
   根目录按这个顺序定：环境变量 PROENGA_TMP > 仓库根 .proenga-tmp 文件第一行（自己写的路径·不进版本库）
   > 操作系统自带的临时目录下的 proenga 子目录。

   §2026-12-07 用户明令「不要默认替用户挑盘」。原来首次运行会扫一遍本地硬盘、挑非系统盘里剩余空间
   最大的那个，自己在人家盘根目录建 proenga-temp 并把结果记进配置。这是替用户决定往哪个盘写东西，不行。
   中途试过「放工具包自己目录下」，跑完发现不够好，三条理由：
     ① 工具包本身很可能就装在系统盘，等于没解决「别占系统盘」；
     ② 临时垃圾混进代码目录，杀毒软件和编辑器会扫它、索引它，项目内搜索会搜出一堆临时文件，
        点验用的浏览器还会把自己的缓存往这儿写，哪次没清净就留在源码树里了；
     ③ 企业电脑可能把包装在只读目录，还得绕回系统临时目录。
   最后定在操作系统自带的临时目录：这是所有软件的通行做法，系统自己还会兜底清理（双保险），
   不碰用户任何一个自定义位置，也不往代码目录里写东西。
   **占不占硬盘空间取决于删不删干净，不取决于挑哪个盘**——只要用完就删净，放哪儿都不占地方；
   删不净的话，放哪个盘都会越积越多（实测一台机器堆到 2.3GB 就是这么来的）。
   谁要坚持不往系统盘写，在仓库根 .proenga-tmp 第一行写上自己的路径即可——由他自己决定，不是我们替他挑。

   §2026-12-07 用户明令「用完第一时间自动删，不能占用户硬盘空间」：配套改在 _tmp-sandbox.js 与 _tmp-reaper.js——
   进程一结束就清掉它留下的目录（不等宽限期），根目录空了连根一起删，不留空壳。

   配置里写的路径万一用不了（换了机器、整个文件夹拷过来、移动硬盘拔了），不再直接抛错让所有工具崩，
   自动回落到系统临时目录。
   要「用完自动删」的工具引 _tmp-sandbox.js；要长期保留的（RPA 登录态浏览器档案）只引本文件取根。 */
const fs = require('fs'), path = require('path'), os = require('os');
const REPO = path.join(__dirname, '..', '..', '..');
const CONF = path.join(REPO, '.proenga-tmp');
const SYSTMP = path.join(os.tmpdir(), 'proenga');      // 不挑盘：走操作系统自带的临时目录

function usable(dir) {
  if (!dir) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const t = path.join(dir, '.w' + process.pid);
    fs.writeFileSync(t, ''); fs.unlinkSync(t);
    return true;
  } catch (_) { return false; }
}

function tmpRoot() {
  const tries = [];
  if (process.env.PROENGA_TMP) tries.push(process.env.PROENGA_TMP);
  try { const c = fs.readFileSync(CONF, 'utf8').replace(/^﻿/, '').split(/\r?\n/)[0].trim(); if (c) tries.push(c); } catch (_) {}
  tries.push(SYSTMP);
  for (const r of tries) if (usable(r)) return r;
  /* 连系统临时目录都写不进：没有可退的地方了，让调用方看到真实原因，而不是静默写到别处 */
  throw new Error('临时目录都写不进：' + tries.join(' / ') + '。在仓库根 .proenga-tmp 第一行写一个可写路径即可。');
}

/* 根目录空了就连根删掉，不留空壳占位（§2026-12-07「用完第一时间删」）。
   系统临时目录下的 proenga 也一样删——它是我们建的，不是系统的，删掉不影响别人。 */
function dropRootIfEmpty(root) {
  try {
    if (!root) return;
    /* 必须用非递归删除（2026-12-07 当场踩到的并发事故）：
       原来写的是「先 readdir 看空不空，空就递归删」。多个检查工具并行跑时，
       A 刚看到空目录、B 这一瞬间在里面建了自己的工作目录，A 的递归删除就把 B 正在用的文件一起删了
       ——当时表现成另一道闸突然读不到页面内容、连红三项。
       非递归删除遇到非空目录会直接失败，这正是我们要的：宁可不删，也不能删掉别人正在用的。 */
    fs.rmdirSync(root);
  } catch (_) {}        // 非空 / 不存在 / 被占用，都跳过，下次再说
}

module.exports = { tmpRoot, dropRootIfEmpty, systemTmpRoot: SYSTMP };
