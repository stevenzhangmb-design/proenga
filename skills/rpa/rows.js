#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   RPA·rows.js —— 列表页的行与行操作（看 + 点）
   ────────────────────────────────────────────────────────────────────────
   为什么要有它：extract.js 抽的是样式令牌（1:1 复刻用），抓不到「这一行是什么单、
   这一行能做哪些操作、点下去出什么」。而调研真系统、写操作手册、验收复刻件时，
   最常做的恰恰是这件事。以前每次现写临时脚本，写完就被清掉，下次重写 —— 违背
   「禁写一次性脚本」，所以沉淀成正式工具。

   用法：
     node rows.js                        列出状态页签、列、每行摘要、每行有哪些操作
     node rows.js --row 0                只看第 0 行（含它的操作图标和坐标）
     node rows.js --row 0 --do 签收      点第 0 行的「签收」，并报弹窗 / 提示 / 跳转
     node rows.js --find POKFX261203006  按单号找到是第几行（配合 --do 用）
     node rows.js --cols                 只看表头
     加 --port 9222 指定端口；RPA_TAB=oms 指定连哪个标签页（同时开两个系统时必带）

   三个踩过的坑，已在代码里处理，别再改回去：
     ① 表格有两种：原生 <table>，和 Element Plus 的 el-table（表头和表体是两张表）。
        所以要分别找「thead 最多的表」和「可见 tbody tr 最多的表」，不能假定同一张。
     ② 行操作是图标不是文字，名字写在 <use xlink:href="#icon-xxx"> 里，比 hover 取
        tooltip 可靠得多 —— 上一次的 tooltip 会残留在 DOM 里，靠「新出现的 tooltip」
        判断会永远取不到，明明有【签收】也报找不到。
     ③ 真实鼠标点这些图标常常没反应（图标本身没有点击处理，处理在父节点上），
        所以先真实鼠标点，没反应再退回 JS 点父节点，并如实打印走的是哪条路。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const { connect } = require('./_cdp');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const argv = process.argv.slice(2);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const has = k => argv.includes(k);
const port = val('--port', 9222);
const rowIdx = val('--row', null);
const doName = val('--do', null);
const findKey = val('--find', null);

/* 图标名 → 中文名。真系统的图标名是英文，手册和人说的是中文，这里对照。
   匹配时不区分大小写、按包含判断，所以 new_icon_ReListing 能匹配到 relisting。 */
const ICON_CN = {
  sign: '签收', receive: '收货', relisting: '上架', view: '查看', detail: '详情',
  print: '打印', edit: '编辑', copy: '复制', more: '更多', del: '删除', delete: '删除',
  receiptlabel: '打印标签', label: '打印标签', export: '导出', download: '下载',
  cancel: '取消', audit: '审核', stop: '停用', mark: '标记',
};

const SCAN = `(function(){try{
  var vis=function(e){if(!e)return false;var r=e.getBoundingClientRect();var s=getComputedStyle(e);
    return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  var txt=function(e){return (e&&e.textContent||'').replace(/\\s+/g,' ').trim();};
  /* 坑①：表头和表体可能不在同一张表里，分别找 */
  var hT=null,hN=0,bT=null,bN=0;
  document.querySelectorAll('table').forEach(function(t){
    if(!vis(t))return;
    var th=t.querySelectorAll('thead th').length;
    if(th>hN){hN=th;hT=t;}
    var tr=[].slice.call(t.querySelectorAll('tbody tr')).filter(function(x){return x.getBoundingClientRect().height>0;}).length;
    if(tr>bN){bN=tr;bT=t;}
  });
  var cols=hT?[].slice.call(hT.querySelectorAll('thead th')).filter(vis).map(txt):[];
  var tabs=[].slice.call(document.querySelectorAll('.el-tabs__item,[role=tab]')).filter(vis).map(txt);
  var btns=[];
  document.querySelectorAll('button,.el-button').forEach(function(b){
    if(!vis(b)||b.closest('.el-dialog'))return;var t=txt(b);if(!t)return;
    var r=b.getBoundingClientRect();
    btns.push({t:t,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),
      primary:/primary/.test(String(b.className||'')),disabled:!!b.disabled});
  });
  var rows=[];
  if(bT){
    [].slice.call(bT.querySelectorAll('tbody tr')).filter(function(x){return x.getBoundingClientRect().height>0;})
    .forEach(function(tr,i){
      var cells=[].slice.call(tr.children).map(txt);
      /* 坑②：操作名写在 svg 的 xlink:href 里 */
      var last=tr.children[tr.children.length-1];
      var ops=[];
      if(last) last.querySelectorAll('svg').forEach(function(g){
        if(!vis(g))return;var u=g.querySelector('use');var r=g.getBoundingClientRect();
        ops.push({icon:String(u&&u.getAttribute('xlink:href')||'').replace(/^#icon-(new_icon_)?/,''),
          x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)});
      });
      rows.push({i:i,cells:cells,ops:ops});
    });
  }
  var pg=document.querySelector('.el-pagination');
  return JSON.stringify({url:location.href,tabs:tabs,cols:cols,btns:btns,rows:rows,
    page:pg?txt(pg):''});
}catch(e){return JSON.stringify({err:String(e&&e.message||e)});}})()`;

const AFTER = `(function(){try{
  var vis=function(e){var r=e.getBoundingClientRect();var s=getComputedStyle(e);
    return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  var txt=function(e){return (e&&e.textContent||'').replace(/\\s+/g,' ').trim();};
  var msgs=[].slice.call(document.querySelectorAll('.el-message,.el-notification')).filter(vis).map(txt);
  /* 「更多」这类操作展开的是下拉浮层，不是弹窗。浮层是 position:fixed，offsetParent 本来就是
     null，所以不能拿 offsetParent 判可见，只看尺寸和 display／visibility。 */
  var pops=[];
  document.querySelectorAll('.el-popper').forEach(function(p){
    var s=getComputedStyle(p); if(s.display==='none'||s.visibility==='hidden')return;
    var items=[];
    p.querySelectorAll('li,.el-dropdown-menu__item,[role=menuitem]').forEach(function(e){
      var t=txt(e); if(!t)return;
      var r=e.getBoundingClientRect();
      items.push({t:t,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),
        disabled:/is-disabled/.test(String(e.className||''))});
    });
    if(items.length) pops.push(items);
  });
  var ds=[].slice.call(document.querySelectorAll('.el-dialog,.el-message-box,.el-drawer')).filter(vis);
  var dlg=null;
  if(ds.length){
    var z=ds[ds.length-1];
    var fields=[];
    z.querySelectorAll('.el-form-item').forEach(function(f){
      if(!vis(f))return;
      var lb=txt(f.querySelector('.el-form-item__label'));
      var inp=f.querySelector('input,textarea');
      fields.push(lb+(/is-required/.test(String(f.className||''))?'★':'')
        +(inp?'['+(inp.getAttribute('placeholder')||'')+(inp.value?('='+inp.value):'')+']':''));
    });
    var bs=[];z.querySelectorAll('button,.el-button').forEach(function(b){if(vis(b)){var t=txt(b);if(t)bs.push(t);}});
    dlg={title:txt(z.querySelector('.el-dialog__title,.el-message-box__title,.el-drawer__title')),
      w:Math.round(z.getBoundingClientRect().width),fields:fields,
      cols:[].slice.call(z.querySelectorAll('thead th')).filter(vis).map(txt),
      btns:bs,body:txt(z).slice(0,300)};
  }
  return JSON.stringify({url:location.href,msgs:msgs,dlg:dlg,pops:pops});
}catch(e){return JSON.stringify({err:String(e&&e.message||e)});}})()`;

const cn = icon => {
  const k = Object.keys(ICON_CN).find(x => icon.toLowerCase().includes(x));
  return k ? ICON_CN[k] : '';
};
const label = o => o.icon + (cn(o.icon) ? '(' + cn(o.icon) + ')' : '');

async function realClick(c, x, y) {
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 }); await sleep(120);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }); await sleep(70);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

(async () => {
  const c = await connect(port);
  try { await c.send('Page.bringToFront'); } catch (_) {}
  const s = JSON.parse(await c.evalv(SCAN) || '{}');
  if (s.err) { console.error('抓取失败：' + s.err); c.close(); process.exit(1); }

  if (findKey) {
    const hit = (s.rows || []).filter(r => r.cells.join(' ').includes(findKey));
    console.log(hit.length ? hit.map(r => '第 ' + r.i + ' 行：' + r.cells.join(' ｜ ').slice(0, 160)).join('\n')
      : '这一页没有包含「' + findKey + '」的行（共 ' + (s.rows || []).length + ' 行）');
    c.close(); return;
  }
  if (has('--cols')) { console.log('列(' + s.cols.length + ')：' + s.cols.join(' | ')); c.close(); return; }

  if (rowIdx === null) {
    console.log('URL  : ' + s.url);
    if (s.tabs.length) console.log('页签 : ' + s.tabs.join(' | '));
    console.log('列(' + s.cols.length + ') : ' + s.cols.join(' | '));
    console.log('按钮 : ' + s.btns.map(b => b.t + (b.primary ? '(主)' : '') + (b.disabled ? '(禁)' : '')).join('  '));
    console.log('行数 : ' + s.rows.length + (s.page ? '（' + s.page + '）' : ''));
    s.rows.slice(0, 8).forEach(r => {
      console.log('  [' + r.i + '] ' + r.cells.filter(Boolean).join(' ｜ ').slice(0, 150));
      if (r.ops.length) console.log('       操作: ' + r.ops.map(label).join('  '));
    });
    if (s.rows.length > 8) console.log('  …还有 ' + (s.rows.length - 8) + ' 行');
    c.close(); return;
  }

  const row = s.rows[+rowIdx];
  if (!row) { console.error('没有第 ' + rowIdx + ' 行（共 ' + s.rows.length + ' 行）'); c.close(); process.exit(1); }
  if (!doName) {
    console.log('第 ' + rowIdx + ' 行：' + row.cells.filter(Boolean).join(' ｜ '));
    console.log('操作：' + (row.ops.length ? row.ops.map(o => label(o) + '@' + o.x + ',' + o.y).join('  ') : '（这一行没有操作图标）'));
    c.close(); return;
  }

  const t = row.ops.find(o => cn(o.icon) === doName) || row.ops.find(o => o.icon.toLowerCase().includes(doName.toLowerCase()));
  if (!t) {
    console.error('第 ' + rowIdx + ' 行没有「' + doName + '」。这行有：' + row.ops.map(label).join('  '));
    c.close(); process.exit(1);
  }
  const before = s.url;
  console.log('点 ' + label(t) + ' @' + t.x + ',' + t.y);
  await realClick(c, t.x, t.y);
  await sleep(2500);
  let a = JSON.parse(await c.evalv(AFTER) || '{}');
  /* 坑③：真实鼠标常常点不动这些图标，退回 JS 点父节点 */
  if (!a.dlg && !(a.msgs || []).length && a.url === before) {
    const r = await c.evalv(`(function(){try{
      var vis=function(e){var b=e.getBoundingClientRect();return b.width>0&&b.height>0;};
      var bT=null,bN=0;
      document.querySelectorAll('table').forEach(function(t){if(!vis(t))return;
        var n=[].slice.call(t.querySelectorAll('tbody tr')).filter(function(x){return x.getBoundingClientRect().height>0;}).length;
        if(n>bN){bN=n;bT=t;}});
      if(!bT)return 'no-table';
      var tr=[].slice.call(bT.querySelectorAll('tbody tr')).filter(function(x){return x.getBoundingClientRect().height>0;})[${+rowIdx}];
      if(!tr)return 'no-row';
      var td=tr.children[tr.children.length-1];var hit=null;
      td.querySelectorAll('svg').forEach(function(g){
        var u=g.querySelector('use');
        if(String(u&&u.getAttribute('xlink:href')||'').toLowerCase().indexOf(${JSON.stringify(t.icon.toLowerCase())})>=0) hit=g;});
      if(!hit)return 'no-icon';
      var p=hit.parentNode; if(p&&p.click){p.click();return 'js-clicked';} return 'no-handler';
    }catch(e){return 'ERR:'+e.message;}})()`);
    await sleep(2500);
    a = JSON.parse(await c.evalv(AFTER) || '{}');
    console.log('   （真实鼠标没反应，改用 JS 点父节点：' + r + '）');
  }
  if (a.dlg) {
    console.log('✅ 弹出「' + a.dlg.title + '」宽 ' + a.dlg.w + 'px');
    if (a.dlg.fields.length) console.log('   字段: ' + a.dlg.fields.join(' ｜ '));
    if (a.dlg.cols.length) console.log('   表列: ' + a.dlg.cols.join(' | '));
    console.log('   按钮: ' + a.dlg.btns.join(' | '));
    console.log('   正文: ' + a.dlg.body);
  } else if ((a.msgs || []).length) console.log('✅ 提示: ' + a.msgs.join(' / '));
  else if ((a.pops||[]).length) { console.log('✅ 展开菜单：'); (a.pops||[]).forEach(function(g){ console.log('   ' + g.map(function(i){return i.t+(i.disabled?'(禁)':'')+'@'+i.x+','+i.y;}).join('  ')); }); }
  else if (a.url !== before) console.log('✅ 跳转到: ' + a.url);
  else console.log('✗ 点了没反应：没弹窗、没提示、URL 没变。可能这个操作需要先勾选行，或依赖本机打印组件。');
  c.close();
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
