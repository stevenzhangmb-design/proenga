#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   按流程定义跑一遍真系统，自动截标注图 · run-flow.js
   （2026-12-10 用户明令「你现在这种写操作手册的方式不行，太慢了，而且非常消耗 token」）
   ────────────────────────────────────────────────────────────────────────
   它解决什么：
     写真实系统的手册，每一步都得在系统里点过、截过图。以前是人（或 AI）一步一步点：
     点一下 → 截一张整页图 → 把图读进来看成没成 → 再点下一步。
     图是用来给手册看的，却被当成了操作者的眼睛——一张整页截图读进模型要一两千 token，
     走完一条入库流程读四十多张，光看图就烧掉七八万 token，还慢（每步都要等页面渲染）。

   这里换个办法：
     把整条流程写成一份定义，脚本一次跑完。
     · 每步成没成，用 DOM 查一行文本回答（「待签收(16) 共 3 行」），不截图；
     · 只有【要进手册的那几处】才截图，而且当场用 mark.js 画好红框、箭头、①②③；
     · 最后出一份纯文本报告。
     人只做两件事：写一次定义、看一次报告。

   安全（默认开着，别关）：
     默认只读。凡是会落库的按钮（确定 / 提交 / 保存 / 删除 / 作废…）一律拒点，
     只走到「看得见」为止，收尾自动点【取消】退出。
     真要提交（比如造一单测试数据），在定义里写 "只读": false，并在那一步写 "允许提交": true。

   用法：
     node run-flow.js <流程定义.flow.json> [--dry]      --dry 只打印将要做什么，不连浏览器

   前提：
     一个开着调试端口、已经人工登录过的浏览器（skills/rpa/launch.js 起的那种）。
     不自己登录：这类系统登录带滑块或图形验证码，那是人家的防爬机制，脚本不去绕它。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
require('../_shared/qa/_tmp-sandbox');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const file = process.argv[2];
const DRY = process.argv.includes('--dry');
if (!file) {
  console.log('用法: node run-flow.js <流程定义.flow.json> [--dry]');
  process.exit(2);
}
if (!fs.existsSync(file)) { console.log('❌ 找不到流程定义: ' + file); process.exit(2); }

let def;
try { def = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
catch (e) { console.log('❌ 流程定义不是合法 JSON: ' + e.message); process.exit(2); }

const 系统 = def.系统 || {};
const base = String(系统.地址 || '').replace(/\/+$/, '');
const port = String(系统.调试端口 || process.env.FLOW_CDP_PORT || 9222);
const 图目录 = path.isAbsolute(def.图目录 || '') ? def.图目录 : path.join(path.dirname(file), def.图目录 || '.');
const 步骤 = def.步骤 || [];
const 只读 = def.只读 !== false;          // 不写就是只读

/* 会落库的按钮。只读模式下点到这些就停——宁可少跑一步，也不能在别人的系统里留下脏数据 */
const 危险词 = /确定|确认|提交|保存|删除|作废|发货|签收完成|启用|停用|归档|审核|通过|驳回/;

const 报告 = [];
const 记 = (序, 说明, 结果, 详情) => {
  报告.push({ 序, 说明, 结果, 详情 });
  console.log(`  ${结果 === 'OK' ? '✓' : 结果 === 'SKIP' ? '·' : '✗'} [${序}] ${说明}${详情 ? ' — ' + 详情 : ''}`);
};

if (DRY) {
  console.log('════════ 流程预演（不连浏览器）════════');
  console.log('  系统: ' + base + '   端口: ' + port + '   ' + (只读 ? '只读' : '⚠ 允许提交'));
  console.log('  图目录: ' + 图目录);
  步骤.forEach((s, i) => {
    const 动作 = [];
    if (s.去) 动作.push('打开 ' + s.去);
    if (s.点行图标) 动作.push('点列表第一行的「' + s.点行图标 + '」图标');
    if (s.点) 动作.push('点「' + s.点 + '」');
    if (s.填) 动作.push('填「' + s.填.值 + '」');
    if (s.核对) 动作.push('核对 ' + s.核对.length + ' 项');
    if (s.截图) 动作.push('截图 ' + s.截图.文件);
    console.log(`  ${i + 1}. ${s.说明 || ''}：${动作.join('，') || '（没写动作）'}`);
  });
  process.exit(0);
}

let connect;
try { ({ connect } = require('../rpa/_cdp.js')); }
catch (e) { console.log('❌ 找不到 skills/rpa/_cdp.js：' + e.message); process.exit(2); }

(async () => {
  let cdp;
  try { cdp = await connect(port); }
  catch (e) {
    console.log('❌ 调试端口 ' + port + ' 上没有浏览器。先用 skills/rpa/launch.js 开一个并人工登录一次：' + e.message);
    process.exit(2);
  }

  const 抽文字 = () => cdp.evalv(`(()=>{
    let t=(document.body&&document.body.innerText)||"";
    document.querySelectorAll("input,textarea").forEach(el=>{
      if(el.placeholder) t+="\\n"+el.placeholder;
      if(el.value) t+="\\n"+el.value;
    });
    return t;
  })()`);

  /* 等渲染停下来：这类系统首屏脚本大、服务器远，光看「文字够长了」会在表格出来前就返回 */
  const 等稳定 = async (最多秒 = 30) => {
    let 上次 = '', 稳 = 0;
    for (let i = 0; i < 最多秒 * 2; i++) {
      await new Promise(r => setTimeout(r, 500));
      const t = await 抽文字();
      if (t && t.length > 300 && t === 上次) { if (++稳 >= 3) return t; } else 稳 = 0;
      上次 = t;
    }
    return 上次;
  };

  const 等表格 = async (最多秒 = 25) => {
    for (let i = 0; i < 最多秒 * 2; i++) {
      const 有 = await cdp.evalv(`document.querySelectorAll('.el-table__row, tbody tr').length > 0`);
      if (有 === true) return true;
      await new Promise(r => setTimeout(r, 500));
    }
    return false;
  };

  /* 找元素并真实点击。文字 / @选择器 / "x,y" 三种写法，和 mark.js 保持一致 */
  const 点 = async (目标) => {
    const 位置 = /^\d+\s*,\s*\d+$/.test(目标)
      ? { x: +目标.split(',')[0], y: +目标.split(',')[1] }
      : JSON.parse(await cdp.evalv(`(function(){
          var t=${JSON.stringify(目标)}, el=null;
          if(t.charAt(0)==='@'){ el=document.querySelector(t.slice(1)); }
          else{
            var all=[].slice.call(document.querySelectorAll('button,.el-button,a,span,div,li,i'));
            el=all.filter(function(e){return e.offsetParent!==null
              && (e.textContent||'').replace(/\\s+/g,' ').trim()===t;}).pop()||null;
            if(!el) el=all.filter(function(e){return e.offsetParent!==null
              && (e.textContent||'').replace(/\\s+/g,' ').trim().indexOf(t)>=0;}).pop()||null;
          }
          if(!el) return 'null';
          var r=el.getBoundingClientRect();
          return JSON.stringify({x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)});
        })()`) || 'null');
    if (!位置) return false;
    const { x, y } = 位置;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await new Promise(r => setTimeout(r, 80));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
    await new Promise(r => setTimeout(r, 50));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 });
    return true;
  };

  console.log('════════ 跑流程：' + (def.名称 || path.basename(file)) + ' ════════');
  console.log('  系统: ' + base + '   ' + (只读 ? '只读模式（不会提交任何数据）' : '⚠ 允许提交模式'));

  /* 切界面语言。多语言手册要给每种语言各配一套截图，靠的就是这一步：
     同一份定义跑 N 次，每次先把界面切过去，图落到各自的目录。
     语言入口通常在右上角，切完会整页重载，所以要等久一点。 */
  if (def.语言) {
    await cdp.send('Page.navigate', { url: base + (def.语言入口页 || '/home') });
    await 等稳定();
    const r = await cdp.evalv(`(()=>{try{
      const 名=${JSON.stringify(def.语言)};
      const all=[].slice.call(document.querySelectorAll('li,div,span,a'));
      const 入口=all.filter(e=>e.offsetParent!==null && /中文|Portugu|English|Espa/i.test((e.textContent||'').trim()) && (e.textContent||'').trim().length<12);
      if(!入口.length) return 'NOENTRY';
      入口[0].click();
      return 'CLICKED';
    }catch(e){return 'ERR:'+e.message}})()`);
    if (r === 'CLICKED') {
      await new Promise(x => setTimeout(x, 1200));
      const 选中 = await cdp.evalv(`(()=>{try{
        const 名=${JSON.stringify(def.语言)};
        const li=[].slice.call(document.querySelectorAll('li,div,span,a'))
          .filter(e=>e.offsetParent!==null && (e.textContent||'').trim()===名);
        if(!li.length) return 'NOITEM';
        li[0].click(); return 'OK';
      }catch(e){return 'ERR:'+e.message}})()`);
      if (选中 === 'OK') {
        await new Promise(x => setTimeout(x, 6000));
        await 等稳定();
        console.log('  语言: 已切到「' + def.语言 + '」');
      } else {
        console.log('  ⚠ 语言: 菜单里没找到「' + def.语言 + '」（' + 选中 + '），按当前语言继续');
      }
    } else {
      console.log('  ⚠ 语言: 找不到语言入口（' + r + '），按当前语言继续');
    }
  }

  let 失败 = 0;
  for (let i = 0; i < 步骤.length; i++) {
    const s = 步骤[i];
    const 序 = i + 1;
    const 说明 = s.说明 || '(没写说明)';

    try {
      /* ── 导航 ── */
      if (s.去) {
        await cdp.send('Page.navigate', { url: /^https?:/.test(s.去) ? s.去 : base + s.去 });
        await 等稳定();
        if (s.等表格 !== false) await 等表格();
      }

      /* ── 点列表第一行的行操作图标 ── */
      if (s.点行图标) {
        if (!(await 等表格())) { 记(序, 说明, 'SKIP', '列表没有数据，进不去'); continue; }
        const r = await cdp.evalv(`(()=>{try{
          const row=document.querySelector('.el-table__row')||document.querySelector('tbody tr');
          if(!row) return 'NOROW';
          const btns=Array.from(row.querySelectorAll('td:last-child .icon-button, td:last-child svg'));
          const 名=el=>{const u=el.querySelector?el.querySelector('use'):null;
                        return (u&&(u.getAttribute('xlink:href')||u.getAttribute('href')))||'';};
          let t=btns.find(b=>名(b).indexOf(${JSON.stringify(s.点行图标)})>=0)||null;
          if(!t) t=btns.find(b=>{const n=名(b);return n&&!/view|print/i.test(n);})||null;
          if(!t) return 'NOMATCH';
          (t.closest('.icon-button')||t).click(); return 'OK';
        }catch(e){return 'ERR:'+e.message}})()`);
        if (r !== 'OK') { 记(序, 说明, 'SKIP', '进不去：' + r); continue; }
        await 等稳定();
      }

      /* ── 点按钮 ── */
      if (s.点) {
        if (只读 && 危险词.test(s.点) && !s.允许提交) {
          记(序, 说明, 'SKIP', '只读模式拒点「' + s.点 + '」（会落库）。确实要点就在这一步写 "允许提交": true');
          continue;
        }
        if (!(await 点(s.点))) { 记(序, 说明, 'FAIL', '找不到「' + s.点 + '」'); 失败++; continue; }
        await new Promise(r => setTimeout(r, s.点后等 || 1500));
      }

      /* ── 填值（真实键盘，Element Plus 不认合成事件）── */
      if (s.填) {
        const ok = await 点(s.填.选择器 || s.填.目标);
        if (!ok) { 记(序, 说明, 'FAIL', '找不到输入框 ' + (s.填.选择器 || s.填.目标)); 失败++; continue; }
        await new Promise(r => setTimeout(r, 200));
        for (const ch of String(s.填.值)) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch });
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', text: ch });
          await new Promise(r => setTimeout(r, 40 + Math.random() * 60));
        }
        await new Promise(r => setTimeout(r, 400));
      }

      if (s.等) await new Promise(r => setTimeout(r, s.等));

      /* ── 核对：页面上有没有这些词。一行文本回答，不截图 ── */
      let 核对详情 = '';
      if (s.核对 && s.核对.length) {
        const 文字 = await 抽文字();
        const 缺 = s.核对.filter(w => !文字.includes(String(w).replace(/^\+\s*/, '').trim()));
        if (缺.length) { 记(序, 说明, 'FAIL', '这一页找不到：' + 缺.join('、')); 失败++; continue; }
        核对详情 = '核对 ' + s.核对.length + ' 项全在';
      }

      /* ── 截图：只在这里产图，而且当场画好红框箭头序号 ── */
      if (s.截图) {
        if (!fs.existsSync(图目录)) fs.mkdirSync(图目录, { recursive: true });
        const 出图 = path.join(图目录, s.截图.文件);
        const args = [path.join(__dirname, '..', 'rpa', 'mark.js'), 出图];
        if (s.截图.先点) { args.push('--click', String(s.截图.先点)); }
        for (const m of (s.截图.标注 || [])) args.push(String(m));
        args.push(port);
        const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
        const 输出 = ((r.stdout || '') + (r.stderr || '')).trim();
        if (!fs.existsSync(出图)) { 记(序, 说明, 'FAIL', '没截出图：' + 输出.split('\n').pop()); 失败++; continue; }
        const 漏标 = /没找到：(.+)/.exec(输出);
        核对详情 += (核对详情 ? '；' : '') + '截图 ' + s.截图.文件 + (漏标 ? '（标注漏了：' + 漏标[1] + '）' : '');
      }

      记(序, 说明, 'OK', 核对详情);
    } catch (e) {
      记(序, 说明, 'FAIL', '出错：' + e.message);
      失败++;
    }
  }

  /* 收尾：只读模式下如果还停在作业页，点【取消】退出，别把半填的表单留在那 */
  if (只读 && def.收尾点取消 !== false) {
    try { await 点('取消'); } catch (_) {}
  }

  try { cdp.close(); } catch (_) {}

  const ok = 报告.filter(x => x.结果 === 'OK').length;
  const skip = 报告.filter(x => x.结果 === 'SKIP').length;
  console.log('──────────────────────────');
  console.log(`  完成 ${ok} 步，跳过 ${skip} 步，失败 ${失败} 步`);
  const 图 = 报告.filter(x => /截图 /.test(x.详情 || '')).length;
  if (图) console.log(`  出图 ${图} 张 → ${图目录}`);
  if (失败) { console.log('  结论：有步骤没跑通，上面标 ✗ 的要看'); process.exit(1); }
  if (skip) { console.log('  结论：都跑通了，但有 ' + skip + ' 步被跳过（看上面标 · 的原因）'); process.exit(0); }
  console.log('  结论：整条流程跑通 ✅');
  process.exit(0);
})().catch(e => { console.log('❌ 跑崩了：' + e.message); process.exit(1); });
