#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   生成正文用的序号小图 · make-num-icons.js
   （2026-12-10 用户明令：「序号样式，可以做到和截图的样式保持一模一样吗？」）
   ────────────────────────────────────────────────────────────────────────
   为什么要出图，而不是直接用 ①②③ 或 ❶❷❸ 这些字符：
     字符的长相由字体决定。空心圈字符（①）永远是空心的；换成实心圆字符（❶）
     文件里是对的，可渲染时字体一回退又变回空心——同一份文件在 Word、PDF、
     不同机器上长相不一样，始终做不到「和配图上的圆圈一模一样」。
     出成图片就没有这个问题：图里是什么，到哪儿都是什么。

   怎么保证和配图一致：
     配图上的序号是 skills/rpa/mark.js 画的，样式是 38px 圆、白底、2px #FF3B30 圆环、
     25px 同色粗体字（2026-12-11 用户按 某跨境电商 ERP 帮助中心的画法定的）。这里照抄同一套参数，用同一个浏览器渲染后截图，
     所以两边出自同一套画法，不是「调到看起来差不多」。

   用法：node make-num-icons.js <输出目录> [个数，默认 20] [颜色，默认 FF3B30] [端口]
   产物：<输出目录>/num-01.png … num-20.png（透明底，正文里行内插）
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
require('../_shared/qa/_tmp-sandbox');
const fs = require('fs');
const path = require('path');

const 出目录 = process.argv[2];
const 个数 = Math.min(20, Math.max(1, +(process.argv[3] || 20)));
const 色 = '#' + (process.argv[4] || 'FF3B30').replace(/^#/, '');
const 端口 = process.argv[5] || process.env.ICON_CDP_PORT || '9755';

if (!出目录) {
  console.log('用法: node make-num-icons.js <输出目录> [个数=20] [颜色=FF3B30] [端口]');
  process.exit(2);
}
fs.mkdirSync(出目录, { recursive: true });

let connect;
try { ({ connect } = require('../rpa/_cdp.js')); }
catch (e) { console.log('❌ 找不到 skills/rpa/_cdp.js：' + e.message); process.exit(2); }

/* 和 mark.js 画序号用的是同一套参数，改这里要连那边一起改，否则两边会不一样 */
/* 白底 + 彩色圆环 + 同色数字（2026-12-10 用户定，依据两家帮助中心的实际画法）。
   这组参数要和 mark.js 画配图序号的保持一致，改一边就要改另一边，否则正文和图上又对不上。 */
const 圆直径 = 38, 字号 = 25, 字重 = 700;
const 倍数 = 4;          // 按 4 倍渲染再缩进文档，避免放大后发虚

(async () => {
  let cdp;
  try { cdp = await connect(端口); }
  catch (e) {
    console.log('❌ 调试端口 ' + 端口 + ' 上没有浏览器。先用 skills/rpa/launch.js 开一个：' + e.message);
    process.exit(2);
  }

  const 圈 = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
  const 页 = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;padding:0;background:transparent}
.n{width:${圆直径 * 倍数}px;height:${圆直径 * 倍数}px;line-height:${(圆直径 - 4) * 倍数}px;
   text-align:center;border-radius:50%;background:#fff;
   border:${2 * 倍数}px solid ${色};box-sizing:border-box;color:${色};
   font-size:${(字号 - 1) * 倍数}px;font-weight:${字重};
   font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}</style>
</head><body><div class="n" id="n"></div></body></html>`);

  try { await cdp.send('Page.bringToFront'); } catch (_) {}   // 窗口不在前台时截图会卡住
  await cdp.send('Page.navigate', { url: 页 });
  await new Promise(r => setTimeout(r, 1200));

  let 出了 = 0;
  for (let i = 1; i <= 个数; i++) {
    await cdp.evalv(`(function(){document.getElementById('n').textContent=${JSON.stringify(String(i))};return 1})()`);
    await new Promise(r => setTimeout(r, 120));
    const { result } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: 圆直径 * 倍数, height: 圆直径 * 倍数, scale: 1 },
    });
    const 文件 = path.join(出目录, 'num-' + String(i).padStart(2, '0') + '.png');
    fs.writeFileSync(文件, Buffer.from(result.data, 'base64'));
    出了++;
  }
  try { cdp.close(); } catch (_) {}
  console.log('已生成 ' + 出了 + ' 个序号小图 → ' + 出目录 + '（' + 圆直径 + 'px 圆、白底、' + 色 + ' 圆环与同色数字，和配图上的序号同一套画法）');
  console.log('对应关系：num-01.png = ' + 圈.charAt(0) + '，num-02.png = ' + 圈.charAt(1) + '，以此类推');
  process.exit(0);
})().catch(e => { console.log('❌ 生成失败：' + e.message); process.exit(1); });
