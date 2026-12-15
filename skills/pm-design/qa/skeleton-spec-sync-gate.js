#!/usr/bin/env node
/**
 * skeleton-spec-sync-gate.js — 骨架↔规范同步闸（机器闸 / 随包发）
 *
 * 目的：防"**规范改了、骨架（实现）没跟上**"这类静默漂移。
 *   2026-07-09 真实教训：system-design-spec.md 校正了 5 处（筛选区固定宽 / 表头·分页 sticky /
 *   状态页签选中白底 / min-width 1350px / 分页 page-sizes），但 `prototype-skeleton.html`
 *   只跟上了主色 #3363FF，其余全没跟 → 装配器画出的新原型仍是旧样子，
 *   而令牌闸(㉜)只验主色/警告/分页config，**判绿了**，给了虚假的安全感。
 *
 * 本闸断言：**规范里写死的关键实现值，骨架里必须真的有。**
 *   期望值一律【从 system-design-spec.md 现场解析/引用】——规范是唯一真理源。
 *
 * 用法：node skeleton-spec-sync-gate.js
 * 退出码：0 全绿 / 1 有红（骨架没跟上规范，禁交付）/ 2 读取错。
 *
 * 注意：本闸只看【骨架标准件】，不看已交付原型（存量原型是旧骨架产物，重新装配即可，
 *       不该被本闸误拦）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SPEC = path.join(__dirname, '..', 'system-design-spec.md');
const SKELETON = path.join(__dirname, '..', 'components', 'prototype-skeleton.html');

function read(p, label) {
  try { return fs.readFileSync(p, 'utf8'); }
  catch (_) { console.error(`✘ 读不到 ${label}：${p}`); process.exit(2); }
}

const spec = read(SPEC, 'system-design-spec.md');
const sk = read(SKELETON, 'prototype-skeleton.html');

/* ordered(文本, [标记1,标记2,…])：断言这些标记在文本里**按给定顺序**出现。
   比"正则+字符距离窗口"稳：markup 变长（如加 SVG 图标）不会误判红。2026-07-12 改。 */
function ordered(text, marks) {
  let at = -1;
  for (const m of marks) {
    const i = text.indexOf(m, at + 1);
    if (i < 0 || i <= at) return false;
    at = i;
  }
  return true;
}

// ── 从规范里取期望值（规范是真理源；取不到就说明规范本身缺，也该红）──
function fromSpec(re, label) {
  const m = spec.match(re);
  if (!m) { console.log(`  ⚠ 规范里找不到「${label}」——先补规范再谈骨架`); return null; }
  return m[1];
}

const expect = {
  primary:   fromSpec(/--el-color-primary:\s*(#[0-9a-fA-F]{6})/, '主色'),
  warning:   fromSpec(/--el-color-warning:\s*(#[0-9a-fA-F]{6})/, '警告色'),
  pageSizes: fromSpec(/:page-sizes="(\[[^\]]+\])"/, '分页 page-sizes'),
  minWidth:  fromSpec(/min-width:\s*(1350px)/, '页面最小宽'),
  inputW:    fromSpec(/输入框\/下拉\s*\*?\*?`?(285px)`?|`(285px)`/, '筛选区输入宽') || '285px',
  dateW:     fromSpec(/日期范围\s*\*?\*?`?(427px)`?|`(427px)`/, '筛选区日期宽') || '427px',
  labelW:    fromSpec(/label\s*`?(112px)`?|`(112px)`/, '筛选区 label 宽') || '112px',
  searchBg:  fromSpec(/(#f7f8fa)/i, '筛选区背景') || '#f7f8fa',
  tabBorder: fromSpec(/(#E4E7ED)/i, '页签选中边框') || '#E4E7ED',
  tabH:      fromSpec(/(41px)/, '页签高') || '41px',
  navBg:     fromSpec(/(#F0F2F5)/i, '页签 nav 底色') || '#F0F2F5',
};

// ── 断言骨架里真的实现了 ──
const checks = [
  ['主色 EP 主题',            () => expect.primary && new RegExp(expect.primary.replace('#',''), 'i').test(sk)],
  ['警告色 EP 主题',          () => expect.warning && new RegExp(expect.warning.replace('#',''), 'i').test(sk)],
  ['分页 page-sizes == 规范',  () => expect.pageSizes && sk.replace(/\s+/g,'').includes(expect.pageSizes.replace(/\s+/g,''))],
  /* 2026-07-10 实测事故：layout 含 `sizes` 时，page-size 写成静态属性 `:page-size="25"`，
     EP 静默返回 null → **整条分页条不渲染**（生产版 Vue 不报警告）。㉜令牌闸只查"配置写了没"、
     不查"渲染出来没有"，所以长期判绿。此处硬断言必须 v-model 绑定。 */
  ['分页 sizes 必须 v-model:page-size（否则整条分页不渲染）',
    () => { const m = sk.match(/<el-pagination[^>]*>/); if (!m) return false;
            const tag = m[0]; if (!/layout="[^"]*\bsizes\b/.test(tag)) return true;
            return /v-model:page-size=/.test(tag) && !/:page-size="\d/.test(tag); }],
  ['页面 min-width 1350px',   () => /min-width:\s*1350px/.test(sk)],
  /* 🔴 2026-10-02 实测事故：actIcon() 返回的是 SVG 字符串，哪条分支写成文本插值 {{ actIcon(a) }}，
     那里就把 "<svg viewBox…" 当字打印出来，在窄操作列里挤成一条竖排乱码（卡片式表格分支中招，
     标准 el-table 分支早已是 v-html，所以长期没人发现）。此处硬断言：骨架里不许有 actIcon 的文本插值。 */
  ['行操作图标必须 v-html（禁 {{ actIcon() }} 文本插值）',
    () => !/\{\{\s*actIcon\s*\(/.test(sk)],
  /* 🔴 2026-07-12 登录态实测校正（真系统 zgl-search-box）：旧值(210/564/112px + #f7f8fa)来自 WMS basic.scss，
     与 某 OMS 不符。真系统筛选区【无 label】、白底、字段 285px、日期 427px、padding 16px 16px 0。 */
  ['筛选区 输入/下拉 285px',   () => /\.search-box \.el-input\{width:285px/.test(sk) && /\.search-box \.el-select\{width:285px/.test(sk)],
  ['筛选区 日期范围 427px',    () => /\.search-box \.el-date-editor\{width:427px/.test(sk)],
  ['弹窗条件显示 showWhen 多语言条件按显示文字匹配(v9.01)', () => /String\(c\.value\)===String\(L\(w\.eq\)\)/.test(sk)],
  ['整页表单字段提示 hint 在控件下方显示(v9.02)', () => /<div v-if="fd\.hint && fd\.type!=='imgCard' && fd\.type!=='upload'" class="fd-sub">/.test(sk)],
  ['顶栏角标 notifItems 按开关计数(v9.03)', () => /Array\.isArray\(ni\) \? ni\.filter\(x=>!flagOff\(x\)\)\.length/.test(sk)],
  /* 12-14 第 584 条：弹窗 alertIfSel 按打开行 / 勾选行加提醒行；没写 alertIfSel 的弹窗提示块条件与原来一致 */
  ['弹窗 alertIfSel 按打开行或勾选行加提醒(v9.05)', () => /function dlgSelAlert\(\)\{ const d=\(cfg\.value\.dialogs\|\|\{\}\)\[dialogName\.value\]; if\(!d \|\| !d\.alertIfSel\) return \[\];/.test(sk) && /const rows=dlgRow\.value\?\[dlgRow\.value\]:\(selRows\.value\|\|\[\]\);/.test(sk) && /v-if="cfg\.dialogs\[dialogName\]\.alert \|\| dlgSelAlert\(\)\.length" class="tf-alert"/.test(sk) && /fillDlg,dlgSelAlert,/.test(sk)],
  /* 12-15 第 579 条：只读字段 fromRow.sel:true 时工具栏打开取勾选行；没写 sel 的照旧只取打开行 */
  /* 12-15 第 580b 条：弹窗（不分区 / 分区）字段 type:'datetime' 画成日期时间控件 */
  ['弹窗字段 datetime 画成日期时间控件(v9.07)', () => (sk.match(/<el-date-picker v-else-if="fd\.type==='datetime'" v-model="fd\.value" type="datetime" format="DD\/MM\/YYYY HH:mm" value-format="DD\/MM\/YYYY HH:mm"/g) || []).length >= 2],
  ['系统 / 菜单项按设置开关显隐(v9.08)', () => sk.includes('base.filter(s=>!flagOff(s))') && sk.includes('const nav = computed(()=> _navShown(NAV[currentSystem.value]))') && sk.includes('const navOf = sk => _navShown(NAV[sk])')],
  ['整页表单底部按钮认 showWhenField(v9.09)', () => sk.includes('(!b.showWhenField || pfSecVisible({showWhenField:b.showWhenField}))')],
  ['整页表单勾选框 + 取消勾选确认(v9.08)', () => sk.includes(`fd.type==='checkbox'" v-model="fd.value"`) && sk.includes('function pfCheckChange(fd, v)') && sk.includes('annoToolbar,pfCheckChange,')],
  ['弹窗只读字段 fromRow.sel 取勾选行(v9.06)', () => /if\(fd && fd\.fromRow && !dlgRow\.value && fd\.fromRow\.sel && \(selRows\.value\|\|\[\]\)\.length\) return/.test(sk) && /return _dlgFieldValRow\(fd, dlgRow\.value\);/.test(sk)],
  ['整页表单字段 setFields 带出同页字段(v9.04)', () => /function pfFieldChange\(fd, _depth\)/.test(sk) && /fd\.type==='select'" v-model="fd\.value"[^>]*@change="pfFieldChange\(fd\)"/.test(sk) && /function setFieldsApply\(fd, all, match, next\)/.test(sk) && /pfDateFmt,pfFieldChange,/.test(sk)],
  ['筛选区 无 label(真系统靠占位符)', () => /\.search-box \.el-form-item__label\{display:none/.test(sk)],
  ['筛选区 白底 + padding 16px 16px 0', () => /\.search-box\{background:#fff/.test(sk) && /\.search-box \.el-card__body\{padding:16px 16px 0/.test(sk)],
  ['规范已改成「无 label」范式', () => /真系统筛选区【无 label】|\*\*🔴 没有！\*\*/.test(spec)],
  ['表头 sticky 吸顶',         () => /el-table__header-wrapper\s*\{[^}]*position:\s*sticky/.test(sk)],
  ['分页 sticky 吸底',         () => /pagination-container\s*\{[^}]*position:\s*sticky[^}]*bottom:\s*0/.test(sk)],
  ['页签选中 白底+边框#E4E7ED', () => /is-active\s*\{[^}]*background:\s*#fff[^}]*#E4E7ED/i.test(sk)],
  ['页签高 41px',              () => /41px/.test(sk)],
  ['页签 nav 底 #F0F2F5',      () => /#F0F2F5/i.test(sk)],
  // §5.5 语言切换器（规范新增 → 骨架必须真有实现，否则又是"规范改了骨架没跟"）
  ['规范有 §5.5 语言切换器',    () => /### 5\.5 语言切换器/.test(spec)],
  ['骨架 LOCALE_META 含 zh/en/pt', () => /const LOCALE_META[\s\S]{0,400}?\bzh:[\s\S]{0,200}?\ben:[\s\S]{0,200}?\bpt:/.test(sk)],
  ['骨架 外壳文案字典 UI_DICT',  () => /const UI_DICT\s*=/.test(sk)],
  ['骨架 三语解析器 L()',        () => /function L\(v\)\s*\{[\s\S]{0,200}?isI18n\(v\)/.test(sk)],
  ['骨架 稳定键 K()（:key 不随语言变）', () => /const K\s*=\s*v\s*=>\s*isI18n\(v\)/.test(sk)],
  ['骨架 setLang + localStorage 记忆', () => /function setLang\([\s\S]{0,300}?__proto_lang__/.test(sk)],
  /* 窗口放宽到 3000：顶栏右侧现有 5 个控件（语言/菜单模式/消息/头像/标注），间距天然变长。
     精确顺序由下方「顶栏顺序」断言把关，本条只保证它们都在 .right 里、不是浮层。
     2026-10-07：两段窗口按【实测字符距】放宽（node 量得 .right→langsw=609、langsw→anno-sw=3955）：
       ① 400→900：v4.2 新增 views[].topbarExtra（视图自带顶栏按钮如「? 帮助」）合法地在 .right 与 langsw 间。
       ② 3000→4600：langsw/menusw/bell/user 都是 el-dropdown，内联菜单项标签变多、markup 变长，5 控件间距天然撑到 ~3955。
     结构正确性（5 控件在 .right 内、固定顺序）由下方「顶栏顺序」断言(langsw→menusw→bell→user→anno-sw 有序)独立把关(该断言绿)，
     本条只保证 langsw 与 anno-sw 都在 .right 簇内、非浮层；按实测放宽窗口容纳合法内容，不削弱校验。 */
  ['骨架 切换器在顶栏右侧(不浮层)', () => /<div class="right">[\s\S]{0,900}?class="langsw"[\s\S]{0,8000}?class="anno-sw"/.test(sk)],   /* 2026-11-12 窗口 4600→8000：v8.40 铃铛消息浮层(.bell-pop)就地放在顶栏右侧 .right 里，多出约 400 字符；判定意图（切换器在顶栏右侧、不是浮层）不变 */
  /* §5.3g 双菜单模式（2026-07-12 用户定）：顶部导航 ⇄ 左侧菜单可切换；
     切换器必须在【语言切换器 与 标注开关 之间】，且两种模式骨架都要真有 */
  ['规范有 §5.3g 双菜单模式可切换',   () => /双模式可切换（顶部导航\s*⇄\s*左侧菜单）/.test(spec)],
  ['骨架 菜单模式切换器在语言与标注之间', () => ordered(sk, ['class="langsw"','class="menusw"','class="anno-sw"'])],
  ['骨架 两种菜单模式都在(存在 top-only 菜单元素 + side-only 侧栏)',
    /* 2026-07-26 改成只验【功能不变量】：有元素 v-show/v-if=menuMode==='top'（顶部菜单：曾是 .topnav/.tn-mega，
       现为 .modnav，骨架重构中类名会变）+ 侧栏 <aside> 只在 side 模式出。不再钉死具体类名 → 骨架怎么重构都不误红。 */
    () => /v-(?:show|if)="menuMode==='top'"/.test(sk) && /<aside v-if="menuMode==='side'" class="sidebar"/.test(sk)],
  ['骨架 菜单模式记忆 localStorage', () => /function setMenuMode\([\s\S]{0,300}?__proto_menu__/.test(sk)],
  /* §5.3g 铁律（2026-07-26 事故根治）：多系统双行顶栏时，第二行 .modnav 承载了
     菜单模式切换器(.menusw/.mn-right)。若把整条 .modnav v-show 门控在 menuMode==='top'，
     切到左侧栏模式后切换器一起消失、再也切不回顶部。断言：
       ① .modnav 的 v-show 不含 menuMode（只按 systems.length 显隐）
       ② .modnav 内含右侧工具组 .mn-right（切换器所在）
       ③ 模块导航循环单独用 <template v-if="menuMode==='top'"> 包（只有模块随模式显隐）*/
  ['规范有「菜单模式切换按钮任何情况都不可消失」铁律',
    () => /菜单模式切换按钮任何情况都不可消失/.test(spec)],
  ['骨架 .modnav 显隐只按 systems（不被 menuMode 门控·否则切换器随第二行消失）',
    /* §v8.82 允许 v-show 后再带其它属性（如按系统挂样式的 :class），检查的意思不变：显隐只按 systems、不含 menuMode */
    () => /<div class="modnav" v-show="systems\.length>1"(\s[^\n]*)?>/.test(sk) && !/<div class="modnav"[^\n]*menuMode/.test(sk)],
  ['骨架 .modnav 内含右侧工具组 .mn-right（菜单模式切换器所在·始终渲染）',
    () => ordered(sk, ['<div class="modnav"', 'class="mn-right"'])],
  ['骨架 modnav 模块导航单独 template v-if=menuMode top（只有模块随模式显隐）',
    () => ordered(sk, ['<div class="modnav"', `<template v-if="menuMode==='top'"><div v-for="(it,i) in nav"`])],
  /* §5.3f2 顶栏右侧控件固定顺序（2026-07-12 用户定）：
     多语言切换 → 菜单模式 → 消息图标 → 头像 → 标注开关。顺序被改乱即判红。 */
  ['规范有 §5.3f2 顶栏右侧固定顺序', () => /顶栏右侧控件\s*=\s*\*\*固定顺序\*\*/.test(spec)],
  ['骨架 顶栏顺序: 语言→菜单模式→消息→头像→标注',
    () => ordered(sk, ['class="langsw"','class="menusw"','class="tb-bell"','class="tb-user"','class="anno-sw"'])],
  ['骨架 消息图标带红角标 + 头像圆形', () => /class="bell-dot"/.test(sk) && /class="u-avatar"/.test(sk)],
  /* 🏛 圈选/PRD 一律以中文为准（规范 §5.5）：标注层采集当前 DOM 文字，
     葡语下圈选会把 fp_name 写成葡语、同一功能被圈成两个 PIN。骨架必须： */
  ['规范有「圈选/PRD 以中文为准」',   () => /圈选\s*\/\s*PRD 一律以中文为准/.test(spec)],
  ['骨架 开标注自动切回中文',          () => /if\(v\s*&&\s*ZH_OK\s*&&\s*lang\.value!=='zh'\)\{\s*setLang\('zh'\)/.test(sk)],
  ['骨架 标注开启期间锁定语言',        () => /function uiSetLang\([\s\S]{0,160}?annoOn\.value[\s\S]{0,80}?return/.test(sk)],
  ['骨架 切换器暴露的是 uiSetLang(非裸 setLang)', () => /setLang:uiSetLang/.test(sk)],
  /* 2026-10-07：断言由 cfg.custom 改为 curCustom —— 骨架已重构成用 pick2('custom') 的 curCustom（支持按形态/状态/页签整块换），
     渲染处仍 v-html="L(curCustom)"（line~2699），L() 照旧应用、行为正确。旧断言写死 cfg.custom 是重构前的过期模式。兼容两种写法。 */
  ['骨架 custom 复杂页也走 L()',  () => /v-html="L\((curCustom|cfg\.custom)\)"/.test(sk)],
  ['骨架 非中文 label 自适应宽(葡语不换行)', () => /html:not\(\[lang\^="zh"\]\)[\s\S]{0,120}?el-form-item__label\s*\{[^}]*width:\s*auto[^}]*min-width:\s*112px/.test(sk)],
  /* 🔴 2026-08-13：换页必须退出详情页，否则上一页的详情盖住新页面（旧骨架 go() 不重置 detailData 时实测踩到，
     曾在注入层打补丁兜底；根治在骨架 go() 里 detailData.value=null 必须先于 currentPage.value=id）。
     菜单三种导航（侧栏 @select="go" / 顶栏·折叠栏 @click="go(...)"）全走 go()，此断言防回归。 */
  /* 2026-09-06 修正则盲区：原来写 /function go\(id\)\{[^}]*detailData…[^}]*currentPage…/，
     而 [^}] 跨不过 go() 里 'page@panel' 那个 if 分支的大括号 —— 实现明明是对的却一直判红。
     改成直接盯这两句的相邻关系：中间只许有别的赋值和注释，不许隔着大括号（即必须在同一句块里、且清详情在前）。 */
  ['骨架 换页 go() 先清详情态再切页（detailData→null 在 currentPage 之前·防详情盖新页）',
    () => /function go\(id\)\{[\s\S]*?detailData\.value=null[^{}]*currentPage\.value=id/.test(sk)],
  /* 2026-12-07 v8.84：防回归三条 */
  ['骨架 默认规范下删除行出图标（整页表单 ctrl:del、弹窗表格 del:true 都有 strictSpec 图标分支·§2.0⑧）',
    () => /ctrl==='del' && strictSpec" class="row-ic"/.test(sk) && /row\[ci\]\.del&&strictSpec" class="row-ic"/.test(sk)],
  ['骨架 列表筛选区 v-for key 带页面 id（切页单选/多选下拉不串·修 s.selected.slice 报错）',
    () => /v-for="\(f,i\) in curFilters" :key="currentPage\+'#'\+i"/.test(sk)],
  ['骨架 弹窗 editFrom 回显：“--”转空、DD/MM/YYYY 日期按日/月转换（v8.85 起所有原型生效，不许再限 _STRICT）',
    () => /if\(f\.value==='--'\) \{ f\.value=''; return; \}/.test(sk) && /mmFirst=\/\^MM\/i/.test(sk) && /if\(row\)\{ const d7=/.test(sk) && !/if\(row && _STRICT\)\{ const d7=/.test(sk)],
  /* v8.86（2026-12-07 用户确认改默认规范）：默认规范下行操作 = 文字，一行露出不超过 2 个，超过只露第 1 个 + 【更多 ▾】；列表表格、卡片式表格两处都要有 */
  ['骨架 默认规范行操作文字 + 超过 2 个收进【更多 ▾】（列表、卡片式表格两处·§2.0⑧ 2026-12-07）',
    () => (sk.match(/v-if="actTextMode"><template v-for="\(ra,rk\) in \[rowActs\(row\)\]"/g) || []).length === 2 && /ra\.length>2 \? ra\.slice\(0,1\) : ra/.test(sk)
      && /const actTextMode = computed\(\(\)=> _STRICT && pick2\('rowActStyle'\)!=='icon'\)/.test(sk) && /actHidden,actTextMode,rowActs,curActionsWidth/.test(sk)
      && /2026-12-07 用户改：默认规范行操作 = 文字/.test(spec) && /5\.3j 行内操作 = 文字/.test(spec)],
  /* v8.90（2026-12-08）：菜单“后续版本规划”图标。菜单有三套模板（单系统顶栏下拉 .tn、多系统第二行下拉 .mn、左侧 el-menu），
     v8.89 只改了 .tn 和侧栏叶子，多系统第二行和侧栏分组标题漏了 → 实测图标数 0。断言：三套模板里每处分组名/菜单项名后面都紧跟 nav-phase，
     且一级菜单数组写法归一化时不丢 phase。 */
  ['骨架 菜单“后续版本规划”图标三套菜单模板（单系统顶栏 / 多系统第二行 / 左侧菜单）的分组和菜单项都带 nav-phase（v8.90）',
    () => {
      const need = [['{{ L(sub.group) }}', 3], ['{{ L(leaf.group) }}', 3], ['{{ L(lf[1]) }}', 3], ['{{ L(leaf[1]) }}', 3], ['{{ L(sub[1]) }}', 3], ['{{ L(it.group||it.label) }}', 2]];
      for (const [tok, min] of need) {
        const parts = sk.split(tok); const n = parts.length - 1;
        if (n < min) return false;
        for (let i = 1; i < parts.length; i++) if (!/^<i v-if="[^"]*phase[^"]*" class="nav-phase"/.test(parts[i])) return false;
      }
      return /<template #title>\{\{ L\(it\.group\) \}\}<i v-if="it\.phase" class="nav-phase"/.test(sk)
        && /:index="it\.id">\{\{ L\(it\.label\) \}\}<i v-if="it\.phase" class="nav-phase"/.test(sk)
        && /badge: \(it\[2\] && it\[2\]\.badge\) \|\| undefined, phase: \(it\[2\] && it\[2\]\.phase\) \|\| undefined/.test(sk)
        && /\.nav-phase\{/.test(sk);
    }],
  /* v8.92：左侧菜单模式下整页表单字段超出白色卡片（实测 1600 宽超 31px、1440 宽超 191px）→ 内容区最小宽 1350 + 卡片按内容撑开 */
  ['骨架 §5.1 左侧菜单模式内容区最小宽 1350、整页表单卡片按内容撑开（v8.92）',
    () => /\.main\.has-side\{min-width:1350px;?\}/.test(sk) && /\.page-form\{min-width:max-content;?\}/.test(sk)],
  /* v8.93：状态流转 moveTo 只从当前页签挪 →「全部」里的单消失、原状态页签还是旧状态；页签名写死数字 + 实时计数 → “全部 (135)(134)” */
  ['骨架 状态流转各页签共用同一份数据（moveTo 按单号同步「全部」与各状态页签）、页签数只显示一个（v8.93）',
    () => /const _mvAll = tr\.moveTo \?/.test(sk) && /if\(t===_mvAll\)\{ if\(q!==r\)/.test(sk)
      && /function stLbl\(st\)\{[^}]*st\.count!=null/.test(sk)
      && (sk.match(/\{\{ stLbl\(st\) \}\}/g) || []).length >= 3 && !/goTab\(K\(st\.key\)\)">\{\{ L\(st\.label\) \}\}/.test(sk)
      && /§v8\.93 目标页签名里写死了数字/.test(sk)],
  /* v8.94：文字模式两个操作并排时，列宽漏算后一个按钮的 16px 右边距 → 第二个操作折到下一行 */
  ['骨架 操作列文字模式两个操作的列宽含后一个按钮的右边距，不折行（v8.94）',
    () => /\(maxRow > 1 \? 16 \+ \(ws\[1\]\|\|28\) \+ 16 : 0\)/.test(sk) && /\.row-act-txt[^{]*\{[^}]*margin-right:\s*16px/.test(sk)],
  /* v8.95：附加按钮 append.primary:true 才是主色蓝底白字；没写 primary 的仍是默认附加按钮样式（类只在 primary 时挂上，CSS 只作用于这个类） */
  ['骨架 输入框附加按钮 append.primary 可选主色（写了蓝底白字、不写保持原样）（v8.95）',
    () => /:class="\{'pf-append-pri': !!\(fd\.append && fd\.append\.primary\)\}"><template v-if="fd\.append" #append>/.test(sk)
      && /\.el-input\.pf-append-pri \.el-input-group__append\{background-color:#3363ff;color:#fff;/.test(sk)
      && !/(^|[^-])\.el-input-group__append\{[^}]*#3363ff/m.test(sk.replace(/\.el-input\.pf-append-pri \.el-input-group__append/g, ''))],
  /* v8.96：卡片式表格操作列没固定右侧 → 列多时整列被挤到屏幕外，用户看到“操作都没了” */
  ['骨架 卡片式表格操作列固定在右侧（表头 + 明细行，横滚始终可见）（v8.96）',
    () => /\.ord-cards \.oc-ops\{position:sticky;right:0;z-index:2;[^}]*background:#fff;/.test(sk)
      && /\.ord-cards \.oc-thead \.oc-ops\{background:#F5F7FA;\}/.test(sk)],
];

console.log('骨架↔规范同步闸 · 断言「规范写死的实现值，骨架里必须真有」');
console.log('───────────────────────────────────────');
let reds = 0;
for (const [label, fn] of checks) {
  let ok = false;
  try { ok = !!fn(); } catch (_) { ok = false; }
  if (ok) console.log(`  ✓ ${label}`);
  else { reds++; console.log(`  ✘ ${label} —— 规范有、骨架没跟上`); }
}
console.log('───────────────────────────────────────');
if (reds) {
  console.log(`骨架↔规范同步闸：有红 ✘（${reds} 项）—— 改完规范必须同步改 prototype-skeleton.html，禁交付`);
  process.exit(1);
}
console.log('骨架↔规范同步闸：全绿 ✓（规范与骨架一致）');
process.exit(0);
