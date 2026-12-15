#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   RPA·mark.js —— 在页面上画标注（红框 / 箭头 / 序号），然后截图
   ────────────────────────────────────────────────────────────────────────
   为什么这么做：操作手册的截图要圈出"点这里"，否则读者看一屏控件不知道看哪。
   做法不是事后修图，而是【截图之前先在页面上画】——
     · 位置精确：框画在元素真实的 boundingRect 上，不是人眼估的坐标；
     · 零新增依赖：纯 DOM + CSS，不装任何图像处理库（客户装包时少一样东西）；
     · 清晰：和页面同一分辨率渲染，不是在位图上涂，放大不糊。
   画完会自动清除，不会污染页面，后续操作不受影响。

   用法（标注项用分号隔开，每项是「找谁:怎么画」）：
     node mark.js <输出图.png> "查询:框1" "新增:框2" [port]
     node mark.js out.png "导入:框1箭头" "已选：0:框"            ← 冒号在文字里也认，取最后一个冒号后面作指令
     node mark.js out.png "@.el-table thead:框" "导出:圈3"        ← @ 开头按 CSS 选择器找
     node mark.js out.png --hover "导出" "导出:框1" "@.el-dropdown-menu:框2"
                                                                  ← 先把真实鼠标停在「导出」上，
                                                                    等下拉展开了再画标注、再截图
     node mark.js out.png --clear                                 ← 只清除页面上的标注，不截图

   指令可组合，顺序随意：
     框      红色实线框（默认 3px #FF3B30）
     圈N     左上角放一个红底白字的序号圆圈，N 可以是 1-20 或 ①②③
     箭头    从框的左上方斜指过来一支红箭头
     蓝/绿/橙  换颜色（默认红）
   只写数字等同于「框圈N」，例如 "查询:1" = 在查询上画框并标①。

   找元素的规则：先按【完全相同的文字】找，找不到再按【包含该文字】找，
   都找不到就报出来（不静默跳过，免得手册里少一个标注没人发现）。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const { connect } = require('./_cdp');
const path = require('path');
const fs = require('fs');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const argv = process.argv.slice(2);
const out = argv.find(a => /\.png$/i.test(a)) || 'marked.png';
const clearOnly = argv.includes('--clear');
const port = argv.find(a => /^\d{4,5}$/.test(a)) || 9222;
/* --hover "<文字|@选择器>"：画标注之前先把【真实鼠标】停到这个元素上。
   为什么要真鼠标：el-dropdown（标记/导入/导出这类带箭头的按钮）只认真实指针，
   JS 合成的 mouseover/mouseenter 点不开它，菜单根本不展开，截出来是空的。
   鼠标停住不动，所以后面画标注、截图的整个过程里菜单一直是展开的。 */
const hi = argv.indexOf('--hover');
const hoverTarget = hi >= 0 ? argv[hi + 1] : null;
/* --click "<文字|@选择器|x,y>"：画标注之前先【真实点一下】这个元素。
   为什么要在同一个连接里点：点击打开的浮层（el-popover 这类「批量修改为」小窗）
   一失焦就收起来，而 mark.js 连上来时会把窗口提到前台——于是「先用 type.js 点开、
   再跑 mark.js 标注」必然截到一个已经关掉的浮层（2026-12-10 实测踩到）。
   点和标注放进同一个会话，中间不切窗口，浮层才留得住。 */
const ci = argv.indexOf('--click');
const clickTarget = ci >= 0 ? argv[ci + 1] : null;
const items = argv.filter((a, i) => a !== out && a !== String(port)
  && !a.startsWith('--') && (hi < 0 || i !== hi + 1) && (ci < 0 || i !== ci + 1));

const COLORS = { 红: '#FF3B30', 蓝: '#0A84FF', 绿: '#34C759', 橙: '#FF9500' };
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

/* 把 "查询:框1" 拆成 { find:'查询', box:true, num:1, arrow:false, color:'#FF3B30' }
   注意：按【最后一个冒号】拆，因为界面文字里常自带冒号（如 "已选：0"）。 */
function parse(s) {
  const i = s.lastIndexOf(':');
  const find = i > 0 ? s.slice(0, i) : s;
  const cmd = i > 0 ? s.slice(i + 1) : '框';
  let color = COLORS.红;
  for (const k of Object.keys(COLORS)) if (cmd.includes(k)) color = COLORS[k];
  const m = cmd.match(/(\d+)/) || cmd.match(new RegExp('([' + CIRCLED + '])'));
  let num = 0;
  if (m) num = /\d/.test(m[1]) ? +m[1] : CIRCLED.indexOf(m[1]) + 1;
  const bare = /^[\d①-⑳]+$/.test(cmd.trim());      // 只写数字 = 框 + 圈
  return { find, color, num,
    box: bare || cmd.includes('框') || (!cmd.includes('圈') && !cmd.includes('箭头')),
    arrow: cmd.includes('箭头'),
    /* 写「强制箭头」时无论序号离得多近都画。留给「点了这个弹出那个」这类
       需要表达因果的场合，比如从菜单指向展开的下拉、从按钮指向弹出的浮层。 */
    forceArrow: cmd.includes('强制箭头') };
}

const DRAW = list => `(function(){try{
  var OLD='__rpa_mark_layer__';
  var old=document.getElementById(OLD); if(old) old.remove();
  var items=${JSON.stringify(list)};
  var vis=function(e){var r=e.getBoundingClientRect();var s=getComputedStyle(e);
    return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  /* 右上角的系统通知（版本已更新之类）会压在顶栏上，是手册截图里的噪声，画之前清掉。
     只清 notification，不动 .el-message —— 那是「保存成功」这类操作结果提示，常常正是要截的。 */
  [].slice.call(document.querySelectorAll('.el-notification')).forEach(function(e){ e.remove(); });
  var layer=document.createElement('div'); layer.id=OLD;
  layer.style.cssText='position:fixed;left:0;top:0;width:100%;height:100%;z-index:2147483647;pointer-events:none';
  document.body.appendChild(layer);
  var miss=[];
  items.forEach(function(it){
    var el=null;
    if(it.find.charAt(0)==='@'){
      try{
        var hit=[].slice.call(document.querySelectorAll(it.find.slice(1)));
        el=hit.filter(vis)[0]||null;
        /* 找到了却全判不可见时，把尺寸报出来——浮层常常 rect 为 0（动画中/被收起），
           不报的话只看到一句「没找到」，会误以为选择器写错了。 */
        if(!el&&hit.length){ var r0=hit[0].getBoundingClientRect();
          miss.push(it.find+'(匹配'+hit.length+'个但首个尺寸'+Math.round(r0.width)+'x'+Math.round(r0.height)
            +' display='+getComputedStyle(hit[0]).display+')'); return; }
      }catch(e){}
    }else{
      var all=[].slice.call(document.querySelectorAll('button,.el-button,a,span,div,li,th,td,label,input'));
      /* 先找文字完全相同的最小元素，避免框到整个容器 */
      var exact=all.filter(function(e){ return vis(e)&&e.children.length===0
        && (e.textContent||'').replace(/\\s+/g,' ').trim()===it.find; });
      if(!exact.length) exact=all.filter(function(e){ return vis(e)
        && (e.textContent||'').replace(/\\s+/g,' ').trim()===it.find; });
      if(!exact.length) exact=all.filter(function(e){ return vis(e)&&e.children.length===0
        && (e.textContent||'').indexOf(it.find)>=0; });
      /* 文字在 span 里时，框它外层的按钮更好看 */
      el=exact[0]||null;
      if(el){ var b=el.closest('button,.el-button'); if(b&&vis(b)) el=b; }
    }
    if(!el){ miss.push(it.find); return; }
    var r=el.getBoundingClientRect();
    var pad=4;
    /* 箭头默认从左上方斜指过来；目标贴着左边缘时放不下，改从右上方指。
       序号圆圈必须躲开箭头落点，所以这里先把方向定了，下面序号和箭头都按它排。
       （实测踩过：箭头翻到右边、序号也在右上角，两个叠成一团。） */
    var L=88, fromRight = (r.left-pad-L) < 4;
    if(it.box){
      var box=document.createElement('div');
      box.style.cssText='position:fixed;left:'+(r.left-pad)+'px;top:'+(r.top-pad)+'px;width:'+(r.width+pad*2)
        +'px;height:'+(r.height+pad*2)+'px;border:5px solid '+it.color+';border-radius:5px;box-sizing:border-box';
      layer.appendChild(box);
    }
    if(it.num){
      /* 只填【纯数字】，圈由下面的 border-radius + border 画。
         2026-12-11 用户指出「能不能不要在序号的外面再加一个圆圈」：这里原来填的是
         带圈字符 ①②③，外层 div 又画了一个红圆环，于是变成两层圈套在一起。
         红底白字那一版字符自带的圈埋在红底里看不出来，改成白底红圈后就露馅了。
         正文序号小图（make-num-icons.js）一直用的就是纯数字，两边必须一致。 */
      var c=document.createElement('div');
      c.textContent=String(it.num);
      var size=38;        // 26 太小，整页截图缩到文档里就看不清了（用户 12-04 指出）
      /* 序号要【整个】放在框外，不能压住被标注的东西。
         （2026-12-10 踩到：原来圆心落在框边上，等于一半盖在框里。
          框大时左上角是空白看不出问题，框小时——比如一个下拉框、一句红字提示——
          圆圈正好盖住要给人看的那几个字，图就白标了。）
         顺序：框左外侧 → 放不下换右外侧 → 还不行放上方外侧 → 都不行才贴边。
         同一个目标又要画箭头时，序号放到箭头的反侧，免得两个叠成一团。 */
      var gap=3;
      var cx = it.arrow && !fromRight ? (r.right+pad+gap) : (r.left-pad-size-gap);
      var cy = r.top-pad;
      if(cx<2){ cx=r.right+pad+gap; }                           // 左边放不下 → 右外侧
      if(cx>innerWidth-size-2){ cx=r.left-pad; cy=r.top-pad-size-gap; }  // 右边也放不下 → 上方外侧
      if(cy<2){ cy=r.bottom+pad+gap; }                          // 上方放不下 → 下方外侧
      if(cy>innerHeight-size-2){ cy=innerHeight-size-2; }
      if(cx<2){ cx=2; }
      /* 序号样式：白底 + 彩色圆环 + 同色数字（2026-12-10 用户定）。
         依据是两家帮助中心的实际画法：某跨境电商 ERP《采购单创建指南》第一张配图里
         ①②③④ 都是这个样子。原来用的红底白字实心圆压在界面上太抢眼，
         而且和正文里的序号对不上。 */
      c.style.cssText='position:fixed;left:'+cx+'px;top:'+cy+'px;width:'+size+'px;height:'+size
        +'px;line-height:'+(size-4)+'px;text-align:center;border-radius:50%;background:#fff;'
        +'border:2px solid '+it.color+';box-sizing:border-box;'
        +'color:'+it.color+';font-size:24px;font-weight:700;font-family:system-ui,sans-serif;'
        +'box-shadow:0 1px 4px rgba(0,0,0,.25)';
      layer.appendChild(c);
    }
    /* 箭头是用来「连线」的，不是装饰（2026-12-10 用户定）：
       序号已经紧挨着框时，再画一根指过去就是噪音——领星 WMS 的帮助中心配图
       一根箭头都没有，因为它的框紧贴控件、本身就够显眼。
       所以这里自动判断：序号就在框旁边（没被挤走）时，即使写了「箭头」也不画。
       只有序号因为放不下被挪到别处、离目标较远时才画。
       明确写「强制箭头」的除外，留给「点了这个弹出那个」这种要表达因果的场合。 */
    var 序号被挪远 = false;
    if(it.num && it.arrow && !it.forceArrow){
      var 号左 = (typeof cx === 'number') ? cx : r.left, 号上 = (typeof cy === 'number') ? cy : r.top;
      var 横差 = Math.min(Math.abs(号左 + size - r.left), Math.abs(号左 - r.right));
      var 纵差 = Math.min(Math.abs(号上 + size - r.top), Math.abs(号上 - r.bottom));
      序号被挪远 = (横差 > 60 || 纵差 > 60);
      if(!序号被挪远) it.arrow = false;
    }
    if(it.arrow){
      /* 从斜上方 72px 处指到框角，用 SVG 画，箭头尖端精确落在目标上 */
      var sx, ex;
      if(fromRight){ sx=r.right+pad+L; ex=r.right+pad-2; }
      else         { sx=r.left -pad-L; ex=r.left -pad+2; }
      var sy=r.top-pad-L, ey=r.top-pad+2;
      if(sy<4){ sy=r.bottom+pad+L; ey=r.bottom+pad-2; }
      var minx=Math.min(sx,ex)-20, miny=Math.min(sy,ey)-20;
      var w=Math.abs(ex-sx)+40, h=Math.abs(ey-sy)+40;
      var svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('width',w); svg.setAttribute('height',h);
      svg.style.cssText='position:fixed;left:'+minx+'px;top:'+miny+'px';
      var id='rpaarrow'+Math.random().toString(36).slice(2,7);
      /* 箭头也要够大：缩到文档里看不清（用户 12-04 指出）。
         marker 的尺寸是按 stroke-width 的倍数算的，所以线加粗时箭头头部会跟着变大。 */
      svg.innerHTML='<defs><marker id="'+id+'" markerWidth="8" markerHeight="8" refX="6.2" refY="4" orient="auto">'
        +'<path d="M0,0 L8,4 L0,8 z" fill="'+it.color+'"/></marker></defs>'
        +'<line x1="'+(sx-minx)+'" y1="'+(sy-miny)+'" x2="'+(ex-minx)+'" y2="'+(ey-miny)
        +'" stroke="'+it.color+'" stroke-width="5" marker-end="url(#'+id+')"/>';
      layer.appendChild(svg);
    }
  });
  return miss.length? ('这些没找到：'+miss.join('、')) : 'ok';
}catch(e){return 'ERR:'+e.message;}})()`;

/* 把浮层的展开动画强制跳到终态。根因是量出来的，不是猜的：下拉被触发后 display 已经是
   block、CSS 高度也有 86px，但 transform 停在 matrix(1,0,0,0,0,0)，也就是 scaleY(0)——
   展开动画的第一帧。合成器在这种受控会话里不往下推，于是 boundingRect 量到的高度永远是 0，
   「浮层开了没」判成没开，标注也找不到菜单项。
   最坑的是：截图那一刻浏览器会强制出一帧，图里菜单看着是展开的，让人以为成功了。
   注意不能改用「禁用 transition/animation」：那样过渡根本不开始，元素会永久停在
   enter-from 那一帧，更糟。要覆盖的是 transform 本身。
   浮层定位走 position/inset，不依赖 transform，所以这样改不会让它跑位；
   没展开的浮层是 display:none，也不受影响。截完图随标注层一起清掉。 */
const SHOWPOP = `(function(){
  var s=document.getElementById('__rpa_showpop__');
  if(!s){ s=document.createElement('style'); s.id='__rpa_showpop__';
    s.textContent='.el-popper{transform:none !important;opacity:1 !important}';
    document.head.appendChild(s); }
  return 'ok';
})()`;

const CLEAR = `(function(){
  ['__rpa_mark_layer__','__rpa_showpop__'].forEach(function(id){
    var e=document.getElementById(id); if(e) e.remove();
  });
  return 'cleared';
})()`;

(async () => {
  const c = await connect(port);
  try { await c.send('Page.bringToFront'); } catch (_) {}
  if (clearOnly) { console.log(await c.evalv(CLEAR)); c.close(); return; }
  if (!items.length) { console.error('用法：node mark.js <out.png> "文字:框1" "文字:框2箭头" [port]'); c.close(); process.exit(2); }

  if (clickTarget) {
    /* 和 --hover 一样接受「文字 / @选择器 / x,y」。找到位置后走真实鼠标按下抬起——
       Element Plus 这类组件不认合成事件，必须真点。

       要等元素出现再点，不能立即查一次就算数：页面刚导航完、表格还在渲染时，
       元素还没挂上，查一次找不到就报「--click 没找到」，这一步的图就缺了。
       实测现象是同一份定义，先跑的那一遍点中了（页面已经热），
       后面连着跑几遍每次都刚导航完就点，那两步就稳定失败（2026-12-10）。 */
    const 找位置 = (强制) => /^\d+\s*,\s*\d+$/.test(clickTarget)
      ? JSON.stringify({ x: +clickTarget.split(',')[0], y: +clickTarget.split(',')[1] })
      : c.evalv(`(function(){
      var t=${JSON.stringify(clickTarget)}, el=null;
      /* @选择器挑【看得见】的那个，别拿 querySelector 的第一个。
         下拉选项、固定列的影子行这类元素，页面上往往有好几份，
         多数是 0×0 收着的；拿到那一个，点击就落到屏幕左上角去了。 */
      if(t.charAt(0)==='@'){
        el=[].slice.call(document.querySelectorAll(t.slice(1))).filter(function(e){
          var r=e.getBoundingClientRect(); var s=getComputedStyle(e);
          return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';
        })[0]||null;
      }
      else{
        var all=[].slice.call(document.querySelectorAll('button,.el-button,a,span,div,li,i'));
        el=all.filter(function(e){ return e.offsetParent!==null
          && (e.textContent||'').replace(/\\s+/g,' ').trim()===t; }).pop() || null;
        if(!el) el=all.filter(function(e){ return e.offsetParent!==null
          && (e.textContent||'').replace(/\\s+/g,' ').trim().indexOf(t)>=0; }).pop() || null;
      }
      if(!el) return '';
      var r=el.getBoundingClientRect();
      /* 2026-12-14 实测根治「点了没反应，却当成点过了」。
         能不能点，不能看 rect：元素被自己的滚动容器裁掉、或被别的浮层盖住时，
         rect 照样报原来的位置和尺寸（实测：某个表格行里的图标 rect 报在 (1426,790)，
         而那个点上实际坐着的是分页条）。照这个坐标点下去点中的是别人，
         弹窗不开、流程照走、图里什么都没有，还不报错。
         所以直接问浏览器那个点上是谁；不是目标（或它的祖先/后代）就先滚到中间，
         滚几次还不行就判失败，不照着点不中的坐标硬点。 */
      var 视高=window.innerHeight||document.documentElement.clientHeight;
      var 视宽=window.innerWidth||document.documentElement.clientWidth;
      var cx=Math.round(r.left+r.width/2), cy=Math.round(r.top+r.height/2);
      var 命中=document.elementFromPoint(cx,cy);
      var 被挡=!命中||!(命中===el||el.contains(命中)||命中.contains(el));
      var 出界=r.top<4||r.left<4||r.bottom>视高-4||r.right>视宽-4;
      if(被挡||出界){
        if(${强制?1:0}) return 'BLOCKED';
        el.scrollIntoView({block:'center',inline:'center'});
        return 'SCROLLED';
      }
      return JSON.stringify({x:cx, y:cy});
    })()`);
    let box = '', 滚过 = 0;
    for (let i = 0; i < 36; i++) {            // 最多等 18 秒
      box = await 找位置(滚过 >= 3);          // 滚了 3 次还进不来，就别再滚了
      if (box === 'SCROLLED') { 滚过++; await new Promise(r => setTimeout(r, 450)); continue; }
      if (box && box !== 'BLOCKED') break;
      await new Promise(r => setTimeout(r, 500));
    }
    if (box === 'BLOCKED') { console.error('--click 找到了「' + clickTarget + '」，但那个位置被别的东西盖住/被滚动容器裁掉，点不中，不硬点'); c.close(); process.exit(3); }
    if (!box || box === 'SCROLLED') { console.error('--click 等了 18 秒仍没找到：' + clickTarget); c.close(); process.exit(3); }
    const { x, y } = JSON.parse(box);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await new Promise(r => setTimeout(r, 120));
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
    await new Promise(r => setTimeout(r, 60));
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 });
    await new Promise(r => setTimeout(r, 1200));   // 等浮层/弹窗画出来
    console.log('已点击：' + clickTarget + ' @' + x + ',' + y);
  }

  if (hoverTarget) {
    /* --hover 也接受 "x,y" 坐标。行末那些 SVG 图标没有文字、类名又跟别处重名，
       按文字和选择器都不好指，直接给坐标最省事（坐标可以先用 rows.js 打出来）。 */
    const box = /^\d+\s*,\s*\d+$/.test(hoverTarget)
      ? JSON.stringify({ x: +hoverTarget.split(',')[0], y: +hoverTarget.split(',')[1] })
      : await c.evalv(`(function(){
      var t=${JSON.stringify(hoverTarget)}, el=null;
      if(t.charAt(0)==='@'){ el=document.querySelector(t.slice(1)); }
      else{
        var all=[].slice.call(document.querySelectorAll('button,.el-button,a,span,div,li'));
        el=all.filter(function(e){ return e.offsetParent!==null
          && (e.textContent||'').replace(/\\s+/g,' ').trim()===t; }).pop() || null;
        if(!el) el=all.filter(function(e){ return e.offsetParent!==null
          && (e.textContent||'').replace(/\\s+/g,' ').trim().indexOf(t)>=0; }).pop() || null;
      }
      if(!el) return '';
      var r=el.getBoundingClientRect();
      return JSON.stringify({x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)});
    })()`);
    if (!box) { console.error('--hover 没找到：' + hoverTarget); c.close(); process.exit(3); }
    const { x, y } = JSON.parse(box);
    /* 判「菜单开了没」不能数可见浮层的总数——页面上本来就飘着 tooltip，
       菜单弹出的同时 tooltip 常常消失，总数纹丝不动（实测被这个骗了一轮）。
       改成直接问：有没有哪个下拉浮层现在是有尺寸的。 */
    const popOpen = `(function(){return [].slice.call(
      document.querySelectorAll('.el-dropdown__popper,.el-select__popper,.el-popover'))
      .some(function(e){var r=e.getBoundingClientRect();
        return r.width>0&&r.height>0&&getComputedStyle(e).display!=='none';}) ? '1':'0';})()`;
    /* 三步的顺序是实测反复试出来的，别调换：
       ① 真实鼠标先挪到角落，把组件里的「已进入」状态清掉。不清的话第 ② 步会被当成
          重复进入直接忽略，等 4 秒菜单也不开（这一步漏了，白试好几轮）；
       ② 用 JS 的 mouseover/mouseenter 把菜单叫开。这类下拉对 CDP 合成的指针移动没反应；
       ③ 真实鼠标再瞬移到按钮上停住。菜单展开后鼠标不在上面的话，紧接着就 mouseleave
          自己关了，截出来是空的。CDP 的移动是瞬移，不擦过中间元素，所以安全。 */
    const jsEnter = `(function(){
      var t=${JSON.stringify(hoverTarget)}, el=null;
      if(t.charAt(0)==='@'){ el=document.querySelector(t.slice(1)); }
      else{ el=[].slice.call(document.querySelectorAll('*')).filter(function(e){
        return e.offsetParent!==null && (e.textContent||'').trim()===t; })[0]||null; }
      if(!el) return 'no';
      /* 两个事件都要 bubbles:true。mouseenter 按标准是不冒泡的，但这类下拉的监听
         挂在外层包裹元素上，不冒泡就收不到——照标准写反而打不开菜单（实测）。 */
      el.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
      el.dispatchEvent(new MouseEvent('mouseenter',{bubbles:true}));
      return 'ok';
    })()`;
    const waitOpen = async ms => {
      let w = 0;
      while (w < ms) { await sleep(200); w += 200; if ((await c.evalv(popOpen)) === '1') return w; }
      return -1;
    };
    /* 【别改成移真实鼠标】这条是实测反复撞出来的：
       · 用 CDP 的 Input.dispatchMouseEvent 把指针移上去——这类带箭头的工具栏下拉
         根本不理，等四秒也不展开；
       · 而且一旦动过真实指针，浏览器就开始产生真实的 mouseover/mouseout 事件流，
         随后再补 JS 事件也会被组件当成重复进入忽略掉，彻底打不开。
       纯 JS 合成 mouseenter 反而最稳：既能叫开菜单，又因为全程没有真实指针移动，
       浏览器不会发 mouseleave，菜单会一直开着等我们画完标注、截完图。 */
    await c.evalv(SHOWPOP);
    /* 两条路都走，因为不同组件吃的招不一样：
       · 真实指针：带箭头的工具栏下拉认它（对照实验量到它确实被触发了）；
       · JS 合成 mouseenter：顶栏菜单这类认它。
       先挪到角落把组件里的「已进入」状态清掉，否则上一次运行留在目标上的指针会让
       后面的进入事件被当成重复、直接吞掉。 */
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4, buttons: 0 });
    await sleep(200);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await sleep(120);
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 3, y: y + 2, buttons: 0 });
    let waited = await waitOpen(1600);
    let opened = waited >= 0;
    if (!opened) {
      await c.evalv(jsEnter);
      const w2 = await waitOpen(1600);
      opened = w2 >= 0;
      waited = 1600 + (w2 < 0 ? 1600 : w2);
    }
    await sleep(250);
    console.log('已悬停：' + hoverTarget + ' @' + x + ',' + y
      + (opened ? '（浮层已展开，等了 ' + waited + 'ms）' : '（等了 ' + waited + 'ms 没等到浮层）'));
  }

  /* 不带 --hover 时也要注入：常见用法是先用别的命令把下拉点开，再跑这条画标注，
     那时浮层同样卡在 scaleY(0) 上量不到。 */
  await c.evalv(SHOWPOP);
  const list = items.map(parse);
  /* 有标注没画上就再给几次机会：弹窗和下拉刚打开那一瞬间还在放大动画里，
     量出来是 0×0，判成「找不到」。多等一下它就量得到了。
     2026-12-11：英语/西语版那张「最近使用选货位」就是这么漏的两个框
     ——同一步中文、葡语是好的，四种语言的标注于是对不上。 */
  let r = '';
  for (let 次 = 0; 次 < 4; 次++) {
    r = await c.evalv(DRAW(list));
    if (r === 'ok') break;
    if (次 < 3) { await c.evalv(SHOWPOP); await sleep(800); }
  }
  console.log('画标注：' + r);
  await sleep(400);
  /* 截图前再清一次右上角通知：它是定时弹的，画完标注到按下快门之间照样会冒出来，
     上一张图就被「版本已更新」压住了顶栏。 */
  await c.evalv(`(function(){[].slice.call(document.querySelectorAll('.el-notification'))
    .forEach(function(e){e.remove();});return 'ok';})()`);

  /* 截图：沿用 shot.js 的做法，按 CSS 像素出图（clip.scale=1/dpr），
     否则高分屏下标注位置会和截图对不上 */
  /* 直接用 _cdp 自带的 shot：它已经处理好高分屏（clip.scale=1/dpr，出 CSS 像素尺寸的图），
     自己再写一遍既重复又容易踩 Page.getLayoutMetrics 各版本字段名不同的坑。 */
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  await c.screenshot(out);
  console.log('截图：' + out);

  await c.evalv(CLEAR);                 // 清掉，不影响后续操作
  c.close();
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
