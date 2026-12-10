#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   手册体检 · check-manual.js（2026-12-07 用户明令「手册要能自己感知系统更新」）
   ────────────────────────────────────────────────────────────────────────
   它解决什么：
     系统改了，手册还停在旧版，用户照着做发现对不上——而且没人知道什么时候开始不准的。

   原理（一份定义，两个用途）：
     手册里每一步本来就是「在哪、点什么、应该出现什么」。把它写成 <手册名>.steps.json 之后，
     同一份定义既能当手册看，也能拿来去真系统跑一遍：对不上就说明系统变了。

   两种用法，用户都要：
     · 随时查：node check-manual.js <steps.json>              （他说查就查）
     · 定时查：周一到周五 10:00 自动跑，见 setup-manual-check.ps1

   判定三档，不许混（混了就等于骗人）：
     ✓ 对得上      手册这条说法在真系统里成立
     ✗ 对不上      找不到手册说的东西 → 手册过期了，要改
     ⚠ 没验到      权限不够 / 没有测试数据 / 登录不上 → 既不算过也不算不过，要在报告里单列

   账号从环境变量取，不写进任何文件。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
require('../_shared/qa/_tmp-sandbox');
const fs = require('fs');
const path = require('path');

const file = process.argv[2];
const JSON_OUT = process.argv.includes('--json');
if (!file) {
  console.log('用法: node check-manual.js <手册名.steps.json> [--json]');
  console.log('  环境变量: 定义里「系统」那段指定的三个（地址 / 账号 / 密码）');
  process.exit(2);
}
if (!fs.existsSync(file)) { console.log('❌ 找不到定义文件: ' + file); process.exit(2); }

let def;
try { def = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
catch (e) { console.log('❌ 定义文件不是合法 JSON: ' + e.message); process.exit(2); }

const sys = def.系统 || {};
const url = process.env[sys.地址环境变量 || 'MANUAL_URL'];
const user = process.env[sys.账号环境变量 || 'MANUAL_USER'];
const pass = process.env[sys.密码环境变量 || 'MANUAL_PASS'];

const steps = def.步骤 || [];
const result = { 手册: def.手册, 时间: new Date().toISOString(), 对得上: [], 对不上: [], 没验到: [] };

/* 没有账号就只能做「离线那半边」：图片在不在、定义和手册对不对得上。
   这半边不需要登录，所以任何时候都能跑，也是定时任务跑不动真系统时的兜底。 */
/* 「配图」允许写一个字符串，也允许写一个数组（一步多图）；都统一成数组再用 */
function 取配图(s) {
  if (!s || !s.配图) return [];
  return Array.isArray(s.配图) ? s.配图.filter(Boolean) : [s.配图];
}

function offlineChecks() {
  const dir = path.join(path.dirname(file), def.图目录 || '');
  const mdPath = path.join(path.dirname(file), def.手册 || '');

  /* ① 配图在不在。一步配多张图是常事（同一步要展示弹窗、报错、结果），所以「配图」写一个字符串或一个数组都认 */
  for (const s of steps) {
    for (const 图 of 取配图(s)) {
      const p = path.join(dir, 图);
      if (fs.existsSync(p)) result.对得上.push({ 步骤: s.id, 项: '配图存在', 值: 图 });
      else result.对不上.push({ 步骤: s.id, 项: '配图丢了', 期望: 图, 实际: '文件不存在' });
    }
  }

  /* ② 定义里写的章节，手册里还在不在（防手册改了定义没跟） */
  if (fs.existsSync(mdPath)) {
    const md = fs.readFileSync(mdPath, 'utf8');
    for (const s of steps) {
      if (!s.手册章节) continue;
      const 节号 = (s.手册章节.match(/^[\d.]+/) || [''])[0];
      if (节号 && md.includes('### ' + 节号) || md.includes('## ' + 节号)) {
        result.对得上.push({ 步骤: s.id, 项: '手册章节还在', 值: s.手册章节 });
      } else {
        result.没验到.push({ 步骤: s.id, 项: '手册章节对不上', 期望: s.手册章节, 原因: '手册里找不到这一节，可能手册改了而定义没跟' });
      }
    }
    /* ③ 手册里引用的图，定义里有没有漏登记 */
    const 用到的图 = [...md.matchAll(/!\[\]\(([^)]+)\)/g)].map(m => path.basename(m[1]));
    const 登记的图 = steps.flatMap(取配图);
    const 漏登记 = 用到的图.filter(g => !登记的图.includes(g));
    if (漏登记.length) {
      result.没验到.push({ 步骤: '(全局)', 项: '有图没登记进定义', 期望: '每张图都归到某一步', 原因: 漏登记.length + ' 张：' + 漏登记.slice(0, 5).join('、') + (漏登记.length > 5 ? ' 等' : '') });
    }
  } else {
    result.没验到.push({ 步骤: '(全局)', 项: '找不到手册正文', 原因: mdPath });
  }
}

/* ───────── 真系统那半边 ─────────
   为什么不自己登录：这类系统登录带滑块或图形验证码，那是人家的防爬机制，
   脚本去绕它既不稳也不该做。所以改成【复用一份带登录态的浏览器档案】——
   人工登录一次，登录态留在档案里，之后定时任务每次复用，过期了就如实报「没验到」。

   核对怎么做：
     · 列表页（定义里写了「网址」）→ 直接导航过去，抽整页可见文字，
       逐个检查「应该有」里列的词在不在。
     · 作业页（没有固定网址，要先打开一张单）→ 从它「承接」的列表页点第一行的行操作图标进去；
       列表为空或点不进去，报「没验到」，不报「对不上」。
     · 「菜单路径」单独验：点开顶部对应菜单，看各级名称还在不在。 */
async function liveChecks() {
  let connect;
  try { ({ connect } = require('../rpa/_cdp.js')); }
  catch (e) {
    result.没验到.push({ 步骤: '(真系统)', 项: '缺 RPA 工具', 原因: '找不到 skills/rpa/_cdp.js，真系统核对跳过：' + e.message });
    return;
  }

  const port = process.env.MANUAL_CDP_PORT || sys.调试端口 || '9742';
  let cdp;
  try { cdp = await connect(port); }
  catch (e) {
    result.没验到.push({
      步骤: '(真系统)', 项: '连不上浏览器', 原因:
        '调试端口 ' + port + ' 上没有浏览器。先用 skills/rpa/launch.js 开一个并人工登录一次（登录态会留在档案里，以后免登录）：' + e.message
    });
    return;
  }

  const base = (url || '').replace(/\/+$/, '');

  /* 抽页面可见文字时，把输入框的占位提示和当前值也拼进来。
     手册里常写「筛选框提示请输入入库订单号」这类，那是 placeholder，innerText 抽不到，
     不拼进来就会把本来好好的说法误判成「找不到」。 */
  const 抽文字 = () => cdp.evalv(`(()=>{
    let t = (document.body && document.body.innerText) || "";
    document.querySelectorAll("input,textarea").forEach(el=>{
      if (el.placeholder) t += "\\n" + el.placeholder;
      if (el.value) t += "\\n" + el.value;
    });
    return t;
  })()`);

  /* 等页面真渲染出来：这套系统首屏脚本大、服务器在巴西，表格常要十几秒才出来。
     只看「文字够长了」会在表格渲染前就返回，于是把有数据的列表误判成空列表。
     所以等到文字连续两次不再变化，或等满 30 秒。 */
  const 去 = async (u) => {
    await cdp.send('Page.navigate', { url: u });
    let 上次 = '', 稳定次数 = 0;
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 500));
      const t = await 抽文字();
      if (t && t.length > 300 && t === 上次) { if (++稳定次数 >= 3) return t; }
      else 稳定次数 = 0;
      上次 = t;
    }
    return 上次;
  };

  try {
    /* 登录态还在不在：进首页，跳到登录页就说明过期了 */
    const home = await 去(base + '/home');
    const nowUrl = await cdp.url();
    if (/\/login/.test(nowUrl) || /Fazer Login|登录|Login/.test(home) && home.length < 2000) {
      result.没验到.push({
        步骤: '(真系统)', 项: '登录态过期', 原因:
          '浏览器档案里的登录态已失效，被跳回登录页。请人工登录一次再跑（登录带滑块验证码，脚本不去绕它）。'
      });
      cdp.close(); return;
    }

    /* 逐步核对 */
    for (const s of steps) {
      const 应该有 = s.应该有 || {};
      let 页面文字 = null;

      if (s.网址) {
        页面文字 = await 去(base + s.网址);
      } else if (s.承接) {
        const 父 = steps.find(x => x.id === s.承接);
        if (!父 || !父.网址) {
          result.没验到.push({ 步骤: s.id, 项: '作业页没法直达', 原因: '它承接的列表页没写网址，自动核对到不了这一页' });
          continue;
        }
        await 去(base + 父.网址);
        /* 「文字稳定」不等于「表格出来了」：筛选区的文字本来就不少，表格还在转圈时
           文字也能连着几次不变，于是就在空表上找行操作图标，把有数据的列表误判成空的。
           所以这里再单独等表格行出现（2026-12-10 实测踩到）。 */
        for (let i = 0; i < 50; i++) {
          const 有行 = await cdp.evalv(`document.querySelectorAll('.el-table__row, tbody tr').length > 0`);
          if (有行 === true) break;
          await new Promise(r => setTimeout(r, 500));
        }
        /* 点第一行的行操作图标进作业页。
           优先按定义里写的「行图标」名精确找（如 sign / receive / ReListing），
           没写就退回「除了查看和打印之外的那一个」——这样换了图标名也还能用。 */
        const 图标 = s.行图标 || '';
        const 进去了 = await cdp.evalv(`(()=>{try{
          const row=document.querySelector('.el-table__row') || document.querySelector('tbody tr');
          if(!row) return 'NOROW';
          const btns=Array.from(row.querySelectorAll('td:last-child .icon-button, td:last-child svg'));
          if(!btns.length) return 'NOBTN';
          const 名 = el => { const u=el.querySelector ? el.querySelector('use') : null;
                             const s=(u&&(u.getAttribute('xlink:href')||u.getAttribute('href')))||'';
                             return s; };
          let 目标 = null;
          ${图标 ? `目标 = btns.find(b => 名(b).indexOf(${JSON.stringify(图标)}) >= 0) || null;` : ''}
          if(!目标) 目标 = btns.find(b => { const n=名(b); return n && !/view|print/i.test(n); }) || null;
          if(!目标) return 'NOMATCH';
          (目标.closest('.icon-button') || 目标).click();
          return 'OK';
        }catch(e){return 'ERR:'+e.message}})()`);
        if (进去了 !== 'OK') {
          const 说明 = {
            NOROW: '所属列表当前没有数据（没有待处理的单据）',
            NOBTN: '行上找不到操作图标',
            NOMATCH: '行上没有匹配的操作图标' + (图标 ? '（定义里写的是 ' + 图标 + '）' : ''),
          }[进去了] || String(进去了);
          result.没验到.push({ 步骤: s.id, 项: '进不去作业页', 原因: 说明 + '，这一步这次没验到' });
          continue;
        }
        /* 和导航一样要等渲染稳定：固定睡 3 秒会在作业页还没画完时就抽文字，
           于是把页面上明明有的东西判成「找不到」 */
        {
          let 上次 = '', 稳定次数 = 0;
          for (let i = 0; i < 40; i++) {
            await new Promise(r => setTimeout(r, 500));
            const t = await 抽文字();
            if (t && t.length > 300 && t === 上次) { if (++稳定次数 >= 3) break; }
            else 稳定次数 = 0;
            上次 = t;
          }
          页面文字 = 上次;
        }
      } else {
        result.没验到.push({ 步骤: s.id, 项: '没写网址也没写承接', 原因: '定义里缺少到达这一页的办法' });
        continue;
      }

      const 文字 = 页面文字 || '';
      if (文字.length < 50) {
        result.没验到.push({ 步骤: s.id, 项: '页面没渲染出内容', 原因: '抽到的文字过少，可能没加载完或路径变了' });
        continue;
      }
      /* 下划线开头的键只给人看，不参与字面匹配。
         因为「页面区块：筛选区 / 状态页签 / 列表」这类是我们给版面起的说明性名字，
         界面上根本不会出现这几个字，拿去比对必然误判成「手册过期」。
         凡是界面上能照原样读到的（按钮、页签、列名、提示语）才写成不带下划线的键。

         还有一类要分开：确认框文字、点【批量】才弹的浮层、点下拉才展开的选项——
         它们要先点一下才出现，只打开页面是看不到的。这类在定义里列进「要点开才看得到」，
         核对时如实记成「没验到」，不冒充「对不上」。机器误报比不检查更糟。 */
      const 要点开 = new Set(s.要点开才看得到 || []);
      for (const [组, 值] of Object.entries(应该有)) {
        if (组.startsWith('_')) continue;
        for (const 词 of (Array.isArray(值) ? 值 : [值])) {
          if (typeof 词 !== 'string' || !词) continue;
          const 净 = 词.replace(/^\+\s*/, '').trim();       // 「+ 添加货位」这类按钮，页面上可能不带那个加号
          if (文字.includes(净)) { result.对得上.push({ 步骤: s.id, 项: 组, 值: 词 }); continue; }
          if (要点开.has(组) || 要点开.has(词)) {
            result.没验到.push({ 步骤: s.id, 项: 组, 期望: 词, 原因: '要先点一下才会出现（确认框、浮层或下拉里的内容），只打开页面看不到，这次没验到' });
          } else {
            result.对不上.push({ 步骤: s.id, 项: 组, 期望: 词, 实际: '这一页上找不到' });
          }
        }
      }
    }
    cdp.close();
  } catch (e) {
    result.没验到.push({ 步骤: '(真系统)', 项: '核对中断', 原因: e.message });
    try { cdp.close(); } catch (_) {}
  }
}

(async () => {

offlineChecks();

if (!url) {
  result.没验到.push({
    步骤: '(真系统)', 项: '没配系统地址', 原因:
      '缺环境变量 ' + (sys.地址环境变量 || 'MANUAL_URL') +
      '；这次只做了离线检查（配图、章节、图是否登记），**真系统里有没有改，这次没验**'
  });
} else {
  await liveChecks();
}

/* ───────── 输出 ───────── */
if (JSON_OUT) { console.log(JSON.stringify(result, null, 2)); process.exit(result.对不上.length ? 1 : 0); }

console.log('════════ 手册体检 ════════');
console.log('  手册: ' + (def.手册 || file));
console.log('  时间: ' + new Date().toLocaleString());
console.log('──────────────────────────');
console.log('  ✓ 对得上 ' + result.对得上.length + ' 项');
if (result.对不上.length) {
  console.log('  ✗ 对不上 ' + result.对不上.length + ' 项 —— 手册这几处过期了，要改：');
  result.对不上.forEach(x => console.log('      · [' + x.步骤 + '] ' + x.项 + '：期望「' + x.期望 + '」，实际「' + x.实际 + '」'));
}
if (result.没验到.length) {
  console.log('  ⚠ 没验到 ' + result.没验到.length + ' 项（不算通过，也不算不通过）：');
  result.没验到.forEach(x => console.log('      · [' + x.步骤 + '] ' + x.项 + '：' + (x.原因 || x.期望)));
}
console.log('──────────────────────────');
if (result.对不上.length) { console.log('  结论：手册有 ' + result.对不上.length + ' 处和实际对不上，需要更新'); process.exit(1); }
if (result.没验到.length) { console.log('  结论：没发现对不上的地方，但有 ' + result.没验到.length + ' 项没验到——不等于手册是准的'); process.exit(0); }
console.log('  结论：全部对得上 ✅');
process.exit(0);

})();
