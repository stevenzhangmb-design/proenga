#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════
   把本地写好的操作手册，自动灌进租户管理后台的【帮助中心 › 内容管理 › 新建图文】
   ────────────────────────────────────────────────────────────────
   用法：
     node publish-to-tenant.js <发布配置.json> [--保存]

   不带 --保存 时：只灌内容 + 截图，**不点保存**（线上环境，按用户定的规矩
   「点保存前必须先预览并由用户确认」）。确认完再加 --保存 跑一次。

   为什么不用页面自带的【导入文档】：
     2026-12-14 实测喂 1.6MB / 23 张图的 Word，服务端解析跑了 28 分钟没结束，
     图片传到一半网络请求就停了、弹窗一直转圈、正文一个字都没进来。那条路
     我们控制不了也看不到进度，所以改成自己上传图片 + 自己灌正文。

   原理（三步，全部实测通过）：
     ① 图片：POST /api/admin/file/editor/image（multipart，字段名 file），
        认证头 **Authorization: Bearer <localStorage.hc_token>**（只有这一种能过，
        不带、裸 token、hc_token 头都返回 10010 未登录）。返回 {errno:0,data:{url}}。
     ② 正文：pandoc 把 .md 转成 HTML，再把 <img src> 换成上传后的 URL。
     ③ 灌入：页面是 Vue3 生产包，setupState 是空的，拿不到 wangEditor 实例；
        但能从 #app._vnode 往下遍历拿到 RichEditor 组件，调它
        vnode.props['onUpdate:modelValue'](html) 就等于编辑器自己 emit 了新内容。
   ════════════════════════════════════════════════════════════════ */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');
const { connect } = require('../rpa/_cdp.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ── 在 node 这边直接传图，不在页面里传 ──────────────────────────
   2026-12-14 事故：第一版把 fetch 放在页面里跑，80 张图传了 4 分钟，
   期间页面自己跳回了内容管理列表页，等传完再建组件索引就只剩列表页的组件，
   RichEditor 一个都找不到，白传一遍。
   改成 node 侧直连后，上传完全不受页面状态影响，还能并发。 */
function 传一张(host, token, 文件路径) {
  return new Promise((resolve, reject) => {
    const buf = fs.readFileSync(文件路径);
    const 名 = path.basename(文件路径);
    const bd = '----rpa' + Date.now() + Math.random().toString(36).slice(2);
    const 头 = Buffer.from('--' + bd + '\r\nContent-Disposition: form-data; name="file"; filename="' +
      名 + '"\r\nContent-Type: image/png\r\n\r\n', 'utf8');
    const 尾 = Buffer.from('\r\n--' + bd + '--\r\n', 'utf8');
    const body = Buffer.concat([头, buf, 尾]);
    const req = https.request({
      host, path: '/api/admin/file/editor/image', method: 'POST',
      headers: {
        'Content-Type': 'multipart/form-data; boundary=' + bd,
        'Content-Length': body.length,
        'Authorization': 'Bearer ' + token
      }
    }, res => {
      let s = '';
      res.on('data', d => { s += d; });
      res.on('end', () => {
        let j; try { j = JSON.parse(s); } catch (_) { return reject(new Error('返回不是 JSON：' + s.slice(0, 200))); }
        if (!j || j.errno !== 0 || !j.data || !j.data.url) {
          return reject(new Error('上传被拒：' + s.slice(0, 200)));
        }
        resolve(j.data.url);
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const 配置路径 = process.argv[2];
const 要保存 = process.argv.indexOf('--保存') > 0;
if (!配置路径) {
  console.error('用法：node publish-to-tenant.js <发布配置.json> [--保存]');
  process.exit(2);
}
const cfg = JSON.parse(fs.readFileSync(配置路径, 'utf8'));
const 根目录 = path.dirname(path.resolve(配置路径));
const 解析 = p => (path.isAbsolute(p) ? p : path.join(根目录, p));

const 端口 = Number((cfg.系统 && cfg.系统.调试端口) || 9753);
const 新增页 = (cfg.系统 && cfg.系统.新增页) ||
  'https://tenant.example.com/help-center/content/edit?type=1';

/* ── md → HTML（走 pandoc，和出 Word 用的是同一份 md，不会两头不一致）── */
function 转HTML(mdPath) {
  const out = execFileSync('pandoc', ['-f', 'markdown', '-t', 'html', '--wrap=none', mdPath],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  return out.toString('utf8');
}

/* ── 从 HTML 里摘出 h1 当文章名称，正文去掉这个 h1（名称有独立字段，正文不重复）── */
function 摘标题(html) {
  const m = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (!m) return { 名称: '', 正文: html };
  const 名称 = m[1].replace(/<[^>]+>/g, '').trim();
  return { 名称, 正文: html.replace(m[0], '').replace(/^\s*(<hr\s*\/?>)?\s*/i, '') };
}

/* ── 列出正文里引用的本地图片（相对路径）── */
function 列图(html) {
  const out = [];
  const re = /<img\b[^>]*\bsrc\s*=\s*"([^"]+)"/gi;
  let m;
  while ((m = re.exec(html))) if (!/^https?:/i.test(m[1])) out.push(m[1]);
  return Array.from(new Set(out));
}

/* ── 正文里的 ①②③ 换成序号小图 ─────────────────────────────
   为什么不直接把字符染红：①②③ 的长相由字体决定（有的字体画成实心圆底白字），
   换一台机器、换一个浏览器就和配图上的序号对不上。2026-12-11 的 Word 栽过这个。
   小图是 make-num-icons.js 用【画配图序号的同一套参数】渲染的，插进正文必然一致。
   Word 那条路（make-doc.ps1 -CircledRed）早就这么干了，这里是把网页这条路对齐。 */
const 序号们 = '①②③④⑤⑥⑦⑧⑨⑩';
function 列序号(html) {
  const out = [];
  for (let i = 0; i < 序号们.length; i++) if (html.indexOf(序号们[i]) >= 0) out.push(i + 1);
  return out;
}
function 序号图路径(mdPath, n) {
  return path.join(path.dirname(mdPath), '序号图', 'num-' + String(n).padStart(2, '0') + '.png');
}

(async () => {
  const c = await connect(端口);
  const 评 = async js => {
    const r = await c.send('Runtime.evaluate',
      { expression: js, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error('页面里报错：' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  /* ── 1. 打开新增页 / 编辑页 ──────────────────────────────
     配置里写了 "文章id" 就走【编辑】覆盖原来那条，没写才新建。
     2026-12-14 根治：以前固定走新建，手册更新后再跑一次会在帮助中心里
     多出一条同名内容，而不是把原来那条改掉。 */
  const 编辑模式 = !!cfg.文章id;
  const 目标页 = 编辑模式
    ? 新增页.replace(/\?.*$/, '') + '?id=' + cfg.文章id + '&type=1'
    : 新增页;
  console.log('① 打开' + (编辑模式 ? '【编辑】页（覆盖 id=' + cfg.文章id + '）' : '【新建图文】页') + '…');
  await c.send('Page.navigate', { url: 目标页 });
  let 就绪 = false;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const n = await 评('document.querySelectorAll("[data-slate-editor]").length');
    if (Number(n) > 0) { 就绪 = true; break; }
  }
  if (!就绪) { console.error('✗ 页面没加载出编辑器（是不是没登录？）'); process.exit(3); }
  const 登录名 = await 评('(function(){try{return JSON.parse(localStorage.getItem("hc-user")||"{}").username||""}catch(e){return ""}})()');
  if (!登录名) { console.error('✗ 没检测到登录态，先登录租户系统再跑'); process.exit(3); }
  console.log('   已登录：' + 登录名);

  const token = await 评('localStorage.getItem("hc_token")');
  if (!token) { console.error('✗ 取不到 hc_token'); process.exit(3); }
  const host = new URL(新增页).host;

  /* ── 2. 四份 md 转 HTML，列出要传的图 ── */
  const 各语言 = [];
  const 待传 = [];                       // 绝对路径，去重
  for (const L of cfg.语言) {
    const mdPath = 解析(L.md);
    if (!fs.existsSync(mdPath)) { console.error('✗ 找不到手册：' + mdPath); process.exit(4); }
    const { 名称, 正文 } = 摘标题(转HTML(mdPath));
    if (名称.length > 45) { console.error('✗ 名称 ' + 名称.length + ' 字，超过 45 字上限'); process.exit(4); }
    const 图们 = 列图(正文).map(相对 => ({
      相对, 绝对: path.join(path.dirname(mdPath), decodeURIComponent(相对))
    }));
    for (const g of 图们) {
      if (!fs.existsSync(g.绝对)) { console.error('✗ 图不存在：' + g.绝对); process.exit(4); }
      if (待传.indexOf(g.绝对) < 0) 待传.push(g.绝对);
    }
    /* 正文里的序号：和 Word 用同一批 num-NN.png。缺图就停下，
       绝不静默发成黑色字符——那正是「图上红圈、正文黑字」对不上的来源 */
    const 序号 = 列序号(正文).map(n => ({ n, 字: 序号们[n - 1], 绝对: 序号图路径(mdPath, n) }));
    for (const s of 序号) {
      if (!fs.existsSync(s.绝对)) {
        console.error('✗ 正文用到了「' + s.字 + '」但找不到序号小图：' + s.绝对 +
          '\n  先跑：node skills/user-manual/make-num-icons.js "' + path.join(path.dirname(mdPath), '序号图') + '" 10');
        process.exit(4);
      }
      if (待传.indexOf(s.绝对) < 0) 待传.push(s.绝对);
    }
    console.log('② ' + L.页签 + '：《' + 名称 + '》，正文 ' + 正文.length + ' 字符，' +
      图们.length + ' 张图，正文序号 ' + 序号.map(s => s.字).join('') + '（换成小图）');
    各语言.push({ 页签: L.页签, 名称, 摘要: L.摘要 || '', html: 正文, 图们, 序号 });
  }

  /* ── 3. 并发上传（node 直连，不占页面）── */
  console.log('③ 上传 ' + 待传.length + ' 张图（并发 4）…');
  const 开始 = Date.now();
  const 已传 = {};
  let 序 = 0;
  const 一路 = async () => {
    while (true) {
      const i = 序++;
      if (i >= 待传.length) return;
      const f = 待传[i];
      const t0 = Date.now();
      /* 2026-12-14：传到第 40 多张时遇到一次 TLS 断开，整批 83 张全废、白等 45 秒。
         网络抖一下不该让整次发布重来，所以每张自己重试 3 次。 */
      let 错;
      for (let 次 = 1; 次 <= 3; 次++) {
        try { 已传[f] = await 传一张(host, token, f); 错 = null; break; }
        catch (e) {
          错 = e;
          console.log('   ⟳ ' + path.basename(f) + ' 第 ' + 次 + ' 次失败（' + e.message.slice(0, 60) + '），重试…');
          await sleep(800 * 次);
        }
      }
      if (错) { console.error('✗ ' + path.basename(f) + ' 传了 3 次都失败：' + 错.message); process.exit(5); }
      console.log('   ↑ ' + (i + 1) + '/' + 待传.length + ' ' + path.basename(f) +
        '  (' + ((Date.now() - t0) / 1000).toFixed(1) + 's)');
    }
  };
  await Promise.all([一路(), 一路(), 一路(), 一路()]);
  console.log('   传完，共 ' + ((Date.now() - 开始) / 1000).toFixed(1) + ' 秒');

  for (const L of 各语言) {
    for (const g of L.图们) L.html = L.html.split('"' + g.相对 + '"').join('"' + 已传[g.绝对] + '"');
    if (列图(L.html).length) {
      console.error('✗ ' + L.页签 + ' 还有图没换成网络地址：' + 列图(L.html).join(', '));
      process.exit(5);
    }
    // 序号字符 → 小图（alt 写回原字符，复制和搜索时还认得出来）
    for (const s of L.序号) {
      L.html = L.html.split(s.字).join('<img src="' + 已传[s.绝对] + '" alt="' + s.字 +
        '" style="width:16px;height:16px;vertical-align:-3px;display:inline-block">');
    }
    // 查残留时先把 <img> 标签整个剥掉：小图自己的 alt 写的就是原序号字符
    //（留着 alt 是为了复制和搜索时还认得出来），不剥会把它误判成「没换掉」
    const 残 = 列序号(L.html.replace(/<img\b[^>]*>/gi, ''));
    if (残.length) { console.error('✗ ' + L.页签 + ' 还有序号没换成小图：' + 残.join(',')); process.exit(5); }
  }

  /* ── 3.5 上传期间页面可能自己跳走，灌之前先确认还在新增页 ── */
  const 现在在 = await 评('location.href');
  if (!/\/help-center\/content\/edit/.test(String(现在在))) {
    console.log('   （页面跑到 ' + 现在在 + ' 了，重新打开）');
    await c.send('Page.navigate', { url: 目标页 });
    let ok = false;
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      if (Number(await 评('document.querySelectorAll("[data-slate-editor]").length')) > 0) { ok = true; break; }
    }
    if (!ok) { console.error('✗ 重新打开页面失败'); process.exit(3); }
  }

  /* ── 3.6 编辑模式：必须等旧内容回显完才动 ──────────────────
     2026-12-14 实测的坑：编辑页刚打开的头 1～2 秒，状态单选默认停在「草稿」，
     等内容回显完才翻成「发布」。这时候点保存，会把线上已发布的内容改成草稿
     ＝等于从帮助中心网站上撤下来。所以这里等到名称非空、正文有图、
     状态单选有选中项，三样齐了才往下走；等不到就停下，绝不蒙着改。 */
  if (编辑模式) {
    let 回显好了 = false, 最后一次 = '';
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      最后一次 = String(await 评('(function(){' +
        'var ns=[].slice.call(document.querySelectorAll("input")).filter(function(e){return e.getAttribute("maxlength")==="45"});' +
        'var eds=[].slice.call(document.querySelectorAll("[data-slate-editor]"));' +
        'var rs=[].slice.call(document.querySelectorAll(".el-radio"));' +
        'var 选中=rs.filter(function(e){return e.className.indexOf("is-checked")>=0}).map(function(e){return e.textContent.trim()});' +
        'return JSON.stringify({名称:ns.length?ns[0].value:"",图:eds.length?eds[0].querySelectorAll("img").length:0,状态:选中.join(",")})})()'));
      const v = JSON.parse(最后一次);
      if (v.名称 && v.图 > 0 && v.状态) { 回显好了 = true; console.log('   旧内容已回显：' + 最后一次); break; }
    }
    if (!回显好了) {
      console.error('✗ 等了 20 秒旧内容还没回显完（最后一次读到 ' + 最后一次 + '），停下不改——' +
        '这时候保存有可能把线上已发布的内容改成草稿');
      process.exit(3);
    }
  }

  /* ── 4. 建组件索引 ── */
  console.log('③ 在页面里建 Vue 组件索引…');
  const 索引 = await 评('(function(){' +
    'var root=document.querySelector("#app")._vnode,all=[],seen=0;' +
    'function wv(vn,d){if(!vn||d>90||seen>60000)return;seen++;if(vn.component)wi(vn.component,d+1);' +
    'var ch=vn.children;if(Array.isArray(ch))ch.forEach(function(x){if(x&&typeof x==="object")wv(x,d+1)})}' +
    'function wi(inst,d){if(!inst||d>90||seen>60000)return;seen++;' +
    'all.push({name:(inst.type&&(inst.type.__name||inst.type.name))||"?",inst:inst});' +
    'if(inst.subTree)wv(inst.subTree,d+1)}' +
    'wv(root,0);window.__ALL=all;' +
    'window.__byName=function(n){return all.filter(function(o){return o.name===n}).map(function(o){return o.inst})};' +
    'window.__set=function(inst,val){var h=inst.vnode.props&&inst.vnode.props["onUpdate:modelValue"];if(!h)return false;h(val);return true};' +
    'return JSON.stringify({total:all.length,RichEditor:window.__byName("RichEditor").length,' +
    'input:window.__byName("input").length,tree:window.__byName("ElTreeSelect").length})})()');
  console.log('   ' + 索引);
  const 清点 = JSON.parse(索引);
  if (清点.RichEditor !== cfg.语言.length) {
    console.error('✗ 页面上有 ' + 清点.RichEditor + ' 个富文本框，配置里有 ' +
      cfg.语言.length + ' 种语言，对不上，停下不灌');
    process.exit(6);
  }

  /* ── 5. 断言页签顺序 = 配置顺序，再灌 ── */
  const 页签们 = JSON.parse(await 评(
    '(function(){return JSON.stringify([].slice.call(document.querySelectorAll(".el-tabs__item")).map(function(e){return e.textContent.trim()}))})()'));
  console.log('   页签顺序：' + 页签们.join(' | '));
  for (let i = 0; i < 各语言.length; i++) {
    if (页签们[i] !== 各语言[i].页签) {
      console.error('✗ 第 ' + (i + 1) + ' 个页签页面上是「' + 页签们[i] + '」，配置里写的是「' +
        各语言[i].页签 + '」，顺序对不上，停下不灌');
      process.exit(6);
    }
  }

  console.log('④ 灌入名称、摘要、图文详情…');
  const 载荷 = JSON.stringify(各语言.map(x => ({ name: x.名称, sum: x.摘要, html: x.html })));
  const 结果 = await 评('(function(){var d=' + 载荷 + ';' +
    'var ins=window.__byName("input"),re=window.__byName("RichEditor"),ok=[];' +
    'for(var i=0;i<d.length;i++){' +
    'var a=window.__set(ins[i*2],d[i].name);' +
    'var b=d[i].sum?window.__set(ins[i*2+1],d[i].sum):true;' +
    'var e=window.__set(re[i],d[i].html);' +
    'ok.push([a,b,e].join(","))}' +
    'return ok.join(" | ")})()');
  console.log('   写入结果（名称,摘要,详情）：' + 结果);
  if (/false/.test(String(结果))) { console.error('✗ 有字段没写进去'); process.exit(7); }

  /* ── 6. 所属分类（必填）、文章类型、状态 ── */
  if (cfg.分类id) {
    const r = await 评('(function(){var t=window.__byName("ElTreeSelect");' +
      'return t.length?window.__set(t[0],' + JSON.stringify(String(cfg.分类id)) + '):"没找到分类控件"})()');
    console.log('   所属分类：' + r);
  }
  if (cfg.状态 != null) {
    const v = cfg.状态 === '发布' ? 1 : 0;
    const r = await 评('(function(){var g=window.__byName("radio-group");' +
      'return g.length?window.__set(g[0],' + v + '):"没找到状态控件"})()');
    console.log('   状态：' + (v ? '发布' : '草稿') + ' → ' + r);
  }

  /* ── 7. 回读自检：页面上真的有这些内容吗 ── */
  await sleep(1200);
  const 自检 = JSON.parse(await 评('(function(){' +
    'var eds=[].slice.call(document.querySelectorAll("[data-slate-editor]"));' +
    'var ns=[].slice.call(document.querySelectorAll("input")).filter(function(e){return e.getAttribute("maxlength")==="45"});' +
    'return JSON.stringify({名称:ns.map(function(e){return e.value}),' +
    '详情字数:eds.map(function(e){return e.innerText.length}),' +
    '详情图数:eds.map(function(e){return e.querySelectorAll("img").length})})})()'));
  console.log('⑤ 回读自检：');
  各语言.forEach((L, i) => {
    console.log('   ' + L.页签 + '：名称「' + (自检.名称[i] || '') + '」，正文 ' +
      自检.详情字数[i] + ' 字，图 ' + 自检.详情图数[i] + ' 张');
  });
  const 坏的 = 各语言.map((L, i) => (自检.名称[i] === L.名称 && 自检.详情图数[i] > 0) ? null : L.页签).filter(Boolean);
  if (坏的.length) { console.error('✗ 这些页签没灌进去：' + 坏的.join('、')); process.exit(8); }

  if (!要保存) {
    console.log('\n内容已灌好，**没有点保存**。先在浏览器里点【预览】看一遍，确认没问题再加 --保存 跑一次。');
  } else {
    console.log('⑥ 点【保存】…');
    const r = await 评('(function(){var b=[].slice.call(document.querySelectorAll(".el-button"))' +
      '.filter(function(e){return e.textContent.trim()==="保存"&&e.getBoundingClientRect().width>0});' +
      'if(!b.length)return "没找到保存按钮";b[0].click();return "已点"})()');
    console.log('   ' + r);
    await sleep(4000);
    console.log('   当前地址：' + await 评('location.href'));
  }
  process.exit(0);
})().catch(e => { console.error('✗ ' + e.message); process.exit(1); });
