# 租户系统 → 帮助中心 → 新建图文：RPA 操作笔记

> 用途：把本地写好的操作手册，自动发到租户系统的帮助中心。
> 本笔记是 **2026-12-14 用 RPA 实地走通一遍** 后记下来的，每条都在线上点过、看过。
> 本轮**只探路、只读**：没点【保存】、没点【发布】、没点【删除】，线上没有新增任何数据。
> 没验证到的地方，文中都明确写了「没验证」。

---

## 0. 一句话结论

- 这条路**能自动走通**。登录没有验证码，菜单能点开，【新建图文】页能打开，页面结构已经摸清。
- 富文本编辑器是 **wangEditor v5**（基于 Slate，div 不是 iframe）。
- 灌内容有三条路，推荐顺序：**① 页面自带的【导入文档】（直接喂 .docx / .md）＞ ② 调 Vue 的 v-model 回调灌 HTML ＞ ③ 改 innerHTML（不要用）**。
- 真正卡住的只剩一件事：**没点过【保存】，所以保存成功与否、后端校验要求什么，还没验证。**

---

## 1. 环境与工具

| 项 | 值 |
|---|---|
| 地址 | `https://tenant.example.com/dashboard` |
| 账号 | tfadmin（超级管理员） |
| 工具 | `<工具目录>\skills\rpa\` 下的零依赖 CDP 工具 |
| 调试端口 | 本轮用 9752（9742 被别的任务占着） |
| 浏览器档案 | `<工作目录>\rpa-profiles\rpa-chrome-9752`（**登录态会留在这里，下次可直接复用，不用重登**） |
| 临时文件 | 一律落 `<临时目录>\`，做完删干净 |

### 1.1 必须先把浏览器守住（否则每条命令各起一个 Chrome）

`launch.js` 起的 Chrome 会跟着 node 进程一起被回收，导致「goto 之后 eval 看不到那个页面」。
**用 `keepalive.js` 后台常驻**，所有命令就共用同一个浏览器、同一个登录态：

```bash
# 后台跑，别前台阻塞
cd <工具目录>\skills\rpa
node keepalive.js 9752 "https://tenant.example.com/dashboard"
```

等端口起来（通常 2～5 秒）：

```bash
curl -s http://127.0.0.1:9752/json/version
```

### 1.2 命令参数顺序（最容易搞反）

```
node act.js <动作> "<参数>" "<出图.png>" <端口>
                                 ↑第4个    ↑第5个
```

`eval` 的 JS 太长就写成文件再引用：`node act.js eval "@<工作目录>/_temp/x.js" "<工作目录>/_temp/_.png" 9752`。

---

## 2. 登录（实测：没有验证码）

**结论：登录页没有图形验证码、没有滑块、没有短信/邮箱码。** 只有账号、密码、「记住密码」勾选框、【登 录】按钮。右上角有语言切换（简体中文）。

打开 `/dashboard` 会自动 302 到 `/login`。

```bash
# 一条命令登进去（账号密码走环境变量，不落文件）
cd <工具目录>\skills\rpa
RPA_USER='tfadmin' RPA_PASS='<密码>' node autologin.js 9752 go
```

### 2.1 本轮踩到的坑：autologin 把账号填错了

`autologin.js` 跑完报「✗ 还没进去」。查下来：**密码填对了（9 位），账号框里却是 `admin` 而不是 `tfadmin`**——
账号框有默认值/占位干扰，它的清空没生效。

补救办法（真实键盘重填账号，再真实点【登录】）：

```bash
# 1) 先读出三个控件的真实坐标
node act.js eval "JSON.stringify([].slice.call(document.querySelectorAll('input')).map(function(e){var r=e.getBoundingClientRect();return {type:e.type,ph:e.placeholder,val:e.type==='password'?('len'+e.value.length):e.value,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}}))" "<工作目录>/_temp/_.png" 9752

# 2) 逐字敲账号（type.js 会先 Ctrl+A + Delete 清空）
node type.js 9752 type <账号框x> <账号框y> tfadmin

# 3) 回读确认真的写进去了（务必做这一步，别假设）
node act.js eval "JSON.stringify([].slice.call(document.querySelectorAll('input')).map(function(e){return e.type==='password'?('len'+e.value.length):e.value}))" "<工作目录>/_temp/_.png" 9752

# 4) 真实点击【登 录】
node type.js 9752 click <登录钮x> <登录钮y>
```

本轮实测坐标（1600×900 视口）：账号框 `1021,424`、密码框 `1021,490`、【登 录】`1021,596`。
**坐标会随窗口尺寸变，正式脚本请按第 1 步现读，别写死。**

### 2.2 登录成功的判据

- `location.href` 不再含 `/login`，跳到 `/dashboard`；
- `localStorage.hc_token` 有值（JWT）；
- `localStorage.hc-user` 里有 `"username":"tfadmin","roleName":"超级管理员"`。

### 2.3 登录态能不能复用

**能。** 登录信息写在该 Chrome 档案的 localStorage 里（`hc_token`），只要还用 `rpa-chrome-9752` 这个档案、token 没过期，下次直接 `goto` 目标页就行，不用重登。
**没验证**：token 的有效期多长、过期后是自动跳登录页还是接口直接 401。

---

## 3. 从首页到【帮助中心 → 内容管理】

### 3.1 直接走 URL（推荐，最稳）

```bash
node act.js goto "https://tenant.example.com/help-center/content" "<工作目录>/_temp/_.png" 9752
```

### 3.2 点菜单（左侧，**点击展开，不是悬停**）

左侧一级菜单是 Element Plus 的 `el-sub-menu`，**点一下才展开**（不是 hover）。
【帮助中心】下的二级菜单：**分类管理 / 文章类型 / 内容管理 / 服务与支持 / 站点配置 / 友情链接**。

```bash
# 点【帮助中心】展开（el.click() 不管用，要硬件级点击）
node type.js 9752 click 110 241
# 再点【内容管理】
node type.js 9752 click 105 391
```

**坑：导航/切页后的第一次 `type.js click` 经常不生效，再点一次就好了。**
正式脚本里：点完要回读 `location.href` 或激活态，不对就重点一次（最多 2～3 次）。

### 3.3 路由表（实测）

| 页面 | URL |
|---|---|
| 工作台 | `/dashboard` |
| 内容管理（列表） | `/help-center/content` |
| 新建图文 | `/help-center/content/edit?type=1` |
| 新建视频 | `/help-center/content/edit?type=2`（**没验证**，按 `type=1` 推断） |
| 预览（新标签页） | `/help-center/content/preview?draft=<随机key>` |

---

## 4. 内容管理列表页

### 4.1 顶部系统页签（实际看到的 5 个）

**ERP ｜ WMS ｜ 零售系统 ｜ Listing ｜ BI**

右侧有一行说明：「下方列表与新建都只作用于当前系统」。

- 选择器：`button.pl-switch__item`，选中的那个多一个 `is-active`。
- 切换后会写进 `localStorage['hc-product-line'] = {"current":N}`，
  **N 的对应关系（实测）：1=ERP、2=WMS、3=零售系统、4=Listing、5=BI**。
- 这个值**决定了【新建图文】页里【所属分类】和【文章类型】下拉的内容**，所以必须先切对页签再点新建。
- 也可以反过来：直接 `localStorage.setItem('hc-product-line','{"current":2}')` 再 goto 编辑页，实测生效。

```bash
# 读 / 切页签
node act.js eval "JSON.stringify([].slice.call(document.querySelectorAll('.pl-switch__item')).map(function(e){var r=e.getBoundingClientRect();return {t:e.innerText,act:e.className.indexOf('is-active')>=0,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}}))" "<工作目录>/_temp/_.png" 9752
node type.js 9752 click 321 149      # WMS（本轮实测坐标）
```

### 4.2 筛选区

全部所属分类（树下拉）｜全部文章类型｜全部内容类型｜全部状态｜名称（输入框）｜【查询】`button.el-button--primary`｜【重置】`button.el-button`

### 4.3 工具栏按钮（选择器 + 本轮实测坐标，1600×900）

| 按钮 | 选择器 | 中心坐标 |
|---|---|---|
| 新建图文 | `button.el-button--primary`（文字=新建图文） | 311, 305 |
| 新建视频 | `button.el-button--primary`（文字=新建视频） | 429, 305 |
| 排序 | `button.el-button`（文字=排序） | 523, 305 |
| 刷新 | `button.el-button`（文字=刷新） | 1523, 305 |

> **没有「导入文档」按钮在列表页**；导入文档在【新建图文】页里面（见 §5.4）。

按文字找按钮的通用写法（比写死坐标稳）：

```bash
node act.js eval "JSON.stringify([].slice.call(document.querySelectorAll('button')).filter(function(e){return e.innerText.trim()==='新建图文'}).map(function(e){var r=e.getBoundingClientRect();return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]}))" "<工作目录>/_temp/_.png" 9752
```

### 4.4 列表列

封面 ｜ 名称 ｜ 所属分类 ｜ 文章类型 ｜ 内容类型 ｜ 状态 ｜ 浏览 ｜ 排序 ｜ 人员 ｜ 操作（编辑 / 预览 / 下架 / 删除）

实测 WMS 页签下共 36 条、ERP 下 3 条。

---

## 5. 【新建图文】页完整结构

URL：`https://tenant.example.com/help-center/content/edit?type=1`
面包屑：帮助中心 / 内容管理 / 新增；页面标题：新建图文。
**直接 goto 这个 URL 就能打开**（productLine 从 localStorage 读）。

页面分两大块：**公共信息** 和 **多语言内容**。

### 5.1 公共信息（4 种语言共用一份）

| 字段 | 控件 | 必填 | 说明 / 取值 |
|---|---|---|---|
| 所属分类 | `el-tree-select`（树形下拉） | **是**（`is-required`） | 选项见 §6；传的是分类 id 字符串 |
| 文章类型 | `el-select` | 否 | 见 §6.4 |
| 封面 | `OssImageUpload`（图片上传框，带 ➕） | 否 | 走服务器上传 |
| 上传图片 | `OssImageUpload`（第二个图片上传框） | 否 | 走服务器上传 |
| 禁止复制文字 | `el-switch` | 否 | 0=关（默认）/ 1=开 |

### 5.2 多语言内容（4 个语言页签）

页签就在「多语言内容」分节下面，**一条内容对应 4 种语言**：

| 页签文字 | DOM id |
|---|---|
| 简体中文 | `#tab-zh-CN` |
| English | `#tab-en` |
| Português | `#tab-pt` |
| Español | `#tab-es` |

**4 个页签的内容在页面里是同时存在的**（4 个富文本编辑器实例、8 个输入框都已渲染），
所以灌内容**不需要真的去点页签**，按顺序直接往第 1/2/3/4 份里写就行（见 §7.2）。

每个语言页签下有 3 个字段：

| 字段 | 控件 | 必填 | 说明 |
|---|---|---|---|
| 名称 | `el-input`，占位「不超过45字」 | **是** | 右下角有 `0 / 45` 字数计数，**上限 45 字** |
| 图文详情 | wangEditor v5 富文本 | 否（界面上没打星号） | 上方有【导入文档】按钮 |
| 摘要 | `el-input type=textarea`，占位「请输入」 | 否 | |

右上角还有一个 **【🌐 AI翻译】** 按钮（`el-button--primary is-plain`，small）。
**没验证**：点了会不会真的调翻译接口、翻哪几个字段、要不要先填中文。本轮没点（怕它触发后端写操作）。

### 5.3 底部

| 字段/按钮 | 说明 |
|---|---|
| 状态 | `el-radio-group`，**草稿 = 0（默认）/ 发布 = 1** |
| 【取消】 | `button.el-button` |
| 【预览】 | `button.el-button` → 见 §8 |
| 【保存】 | `button.el-button--primary` → **本轮没点** |

### 5.4 【导入文档】（这是最有价值的发现）

【图文详情】标题旁边有个小按钮 **【⬆ 导入文档】**（`button.el-button--small`，文字=导入文档）。
点开是个弹窗「导入文档 · 简体中文」（标题带当前语言页签名），里面是拖拽上传框，
`input[type=file]` 的 `accept = ".docx,.md,.markdown,.pdf"`。

弹窗里的原文说明（照抄）：

- Word (.docx)：保留标题层级、加粗、列表、表格和图片
- Markdown (.md)：保留格式和网络图片；本地图片无法读取，需导入后手动上传
- PDF (.pdf)：仅导入文字，图片、表格和排版需手动调整；扫描件无法识别
- 单个文件不超过 20MB；旧版 .doc 请先另存为 .docx
- 导入到「简体中文」的图文详情，**会替换已有详情；标题为空时用文档标题填入**

**实现方式（从前端代码里读出来的，不是猜的）**：解析全在浏览器本地做——
.docx 用 `mammoth.browser`、.md 用 `marked`（gfm:true）、.pdf 只抽文字；
解析出 HTML 后，里面的图片会被**自动重新上传到服务器**（失败会提示「有 N 张图片…」）。
名称超过 45 字会截断并提示「标题超过 {max} 字，已截断，请核对」。

**自动化怎么喂文件**（不用弹系统文件框）：用 CDP 的 `DOM.setFileInputFiles` 直接把本地文件塞进那个 `input[type=file]`。
**没验证**：本轮没真的导过文件（怕产生服务器端图片上传）。这是下一步要验的第一件事。

---

## 6. 【所属分类】下拉的全部选项

**选项随顶部系统页签变**。下面是 2026-12-14 实测的全量（id 可直接用于程序赋值）。

> 取数命令（页面里跑，带登录 token）：
> `fetch('/api/admin/category/tree?productLine=2',{headers:{Authorization:'Bearer '+localStorage.hc_token}})`

### 6.1 WMS（productLine=2，共 35 个）← 本次手册要发的系统

```
- WMS帮助文档  [id=2102577063955202049]
  - 首页  [id=2130551527545630721]
  - 客户  [id=2130529672022659074]
  - 商品  [id=2130529777282912257]
  - 分销  [id=2130529820399235073]
  - 入库  [id=2130529960343310337]
  - 出库  [id=2130530166941020161]
  - 工单  [id=2130530221522620417]
  - 库内  [id=2130530273334857729]
  - 售后  [id=2130530319861149697]
  - 物流  [id=2130530373134127105]
  - 财务  [id=2130530413020835842]
  - 数据  [id=2130530462401499138]
  - 设置  [id=2130530821987569665]
  - PDA操作帮助文档  [id=2108857711460159490]
    - 前期准备  [id=2108858393388253185]
    - 入库  [id=2108858455669473282]
    - 出库  [id=2108858583339892738]
    - 库内  [id=2108858642693488642]
- OMS帮助文档  [id=1]
  - 首页  [id=2102579028137934849]
  - 订单  [id=2102579122291671042]
  - 商品  [id=2130571335163047937]
  - 分销  [id=2130572859290357761]
  - 入库  [id=2130574203790159873]
  - 出库  [id=2130574253862883329]
  - 工单  [id=2130574325391421442]
  - 售后  [id=2130574365010817026]
  - 物流  [id=2130574415757701122]
  - 财务  [id=2130574468095348737]
  - 数据  [id=2130574513199771650]
  - 设置  [id=2130868768729042946]
- 视频教程  [id=2102578238274994178]
  - WMS波次下发教程  [id=2117189888153292802]
- 热门资讯  [id=2117092487920947201]
```

### 6.2 ERP（productLine=1，共 9 个，全是一级，没有子级）

```
首页 / 刊登 / 商品 / 订单 / 采购 / 库存 / 财务 / 数据 / 设置
```

id 依次：2130869337573134338、2130869385592573953、2130869418464481282、2130869464429858817、
2130869502698688513、2130869542962860034、2130869574378196994、2130869628446969858、2130869659526762497。

### 6.3 零售系统（productLine=3，共 157 个，三级）

太长，顶层是：

```
- 某零售系统 零售系统帮助中心  [id=2127843795824074753 停用]
- 总部帮助文档  [id=2130238826684858369]
    某零售系统 入门指南(停用) / 系统说明 / 第1章 登录与注册 … 第11章 设置 / 常见问题
    （每章下面还有三级，如「1.1登录」「2.3 消息通知与消息中心」）
- 门店帮助文档  [id=2130239067195019266]
    第12章 收银台
- 视频教程  [id=2130256701876989954]
```

要全量时重新跑一次取数命令即可（`productLine=3`）。

**Listing（4）和 BI（5）：一个分类都没有（空）。**

### 6.4 【文章类型】选项

| 系统 | 可选项 |
|---|---|
| ERP(1) | 热门文章 [id=2128843493932535810]、常见问题 [id=2128843572391186433] |
| **WMS(2)** | **热门文章 [id=1]、常见问题 [id=2]** |
| 零售系统(3) | 操作指南 [id=2128198186970771458]、热门文章 [id=2127820747976286210]、常见问题 [id=2127820819397402626]（另有「入门指南」「故障排查」已停用） |
| Listing(4) / BI(5) | 空 |

### 6.5 分类下拉的交互

- 它是 `el-tree-select`，弹层类名 `.el-tree-select__popper`，节点同时也是 `.el-select-dropdown__item`。
- **父节点和子节点都可以选**（实测没有 `is-disabled`）。
- 读全部选项：

```bash
node act.js eval "JSON.stringify([].slice.call(document.querySelectorAll('.el-tree-select__popper .el-select-dropdown__item')).map(function(o){return o.innerText.replace(/\s+/g,' ').trim()}))" "<工作目录>/_temp/_.png" 9752
```

---

## 7. 富文本编辑器：是什么 + 怎么灌内容

### 7.1 判断结论：wangEditor v5（基于 Slate.js），div 不是 iframe

判断依据（全是实测 DOM）：

| 证据 | 值 |
|---|---|
| 容器类名 | `.w-e-text-container`、`.w-e-scroll`、`.w-e-toolbar`（`w-e-` = wangEditor 前缀） |
| 可编辑元素 | `div#w-e-textarea-1`，`contenteditable=true`，`role=textarea` |
| 底层框架 | 该 div 上有 `data-slate-editor`、`data-slate-node="value"`；内容节点是 `data-slate-node="element"` / `data-slate-leaf` → **wangEditor v5 的内核就是 Slate** |
| iframe | **没有**（`document.querySelectorAll('iframe').length === 0`） |
| window 全局对象 | **没有** `window.wangEditor` / `tinymce` / `CKEDITOR` / `Quill` —— 它是 Vite/ESM 打包进 chunk 的，不挂全局 |
| 排除项 | `.ql-editor`(Quill) / `.tox-tinymce` / `.ck-editor` / `.cke` 一个都不存在 |
| 包文件 | `assets/RichEditor.vue_...js` 里能搜到 wangEditor 源码与 `MENU_CONF` |

**一个页面有 4 个编辑器实例**（`#w-e-textarea-1` ~ `#w-e-textarea-4`），对应 4 个语言页签。

Vue 外壳叫 `RichEditor`，`props: { modelValue }`、`emits: ['update:modelValue']`，
也就是 `<RichEditor v-model="xxx.detail" />`。它内部 `watch(modelValue)` → `editor.setHtml()`。

### 7.2 办法 ①（推荐）：调 Vue 的 v-model 回调灌 HTML —— **已实测通过**

生产包里 `setupState` 是空的，拿不到 wangEditor 实例本身；但**拿得到组件的 `onUpdate:modelValue` 回调**，
调它就等于「编辑器自己 emit 了新内容」，父组件的表单数据和编辑器界面会同步更新。

先在页面里建一个组件索引（存到 `window`，同一个页面不刷新就一直在）：

```js
// <工作目录>/_temp/inject.js
(function(){
  var root=document.querySelector('#app')._vnode, all=[], seen=0;
  function wv(vn,d){ if(!vn||d>90||seen>60000)return; seen++; if(vn.component) wi(vn.component,d+1);
    var ch=vn.children; if(Array.isArray(ch)) ch.forEach(function(c){if(c&&typeof c==='object')wv(c,d+1);}); }
  function wi(inst,d){ if(!inst||d>90||seen>60000)return; seen++;
    all.push({name:(inst.type&&(inst.type.__name||inst.type.name))||'?', inst:inst});
    if(inst.subTree) wv(inst.subTree,d+1); }
  wv(root,0);
  window.__ALL=all;
  window.__byName=function(n){ return all.filter(function(o){return o.name===n;}).map(function(o){return o.inst;}); };
  window.__set=function(inst,val){ var h=inst.vnode.props&&inst.vnode.props['onUpdate:modelValue']; if(!h) return false; h(val); return true; };
  return JSON.stringify({total:all.length, RichEditor:window.__byName('RichEditor').length, input:window.__byName('input').length});
})()
```

```bash
node act.js eval "@<工作目录>/_temp/inject.js" "<工作目录>/_temp/_.png" 9752
# 实测输出：{"total":502,"RichEditor":4,"input":8}
```

然后一次把 4 种语言全灌进去：

```js
// <工作目录>/_temp/inject2.js  —— 顺序固定：0=简体中文 1=English 2=Português 3=Español
(function(){
  var ins=window.__byName('input');        // 8 个：每种语言 [名称, 摘要]
  var re =window.__byName('RichEditor');   // 4 个：每种语言 1 个
  var ts =window.__byName('ElTreeSelect'); // 1 个：所属分类
  var data=[ {name:'中文标题', sum:'中文摘要', html:'<h2>…</h2><p>…</p>'},
             {name:'EN title', sum:'EN summary', html:'<h2>…</h2>'},
             {name:'PT título', sum:'PT resumo', html:'<h2>…</h2>'},
             {name:'ES título', sum:'ES resumen', html:'<h2>…</h2>'} ];
  for (var i=0;i<4;i++){
    window.__set(ins[i*2],   data[i].name);   // 名称（≤45 字）
    window.__set(ins[i*2+1], data[i].sum);    // 摘要
    window.__set(re[i],      data[i].html);   // 图文详情
  }
  window.__set(ts[0], '<分类id字符串>');       // 所属分类
  // 状态：window.__set(window.__byName('radio-group')[0], 1)   // 0=草稿 1=发布
  return 'done';
})()
```

**实测结果**：4 个语言的名称全部写入（页面上能看到、字数计数跟着变），
富文本里 `<h2>`、`<p>`、`<strong>`、`<ul><li>`、`<table>` 都被正确解析成 Slate 节点并正常显示；
`所属分类` 传 id 后，下拉框显示出了对应的分类名。

**风险**：
- `window.__ALL` 是一次性快照，**页面刷新/路由切换后要重新跑 `inject.js`**；
- 组件顺序依赖「页签顺序 = zh-CN, en, pt, es」，**正式脚本建议加一道断言**（比如先读 `input` 的 placeholder 确认是「不超过45字」交替出现，或读 `.el-tabs__item` 的 id 顺序）；
- 这是依赖 Vue 内部结构（`_vnode` / `vnode.props`）的做法，**前端一旦升级 Vue 大版本或改组件结构可能失效**——要有失败就报错、不要静默跳过。

### 7.3 办法 ②（更稳、更推荐当主力）：用页面自带的【导入文档】

直接把本地 `.docx` 或 `.md` 塞进 `input[type=file][accept=".docx,.md,.markdown,.pdf"]`（CDP `DOM.setFileInputFiles`），
由系统自己解析 → 自己上传图片 → 自己填进编辑器。

**好处**：不碰 Vue 内部、格式转换由官方代码负责、图片自动传到服务器。
**注意**：一次只导当前语言页签，**导入会替换该语言已有的详情**；所以 4 种语言要切 4 次页签、导 4 个文件。
**没验证**：本轮没真导过（见 §5.4）。

### 7.4 办法 ③（不要用）：改 `innerHTML`

直接 `document.querySelector('#w-e-textarea-1').innerHTML = '...'`。
**不要用**：wangEditor v5 的真实内容在 Slate 的 JS 数据模型里，DOM 只是渲染结果；
直接改 DOM 看着像成了，**保存时拿到的还是旧内容**，而且会把 Slate 的节点映射搞乱（`data-slate-*` 属性对不上）。

### 7.5 还有一条：模拟粘贴 HTML

`RichEditor` 里有自定义的 `onPaste`，会读 `clipboardData` 的 `text/html` 和 `text/rtf`，
并且专门处理了 Word 粘贴（代码里认 `<!--StartFragment` 这类标记）。
所以「构造 `ClipboardEvent` + `DataTransfer.setData('text/html', …)` 派发到编辑器」理论上可行。
**没验证**。优先级排在办法 ①② 之后。

---

## 8. 【预览】按钮（安全，实测过）

位置：页面**最底部**，在【取消】和【保存】中间（`取消 | 预览 | 保存`）。

```bash
# 先滚到底
node act.js eval "(function(){var b=[].slice.call(document.querySelectorAll('button')).filter(function(e){return e.innerText.trim()==='预览'})[0]; b.scrollIntoView({block:'center'}); return 'ok';})()" "<工作目录>/_temp/_.png" 9752
# 再按坐标真实点击
```

行为（实测）：
- **开一个新标签页** `/help-center/content/preview?draft=<随机key>`；
- 内容从 `localStorage['hc_preview_draft:<key>']` 读，**完全不走服务器、不保存任何东西**；
- 页面顶部写着「预览 · 未保存 —— 编辑页当前内容的预览，尚未保存；按帮助中心内容详情页样式展示，在编辑页再次点击「预览」会更新这里」；
- 左侧是帮助中心真实的分类树，正文按前台详情页样式渲染，还有【复制链接】和右侧目录。

**自动化注意**：点完【预览】后新标签页会变成 CDP 的第一个 target，
后续 `act.js` 会连到预览页而不是编辑页。处理办法：用完 `curl http://127.0.0.1:9752/json/close/<targetId>` 关掉它。
用完顺手清掉草稿键：`Object.keys(localStorage).filter(k=>/^hc_preview_draft:/.test(k)).forEach(k=>localStorage.removeItem(k))`。

---

## 9. 图片怎么处理

- 编辑器工具栏的图片菜单是一个分组 `group-image`，里面两项：
  **`insertImage`（插入网络图片，填 URL）** 和 **`uploadImage`（上传本地图片）**。
- **不是 base64**。前端代码里 `MENU_CONF.uploadImage.customUpload` 调的是
  `POST /api/admin/file/editor/image`（`multipart/form-data`，字段名 `file`），
  返回 `data.url`，再把这个 URL 插进正文。
  视频同理：`POST /api/admin/file/editor/video`。
- 封面 / 上传图片用的是 `OssImageUpload` 组件（名字里带 Oss，**推测**图片最终落在对象存储上；没验证存储细节）。
- 所以：**正文 HTML 里写 `<img src="https://…">`（可访问的网络图）是可以直接灌进去的**；
  本地图片必须先传上去拿到 URL，或者走【导入文档】让系统自己传。

工具栏完整菜单（实测 `data-menu-key`）：
`headerSelect, blockquote, bold, underline, italic, through, code, sup, sub, clearStyle, color, bgColor, fontSize, fontFamily, lineHeight, bulletedList, numberedList, todo, justifyLeft/Right/Center/Justify, indent, delIndent, emotion, insertLink, insertImage, uploadImage, insertVideo, uploadVideo, insertTable, codeBlock, divider, undo, redo, fullScreen`

---

## 10. 备选路线：直接调后端接口（本轮只读验证过）

前端的 API 根路径是 **`/api`**，鉴权是 `Authorization: Bearer <localStorage.hc_token>`。

| 用途 | 接口 |
|---|---|
| 分类树 | `GET /api/admin/category/tree?productLine=N` |
| 文章类型 | `GET /api/admin/article-type/list?productLine=N` |
| 内容列表 | `POST /api/admin/content/page` |
| 内容详情 | `GET /api/admin/content/{id}` |
| **新建内容** | `POST /api/admin/content` ← **本轮没调，属于写操作** |
| 修改内容 | `PUT /api/admin/content/{id}` |
| 上下架 | `PUT /api/admin/content/{id}/status?status=N` |
| 删除 | `DELETE /api/admin/content/{id}` |
| 编辑器图片上传 | `POST /api/admin/file/editor/image` |

返回体形如 `{"code":2000,"message":"ok","data":[...]}`。

**没验证**：`POST /api/admin/content` 的请求体字段名和结构。
想摸清的话，最省事的办法是**打开一篇已有文章的编辑页，抓 `GET /api/admin/content/{id}` 的返回**，
基本就是 POST 要传的那套字段（不用做任何写操作）。

---

## 11. 这条路现在卡在哪

| 环节 | 状态 |
|---|---|
| 登录（无验证码） | ✅ 走通 |
| 进内容管理 / 切系统页签 | ✅ 走通 |
| 打开【新建图文】页 | ✅ 走通（也能直接 goto URL） |
| 读分类 / 文章类型全部选项 | ✅ 走通（含 id） |
| 灌 4 语言的名称、摘要、富文本 | ✅ 走通（办法 ①，界面已验证） |
| 选分类、设状态（草稿/发布） | ✅ 程序能赋值（分类已验证显示正确；状态值 0/1 已读到，**没实际提交过**） |
| 预览 | ✅ 走通，且不写服务器 |
| 【导入文档】喂 .docx/.md | ⬜ **没验证**（怕触发服务器端图片上传） |
| 【保存】 / 发布 | ⬜ **没做**（本轮明令只读） |
| 【🌐 AI翻译】 | ⬜ **没验证** |
| 封面 / 上传图片 | ⬜ **没验证**（会真的上传文件） |

**下一步最该先验的两件事**：
1. 用【导入文档】真喂一个 .md，看解析效果和图片处理（建议先在 ERP 这种内容少的页签试，存成**草稿**）；
2. 保存一条**草稿**（状态=草稿），确认后端必填校验和保存后的跳转，再决定什么时候改成「发布」。

---

## 12. 踩过的坑清单

1. **跨命令共用浏览器**：必须先 `keepalive.js <port>` 后台常驻，否则 `goto` 和 `eval` 各开一个 Chrome，看到的页面不是同一个。
2. **第一次点击常常不生效**：导航/切页后第一次 `type.js click` 可能被吞，点第二次就好。点完一定回读状态确认。
3. **`act.js click "文字"` 对侧边菜单和页签不管用**（走的是 `el.click()`），要用 `type.js click <x> <y>` 硬件级点击。
4. **开了新标签页之后，`act.js` 会连到新标签页**（点【预览】之后尤其要注意），用完记得关掉。
5. **`JSON.parse(localStorage.getItem('hc_token'))` 会报错** —— 它存的是裸 JWT 字符串，不是 JSON。
6. **生产版 Vue 的 `setupState` 是空的**，拿不到 `<script setup>` 里的变量；要拿组件就从 `document.querySelector('#app')._vnode` 往下遍历 `component / subTree / children`，用 `vnode.props['onUpdate:modelValue']` 反写 v-model。
7. `el.__vueParentComponent` 在生产包里不存在，别指望它。
8. 临时文件统一落 `<临时目录>\`，做完删掉。
