#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   slider.js · 滑块验证码自动过关（拼图缺口 + 纯滑动条通吃）
   ────────────────────────────────────────────────────────────────────────
   2026-10-28 建；2026-11-19 重写找缺口的方法（登 BigSeller 时旧版失败）。
   2026-12-14 补一条【不是算法的锅】：这天登 某 WMS，滑块一直过不了，一度以为要重写找缺口。
   实测下来真因在别处 —— 浏览器窗口被别的窗口挡住时，Chrome 把渲染器当后台节流，
   每个 Input.dispatchMouseEvent 都要卡满 5 秒超时才返回（连测 6 次都是 5006~5019ms）。
   一次拖拽要发三十多个 mousemove，就是三分钟，验证码当然早超时了。
   已在 launch.js 的启动参数里关掉遮挡检测和后台节流（5006ms → 8~20ms），本文件不用改。
   以后再遇到「滑块拖了没反应」，先量一下单个鼠标事件的往返耗时，别急着怀疑找缺口的算法。

   能过的两种：
     ① 拼图缺口滑块 —— 背景图上挖掉一块，要把滑块拖到缺口位置
     ② 纯滑动条     —— 拖到最右即可（找不到拼图时自动退化成这种）
   过不了的：扭曲字符图（走 captcha.js，AI 自己读图）、邮箱/短信码（走 awaitcode.js 等用户填）

   【一】找缺口：直接对屏幕截图做像素分析，不读页面里的图片
     旧版只认 data: 开头的 <img>，在页面里画进 canvas 读像素。BigSeller 的拼图图片
     不是这种 —— 结果连背景图都没找到（"背景图 0px"），退化成拖到最右，必然失败。
     验证码的图有的是 <img>、有的是 <canvas>、有的是 CSS 背景图，跨域图片还读不了像素；
     但**屏幕截图**永远拿得到。所以现在：
       ① 页面里只量位置：背景图区域、拼图块位置和宽高、拖动手柄（任何元素类型都认）
       ② 用 CDP 截下背景图那块区域（CSS 像素），载回页面画进 canvas（data: 图不跨域）
       ③ 在拼图块所在的那条横带里，逐列算「带内亮度 − 带外亮度」：
          缺口是一块被压暗（或描白边）的区域，带内外亮度差会明显偏离其它列；
          用拼图块宽度做滑窗，偏离最大的窗口就是缺口（跳过拼图块自己所在的位置）
     2026-11-19 BigSeller 实测：缺口左沿 841、拼图左沿 670 → 拖 171px 过关。

   【二】拖动轨迹像人手：先快后慢 + 末端过冲回拉 + 纵向 1~2px 抖动 + 随机间隔，
     走 CDP 的 Input.dispatchMouseEvent（硬件级）。

   【三】过没过，看验证框还在不在（背景图元素是否仍可见），不靠匹配某句文案 ——
     旧版只认「拖动滑块」四个字，BigSeller 写的是「拖动下方滑块完成拼图」，没过也报“已消失”。
     没过就点刷新换一张重来，最多 4 次。

   用法：
     node slider.js [port=9222] [--dry] [--dist N]
       --dry      只算不拖
       --dist N   人工指定拖动距离（像素）。自动找缺口算错时用：自己看截图量出
                  「缺口左沿 − 拼图块左沿」填进来。算错不会报错，只会安静地拖错距离。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const { connect } = require('./_cdp');

const sleep = ms => new Promise(z => setTimeout(z, ms));
const rnd = (a, b) => a + Math.random() * (b - a);

/* 量位置：背景图 / 拼图块 / 手柄 / 刷新按钮。只量，不读像素。 */
const PROBE = `(function(){
  var vis=function(e){var r=e.getBoundingClientRect();var s=getComputedStyle(e);
    return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&+s.opacity>0.05;};
  var hasBg=function(e){var b=getComputedStyle(e).backgroundImage;return b&&b!=='none'&&/url\\(/.test(b);};
  var all=[].slice.call(document.querySelectorAll('img,canvas,div,span,i'));
  var pics=all.filter(function(e){return vis(e)&&(e.tagName==='IMG'||e.tagName==='CANVAS'||hasBg(e));});
  /* 背景图：宽 150~700、高 60~500 里面积最大的 */
  var bg=null,ba=0;
  pics.forEach(function(e){var r=e.getBoundingClientRect();
    if(r.width>=150&&r.width<=700&&r.height>=60&&r.height<=500&&r.width*r.height>ba){ba=r.width*r.height;bg=e;}});
  if(!bg) return JSON.stringify({ok:false,why:'没找到验证码背景图'});
  var b=bg.getBoundingClientRect();
  /* 拼图块：在背景图范围内、比背景小得多的图（取最靠左的那个） */
  var pz=null;
  /* 拼图块的画布常常和背景一样高（只有中间一小块不透明），所以高度不设上限 */
  pics.forEach(function(e){ if(e===bg) return; var r=e.getBoundingClientRect();
    if(r.width<15||r.width>b.width*0.4||r.height<15||r.height>b.height+6) return;
    if(r.left<b.left-5||r.right>b.right+5||r.top<b.top-6||r.bottom>b.bottom+6) return;
    if(!pz||r.left<pz.getBoundingClientRect().left) pz=e; });
  [].slice.call(document.querySelectorAll('[data-rpa-piece]')).forEach(function(e){e.removeAttribute('data-rpa-piece');});
  if(pz) pz.setAttribute('data-rpa-piece','1');
  var p=pz?pz.getBoundingClientRect():null;
  /* 拼图块的真实轮廓：能读像素就按不透明像素收紧上下边（读不了跨域图就用整块） */
  if(p){ p={left:p.left,top:p.top,width:p.width,height:p.height};
    try{ var cv=document.createElement('canvas'),nw=pz.naturalWidth||pz.width,nh=pz.naturalHeight||pz.height;
      if(nw&&nh&&pz.tagName!=='DIV'){cv.width=nw;cv.height=nh;var cx=cv.getContext('2d');cx.drawImage(pz,0,0);
        var pd=cx.getImageData(0,0,nw,nh).data,t=-1,bt=-1,l=nw,rr=-1;
        for(var yy=0;yy<nh;yy++){for(var xx=0;xx<nw;xx++){if(pd[(yy*nw+xx)*4+3]>40){if(t<0)t=yy;bt=yy;if(xx<l)l=xx;if(xx>rr)rr=xx;}}}
        var ky=p.height/nh,kx=p.width/nw;
        if(t>=0&&bt-t<nh*0.9){p.top+=t*ky;p.height=(bt-t+1)*ky;}
        if(rr>=l&&rr-l<nw*0.95){p.left+=l*kx;p.width=(rr-l+1)*kx;} } }catch(_){} }
  /* 手柄：在滑轨里、靠左的那个可拖块。滑轨 = 背景图下方、比手柄宽得多、高度相近的横条 */
  var handle=null;
  [].slice.call(document.querySelectorAll('*')).forEach(function(e){ if(!vis(e)) return;
    var r=e.getBoundingClientRect();
    if(r.width<20||r.width>120||r.height<18||r.height>90) return;
    if(r.top<b.bottom-2||r.top>b.bottom+120) return;
    if(r.left<b.left-10||r.left>b.left+b.width*0.35) return;
    var cn=(typeof e.className==='string'?e.className:'')+' '+(e.id||'');
    if(/refresh|reload|close|刷新/i.test(cn)) return;
    var track=null,a=e.parentElement;
    while(a&&a!==document.body){var ar=a.getBoundingClientRect();
      if(ar.width>r.width*2.5&&ar.height<r.height*2.2){track=ar;break;} a=a.parentElement;}
    var s=(track?0:1000)+(/handle|slider|drag|btn|move|block|thumb/i.test(cn)?0:200)-r.width*r.height/100;
    if(!handle||s<handle.s) handle={e:e,s:s,r:r,track:track}; });
  var trackRight=handle&&handle.track?handle.track.right:b.right;
  /* 刷新按钮：验证框里带 refresh/reload 类名或刷新文字的 */
  var refresh=null;
  [].slice.call(document.querySelectorAll('*')).forEach(function(e){ if(refresh||!vis(e)) return;
    var cn=(typeof e.className==='string'?e.className:'')+' '+(e.getAttribute('title')||'')+' '+(e.getAttribute('aria-label')||'');
    var r=e.getBoundingClientRect();
    if(/refresh|reload|刷新|换一张/i.test(cn)&&r.width<60&&r.top>b.top-80&&r.top<b.bottom+200) refresh={x:r.left+r.width/2,y:r.top+r.height/2}; });
  return JSON.stringify({ok:true,
    bg:{x:b.left,y:b.top,w:b.width,h:b.height},
    pz:p?{x:p.left,y:p.top,w:Math.min(p.width,p.height+8),h:p.height}:null,
    handle:handle?{x:handle.r.left,y:handle.r.top,w:handle.r.width,h:handle.r.height}:null,
    trackRight:trackRight, refresh:refresh});
})()`;

/* 在截图上找缺口。
   参数：带拼图块的截图、隐藏拼图块后的截图、拼图块元素在背景里的位置（CSS 像素）。
   两张一比，变了的像素就是拼图块的真实轮廓（不用读它的像素，跨域图也行）；
   缺口在“隐藏拼图块后”那张上找，拼图块自己不会干扰。返回拼图左沿和缺口左沿（相对背景） */
const ANALYZE = (uriWith, uriWithout, pz0) => `new Promise(function(done){
  var load=function(s){return new Promise(function(ok,no){var i=new Image();i.onload=function(){ok(i)};i.onerror=no;i.src=s;});};
  Promise.all([load(${JSON.stringify(uriWith)}),load(${JSON.stringify(uriWithout)})]).then(function(two){
    var W=two[1].width,H=two[1].height;
    var px=function(im){var c=document.createElement('canvas');c.width=W;c.height=H;var x=c.getContext('2d');x.drawImage(im,0,0);return x.getImageData(0,0,W,H).data;};
    var a=px(two[0]),d=px(two[1]);
    var pz=${JSON.stringify(pz0)};
    /* 拼图块真实轮廓：两张图差异大的像素的外框 */
    var l=W,r=-1,t=H,bt=-1;
    var x0=Math.max(0,Math.floor(pz.x)-2),x1=Math.min(W,Math.ceil(pz.x+pz.w)+2),ya=Math.max(0,Math.floor(pz.y)-2),yb=Math.min(H,Math.ceil(pz.y+pz.h)+2);
    for(var yy=ya;yy<yb;yy++)for(var xx=x0;xx<x1;xx++){var q=(yy*W+xx)*4;
      if(Math.abs(a[q]-d[q])+Math.abs(a[q+1]-d[q+1])+Math.abs(a[q+2]-d[q+2])>45){if(xx<l)l=xx;if(xx>r)r=xx;if(yy<t)t=yy;if(yy>bt)bt=yy;}}
    if(r>l+8&&bt>t+8) pz={x:l,y:t,w:r-l+1,h:bt-t+1};
    var pw=Math.max(10,Math.round(pz.w));
    var from=Math.round(pz.x+pw*0.8);
    /* ════ 主算法（2026-12-03 重写）：拿拼图块的真实形状当模板，比对 RGB 三通道 ════
       为什么换掉原来的亮度列投影：它把每一列压成一个亮度均值，再找偏离中位数最多的窗口。
       这在灰底、低饱和的图上够用，但 某 WMS 的验证图是**高饱和彩色几何块**拼出来的底，
       相邻色块（饱和绿 / 饱和粉）亮度本来就相近，而缺口的"暗"反而没有色块之间的落差大，
       于是算出来的缺口位置完全不对 —— 实测算出拖 109px，对着截图量真实约 243px，差一倍多。
       更要命的是**它算错时不报错**，只安静地拖一个错距离，看起来像"拖过了"。

       新做法抓住一个事实：缺口就是拼图块被挖掉留下的洞，**两者形状完全一样**。
       上面的差分（有拼图块 / 无拼图块两张图）已经把拼图块的像素轮廓精确抠出来了，
       直接拿它当掩码在背景图上滑窗：掩码落在缺口上时，掩码内的颜色（洞）与紧贴它的
       环带颜色（洞周围的背景）差别最大。用 RGB 欧氏距离代替亮度，彩色底上才分得开；
       再给"内部比四周暗"加一点权重，因为挖掉的洞通常是暗的。 */
    var mask=[];
    for(var my=pz.y;my<pz.y+pz.h;my++){
      for(var mx=pz.x;mx<pz.x+pz.w;mx++){
        var mq=((my|0)*W+(mx|0))*4;
        if(Math.abs(a[mq]-d[mq])+Math.abs(a[mq+1]-d[mq+1])+Math.abs(a[mq+2]-d[mq+2])>45)
          mask.push(((my-pz.y)|0)*1000+((mx-pz.x)|0));
      }
    }
    var best=-1,bestDev=-1,pad=4;
    if(mask.length>=20){
      for(var s=from;s+pz.w<=W;s++){
        var iR=0,iG=0,iB=0,iN=0;
        for(var k=0;k<mask.length;k++){
          var ddy=(mask[k]/1000)|0,ddx=mask[k]%1000;
          var py2=(pz.y|0)+ddy,px2=s+ddx;
          if(py2<0||py2>=H||px2<0||px2>=W) continue;
          var q2=(py2*W+px2)*4; iR+=d[q2];iG+=d[q2+1];iB+=d[q2+2];iN++;
        }
        if(iN<20) continue;
        iR/=iN;iG/=iN;iB/=iN;
        var oR=0,oG=0,oB=0,oN=0;
        for(var ry=(pz.y|0)-pad;ry<(pz.y|0)+pz.h+pad;ry++){
          for(var rx=s-pad;rx<s+pz.w+pad;rx++){
            if(ry<0||ry>=H||rx<0||rx>=W) continue;
            if(ry>=(pz.y|0)&&ry<(pz.y|0)+pz.h&&rx>=s&&rx<s+pz.w) continue;
            var q3=(ry*W+rx)*4; oR+=d[q3];oG+=d[q3+1];oB+=d[q3+2];oN++;
          }
        }
        if(oN<20) continue;
        oR/=oN;oG/=oN;oB/=oN;
        var rgbDist=Math.sqrt((iR-oR)*(iR-oR)+(iG-oG)*(iG-oG)+(iB-oB)*(iB-oB));
        var darker=((oR+oG+oB)-(iR+iG+iB))/3;
        var score=rgbDist+(darker>0?darker*0.8:0);
        if(score>bestDev){bestDev=score;best=s;}
      }
    }
    done(JSON.stringify({gap:best,pzX:pz.x,dev:Math.round(bestDev*10)/10,W:W,H:H,maskPx:mask.length}));
  }).catch(function(){done(JSON.stringify({gap:-1,why:'截图载入失败'}));});
})`;

/* 人手轨迹：先快后慢 + 过冲回拉 + 纵向抖动 */
/* ════ 人手轨迹（2026-12-03 放慢加密）════
   原来：26~40 步 × 每步 8~20ms，整条轨迹算上回拉只有 300ms~1 秒。
   拖 218px 只用 600ms，等于平均 360px/秒，而且每步跨 5~8px —— 真实鼠标的
   移动事件密度远比这高，速度也慢得多（真人要看准缺口、对齐、微调，通常 1~2.5 秒）。
   验证码后端普遍会看轨迹的采样密度、总时长、速度曲线，太快太稀就是机器。
   某 WMS 实测：距离算对了（算 218px，目测 213px）仍然不过，排除距离因素后
   轨迹是最大嫌疑，所以这里加密采样、放慢节奏、补上人手特有的停顿。 */
function humanPath(dist) {
  const over = Math.max(3, Math.min(8, dist * 0.04));
  const steps = Math.round(rnd(50, 75));
  const pts = [];
  /* 起手：人按下滑块后会先顿一下，再开始推 */
  pts.push({ dx: 0, dy: rnd(-0.5, 0.5), wait: rnd(90, 190) });
  const pause1 = Math.round(steps * rnd(0.3, 0.45));
  const pause2 = Math.round(steps * rnd(0.6, 0.78));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = t < 0.72 ? (t / 0.72) ** 0.62 * 0.88 : 0.88 + ((t - 0.72) / 0.28) * 0.12;
    /* 中途两次微停顿：人推到一半会瞄一眼缺口再调整 */
    const extra = (i === pause1 || i === pause2) ? rnd(70, 160) : 0;
    pts.push({ dx: (dist + over) * ease, dy: rnd(-1.6, 1.6), wait: rnd(12, 30) + extra });
  }
  const back = Math.round(rnd(4, 7));
  for (let i = 1; i <= back; i++) pts.push({ dx: dist + over * (1 - i / back), dy: rnd(-1, 1), wait: rnd(25, 55) });
  /* 松手前再停一下：人确认对齐了才放开 */
  pts.push({ dx: dist, dy: 0, wait: rnd(110, 230) });
  return pts;
}

async function shotRegion(c, r) {
  const m = JSON.parse(await c.evalv('JSON.stringify({d:devicePixelRatio||1})'));
  const { result } = await c.send('Page.captureScreenshot', { format: 'png',
    clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 / m.d } });
  return 'data:image/png;base64,' + result.data;
}

async function attempt(c, dry, forceDist) {
  const info = JSON.parse(await c.evalv(PROBE) || '{}');
  if (!info.ok) return { done: false, fatal: '探测失败：' + info.why };
  if (!info.handle) return { done: false, fatal: '没找到可拖动的手柄（页面上可能不是滑块验证）' };
  const hx = info.handle.x + info.handle.w / 2, hy = info.handle.y + info.handle.h / 2;
  let dist, how;
  if (info.pz) {
    const pzRel = { x: info.pz.x - info.bg.x, y: info.pz.y - info.bg.y, w: info.pz.w, h: info.pz.h };
    const withPz = await shotRegion(c, info.bg);
    await c.evalv(`(function(){var e=document.querySelector('[data-rpa-piece]');if(e){e.dataset.rpaVis=e.style.visibility;e.style.visibility='hidden';}})()`);
    await sleep(120);
    const noPz = await shotRegion(c, info.bg);
    await c.evalv(`(function(){var e=document.querySelector('[data-rpa-piece]');if(e){e.style.visibility=e.dataset.rpaVis||'';}})()`);
    const a = JSON.parse(await c.evalv(ANALYZE(withPz, noPz, pzRel), true) || '{}');
    if (a.gap > 0) { dist = a.gap - a.pzX; how = '拼图：拼图左沿 ' + Math.round(a.pzX) + ' → 缺口左沿 ' + a.gap + '（偏离度 ' + a.dev + '）'; }
  }
  if (!(dist > 4)) { dist = info.trackRight - (info.handle.x + info.handle.w) - 2; how = '没找到拼图块 → 当纯滑动条拖到最右'; }
  /* ⚠️ 2026-12-03 加 --dist 人工兜底。为什么需要：像素分析找缺口并不总是对，而且
     **它算错时不会报错**，只会安静地拖一个错距离，表面上"拖过了"、验证框还在。
     实测 某 WMS 登录页：自动算出"缺口左沿 116 → 拖 109px"，但对着截图量，
     拼图块左沿在 652、缺口左沿在 895，真实要拖约 243px —— 差了一倍多。
     这类图（彩色高饱和背景 + 两块形状相近的拼图）最容易骗过亮度差算法。
     所以留一个入口：自己看截图量出距离，用 --dist 直接指定，不再猜。 */
  if (forceDist > 0) { how = '人工指定距离（--dist）'; dist = forceDist; }
  console.log('   ' + how + ' · 手柄 (' + Math.round(hx) + ',' + Math.round(hy) + ') · 拖 ' + Math.round(dist) + 'px');
  if (dry) return { done: true, dry: true };

  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx, y: hy, buttons: 0 });
  await sleep(rnd(60, 120));
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hx, y: hy, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(rnd(80, 160));
  for (const p of humanPath(dist)) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx + p.dx, y: hy + p.dy, button: 'left', buttons: 1 });
    await sleep(p.wait);
  }
  await sleep(rnd(150, 300));
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hx + dist, y: hy, button: 'left', buttons: 0, clickCount: 1 });
  /* ════ 松手后【轮询等结果】，不要固定等 2.2 秒（2026-12-03 实测根治）════
     原来松手后硬等 2200ms 就判定过没过。在网速正常的站上够用，但 某 WMS 这种
     单页要 75 秒才加载完的站，校验请求十几秒才回得来 —— 2.2 秒时验证框当然还在，
     于是被判"没过"，紧接着去点刷新换一张图，**把正在飞的那次校验直接打断了**。
     表现就是：每拖一次都"失败"并换新图，永远过不去，而距离和轨迹其实都是对的。
     改成轮询：每 1.2 秒看一次验证框还在不在，最多等 30 秒，一消失立刻返回。
     快的站照样秒过（第一次轮询就发现没了），慢的站也不会被自己掐断。 */
  let gone = false;
  for (let w = 0; w < 25; w++) {
    await sleep(1200);
    const st = JSON.parse(await c.evalv(PROBE) || '{}');
    if (!st.ok || !st.bg || Math.abs(st.bg.x - info.bg.x) > 3 || Math.abs(st.bg.y - info.bg.y) > 3) { gone = true; break; }
  }
  return { done: gone, refresh: info.refresh };
}

(async () => {
  const port = +(process.argv.find(a => /^\d+$/.test(a)) || 9222);
  const dry = process.argv.includes('--dry');
  const di = process.argv.indexOf('--dist');
  const forceDist = di > 0 ? +process.argv[di + 1] : 0;
  const c = await connect(port);
  try { await c.send('Page.bringToFront'); } catch (_) {}
  try {
    for (let i = 1; i <= 4; i++) {
      const r = await attempt(c, dry, forceDist);
      if (r.fatal) { console.error('✗ ' + r.fatal); process.exit(1); }
      if (r.dry) { console.log('(--dry 只算不拖)'); return; }
      if (r.done) { console.log('✅ 第 ' + i + ' 次过关 · 当前 ' + await c.evalv('location.href')); return; }
      console.log('   第 ' + i + ' 次没过，换一张重来');
      if (r.refresh) {
        for (const t of ['mousePressed', 'mouseReleased'])
          await c.send('Input.dispatchMouseEvent', { type: t, x: r.refresh.x, y: r.refresh.y, button: 'left', buttons: t === 'mousePressed' ? 1 : 0, clickCount: 1 });
      }
      await sleep(1800);
    }
    console.error('✗ 4 次都没过');
    process.exit(3);
  } finally { c.close(); }
})().catch(e => { console.error('滑块处理失败:', e.message); process.exit(1); });
