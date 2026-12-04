#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   setlang.js · 自己找到页面的语言入口并切到指定语言
   ────────────────────────────────────────────────────────────────────────
   2026-12-03 建（用户明令：让切什么语言就切什么语言，自己检索入口）。

   为什么要有：抓真系统、写操作手册、做 1:1 复刻时，界面语言必须是指定的那一种
   （手册只放中文界面、抓字段名要以中文为准）。以前这一步靠人去点，或者靠我
   每次现找坐标——换个站就得重来一遍。

   怎么找入口（从最可靠到最兜底，依次尝试）：
     ① 元素自己的文字就是某个语言名：中文 / English / Português / Español …
     ② class / id / aria-label 里带 lang、locale、language、i18n
     ③ 地球图标（svg 里常见的 globe / earth / world 命名）
   找到后【真实鼠标】点开，在弹出层里找目标语言再点一次 —— 合成 click 很多
   站不认（同 type.js 的教训），所以全程走 CDP Input.dispatchMouseEvent。

   怎么确认真的切了：记下切换前的页面文字摘要，点完等页面重渲染，
   再比一次。文字没变就如实报没切成功，不假装成功。

   用法：
     node setlang.js <port> <目标语言>
     node setlang.js 9222 中文
     node setlang.js 9222 English
     node setlang.js 9222 Português
   目标语言可以只写一部分（Portug 能匹配到 Português），大小写不敏感。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
try { require('../_shared/qa/_tmp-sandbox'); } catch (_) {}
const { connect } = require('./_cdp');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const port = process.argv[2] || 9222;
const want = (process.argv[3] || '').trim();
if (!want) { console.error('用法: node setlang.js <port> <目标语言>  例: node setlang.js 9222 中文'); process.exit(2); }

/* 常见语言名，用来认出"这个元素是语言入口" */
const LANGS = '中文|简体|繁體|English|Português|Portugues|Español|Espanol|日本語|한국어|Français|Deutsch|Italiano|Русский|العربية|ไทย|Tiếng Việt';

const FIND_ENTRY = `(function(){
  var out=[],seen=[];
  var vis=function(e){var r=e.getBoundingClientRect();var s=getComputedStyle(e);
    return r.width>0&&r.height>0&&r.width<420&&s.visibility!=='hidden'&&s.display!=='none'&&r.top<260;};
  var txt=function(e){return (e.textContent||'').replace(/\\s+/g,' ').trim();};
  var push=function(e,why,score){
    if(seen.indexOf(e)>=0) return; seen.push(e);
    var r=e.getBoundingClientRect();
    out.push({why:why,score:score,t:txt(e).slice(0,30),
      x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)});
  };
  var re=new RegExp('^(' + ${JSON.stringify(LANGS)} + ')', 'i');
  /* ① 文字本身就是语言名 */
  [].slice.call(document.querySelectorAll('div,span,a,button,li,label')).forEach(function(e){
    if(!vis(e)) return;
    var t=txt(e);
    if(t.length<=14 && re.test(t) && e.querySelectorAll('div,span,a,button,li').length<=2) push(e,'文字是语言名',100);
  });
  /* ② class/id/aria 带 lang 等关键词 */
  [].slice.call(document.querySelectorAll('[class*=lang i],[class*=locale i],[class*=language i],[class*=i18n i],[id*=lang i],[aria-label*=lang i]')).forEach(function(e){
    if(vis(e)) push(e,'类名含 lang/locale',80);
  });
  /* ③ 地球图标 */
  [].slice.call(document.querySelectorAll('svg,i,img')).forEach(function(e){
    var k=((e.className&&e.className.baseVal!==undefined?e.className.baseVal:String(e.className||''))+' '+(e.getAttribute('class')||'')+' '+(e.getAttribute('src')||'')).toLowerCase();
    if(/globe|earth|world|language|translate/.test(k)&&vis(e)){
      var host=e.closest('button,a,div,span')||e; push(host,'地球图标',60);
    }
  });
  out.sort(function(a,b){return b.score-a.score||b.x-a.x;});
  return JSON.stringify(out.slice(0,8));
})()`;

const FIND_OPTION = w => `(function(){
  var want=${JSON.stringify(w)}.toLowerCase();
  var hit=[];
  var vis=function(e){var r=e.getBoundingClientRect();var s=getComputedStyle(e);
    return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';};
  [].slice.call(document.querySelectorAll('li,div,span,a,button,.el-dropdown-menu__item,.el-select-dropdown__item,[role=option],[role=menuitem]')).forEach(function(e){
    if(!vis(e)) return;
    var t=(e.textContent||'').replace(/\\s+/g,' ').trim();
    if(t.length>24) return;
    if(t.toLowerCase().indexOf(want)<0) return;
    if(e.querySelectorAll('li,div,span,a,button').length>1) return;
    var r=e.getBoundingClientRect();
    hit.push({t:t,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),area:r.width*r.height});
  });
  hit.sort(function(a,b){return a.area-b.area;});
  return JSON.stringify(hit.slice(0,5));
})()`;

const SNAP = `(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,300)`;

/* 只把鼠标移上去并停住：很多语言下拉是 hover 展开的（Element Plus 的 el-dropdown
   默认就是 trigger="hover"），只会点击的话永远展不开。2026-12-03 实测 某 WMS
   就是这种：找得到入口、点下去没有任何反应，换成 hover 才弹出选项。
   分几小步挪过去，一下子跳到目标点有些实现不认。 */
async function hoverTo(c, x, y) {
  /* ⚠️ 必须【从元素外面移进去】。2026-12-03 踩的坑：原来从 (x-18,y-6) 起步，
     而语言入口本身只有 48px 宽，起点还在元素内部 —— 鼠标"一直在里面"，
     浏览器不会发 mouseenter/mouseover，hover 型下拉（Element Plus 的 el-dropdown
     默认 trigger=hover）当然不展开。表现就是：入口找得到、hover 和 click 都试了，
     就是不弹选项。现在从下方 180px 处分步移入，必定跨越元素边界。 */
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y + 180, buttons: 0 });
  await sleep(140);
  for (let i = 1; i <= 5; i++) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y + 180 - Math.round(180 * i / 6), buttons: 0 });
    await sleep(80);
  }
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
  await sleep(160);
}

async function realClick(c, x, y) {
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
  await sleep(90);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(60);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

(async () => {
  const c = await connect(port);
  try { await c.send('Page.bringToFront'); } catch (_) {}
  const before = await c.evalv(SNAP);

  const entries = JSON.parse(await c.evalv(FIND_ENTRY) || '[]');
  if (!entries.length) { console.error('✗ 没找到语言入口（页面上可能没有语言切换）'); process.exit(1); }
  console.log('找到候选入口 ' + entries.length + ' 个：' + entries.map(e => e.t + '(' + e.why + ')').join(' / '));

  for (let i = 0; i < Math.min(entries.length, 4); i++) {
    const e = entries[i];
    console.log('   试第 ' + (i + 1) + ' 个：' + e.t + ' @' + e.x + ',' + e.y);
    /* 先 hover 后 click：两种展开方式都覆盖，哪种先弹出就用哪种 */
    let real = [];
    for (const how of ['hover', 'click']) {
      if (how === 'hover') await hoverTo(c, e.x, e.y); else await realClick(c, e.x, e.y);
      await sleep(1400);
      const opts = JSON.parse(await c.evalv(FIND_OPTION(want)) || '[]');
      /* 入口自己的文字也可能匹配上（比如当前就显示"中文"），排除掉才知道有没有真展开 */
      real = opts.filter(o => Math.abs(o.x - e.x) > 6 || Math.abs(o.y - e.y) > 6);
      if (real.length) { console.log('      ' + how + ' 展开了'); break; }
      console.log('      ' + how + ' 没弹出含"' + want + '"的选项');
    }
    if (!real.length) continue;
    console.log('      弹出选项：' + real.map(o => o.t).join(' / ') + ' → 点 ' + real[0].t);
    await realClick(c, real[0].x, real[0].y);
    /* 等页面按新语言重渲染；慢站给足时间，文字一变就提前结束 */
    for (let w = 0; w < 20; w++) {
      await sleep(1000);
      const now = await c.evalv(SNAP);
      if (now && now !== before) {
        console.log('✅ 已切到「' + want + '」（页面文字已变）');
        console.log('   切换前: ' + String(before).slice(0, 60));
        console.log('   切换后: ' + String(now).slice(0, 60));
        c.close(); process.exit(0);
      }
    }
    console.log('      点了但页面文字没变，换下一个候选');
  }
  console.error('✗ 试完候选都没切成功 —— 不假装成功，请人工确认页面是否有「' + want + '」这个语言');
  c.close(); process.exit(1);
})().catch(e => { console.error('切换语言失败:', e.message); process.exit(1); });
