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
const items = argv.filter((a, i) => a !== out && a !== String(port)
  && !a.startsWith('--') && (hi < 0 || i !== hi + 1));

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
    arrow: cmd.includes('箭头') };
}

const DRAW = list => `(function(){try{
  var OLD='__rpa_mark_layer__';
  var old=document.getElementById(OLD); if(old) old.remove();
  var items=${JSON.stringify(list)};
  var vis=function(e){var r=e.getBoundingClientRect();var s=getComputedStyle(e);
    return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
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
    var L=72, fromRight = (r.left-pad-L) < 4;
    if(it.box){
      var box=document.createElement('div');
      box.style.cssText='position:fixed;left:'+(r.left-pad)+'px;top:'+(r.top-pad)+'px;width:'+(r.width+pad*2)
        +'px;height:'+(r.height+pad*2)+'px;border:3px solid '+it.color+';border-radius:4px;box-sizing:border-box';
      layer.appendChild(box);
    }
    if(it.num){
      var CIR='①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
      var c=document.createElement('div');
      c.textContent=it.num<=20?CIR.charAt(it.num-1):String(it.num);
      var size=26;
      /* 序号默认放左上角外侧。同一个目标又要画箭头时放到箭头的反侧，不然叠住。 */
      var cx = it.arrow ? (fromRight ? (r.left-pad-size/2) : (r.right+pad-size/2))
                        : (r.left-pad-size/2);
      var cy = r.top-pad-size/2;
      if(cy<2){ cy=r.bottom+pad-size/2; }            // 贴顶边就改放下方，免得被截掉
      if(cx<2){ cx=2; }
      if(cx>innerWidth-size-2){ cx=innerWidth-size-2; }
      c.style.cssText='position:fixed;left:'+cx+'px;top:'+cy+'px;width:'+size+'px;height:'+size
        +'px;line-height:'+size+'px;text-align:center;border-radius:50%;background:'+it.color
        +';color:#fff;font-size:17px;font-weight:700;font-family:system-ui,sans-serif;'
        +'box-shadow:0 1px 4px rgba(0,0,0,.35)';
      layer.appendChild(c);
    }
    if(it.arrow){
      /* 从斜上方 72px 处指到框角，用 SVG 画，箭头尖端精确落在目标上 */
      var sx, ex;
      if(fromRight){ sx=r.right+pad+L; ex=r.right+pad-2; }
      else         { sx=r.left -pad-L; ex=r.left -pad+2; }
      var sy=r.top-pad-L, ey=r.top-pad+2;
      if(sy<4){ sy=r.bottom+pad+L; ey=r.bottom+pad-2; }
      var minx=Math.min(sx,ex)-14, miny=Math.min(sy,ey)-14;
      var w=Math.abs(ex-sx)+28, h=Math.abs(ey-sy)+28;
      var svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('width',w); svg.setAttribute('height',h);
      svg.style.cssText='position:fixed;left:'+minx+'px;top:'+miny+'px';
      var id='rpaarrow'+Math.random().toString(36).slice(2,7);
      svg.innerHTML='<defs><marker id="'+id+'" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">'
        +'<path d="M0,0 L9,4.5 L0,9 z" fill="'+it.color+'"/></marker></defs>'
        +'<line x1="'+(sx-minx)+'" y1="'+(sy-miny)+'" x2="'+(ex-minx)+'" y2="'+(ey-miny)
        +'" stroke="'+it.color+'" stroke-width="3" marker-end="url(#'+id+')"/>';
      layer.appendChild(svg);
    }
  });
  return miss.length? ('这些没找到：'+miss.join('、')) : 'ok';
}catch(e){return 'ERR:'+e.message;}})()`;

const CLEAR = `(function(){var e=document.getElementById('__rpa_mark_layer__');if(e)e.remove();return 'cleared';})()`;

(async () => {
  const c = await connect(port);
  try { await c.send('Page.bringToFront'); } catch (_) {}
  if (clearOnly) { console.log(await c.evalv(CLEAR)); c.close(); return; }
  if (!items.length) { console.error('用法：node mark.js <out.png> "文字:框1" "文字:框2箭头" [port]'); c.close(); process.exit(2); }

  if (hoverTarget) {
    const box = await c.evalv(`(function(){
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
      ['mouseover','mouseenter','pointerover','pointerenter'].forEach(function(n){
        el.dispatchEvent(new MouseEvent(n,{bubbles:n.indexOf('enter')<0}));
      });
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
    /* 先把真实指针挪到角落：上一次运行可能把它留在目标上了，组件认为「还在 hover 中」，
       下面的 JS 事件会被当成重复进入直接吞掉。 */
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4, buttons: 0 });
    await sleep(250);
    await c.evalv(jsEnter);
    const waited = await waitOpen(3000);
    const opened = waited >= 0;
    await sleep(250);
    console.log('已悬停：' + hoverTarget + ' @' + x + ',' + y
      + (opened ? '（浮层已展开，等了 ' + waited + 'ms）' : '（等了 ' + waited + 'ms 没等到浮层）'));
  }

  const list = items.map(parse);
  const r = await c.evalv(DRAW(list));
  console.log('画标注：' + r);
  await sleep(400);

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
