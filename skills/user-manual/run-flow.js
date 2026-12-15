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

/* ── 只跑其中一段：--从 N [--到 M] ──
   改坏了一步，不该为它重跑整条流程十分钟。要跑的那一段必须自己能站住，
   也就是第 N 步得是「去某一页」开头（它自带导航），否则从中间插进去会落在上一次的页面上。
   注意：这是【迭代时用的】。交付前必须不带这两个开关整条跑一遍，
   不然别的步骤的图还是上一轮的，四种语言就对不上了。 */
const 取数 = 名 => {
  const i = process.argv.indexOf(名);
  return i > 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : 0;
};
const 从第几步 = 取数('--从');
const 到第几步 = 取数('--到');

const 系统 = def.系统 || {};
const base = String(系统.地址 || '').replace(/\/+$/, '');
/* 端口：环境变量优先。多语言手册要给每种语言各配一套截图，一种语言跑一遍，
   串着跑四遍就是四倍时间。给每种语言分一个浏览器（各自一个端口、各自一份登录档案），
   就能四种语言同时跑，墙钟时间除以四——这时候端口得能从外面指定，
   不能写死在流程定义里（2026-12-14 用户要求提速）。 */
const port = String(process.env.FLOW_CDP_PORT || 系统.调试端口 || 9222);
const 图目录 = path.isAbsolute(def.图目录 || '') ? def.图目录 : path.join(path.dirname(file), def.图目录 || '.');
const 步骤 = def.步骤 || [];
const 只读 = def.只读 !== false;          // 不写就是只读

/* 会落库的按钮。只读模式下点到这些就停——宁可少跑一步，也不能在别人的系统里留下脏数据 */
const 危险词 = /确定|确认|提交|保存|删除|作废|发货|签收完成|启用|停用|归档|审核|通过|驳回/;

/* 本轮开工时刻。用来判断一张图到底是【这次跑出来的】还是上一轮留在目录里的旧货。
   2026-12-11 事故：某一步 mark.js 的 --click 找不到元素、退出码 3、根本没截图，
   但目录里躺着上一轮的同名旧图，下面只判了「文件存在」就记成功，
   于是中文版比另外三种语言「多出」两张——多出来的其实是 12-10 的旧图，
   旧样式（红底白字实心圆）、内容还画错了地方，就这么混进了交付的 Word。
   用户问「为什么中文多了 2 张」才翻出来。文件存在 ≠ 这次生成。 */
const 开工时刻 = Date.now();

const 报告 = [];
/* 每步花了多少秒也记下来。要提速，先得知道时间花在哪一步上——
   不记就只能靠猜，猜出来的数字不能拿去跟人讲（2026-12-14 用户问「提升多少」）。 */
let 本步开始 = Date.now();
let 等稳定耗时 = 0;        // 「等页面不动了」一共等了多久
let 等稳定超时次数 = 0;    // 其中有几次是一直等满上限才放弃
const 记 = (序, 说明, 结果, 详情) => {
  const 秒 = Math.round((Date.now() - 本步开始) / 100) / 10;
  报告.push({ 序, 说明, 结果, 详情, 秒 });
  console.log(`  ${结果 === 'OK' ? '✓' : 结果 === 'SKIP' ? '·' : '✗'} [${序}] ${说明}${详情 ? ' — ' + 详情 : ''}  (${秒}s)`);
};

if (DRY) {
  console.log('════════ 流程预演（不连浏览器）════════');
  console.log('  系统: ' + base + '   端口: ' + port + '   ' + (只读 ? '只读' : '⚠ 允许提交'));
  console.log('  图目录: ' + 图目录);
  步骤.forEach((s, i) => {
    const 动作 = [];
    if (s.去) 动作.push('打开 ' + s.去);
    if (s.点行图标) 动作.push('点列表第一行的「' + s.点行图标 + '」图标');
    if (s.点) 动作.push('点「' + (Array.isArray(s.点) ? s.点.join('」→「') : s.点) + '」');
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

  const 开工时刻2 = Date.now();
  /* 先把窗口提到前台。后台标签页不跑 CSS 过渡，浮层和下拉量出来全是 0×0、
     坐标还互相重叠，点谁都落空——看着像"菜单打不开"，其实是假象
     （2026-12-10 在语言下拉上栽了很久才想起这条）。 */
  try { await cdp.send('Page.bringToFront'); } catch (_) {}

  const 抽文字 = () => cdp.evalv(`(()=>{
    let t=(document.body&&document.body.innerText)||"";
    document.querySelectorAll("input,textarea").forEach(el=>{
      if(el.placeholder) t+="\\n"+el.placeholder;
      if(el.value) t+="\\n"+el.value;
    });
    return t;
  })()`);

  /* 等渲染停下来：这类系统首屏脚本大、服务器远，光看「文字够长了」会在表格出来前就返回 */
  /* 「连续 3 次文字不变、每次隔 500ms」原来是最大的一笔开销：2026-12-14 实测，
     英语那遍总共 428 秒，光这一项就 205 秒（接近一半），而且一次等满上限的都没有
     ——也就是说页面早就好了，纯粹是判据定得太保守，每次都白等一两秒。
     改成连续 2 次、每次隔 300ms：页面真没停下来照样等得住，好了就立刻走。 */
  const 等稳定 = async (最多秒 = 30) => {
    const 起 = Date.now();                     // 想知道时间花在哪，就得量，不能靠猜
    let 上次 = '', 稳 = 0;
    for (let i = 0; i < Math.ceil(最多秒 * 1000 / 300); i++) {
      await new Promise(r => setTimeout(r, 300));
      const t = await 抽文字();
      if (t && t.length > 300 && t === 上次) { if (++稳 >= 2) { 等稳定耗时 += Date.now() - 起; return t; } } else 稳 = 0;
      上次 = t;
    }
    等稳定耗时 += Date.now() - 起;
    等稳定超时次数++;                           // 一直等满上限 = 页面文字根本停不下来，这条路白等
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
    /* 找不到就等一等再找，最多 8 秒。浮层、下拉、弹窗都是动画出来的，
       上一下点完立刻找下一个，常常早到了半秒（2026-12-14：关掉弹窗后紧接着
       点下拉里的「手动选择」，就是这么扑空的）。 */
    const 找 = (强制) => /^\d+\s*,\s*\d+$/.test(目标)
      ? JSON.stringify({ x: +目标.split(',')[0], y: +目标.split(',')[1] })
      : cdp.evalv(`(function(){
          var t=${JSON.stringify(目标)}, el=null;
          /* @选择器要挑【看得见】的那个。页面上常同时存在好几个同类名元素，
             其中大多数是收起来的（下拉选项每个 el-select 都有一份、表格的固定列有影子行），
             用 querySelector 拿第一个，十有八九拿到 0×0 的那个，点到屏幕左上角去了。
             2026-12-11：点下拉里的「手动选择」就是这么点空的。 */
          if(t.charAt(0)==='@'){
            el=[].slice.call(document.querySelectorAll(t.slice(1))).filter(function(e){
              var r=e.getBoundingClientRect(); var s=getComputedStyle(e);
              return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';
            })[0]||null;
          }
          else{
            var all=[].slice.call(document.querySelectorAll('button,.el-button,a,span,div,li,i'));
            el=all.filter(function(e){return e.offsetParent!==null
              && (e.textContent||'').replace(/\\s+/g,' ').trim()===t;}).pop()||null;
            if(!el) el=all.filter(function(e){return e.offsetParent!==null
              && (e.textContent||'').replace(/\\s+/g,' ').trim().indexOf(t)>=0;}).pop()||null;
          }
          if(!el) return 'null';
          var r=el.getBoundingClientRect();
          /* 2026-12-14 实测根治「点了没反应，这一步却报成功」。
             判断一个元素能不能点，不能看 rect —— 2026-12-14 英语手册第 19 步实测：
             货位图标的 rect 老老实实报在 (1426,790)，看着又在视口里又有尺寸，
             可 elementFromPoint(1436,800) 查出来那个位置上坐着的是【分页条】：
             图标被它自己的表格滚动容器裁掉了，rect 却照报原位置。
             照这个坐标点下去，点中的是分页条，弹窗当然不开，脚本却当成点过了往下走，
             截出来的图里什么都没有，还不报错 —— 最难发现的那种错。
             所以改成直接问浏览器：这个点上到底是谁？不是目标元素（或它的祖先/后代），
             就是被挡住或被裁掉了，先滚到中间再说；滚几次还不行就判失败，
             绝不照着一个点不中的坐标硬点。 */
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
          return JSON.stringify({x:cx,y:cy});
        })()`);
    let 串 = 'null', 滚过 = 0;
    for (let 次 = 0; 次 < 22; 次++) {              // 最多等 11 秒
      串 = (await 找(滚过 >= 3)) || 'null';   // 滚了 3 次还进不来，就别再滚了
      if (串 === 'SCROLLED') { 滚过++; await new Promise(z => setTimeout(z, 450)); continue; }
      if (串 !== 'null' && 串 !== 'BLOCKED') break;
      await new Promise(z => setTimeout(z, 500));
    }
    /* BLOCKED = 元素在那儿，但那个点上坐着别人（被遮住或被滚动容器裁掉）。
       宁可这一步判失败、在报告里红一行，也不照着点不中的坐标硬点一下装作成功。 */
    if (串 === 'SCROLLED' || 串 === 'BLOCKED') 串 = 'null';
    const 位置 = JSON.parse(串);
    if (!位置) return false;
    const { x, y } = 位置;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await new Promise(r => setTimeout(r, 80));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
    await new Promise(r => setTimeout(r, 50));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 });
    return true;
  };

  /* ── 认当前界面是哪种语言 ──
     不靠记菜单里的拼写（到底写 Português 还是 Portugués，各家不一样，猜不准），
     改成看界面本身：读顶部导航那几个词，按各语言的特征词认。
     葡语和西语长得很像（Clientes 两边都一样），用 Produto / Producto 这种
     只差一个字母但确实不同的词来分。 */
  const 认语言 = async () => {
    const t = (await 抽文字()).slice(0, 1200);
    if (/首页|客户|商品|入库|出库/.test(t)) return '中文';
    if (/Produto|Saída|Distribuição|Inicial/.test(t)) return '葡语';
    if (/Producto|Salida|Distribución|Inicio/.test(t)) return '西语';
    if (/Home|Customer|Product|Inbound|Outbound/i.test(t)) return '英语';
    return '认不出';
  };

  /* ── 切语言 ──
     ① 真实鼠标点开语言下拉（DOM 的 .click() 打不开 el-dropdown，菜单不展开，
        后面查到的就全是别处的元素——2026-12-10 实测踩到，报「菜单里没找到」，
        其实菜单压根没开）
     ② 把下拉里的项全列出来，按特征认哪个是要的那种语言，不要求拼写一字不差
     ③ 点它，等整页重载
     ④ 回过头看界面本身，确认真的切过去了 */
  /* 切语言的首选办法：改浏览器里存的那个语言键，再刷新。
     为什么不点界面上的语言下拉：那个下拉点不开——菜单节点虽然挂上了，四个选项
     量出来全是宽 99 高 0、坐标完全相同，等于折叠状态，点谁都落空（2026-12-10
     换了悬停、点击、各种触发元素、照搬别处的点击写法，都没能真正展开它）。
     而这类系统本来就把当前语言存在浏览器里，改掉再刷新，整站跟着变，又快又稳。 */
    /* 语言码别想当然：这套系统里西班牙语是 spa，不是常见的 es（2026-12-10 实测，
       写 es 时改了存储也切不过去，因为根本没有叫 es 的语言包）。 */
    const 语言码 = { 中文: 'zh', 葡语: 'pt', 西语: 'spa', 英语: 'en' };

  const 换语言键 = async (想要) => {
    const 码 = 语言码[想要];
    if (!码) return false;
    const r = await cdp.evalv(`(()=>{try{
      const 想=${JSON.stringify(码)};
      let 改了=0;
      for(let i=0;i<localStorage.length;i++){
        const k=localStorage.key(i);
        if(/^(curLang|lang|locale|i18n.?lang)$/i.test(k)){ localStorage.setItem(k,想); 改了++; }
      }
      return 改了;
    }catch(e){return 0}})()`);
    return Number(r) > 0;
  };

  const 切语言 = async (想要, 入口选择器) => {
    const 特征 = { 中文: /中文|简体/, 葡语: /portug/i, 西语: /espa|español|spanish/i, 英语: /english|ingl/i };
    const re = 特征[想要];
    if (!re) return '⚠ 不认识的语言「' + 想要 + '」，按当前语言继续';

    /* 还有一条更直接的路：菜单项本来就在页面里，直接调用它自身的点击方法。
       为什么需要这一手：菜单项量出来是宽 99、高 0，浏览器的命中判定不会把鼠标点算给
       一个高度为 0 的元素，所以真实鼠标怎么点都落空；而它的点击处理函数是绑在元素上的，
       直接调用就生效（2026-12-10 实测，西班牙语就是这么切过去的——它的语言包还没下载过，
       必须经由界面触发加载，改存储那条路对它无效）。 */
    const 点菜单项 = async (re) => {
      const r = await cdp.evalv(`(function(){try{
        var re=${re.toString()};
        var a=[].slice.call(document.querySelectorAll('li.el-dropdown-menu__item,li,.el-dropdown-menu__item'));
        for(var i=0;i<a.length;i++){
          var t=(a[i].textContent||'').trim();
          if(t.length<16 && re.test(t)){ a[i].click(); return t; }
        }
        return '';
      }catch(e){return ''}})()`);
      return r || '';
    };
    {
      const 点到 = await 点菜单项(re);
      if (点到) {
        await new Promise(x => setTimeout(x, 7000));
        await 等稳定();
        const 现在是 = await 认语言();
        if (现在是 === 想要) return '已切到' + 想要 + '（直接触发菜单项「' + 点到 + '」，切完看界面确认过）';
      }
    }

    const 入口 = 入口选择器 || '@.multi-lang-picker';
    /* 先等语言入口真出现再动手。「文字不再变化」只说明渲染停了，不代表顶栏已经挂上——
       页面标签页一多，文字量大，稳定判定会提前返回，于是报「找不到语言入口」
       「当前语言认不出」（2026-12-10 实测踩到）。 */
    for (let i = 0; i < 40; i++) {
      const 有 = await cdp.evalv(`!!document.querySelector(${JSON.stringify(入口.replace(/^@/, ''))})`);
      if (有 === true) break;
      await new Promise(x => setTimeout(x, 500));
    }

    const 已经是 = await 认语言();
    if (已经是 === 想要) return '已经是' + 想要 + '，不用切';

    /* 先走改语言键这条路，成了就不碰界面上的下拉 */
    if (await 换语言键(想要)) {
      await cdp.send('Page.navigate', { url: base + (def.语言入口页 || '/home') });
      await 等稳定();
      for (let i = 0; i < 20; i++) {           // 语言包是另外加载的，再给它一点时间
        const 现在是 = await 认语言();
        if (现在是 === 想要) return '已切到' + 想要 + '（改了浏览器里的语言设置再刷新，切完看界面确认过）';
        await new Promise(x => setTimeout(x, 800));
      }
      const 终 = await 认语言();
      if (终 === 想要) return '已切到' + 想要 + '（改语言设置后刷新）';
      // 没成就往下走，试界面上的下拉
    }
    /* 这类下拉是【悬停】触发的，光点不展开（实测点了之后查到的还是顶部导航，
       说明菜单压根没开）。所以先把真实指针挪过去停一会，再补一下点击兜底。 */
    const 位 = await cdp.evalv(`(function(){
      var el=document.querySelector(${JSON.stringify(入口.replace(/^@/, ''))});
      if(!el) return '';
      var r=el.getBoundingClientRect();
      return JSON.stringify({x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)});
    })()`);
    if (!位) return '⚠ 找不到语言入口 ' + 入口 + '，按当前语言（' + 已经是 + '）继续';
    const { x: ex, y: ey } = JSON.parse(位);
    /* 顺序要紧：先把指针挪过去（组件要先认到「进来了」），再真实点一下。
       只悬停的话菜单节点虽然挂上了，量出来却是高 0，点它的中心会落在项外面——
       看着点了其实没点上。点击才会真正展开成有高度的菜单（2026-12-10 实测）。 */
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 400, buttons: 0 });
    await new Promise(x => setTimeout(x, 300));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ex, y: ey, buttons: 0 });
    await new Promise(x => setTimeout(x, 500));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ex, y: ey, button: 'left', clickCount: 1, buttons: 1 });
    await new Promise(x => setTimeout(x, 60));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y: ey, button: 'left', clickCount: 1, buttons: 0 });
    await new Promise(x => setTimeout(x, 1800));
    /* 别去检测「浮层开了没」再决定要不要补点击：类名各版本不一样，检测不到就会
       多点一次，反而把刚 hover 出来的菜单关掉（2026-12-10 实测卡在这里半天）。
       改成直接按【页面上有没有这种语言的字样】判断，没有才补一次点击。 */
    const 找项 = async () => {
      const r = await cdp.evalv(`(()=>{try{
        const re=${re.toString()};
        /* 两个条件都不能加，否则菜单项会被筛没（2026-12-10 实测卡在这里半天：
           诊断说页面上明明有这种语言的字样，却一个菜单项都找不到）：
           ① 「只要没有子元素的叶子节点」——菜单项常是 <li><span>文字</span></li>，
              li 有子元素被排除，内层 span 又可能量不到尺寸；
           ② 「高度大于 0」——展开动画用变换做时，菜单项量出来是宽 99、高 0，
              文字能读到、位置也对，就是高度为 0。所以只看宽度。 */
        return JSON.stringify([].slice.call(document.querySelectorAll('li,.el-dropdown-menu__item,span,div,a'))
          .filter(e=>{const b=e.getBoundingClientRect();
            const t=(e.textContent||'').trim();
            return b.width>0&&t.length<16&&re.test(t);})
          .map(e=>{const b=e.getBoundingClientRect();
            return {t:(e.textContent||'').trim(),h:Math.round(b.height),
                    x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)};})
          .slice(0,5));
      }catch(e){return '[]'}})()`);
      try { return JSON.parse(r || '[]'); } catch (_) { return []; }
    };
    let 候选 = await 找项();
    let 怎么开的 = 候选.length ? '悬停' : '';
    if (!候选.length) {
      await 点(入口);
      await new Promise(x => setTimeout(x, 1800));
      候选 = await 找项();
      if (候选.length) 怎么开的 = '点击';
    }
    if (!候选.length) {
      /* 两种都没打开。报一句页面上到底有没有这种语言的字样，便于下次一眼看出
         是菜单没开，还是开了但文字对不上。 */
      const 页面有 = await cdp.evalv(`((document.body&&document.body.innerText)||'').search(${re.toString()})>=0`);
      return '⚠ 悬停和点击都没能打开语言菜单（页面上' + (页面有 === true ? '能找到' : '找不到') + 想要 + '的字样），按当前语言（' + 已经是 + '）继续';
    }


    /* 展开动画没放完时菜单项量出来是高 0，这时点它的「中心」会落在项的外面，
       看着点了其实没点上（实测：日志说点了 Portugués，界面还是中文）。
       等到高度正常再点。 */
    for (let i = 0; i < 10 && 候选.length && !候选[0].h; i++) {
      await new Promise(x => setTimeout(x, 400));
      const 再找 = await 找项();
      if (再找.length) 候选 = 再找;
    }

    const 命中 = 候选[0];
    if (!命中) {
      const 旁证 = await cdp.evalv(`(()=>{try{
        return [].slice.call(document.querySelectorAll('li,.el-dropdown-menu__item'))
          .filter(e=>{const b=e.getBoundingClientRect();return b.height>0&&b.width>0;})
          .map(e=>(e.textContent||'').trim()).filter(t=>t&&t.length<16).slice(0,10).join(' / ');
      }catch(e){return ''}})()`);
      return '⚠ 菜单里找不到' + 想要 + '（当前可见的菜单项：' + (旁证 || '一个都没有') + '），按当前语言（' + 已经是 + '）继续';
    }

    await 点(命中.x + ',' + 命中.y);
    await new Promise(x => setTimeout(x, 6000));
    await 等稳定();
    const 现在是 = await 认语言();
    if (现在是 === 想要) return '已切到' + 想要 + '（点的是「' + 命中.t + '」，切完看界面确认过）';
    return '⚠ 点了「' + 命中.t + '」，但界面看着是' + 现在是 + '，没切成功';
  };

  console.log('════════ 跑流程：' + (def.名称 || path.basename(file)) + ' ════════');
  console.log('  系统: ' + base + '   ' + (只读 ? '只读模式（不会提交任何数据）' : '⚠ 允许提交模式'));

  /* 切界面语言。多语言手册要给每种语言各配一套截图，靠的就是这一步：
     同一份定义跑 N 次，每次先把界面切过去，图落到各自的目录。
     语言入口通常在右上角，切完会整页重载，所以要等久一点。 */
  if (def.语言) {
    const t0 = Date.now();
    await cdp.send('Page.navigate', { url: base + (def.语言入口页 || '/home') });
    /* 首页有实时刷新的看板，文字几乎不会「不动」，等稳定在这里最费时间（实测 35 秒）。
       而切语言真正需要的只有一样：顶栏那个语言入口挂上来了。等它就够了。 */
    for (let i = 0; i < 60; i++) {
      const 有 = await cdp.evalv(`!!document.querySelector(${JSON.stringify((def.语言入口 || '@.multi-lang-picker').replace(/^@/, ''))})`);
      if (有 === true) break;
      await new Promise(x => setTimeout(x, 400));
    }
    const t1 = Date.now();
    const 切结果 = await 切语言(def.语言, def.语言入口);
    console.log('  语言: ' + 切结果
      + `  (开首页等稳定 ${Math.round((t1 - t0) / 1000)}s，切语言 ${Math.round((Date.now() - t1) / 1000)}s)`);
  }
  console.log('  （连上浏览器用了 ' + Math.round((开工时刻2 - 开工时刻) / 1000) + 's）');

  let 失败 = 0;
  /* 进不去作业页时，记下是哪一步没进去。见下面「脱轨」那段注释。 */
  let 脱轨 = '';
  for (let i = 0; i < 步骤.length; i++) {
    const s = 步骤[i];
    const 序 = i + 1;
    const 说明 = s.说明 || '(没写说明)';
    if ((从第几步 && 序 < 从第几步) || (到第几步 && 序 > 到第几步)) continue;
    本步开始 = Date.now();

    try {
      /* ── 导航 ── */
      if (s.去) {
        await cdp.send('Page.navigate', { url: /^https?:/.test(s.去) ? s.去 : base + s.去 });
        /* 这一步本来就要核对几个词，那就直接等那几个词出现，别再先等一遍「文字不动了」。
           两件事等的是同一个东西，等两遍纯属浪费（2026-12-14 实测：等稳定占全程近一半）。
           没写核对的步骤才需要「文字不动了」兜底。 */
        if (!(s.核对 && s.核对.length)) await 等稳定();
        if (s.等表格 !== false) await 等表格();
        脱轨 = '';                    // 另开一页，前面那串连锁失败到此为止
      }

      /* 上一步没进得去作业页，那后面这几步讲的全是【那一页里】的东西。
         硬跑下去不是报错，而是在列表页上截出一堆「看着对、其实是错页面」的图。
         2026-12-11 实锤：英语版第 7 步没进收货作业页，第 8 步照样截了一张
         05b-收货表格.png，截的是列表页；西语版第 13 步没进上架作业页，
         第 14、19 步也各截了一张错页面的图。四种语言的图就这么对不上了。
         所以一旦进不去，就把属于那一页的后续步骤全部挂起，直到下一个「打开某页」。 */
      if (脱轨 && !s.去) {
        记(序, 说明, 'FAIL', '上一步「' + 脱轨 + '」没进去，这一步讲的是那个页面里的东西，不跑了（免得截出错页面的图）');
        失败++; continue;
      }

      /* ── 点列表第一行的行操作图标 ── */
      if (s.点行图标) {
        if (!(await 等表格())) { 记(序, 说明, 'FAIL', '列表没有数据，进不去'); 失败++; 脱轨 = 说明; continue; }
        /* 行操作图标比表格行【晚一拍】才渲染出来。原来只等到「有行了」就去找图标，
           经常摸到一个还空着的操作格，直接判 NOMATCH 走人——所以要等【图标本身】出现。
           2026-12-11 实测：图标确实都在（签收 sign / 收货 receive / 上架 ReListing
           各行都有，藏在最后一格 .option-btn > .icon-button > svg > use 里），
           先前那两次 NOMATCH 纯粹是看得太早。 */
        const 找 = 要点 => `(()=>{try{
          const row=document.querySelector('.el-table__row')||document.querySelector('tbody tr');
          if(!row) return 'NOROW';
          const btns=Array.from(row.querySelectorAll('td:last-child .icon-button, td:last-child svg, td:last-child [class*=option-icon]'))
            .filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0;});
          if(!btns.length) return 'NOICON';
          const 名=el=>{const u=el.querySelector?el.querySelector('use'):null;
                        const h=u&&(u.getAttribute('xlink:href')||u.getAttribute('href'));
                        return h||(typeof el.className==='string'?el.className:'');};
          let t=btns.find(b=>名(b).indexOf(${JSON.stringify(s.点行图标)})>=0)||null;
          if(!t) t=btns.find(b=>{const n=名(b);return n&&!/view|print/i.test(n);})||null;
          if(!t) return 'NOMATCH';
          ${要点 ? "(t.closest('.icon-button')||t).click();" : ''} return 'OK';
        }catch(e){return 'ERR:'+e.message}})()`;
        let r = 'NOROW';
        for (let 次 = 0; 次 < 40; 次++) {            // 最多等 20 秒
          r = await cdp.evalv(找(false));
          if (r === 'OK') break;
          await new Promise(z => setTimeout(z, 500));
        }
        if (r === 'OK') r = await cdp.evalv(找(true));
        if (r !== 'OK') { 记(序, 说明, 'FAIL', '等了 20 秒仍点不进去：' + r); 失败++; 脱轨 = 说明; continue; }
        await 等稳定();
      }

      /* ── 按键（目前只用来关弹窗）──
         关弹窗不要去点那个「×」：每套系统的关闭按钮类名都不一样，点不到就整步失败，
         后面几步跟着垮（2026-12-14 实测：这套 WMS 的「最近使用」窗口就找不到
         .el-dialog__headerbtn）。Esc 是浏览器级的，谁都认，也不挑类名。
         放在「点」前面，因为典型用法就是：先关掉上一步留下的弹窗，再点下一个控件。 */
      /* ── 关弹窗 ──
         按一下 Esc 就当窗口关了，是会出事的：2026-12-14 西语、英语那几遍，
         「选择货位」窗口没关掉，后面两步的点击全落在遮罩上，图里该有的东西一个没有，
         脚本却照样记成功（因为图确实截出来了）。
         所以这里改成【关完要验】：Esc → 看还在不在 → 还在就点 × 或【取消】→ 再看。
         三轮都关不掉就当这一步失败，不让错图混进手册。 */
      if (s.关弹窗) {
        /* 要连【遮罩】一起验，不能只看弹窗本体 —— 2026-12-14 英语那遍的真凶：
           Esc 之后 .el-dialog 的尺寸立刻归零，这里就判「关掉了」往下走，
           可 .el-overlay 还在跑淡出动画，它是铺满全屏的，点击全被它吃掉。
           于是下一步点货位图标点了个寂寞，弹窗没开，图里什么都没有，却不报错。
           （西语同一步之所以「碰巧成功」，只是因为它触发了滚动、多等了几百毫秒。）*/
        const 还开着 = () => cdp.evalv(`(function(){return [].slice.call(
          document.querySelectorAll('.el-dialog,.el-drawer,.el-message-box,.el-overlay,.el-overlay-dialog')).some(function(e){
            var r=e.getBoundingClientRect();return r.width>50&&r.height>50;})?'1':'0';})()`);
        /* Esc 先无条件按一下。上一步截图很可能把【下拉】留在展开状态，而下拉不是 .el-dialog，
           「没有弹窗」不等于「没有东西挡着」——不按这一下，下一步去点那个下拉等于把它关掉，
           然后找不到下拉里的选项（2026-12-14 西语第 18 步就是这么失败的）。 */
        for (const t of ['keyDown', 'keyUp']) {
          await cdp.send('Input.dispatchKeyEvent', { type: t, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        }
        await new Promise(r => setTimeout(r, 700));
        let 关掉了 = (await 还开着()) === '0';
        for (let 轮 = 0; 轮 < 3 && !关掉了; 轮++) {
          if (轮 === 0) {
            for (const t of ['keyDown', 'keyUp']) {
              await cdp.send('Input.dispatchKeyEvent', { type: t, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
            }
          } else {
            await cdp.evalv(`(function(){var d=[].slice.call(document.querySelectorAll('.el-dialog')).filter(function(e){
              var r=e.getBoundingClientRect();return r.width>50&&r.height>50;})[0];
              if(!d) return 'none';
              var x=d.querySelector('.el-dialog__headerbtn,.el-dialog__close');
              if(x){x.click();return 'x';}
              var c=d.querySelector('.el-dialog__footer .el-button--default,.el-button--default');
              if(c){c.click();return 'cancel';}
              return 'nobtn';})()`);
          }
          await new Promise(r => setTimeout(r, 900));
          关掉了 = (await 还开着()) === '0';
        }
        if (!关掉了) { 记(序, 说明, 'FAIL', '弹窗关不掉，后面的点击会被它挡住，这一步不跑了'); 失败++; continue; }
      }

      /* ── 点开下拉 ──
         Element Plus 的下拉（el-select）用模拟鼠标点【打不开】：2026-12-14 实测，
         按真实鼠标 move→press→release 点在它正中央，元素收到了（变成 is-hovering），
         可菜单就是不展开，下拉项全是 0×0。它的展开是绑在 wrapper 的 mousedown 上的，
         直接给 wrapper 派 mousedown/mouseup/click 就开（实测当场列出两个选项）。
         单独做成一个动作，不混进「点」里——「点」要是每次都补派一遍 JS 点击，
         普通按钮就会被点两下。 */
      if (s.点开下拉) {
        const 开了 = await cdp.evalv(`(function(){try{
          var w=[].slice.call(document.querySelectorAll(${JSON.stringify(String(s.点开下拉).replace(/^@/, ''))}))
            .filter(function(e){var r=e.getBoundingClientRect();return r.width>0&&r.height>0;})[0];
          if(!w) return 'NOEL';
          ['mousedown','mouseup','click'].forEach(function(t){w.dispatchEvent(new MouseEvent(t,{bubbles:true}));});
          return 'OK';
        }catch(e){return 'ERR:'+e.message}})()`);
        if (开了 !== 'OK') { 记(序, 说明, 'FAIL', '点不开下拉「' + s.点开下拉 + '」：' + 开了); 失败++; continue; }
        /* 派完要【验】菜单真开了。这是个开关：组件内部以为自己还开着时（比如上一步按过 Esc，
           浮层没了但状态没回去），再派一次 mousedown 等于把它关上。
           所以没看见选项就再派一次，把开关扳回来（2026-12-14 西语连错三遍才找出来）。 */
        const 有选项 = async () => (await cdp.evalv(`(function(){return [].slice.call(
          document.querySelectorAll('.el-select-dropdown__item')).some(function(e){
            var r=e.getBoundingClientRect();return r.width>0&&r.height>0;})?'1':'0';})()`)) === '1';
        let 开好了 = false;
        for (let 轮 = 0; 轮 < 2 && !开好了; 轮++) {
          for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 300)); if (await 有选项()) { 开好了 = true; break; } }
          if (!开好了 && 轮 === 0) {
            await cdp.evalv(`(function(){var w=[].slice.call(document.querySelectorAll(${JSON.stringify(String(s.点开下拉).replace(/^@/, ''))}))
              .filter(function(e){var r=e.getBoundingClientRect();return r.width>0&&r.height>0;})[0];
              if(w)['mousedown','mouseup','click'].forEach(function(t){w.dispatchEvent(new MouseEvent(t,{bubbles:true}));});return 1;})()`);
          }
        }
        if (!开好了) { 记(序, 说明, 'FAIL', '下拉派了两次 mousedown 还是没展开：' + s.点开下拉); 失败++; continue; }
      }

      if (s.按键) {
        for (const 键 of (Array.isArray(s.按键) ? s.按键 : [s.按键])) {
          const 码 = { Escape: 27, Enter: 13, Tab: 9 }[键] || 0;
          for (const t of ['keyDown', 'keyUp']) {
            await cdp.send('Input.dispatchKeyEvent', { type: t, key: 键, code: 键, windowsVirtualKeyCode: 码, nativeVirtualKeyCode: 码 });
          }
          await new Promise(r => setTimeout(r, 900));
        }
      }

      /* ── 点按钮 ──
         "点" 可以写一个，也可以写一串（数组），按顺序点。
         像「关掉弹窗 → 打开下拉 → 选中第二项」这种连着的三下，
         拆成三个步骤会让日志里多出一堆没有截图的空步骤，写成一串更清楚。 */
      if (s.点) {
        const 要点的 = Array.isArray(s.点) ? s.点 : [s.点];
        let 拦 = false, 没找到 = '';
        for (const 一个 of 要点的) {
          if (只读 && 危险词.test(一个) && !s.允许提交) {
            记(序, 说明, 'SKIP', '只读模式拒点「' + 一个 + '」（会落库）。确实要点就在这一步写 "允许提交": true');
            拦 = true; break;
          }
          if (!(await 点(一个))) { 没找到 = 一个; break; }
          await new Promise(r => setTimeout(r, s.点后等 || 1500));
        }
        if (拦) continue;
        if (没找到) { 记(序, 说明, 'FAIL', '找不到「' + 没找到 + '」'); 失败++; continue; }
      }

      /* ── 填值（真实键盘，Element Plus 不认合成事件）── */
      if (s.填) {
        const 填目标 = s.填.选择器 || s.填.目标;
        const ok = await 点(填目标);
        if (!ok) { 记(序, 说明, 'FAIL', '找不到输入框 ' + 填目标); 失败++; continue; }
        await new Promise(r => setTimeout(r, 200));
        for (const ch of String(s.填.值)) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch });
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', text: ch });
          await new Promise(r => setTimeout(r, 40 + Math.random() * 60));
        }
        await new Promise(r => setTimeout(r, 400));
        /* 填完读回来核一眼。填不进去是会【悄悄】发生的：点到了被浮层挡住的地方、
           焦点被弹窗抢走、框是只读的——都不报错，可后面那张图就是空的，
           讲解文字写着「填了 10」，图上还是「请输入」（2026-12-14 实测踩到）。 */
        if (填目标.charAt(0) === '@') {
          const 回读 = await cdp.evalv('(function(){var l=[].slice.call(document.querySelectorAll('
            + JSON.stringify(填目标.slice(1))
            + ')).filter(function(e){var r=e.getBoundingClientRect();return r.width>0&&r.height>0;});'
            + 'return l[0]?String(l[0].value||""):"";})()');
          if (String(回读).indexOf(String(s.填.值)) < 0) {
            记(序, 说明, 'FAIL', '填不进去：框里现在是「' + 回读 + '」，要的是「' + s.填.值 + '」');
            失败++; continue;
          }
        }
      }

      if (s.等) await new Promise(r => setTimeout(r, s.等));

      /* ── 核对：页面上有没有这些词。一行文本回答，不截图 ── */
      let 核对详情 = '';
      /* 核对项就是「这一页到位了没有」的标志，所以要【等它出现】，不能只看一眼。
         2026-12-11 事故：第 12 步「打开上架管理」核对不到「待上架、部分上架」，
         其实页面只是还没渲染完（巴西那边一页十几秒很常见）。它一判失败，
         后面「进上架作业页」拿不到列表，第 14~20 步连锁全垮——六步报错，
         出图从 20 张掉到 14 张。页面慢 ≠ 这一页没有这些东西。 */
      if (s.核对 && s.核对.length) {
        const 洗 = w => String(w).replace(/^\+\s*/, '').trim();
        let 缺 = [];
        for (let 次 = 0; 次 < 40; 次++) {              // 最多等 20 秒
          const 文字 = await 抽文字();
          缺 = s.核对.filter(w => !文字.includes(洗(w)));
          if (!缺.length) break;
          await new Promise(r => setTimeout(r, 500));
        }
        if (缺.length) { 记(序, 说明, 'FAIL', '等了 20 秒这一页仍找不到：' + 缺.join('、')); 失败++; continue; }
        核对详情 = '核对 ' + s.核对.length + ' 项全在';
      }

      /* ── 截图：只在这里产图，而且当场画好红框箭头序号 ── */
      /* 截图前先确认还在系统里。登录态掉了会被踢回登录页，而脚本照样一页页截下去，
         手册里就混进一堆登录页截图——2026-12-10 实测就这么发生过：葡语版 18 张里
         有几张是登录页，文件从 1.58MB 涨到 13.25MB，差点带着登录页发出去。
         掉登录就当场停，不再往下跑，免得后面每一张都是错的。 */
      if (s.截图) {
        /* 截图前先把窗口尺寸掰回来。手册里每一张图必须一样大，不然排进文档里忽大忽小；
           更要命的是窗口一窄，页面按窄屏重排，截出来的根本不是手册要讲的那个版式。
           2026-12-14 实测：西语版有两张截成了 720×383、800×450（其余都是 1600×900），
           其中一张连弹窗都没截到——就是跑的时候窗口被别的程序挤小了。 */
        const 量 = String(await cdp.evalv('innerWidth+"x"+innerHeight'));
        if (Number(量.split('x')[0]) < 1400) {
          try {
            const { windowId } = await cdp.send('Browser.getWindowForTarget', {});
            await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
            await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width: 1616, height: 1000 } });
            await new Promise(r => setTimeout(r, 1200));
            console.log('    （窗口被挤成 ' + 量 + '，已掰回 ' + (await cdp.evalv('innerWidth+"x"+innerHeight')) + '）');
          } catch (e) { console.log('    （窗口尺寸不对：' + 量 + '，想掰回来但没成：' + e.message + '）'); }
        }
        const 掉登录 = await cdp.evalv(`(()=>{try{
          if(/\\/login/i.test(location.pathname)) return true;
          const t=(document.body&&document.body.innerText)||'';
          return /Fazer Login|Iniciar sesión|Conta ou e-mail|请输入账号|忘记密码|Recuperar senha/.test(t) && t.length < 3000;
        }catch(e){return false}})()`);
        if (掉登录 === true) {
          记(序, 说明, 'FAIL', '登录态掉了，现在停在登录页——后面的图都会是错的，整条流程就此停下。请人工登录一次再跑');
          失败++;
          break;
        }
      }
      if (s.截图) {
        if (!fs.existsSync(图目录)) fs.mkdirSync(图目录, { recursive: true });
        const 出图 = path.join(图目录, s.截图.文件);
        const args = [path.join(__dirname, '..', 'rpa', 'mark.js'), 出图];
        if (s.截图.先点) { args.push('--click', String(s.截图.先点)); }
        for (const m of (s.截图.标注 || [])) args.push(String(m));
        args.push(port);
        /* 跑一次；要是有标注没画上或者干脆没出图，再给一次机会。
           2026-12-11：葡语那轮第 10 步「点【批量】弹小窗」截到图了，但小窗还没弹出来，
           标注落了空——同一步中文那轮是好的。于是中文那张有框、葡语那张没有，
           四份手册又对不上了。慢一拍不是「这一步做不到」，重试一次就对了。
           最多两次，真做不到就如实记下来，不无限重试。 */
        let r, 输出 = '';
        for (let 次 = 0; 次 < 2; 次++) {
          r = spawnSync(process.execPath, args, { encoding: 'utf8' });
          输出 = ((r.stdout || '') + (r.stderr || '')).trim();
          const 出好了 = fs.existsSync(出图) && fs.statSync(出图).mtimeMs >= 开工时刻;
          if (出好了 && !/没找到：/.test(输出)) break;
          if (次 === 0) await new Promise(z => setTimeout(z, 2500));   // 喘口气再来
        }
        /* 「文件存在」不算数，必须是【本轮】写出来的。见上面 开工时刻 那段注释里的事故。 */
        const 真出图 = fs.existsSync(出图) && fs.statSync(出图).mtimeMs >= 开工时刻;
        if (!真出图) {
          const 原因 = fs.existsSync(出图)
            ? '没截出图（目录里那张是上一轮的旧图，不是这次跑出来的，不算）：'
            : '没截出图：';
          记(序, 说明, 'FAIL', 原因 + 输出.split('\n').pop());
          失败++; continue;
        }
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
  console.log(`  总耗时 ${Math.round((Date.now() - 开工时刻) / 1000)} 秒`
    + `，其中「等页面不动了」${Math.round(等稳定耗时 / 1000)} 秒（${等稳定超时次数} 次是等满上限才放弃的）`);
  const 慢 = 报告.slice().sort((a, b) => b.秒 - a.秒).slice(0, 5);
  if (慢.length) console.log('  最慢 5 步：' + 慢.map(x => `[${x.序}]${x.秒}s`).join('  '));
  if (失败) { console.log('  结论：有步骤没跑通，上面标 ✗ 的要看'); process.exit(1); }
  if (skip) { console.log('  结论：都跑通了，但有 ' + skip + ' 步被跳过（看上面标 · 的原因）'); process.exit(0); }
  console.log('  结论：整条流程跑通 ✅');
  process.exit(0);
})().catch(e => { console.log('❌ 跑崩了：' + e.message); process.exit(1); });
