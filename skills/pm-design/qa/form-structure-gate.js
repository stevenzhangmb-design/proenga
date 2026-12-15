#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   表单结构闸 · form-structure-gate.js
   ────────────────────────────────────────────────────────────────────────
   卡的是「页面怎么排」这一层：整页新增/编辑表单与弹窗里的控件该多高多宽、
   标签多大、行距多少、按钮最小宽多少。

   为什么要有这道闸（2026-12-04 用户逐条指出后实测确认）：
     规范此前只定义了组件长什么样，没定义页面怎么排，于是每次画都靠现场发挥。
     实测骨架与真系统的差距：整页控件宽 514.7 对 400、列步进 535 对 448、
     弹窗控件 24/22/12px 对 32/30/14px、页脚按钮最小宽缺失（60 对 80）。
     而当时【没有任何一道闸能判红】——弹窗宽画错、行距画错、输入框宽画错、
     标签位置画错，五问里一道都拦不住。这道闸就是来堵这个口子的。

   基线出处：system-design-spec.md §7.8（整页表单结构层）、§7.9（弹窗结构层），
   两节的值全部来自 2026-12-04 登录真系统逐值复量，不是推导也不是沿用旧稿。

   用法：
     node form-structure-gate.js <交付件.html 或 _bld.html>
     node form-structure-gate.js <交付件.html> --page <页id>     只验某一页
   没给路径时自动找随包样例，便于自测。

   ⚠️ 本闸只判红不给 warn 通道。此前 label 位置那一条就是被 warn 口子放过的，
      警告不拦 = 等于没有。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
/* 接临时文件沙盒：本闸要给无头浏览器开用户目录，不接的话这些目录会一直留在硬盘上。
   用户 2026-12-04 明令「临时文件时刻删除」，㊼ 闸会硬拦不接沙盒的工具。 */
require('../../_shared/qa/_tmp-sandbox');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

/* ── 基线：§7.8 / §7.9 的实测值 ─────────────────────────────────────── */
const BASE = {
  整页: {
    控件外高: 32, 控件内高: 30, 控件字号: '14px',
    控件宽: 400, 列间距: 48,
    标签字号: '14px', 标签行高: '22px', 标签下间距: '8px',
    字段下间距: '10px',
    页脚按钮最小宽: 80, 按钮高: 32, 按钮圆角: '4px'
  },
  弹窗: {
    控件外高: 32, 控件内高: 30, 控件字号: '14px', 控件内边距: '1px 11px',
    标签字号: '14px',
    圆角: '4px', 内边距: '20px',
    页脚按钮最小宽: 80
  }
};
/* 允许的误差：尺寸类 ±2px（渲染舍入），其余必须逐字相等 */
const TOL = 2;

const target = process.argv[2];
const onlyPage = process.argv.includes('--page') ? process.argv[process.argv.indexOf('--page') + 1] : null;

function findChrome() {
  const c = process.platform === 'win32'
    ? ['C:/Program Files/Google/Chrome/Application/chrome.exe',
       'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
       'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
  return process.env.CHROME_PATH || c.find(x => fs.existsSync(x)) || null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* 端口交给系统分配。写死端口在并发时会撞车，回归检查已经栽过一次。 */
function serve(file) {
  return new Promise((res, rej) => {
    const dir = path.dirname(path.resolve(file));
    const srv = http.createServer((q, s) => {
      const f = decodeURIComponent(q.url.split('?')[0]);
      const p = f === '/deliv.html' ? path.resolve(file) : path.join(dir, f);
      fs.readFile(p, (e, d) => {
        if (e) { s.writeHead(404); s.end('nf'); return; }
        s.writeHead(200, { 'Content-Type': /\.html$/i.test(p) ? 'text/html; charset=utf-8' : 'application/octet-stream' });
        s.end(d);
      });
    });
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => res({ srv, port: srv.address().port }));
  });
}

async function cdp(chrome, ud) {
  const portFile = path.join(ud, 'DevToolsActivePort');
  try { fs.rmSync(portFile, { force: true }); } catch (_) {}
  const ch = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--hide-scrollbars', '--window-size=1680,1200', '--force-device-scale-factor=1',
    '--remote-debugging-port=0', '--user-data-dir=' + ud, 'about:blank'], { stdio: 'ignore' });
  let ws = '';
  for (let i = 0; i < 150 && !ws; i++) {
    try { const [p, s] = fs.readFileSync(portFile, 'utf8').split(/\r?\n/); if (p && s) ws = 'ws://127.0.0.1:' + p + s; } catch (_) {}
    if (!ws) await sleep(100);
  }
  if (!ws) { try { ch.kill(); } catch (_) {} throw new Error('无头浏览器没起来'); }
  const sock = new WebSocket(ws);
  const client = await new Promise((res, rej) => {
    let id = 0; const pend = new Map();
    sock.onmessage = ev => {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (m.id && pend.has(m.id)) { const q = pend.get(m.id); pend.delete(m.id); m.error ? q.rej(new Error(m.error.message)) : q.res(m.result); }
    };
    sock.onerror = () => rej(new Error('调试通道连不上'));
    sock.onopen = () => res({
      send(method, params = {}, sid) {
        return new Promise((r2, j2) => { const i = ++id; pend.set(i, { res: r2, rej: j2 }); sock.send(JSON.stringify(sid ? { id: i, method, params, sessionId: sid } : { id: i, method, params })); });
      },
      close() { try { sock.close(); } catch (_) {} }
    });
  });
  return { ch, client };
}

/* 页面里跑的量测脚本：整页表单 + 当前打开的弹窗，各量一组 */
const MEASURE = `(function(){
  function vis(e){var r=e.getBoundingClientRect(),s=getComputedStyle(e);
    return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';}
  function px(v){return Math.round(parseFloat(v)||0);}
  function mode(a){if(!a.length)return null;var m={},b=null,n=0;
    a.forEach(function(v){m[v]=(m[v]||0)+1;if(m[v]>n){n=m[v];b=v;}});return b;}
  function grab(scope,inDialog){
    /* 只在【表单容器】里找，不要全页找再排除。
       全页找会把分页跳转框、表格内编辑框这些零散控件也算进来，
       拿它们去比「整页表单该怎么排」必然误判——实测就撞上过（量到 3 个控件、宽 96、列间距 336）。 */
    var roots=inDialog?[scope]
      /* §2026-12-15 补 .el-form：实测本机三个真实原型、七个页面，这道闸每次都报「没有表单容器」。
         原因是只认了 .page-form 这几个骨架自定义类名，而 Element Plus 自己的 .el-form 没列进来 —— 
         页面上明明有 el-form×1、el-form-item×7，闸却说没表单。一道在真实原型上永远跑不起来的闸等于没有。
         排除 .el-form--inline：那是筛选区（横排），不是要量的整页表单（label 在上方）。 */
      :[].slice.call(document.querySelectorAll('.page-form,.form-grid,.pf-contents,.form-box,.form_box_top,.el-form:not(.el-form--inline)')).filter(vis)
         .filter(function(e){return !e.closest('.zgl-search-box,.search-main,.search-box,.el-dialog');});
    if(!roots.length) return null;
    var seen=[],wraps=[];
    roots.forEach(function(root){
      [].slice.call(root.querySelectorAll('.el-input__wrapper,.el-select__wrapper')).filter(vis)
        .filter(function(w){return inDialog?true:!w.closest('.el-dialog');})
        .filter(function(w){return !w.closest('.zgl-search-box,.search-main,.search-box,.el-pagination');})
        .forEach(function(w){ if(seen.indexOf(w)<0){seen.push(w);wraps.push(w);} });
    });
    if(!wraps.length) return null;
    var hs=[],ihs=[],fs2=[],ws=[],ps=[],xs=[];
    wraps.forEach(function(w){
      var r=w.getBoundingClientRect(),g=getComputedStyle(w),inp=w.querySelector('input');
      hs.push(px(r.height)); ws.push(px(r.width)); fs2.push(g.fontSize); ps.push(g.padding);
      if(inp) ihs.push(px(inp.getBoundingClientRect().height));
      xs.push(px(r.left));
    });
    var cols=[]; xs.slice().sort(function(a,b){return a-b;}).forEach(function(x){
      if(!cols.length||x-cols[cols.length-1]>30) cols.push(x);});
    var gaps=[]; for(var i=1;i<cols.length;i++) gaps.push(cols[i]-cols[i-1]-(mode(ws)||0));
    var labs=[].slice.call(scope.querySelectorAll('.el-form-item__label')).filter(vis)
      .filter(function(l){return inDialog?true:!l.closest('.el-dialog');});
    var lg=labs.length?getComputedStyle(labs[0]):null;
    var items=[].slice.call(scope.querySelectorAll('.el-form-item')).filter(vis)
      .filter(function(l){return inDialog?true:!l.closest('.el-dialog');});
    var ig=items.length?getComputedStyle(items[0]):null;
    var btns=[].slice.call(scope.querySelectorAll('.el-button')).filter(vis)
      .filter(function(b){return inDialog?!!b.closest('.el-dialog__footer'):!!b.closest('.page-form-footer,.form-footer,.detail-footer');});
    var bg=btns.length?getComputedStyle(btns[0]):null;
    return {
      控件外高:mode(hs), 控件内高:mode(ihs), 控件字号:mode(fs2), 控件宽:mode(ws), 控件内边距:mode(ps),
      列间距:gaps.length?mode(gaps):null,
      标签字号:lg?lg.fontSize:null, 标签行高:lg?lg.lineHeight:null, 标签下间距:lg?lg.marginBottom:null,
      字段下间距:ig?ig.marginBottom:null,
      页脚按钮最小宽:bg?px(bg.minWidth):null,
      按钮高:btns.length?px(btns[0].getBoundingClientRect().height):null,
      按钮圆角:bg?bg.borderRadius:null,
      样本:wraps.length
    };
  }
  /* 找不到表单容器时，把页面上出现过的、名字像表单的容器类名列出来。
     不然只会得到一句「没有表单容器」，不知道是真没有、还是选择器没对上。 */
  function hint(){
    var s={};
    [].slice.call(document.querySelectorAll('div,section,form')).forEach(function(e){
      if(!vis(e)) return;
      var c=(typeof e.className==='string')?e.className:'';
      c.split(/\\s+/).forEach(function(n){
        if(/form|pf-|field|card/i.test(n)) s[n]=(s[n]||0)+1;
      });
    });
    return Object.keys(s).sort(function(a,b){return s[b]-s[a];}).slice(0,10)
      .map(function(k){return k+'×'+s[k];});
  }
  var out={整页:grab(document,false)};
  if(!out.整页) out.容器线索=hint();
  /* §2026-12-15 从所有打开着的弹窗里挑【控件最多】的那个，不要固定取第一个。
     实测：驱动打开的是一个列表弹窗（里面一个输入控件都没有），闸取到它就报「只有 0 个控件」，
     于是整道闸在真实原型上永远验不到东西。要量的是表单弹窗，按控件数挑才挑得对。 */
  var dlg=[].slice.call(document.querySelectorAll('.el-dialog')).filter(vis)
    .map(function(d){return [d, d.querySelectorAll('.el-input__wrapper,.el-select__wrapper').length];})
    .sort(function(a,b){return b[1]-a[1];}).map(function(x){return x[0];})[0];
  if(dlg){
    var d=grab(dlg,true)||{};
    var dg=getComputedStyle(dlg);
    d.圆角=dg.borderRadius; d.内边距=dg.padding;
    out.弹窗=d;
  }
  return JSON.stringify(out);
})()`;

function cmp(得, 期, 项) {
  if (得 === null || 得 === undefined) return null;         // 这一项这页没有，不判
  if (typeof 期 === 'number') {
    const v = typeof 得 === 'number' ? 得 : parseFloat(得);
    if (isNaN(v)) return 项 + '：量不到（实际 ' + 得 + '）';
    return Math.abs(v - 期) <= TOL ? null : 项 + '：应 ' + 期 + '，实际 ' + v;
  }
  return String(得) === String(期) ? null : 项 + '：应 ' + 期 + '，实际 ' + 得;
}

(async () => {
  let file = target;
  if (!file) {
    try { file = require('./_sample-deliverable').sampleDeliverable(); } catch (_) {}
  }
  if (!file || !fs.existsSync(file)) {
    console.log('㊿ 表单结构闸：没给交付件路径、也拿不到随包样例，跳过（用法见文件头）');
    process.exit(0);
  }
  const chrome = findChrome();
  if (!chrome) { console.log('㊿ 表单结构闸：本机没找到 Chrome，跳过'); process.exit(0); }

  const { srv, port } = await serve(file);
  const ud = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fsg-'));
  let ch = null, client = null;
  /* §2026-12-15 这份原型选没选默认 UI 规范。骨架那批规范样式都写成 html.strict-spec 开头，
     没选默认规范的原型一条都不生效，这时拿默认规范基线去判它，报出来全是误报。 */
  let DEFAULT_SPEC = true;
  const bad = [];
  let 验过 = 0;                     // 真正比对过的区域数；一处都没有时绝不能报通过
  try {
    ({ ch, client } = await cdp(chrome, ud));
    const tgt = await client.send('Target.createTarget', { url: 'about:blank' });
    const att = await client.send('Target.attachToTarget', { targetId: tgt.targetId, flatten: true });
    const send = (m, p) => client.send(m, p, att.sessionId);
    await send('Page.enable');
    try { await require('./_anno-isolate').isolateAnnoServer(send); } catch (_) {}
    await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/deliv.html' + (onlyPage ? '?page=' + encodeURIComponent(onlyPage) : '') });

    /* 等页面内容稳定——不按固定时间等，表单渲染完文字长度就不再变了 */
    let last = -1, stable = 0;
    for (let i = 0; i < 100; i++) {
      await sleep(120);
      const r = await send('Runtime.evaluate', {
        expression: "(()=>({len:(document.body.innerText||'').replace(/\\s/g,'').length,ready:document.readyState==='complete'}))()",
        returnByValue: true
      });
      const st = (r.result && r.result.value) || {};
      if (st.len === last) { stable++; if (stable >= 3 && st.ready) break; } else { last = st.len; stable = 0; }
    }

    /* 主动把第一个弹窗叫出来再量。
       §7.9 的基线全是弹窗的值，不开弹窗就永远验不到，那半个闸等于摆设。
       驱动方式和弹窗眼验闸一致：两种取 Vue 实例的路都试（骨架版本不同取法不一样）。 */
    const opened = await send('Runtime.evaluate', {
      expression: `(function(){try{
        var app=document.querySelector('#app'); if(!app) return 'NOAPP';
        var root=(app.__vue_app__&&app.__vue_app__._instance&&app.__vue_app__._instance.proxy)
          ||(app._vnode&&app._vnode.component&&app._vnode.component.proxy);
        if(!root) return 'NOVM';
        /* 骨架里弹窗配置挂在 cfg.dialogs（见骨架模板 el-dialog 那段的 v-if），
           不是挂在页对象上——取错地方会一直拿到 NODLG。 */
        var cfg=root.cfg||{}; var names=Object.keys(cfg.dialogs||{});
        if(!names.length) return 'NODLG（这一页没有配弹窗）';
        /* §2026-12-15 挑【字段最多】的那个弹窗，不要固定取第一个。
           实测：第一个常常是列表或确认类弹窗，里面一个输入控件都没有，闸量到 0 个控件就报
           「不像表单」，于是这半个闸在真实原型上永远验不到东西（本机三个原型七个页面全是这样）。 */
        var 排=names.map(function(n){var d=cfg.dialogs[n]||{};
          var f=(d.fields||[]).length;
          (d.cards||[]).forEach(function(c){f+=((c&&c.fields)||[]).length;});
          return [n,f];}).sort(function(a,b){return b[1]-a[1];});
        if(!排[0][1]) return 'NOFORMDLG（这一页 '+names.length+' 个弹窗都没有表单字段）';
        root.dlgRow=null; root.dialogName=排[0][0]; root.dlgOpen=true;
        return 'OK:'+排[0][0]+'（'+排[0][1]+' 个字段）';
      }catch(e){return 'ERR '+e.message;}})()`, returnByValue: true
    });
    const openRes = (opened.result && opened.result.value) || '';
    if (String(openRes).startsWith('OK')) await sleep(900);

    const r = await send('Runtime.evaluate', { expression: MEASURE, returnByValue: true });
    const got = JSON.parse((r.result && r.result.value) || '{}');
    got.弹窗驱动 = openRes;
    try {
      const sr = await send('Runtime.evaluate', { expression: 'document.documentElement.classList.contains("strict-spec")', returnByValue: true });
      DEFAULT_SPEC = !!(sr.result && sr.result.value);
    } catch (_) { DEFAULT_SPEC = false; }

    /* 控件太少说明这页根本不是表单页（列表页也会有一两个零散输入框），
       拿这一两个控件去比"整页表单该怎么排"只会误判。少于 3 个就不判，并说清楚没验。
       这不是放水：没验到就老实说没验到，比假装验过强。 */
    const MIN = 3;
    const 没验 = [];

    for (const 区 of ['整页', '弹窗']) {
      const m = got[区];
      if (!m) { 没验.push(区 + '（这一页没有表单容器）'); continue; }
      if ((m.样本 || 0) < MIN) { 没验.push(区 + '（只有 ' + (m.样本 || 0) + ' 个控件，不像表单）'); continue; }
      验过++;
      for (const k of Object.keys(BASE[区])) {
        const e = cmp(m[k], BASE[区][k], 区 + ' › ' + k);
        if (e) bad.push(e);
      }
    }
    console.log('\n════ ㊿ 表单结构闸 ════  基线：规范 §7.8 / §7.9（真系统实测）');
    if (got.弹窗驱动) console.log('  弹窗驱动：' + got.弹窗驱动);
    if (got.整页 && (got.整页.样本 || 0) >= MIN) console.log('  整页表单：量到 ' + got.整页.样本 + ' 个控件');
    if (got.弹窗 && (got.弹窗.样本 || 0) >= MIN) console.log('  弹窗：量到 ' + got.弹窗.样本 + ' 个控件');
    else if (!got.弹窗) console.log('  弹窗：本页没有打开的弹窗');
    if (没验.length) console.log('  ⚠ 没验到（不算通过）：' + 没验.join('、') + '，换一个有表单的页再跑');
    if (got.容器线索 && got.容器线索.length) {
      console.log('     这一页出现过的疑似表单容器：' + got.容器线索.join('  '));
      console.log('     如果上面有本该识别的容器名，说明闸的容器选择器要补，不是页面没表单。');
    }
  } finally {
    try { client && client.close(); } catch (_) {}
    try { ch && ch.kill(); } catch (_) {}
    try { srv.close(); } catch (_) {}
    try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) {}
  }

  /* 一处都没验到时绝不能说"通过"——那是假绿，正是这道闸要治的毛病。
     明确说没验到，并给出下一步怎么验，退出码按"未跑"处理（0），
     由调用方决定要不要强制指定表单页。 */
  if (!验过) {
    console.log('  ⚠ 这一页没有可验的表单，本闸等于【没跑】，不算通过。');
    console.log('     用 --page <有新增/编辑整页表单的页id> 指定一页再跑。\n');
    process.exit(0);
  }
  if (!bad.length) { console.log('  ✅ 结构层逐值等于规范（验了 ' + 验过 + ' 处）\n'); process.exit(0); }
  if (!DEFAULT_SPEC) {
    console.log('  ⊘ 这份原型没选默认 UI 规范（根元素没有 strict-spec 类），本闸的基线是默认规范，不判红。');
    console.log('     下面 ' + bad.length + ' 处仅供参考（要按默认规范画，在 project-data 里写 choice.ui = default）：\n');
    bad.forEach(b => console.log('   · ' + b));
    process.exit(0);
  }
  console.log('  ❌ ' + bad.length + ' 处与规范对不上：\n');
  bad.forEach(b => console.log('   · ' + b));
  console.log('\n  基线在 system-design-spec.md §7.8 / §7.9，值来自真系统实测。');
  console.log('  对不上就是画错了，改骨架或改原型配置，别改基线。\n');
  process.exit(1);
})().catch(e => { console.error('㊿ 表单结构闸跑挂了：' + e.message); process.exit(1); });
