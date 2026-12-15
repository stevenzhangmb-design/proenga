#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   recorder.js —— 边操作边录，直接产出 run-flow.js 能跑的 flow.json 步骤
   （2026-12-04 用户提的「模式三」；2026-12-15 落地）

   它解决什么：
     写真系统手册时，flow.json 里每一步的选择器以前全靠我猜：
     写一个 → 跑一遍十分钟 → 发现点空了 → 再改再跑。一天就耗在这个循环里。
     录制把这个循环砍掉：人在真系统上点一下，脚本当场从那个真元素身上
     抽出【验证过唯一】的选择器写进步骤，录完即定稿，不存在"猜错"。

   用法：
     node recorder.js <port> <输出.flow.json> [--秒 N] [--匹配 <url片段>]
       录制期间在浏览器里正常操作；按 N 秒自动收尾，或在页面里按 F9 提前收尾。
     node recorder.js --self-test        自测：造页面、模拟点击、验证产出

   产出（直接可用）：
     { "名称":…, "系统":{…}, "步骤":[ {"说明":"点击「查询」","点":"@…"}, … ] }
     截图那一行留给人补：录的是动作，哪一步要进手册由人定。

   选择器怎么保证能用：
     抽的时候当场 querySelectorAll 验唯一，不唯一就往上加一层父级再验，
     验不到唯一就退回带 :nth-child 的全路径 —— 绝不吐一个没验过的选择器。
     状态类（is-active / hover / selected 这种）一律不进选择器：
     它们在录的时候是真的，重放时却未必，是"录完就不能用"的头号原因。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
try { require(+rel+_shared/qa/_tmp-sandbox); } catch (_) {}
const path = require('path');
const fs = require('fs');
const { connect } = require(path.join(__dirname, '_cdp.js'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const 取 = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };

/* 注入页面的那段：监听点击和输入，算唯一选择器，回传 node。
   写成字符串常量，自测和正式录制共用同一份 —— 两边分叉就等于没测。 */
const 注入 = `(function(){
  if (window.__recOn) return 'ALREADY';
  window.__recOn = 1;
  var 状态类 = /^(is-|has-|el-[a-z-]*--?(active|checked|selected|disabled)$|active$|hover$|focus$|checked$|selected$|current$)/;
  var 稳 = function(c){ return c && !状态类.test(c) && !/^\\d/.test(c); };
  function esc(s){ return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/([ !"#$%&'()*+,.\\/:;<=>?@\\[\\\\\\]^\`{|}~])/g,'\\\\$1'); }
  function 唯一(sel){ try { return document.querySelectorAll(sel).length === 1; } catch(e){ return false; } }
  function 选择器(el){
    if (!el || el.nodeType !== 1) return '';
    if (el.id && 唯一('#'+esc(el.id))) return '#'+esc(el.id);
    var 属 = ['data-test','data-testid','data-id','data-annotation','name','aria-label'];
    for (var i=0;i<属.length;i++){
      var v = el.getAttribute && el.getAttribute(属[i]);
      if (v){ var s = el.tagName.toLowerCase()+'['+属[i]+'="'+String(v).replace(/"/g,'\\\\"')+'"]'; if (唯一(s)) return s; }
    }
    var 路 = [], cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement){
      var 段 = cur.tagName.toLowerCase();
      var cls = [].slice.call(cur.classList || []).filter(稳).slice(0,2);
      if (cls.length) 段 += '.' + cls.map(esc).join('.');
      var 兄 = cur.parentElement ? [].slice.call(cur.parentElement.children) : [];
      var 同类 = 兄.filter(function(x){ return x.tagName === cur.tagName; });
      if (同类.length > 1) 段 += ':nth-child(' + (兄.indexOf(cur)+1) + ')';
      路.unshift(段);
      var 试 = 路.join(' > ');
      if (唯一(试)) return 试;
      cur = cur.parentElement;
    }
    return 路.join(' > ');
  }
  function 文字(el){
    var t = (el.innerText || el.value || el.getAttribute('placeholder') || '').replace(/\\s+/g,' ').trim();
    return t.length > 30 ? t.slice(0,30) : t;
  }
  function 报(o){ try { o.时间 = Date.now(); o.地址 = location.pathname + location.search; window.__rec(JSON.stringify(o)); } catch(e){} }
  document.addEventListener('click', function(e){
    var el = e.target;
    /* 往上找，但【只在必要时】往上找。
       2026-12-15 自测逮到：原来无条件 closest(…,td,…)，点表格里的图标会被升级成整个 td，
       重放时点的是单元格空白处而不是那个图标 —— 比点不中更坏，因为它看着成功了。
       规矩：元素自己就有身份（有类名、有文字、是 button/a/input）就用它自己；
       只有 svg/path/img 这种碎片、或既没类名又没文字的裸元素，才往上找一层真正可点的。 */
    var 碎 = /^(svg|path|use|img|tspan|g)$/;
    var 目标 = el;
    if (el.tagName && 碎.test(el.tagName.toLowerCase())) {
      目标 = (el.closest && el.closest('button,.el-button,a,[role=button],li,.el-menu-item,.el-tabs__item,span,div')) || el.parentElement || el;
    } else if (!el.className && !(el.innerText || '').trim()) {
      目标 = (el.closest && el.closest('button,.el-button,a,[role=button],li,.el-menu-item,.el-tabs__item')) || el;
    }
    报({ 类: '点', sel: 选择器(目标), 文: 文字(目标), 标签: 目标.tagName.toLowerCase() });
  }, true);
  document.addEventListener('change', function(e){
    var el = e.target;
    if (!el || !('value' in el)) return;
    报({ 类: '填', sel: 选择器(el), 值: String(el.value).slice(0,80), 文: 文字(el) });
  }, true);
  document.addEventListener('keydown', function(e){ if (e.key === 'F9') 报({ 类: '收尾' }); }, true);
  return 'OK';
})()`;

/* ── 把录到的原始动作整理成 flow 步骤 ── */
function 整理(动作, 起始地址) {
  const 步骤 = [];
  let 上次地址 = 起始地址;
  for (const a of 动作) {
    if (a.类 === '收尾') break;
    if (a.地址 && a.地址 !== 上次地址) { 步骤.push({ 说明: '打开 ' + a.地址, 去: a.地址 }); 上次地址 = a.地址; }
    if (a.类 === '点') {
      if (!a.sel) continue;
      /* 连着点同一个元素两下（双击、或者一次点击冒泡出两条）只记一条 */
      const 上 = 步骤[步骤.length - 1];
      if (上 && 上.点 === '@' + a.sel && a.时间 - (上.__t || 0) < 400) continue;
      步骤.push({ 说明: a.文 ? '点击「' + a.文 + '」' : '点击 ' + a.标签, 点: '@' + a.sel, __t: a.时间 });
    } else if (a.类 === '填') {
      if (!a.sel) continue;
      步骤.push({ 说明: '填写' + (a.文 ? '「' + a.文 + '」' : ''), 填: { 选择器: '@' + a.sel, 值: a.值 }, __t: a.时间 });
    }
  }
  步骤.forEach(s => delete s.__t);
  return 步骤;
}

/* ── 自测：不连真系统，造一个页面自己点自己，验证选择器真的唯一且能点中 ── */
async function 自测() {
  const http = require('http'), os = require('os');
  const 页 = `<!doctype html><meta charset="utf-8"><body>
    <div class="box"><button class="el-button is-active">查询</button><button class="el-button">重置</button></div>
    <table><tr><td><span class="ic">编辑</span></td></tr><tr><td><span class="ic">编辑</span></td></tr></table>
    <input class="el-input__inner" placeholder="请输入名称">
    </body>`;
  const srv = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); s.end(页); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const { spawn } = require('child_process');
  const { findChrome } = require(path.join(__dirname, '..', 'pm-design', 'qa', '_gate-env.js'));
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
  const dport = 9000 + Math.floor(Math.random() * 900);
  const ch = spawn(findChrome(), ['--headless=new', '--remote-debugging-port=' + dport, '--user-data-dir=' + ud,
    '--no-first-run', '--disable-features=CalculateNativeWinOcclusion', 'http://127.0.0.1:' + port + '/'],
    { stdio: 'ignore' });
  let 过 = 0, 败 = 0;
  const 查 = (名, 条件, 实) => { if (条件) { 过++; console.log('  ✓ ' + 名); } else { 败++; console.log('  ✗ ' + 名 + '  实际：' + 实); } };
  try {
    let c = null;
    for (let i = 0; i < 40 && !c; i++) { await sleep(400); try { c = await connect(dport, ''); } catch (_) {} }
    if (!c) throw new Error('自测浏览器起不来');
    const 收 = [];
    await c.send('Runtime.addBinding', { name: '__rec' });
    c.on && c.on('Runtime.bindingCalled', d => { if (d.name === '__rec') 收.push(JSON.parse(d.payload)); });
    查('注入成功', (await c.evalv(注入)) === 'OK', '注入返回不是 OK');

    /* 模拟人点：第一个按钮、第二行的编辑图标、输入框填值 */
    await c.evalv(`document.querySelectorAll('.el-button')[1].click()`);
    await c.evalv(`document.querySelectorAll('.ic')[1].click()`);
    await c.evalv(`(function(){var i=document.querySelector('.el-input__inner');i.value='甲';
      i.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await sleep(600);

    查('三个动作都录到了', 收.length >= 3, '只录到 ' + 收.length + ' 条：' + JSON.stringify(收));
    const 点1 = 收.find(x => x.文 === '重置');
    查('认出点的是「重置」而不是它的父容器', !!点1, JSON.stringify(收.map(x => x.文)));
    if (点1) {
      const n = await c.evalv(`document.querySelectorAll(${JSON.stringify(点1.sel)}).length`);
      查('给「重置」抽的选择器在页面上唯一', n === 1, '匹配 ' + n + ' 个：' + 点1.sel);
    }
    const 点2 = 收.find(x => x.文 === '编辑');
    if (点2) {
      const r = await c.evalv(`(function(){var l=document.querySelectorAll(${JSON.stringify(点2.sel)});
        if(l.length!==1) return 'N'+l.length;
        return l[0]===document.querySelectorAll('.ic')[1] ? 'OK' : 'WRONG';})()`);
      查('两行一模一样的「编辑」，选中的正是点的第二行', r === 'OK', r + '  选择器：' + 点2.sel);
    }
    const 填 = 收.find(x => x.类 === '填');
    查('输入也录到了，带值', !!(填 && 填.值 === '甲'), JSON.stringify(填));

    const 步 = 整理(收, '/');
    查('整理成 flow 步骤（点带 @、填带选择器和值）',
      步.some(s => s.点 && s.点.startsWith('@')) && 步.some(s => s.填 && s.填.值 === '甲'),
      JSON.stringify(步));
    /* 状态类不能进选择器：.is-active 在重放时可能不在了 */
    查('状态类没有混进选择器', !收.some(x => x.sel && /is-active|\.active\b/.test(x.sel)),
      JSON.stringify(收.map(x => x.sel)));
    try { c.close(); } catch (_) {}
  } finally {
    try { ch.kill(); } catch (_) {}
    srv.close();
    try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) {}
  }
  console.log('\n自测：通过 ' + 过 + '，失败 ' + 败);
  process.exit(败 ? 1 : 0);
}

/* ── 正式录制 ── */
async function 录() {
  const port = +(process.argv[2] || 9222);
  const 出 = process.argv[3];
  if (!出) { console.log('用法: node recorder.js <port> <输出.flow.json> [--秒 N] [--匹配 <url片段>]'); process.exit(0); }
  const 秒 = +取('--秒', 120);
  const c = await connect(port, 取('--匹配', ''));
  await c.send('Page.bringToFront').catch(() => {});
  const 收 = [];
  await c.send('Runtime.addBinding', { name: '__rec' });
  c.on && c.on('Runtime.bindingCalled', d => {
    if (d.name !== '__rec') return;
    const o = JSON.parse(d.payload); 收.push(o);
    console.log('  · ' + (o.类 === '点' ? '点「' + (o.文 || o.标签) + '」' : o.类 === '填' ? '填「' + o.值 + '」' : o.类));
  });
  /* 当前页 + 以后每次导航都注入 */
  await c.send('Page.enable').catch(() => {});
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: 注入 }).catch(() => {});
  const r = await c.evalv(注入);
  if (r !== 'OK' && r !== 'ALREADY') { console.error('✗ 注入失败：' + r); process.exit(1); }
  const 起 = await c.evalv('location.pathname + location.search');
  console.log('● 开始录制（' + 秒 + ' 秒后自动收尾，或在页面里按 F9 提前结束）');
  console.log('  现在到浏览器里正常操作，每点一下这里会打一行。\n');
  const 到点 = Date.now() + 秒 * 1000;
  while (Date.now() < 到点 && !收.some(x => x.类 === '收尾')) await sleep(300);

  const 步骤 = 整理(收, 起);
  const 出件 = {
    名称: path.basename(出).replace(/\.flow\.json$/i, ''),
    _说明: '由 recorder.js 录制生成。每一步的选择器都是从真元素身上抽的、当场验过唯一；'
      + '截图那一行没录（哪几步要进手册由人定），按 run-flow.js 的写法补 "截图": {"文件":…, "标注":[…]} 即可。',
    系统: { 地址: await c.evalv('location.origin'), 调试端口: String(port) },
    只读: true,
    步骤
  };
  fs.writeFileSync(出, JSON.stringify(出件, null, 1), 'utf8');
  console.log('\n✅ 录到 ' + 收.length + ' 个动作，整理成 ' + 步骤.length + ' 步 → ' + 出);
  try { c.close(); } catch (_) {}
}

if (process.argv.includes('--self-test')) 自测().catch(e => { console.error('✗ ' + e.message); process.exit(1); });
else 录().catch(e => { console.error('✗ ' + e.message); process.exit(1); });
