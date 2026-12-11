#!/usr/bin/env node
// PRD md → prd-data.json（不圈选、在对话框生成 PRD 时用·零依赖）
// 2026-12-11 用户定：对话框生成的 PRD 也写进 prd-data.json，操作手册、售前 PPT、测试用例、技术设计、研发提示词、生成代码
//   直接用 PRD 里写好的字段规范和用例规则（精确档），不再退到“据原型结构推断”的兜底档。
//   圈选那条路由 anno-server 写 prd-data.json；这条路由本工具写，两条路落到同一份数据。
//
// 用法：node prd-md-to-prd-data.js <PRD.md> <prd-data.json> [--system <系统名>] [--map <anno-map.json>] [--dry]
//   <prd-data.json>  原型所在目录的那份（下游工具和 anno-server 读的就是它）；不存在就新建
//   --system         system_name（= 原型 window.__PRD_DATA__.system_name）；文件里已有就不用给
//   --map            auto-anno-map.js 出的映射，用来补每个功能点对应的原型页面（page_key）
//   --dry            只打印会写哪些功能点，不落盘
//
// 规则：
//   · 只写 PRD 里带【字段规范】或【用例规则】的功能点；字段规范写“无”的照写“无。”
//   · 键 = <末级菜单名>-<系统视图名>.<功能点名>（同 anno-server 的写法，如 供应商管理-ERP.新增）
//   · 同一个键已有内容时：用户在原型标注里手动改过（_isUserEdited）且改的时间比这份 PRD 新 → 保留用户的，不覆盖，列出来；
//     其余按“最新的优先”覆盖（铁律：用户最新编辑优先）
//   · 别的功能点一个不删；写之前自动备份旧文件（prd-data.json.bak-<时间>）
// 退出码：0 成功；1 用法/文件错误；2 PRD 里一个带字段规范或用例规则的功能点都没有
'use strict';
const fs = require('fs'), path = require('path');
const { parsePrd } = require('./prd-to-annotations.js');

const argv = process.argv.slice(2); const pos = []; const o = {};
for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2); if (k === 'dry') o.dry = true; else o[k] = argv[++i]; } else pos.push(a); }
const [mdPath, pdPath] = pos;
if (!mdPath || !pdPath || !fs.existsSync(mdPath)) { console.error('用法：node prd-md-to-prd-data.js <PRD.md> <prd-data.json> [--system 系统名] [--map anno-map.json] [--dry]'); process.exit(1); }

const prd = parsePrd(mdPath);
if (!prd.fpOf.size) { console.error('PRD 里没有带【字段规范】或【用例规则】的功能点，没有可写的内容。'); process.exit(2); }

// 映射：章节号 → 原型页面
const pageOf = new Map();
if (o.map && fs.existsSync(o.map)) { try { JSON.parse(fs.readFileSync(o.map, 'utf8')).forEach(e => (e.secs || []).forEach(s => pageOf.set(s, (e.pages || [])[0] || ''))); } catch (e) { console.error('映射文件读不了：' + e.message); process.exit(1); } }

let pd = { system_name: '', function_points: {} };
if (fs.existsSync(pdPath)) { try { pd = JSON.parse(fs.readFileSync(pdPath, 'utf8').replace(/^﻿/, '')); } catch (e) { console.error('prd-data.json 读不了：' + e.message); process.exit(1); } }
if (!pd.function_points || typeof pd.function_points !== 'object') pd.function_points = {};
if (o.system) pd.system_name = o.system;
if (!pd.system_name) console.log('⚠ 没有 system_name：请加 --system <系统名>（= 原型 window.__PRD_DATA__.system_name），否则 anno-server 和下游工具可能认不出这份数据属于哪个原型。');

const mdTime = fs.statSync(mdPath).mtime.getTime();
const { body, directKids, ancestors } = prd;
const strip = t => String(t || '').replace(/^\d+(?:\.\d+)*\s*/, '');
const written = [], kept = [];
for (const [sec, h] of prd.fpOf) {
  let fsH, ucH, anc;
  if (h.parent) { fsH = h.fs; ucH = h.uc; anc = ancestors(h.parent); }
  else { const ks = directKids(h); fsH = ks.find(x => x.name === '字段规范'); ucH = ks.find(x => x.name === '用例规则'); anc = ancestors(h).slice(0, -1); }
  // 菜单路径：第 4 章“功能需求”以下、功能点以上的各级标题（去掉 4.1～4.3 这类说明节）
  const names = anc.map(x => strip(x.text)).filter(n => n && !/^(功能需求|产品定义|产品框架|业务流程图)$/.test(n));
  const view = names[0] || '';                         // 系统视图（如 ERP）
  const menu = names.slice(1);                         // 菜单各级
  const leaf = menu[menu.length - 1] || view || '未分类';
  const key = leaf + (view && view !== leaf ? '-' + view : '') + '.' + h.name;
  const fsTxt = fsH ? body(fsH) : '', ucTxt = ucH ? body(ucH) : '';
  const old = pd.function_points[key];
  if (old && old._isUserEdited && old.updatedAt && Date.parse(old.updatedAt) > mdTime) { kept.push(key); continue; }
  pd.function_points[key] = Object.assign({}, old || {}, {
    fp_name: h.name, menu_name: leaf, system: view, menu_path: menu.length ? menu : [leaf],
    prd_section: sec, page_key: pageOf.get(sec) || (old && old.page_key) || '',
    _draft_fieldSpecs: /^无[。.]?$/.test(fsTxt.trim()) ? '无。' : fsTxt,
    _draft_useCaseRules: ucTxt,
    _isUserEdited: false, _source: 'prd-md:' + path.basename(mdPath), updatedAt: new Date(mdTime).toISOString(),
  });
  written.push(key);
}

console.log(`PRD 功能点 ${prd.fpOf.size} 个 → 写入 prd-data ${written.length} 个${kept.length ? `；保留用户在原型里改过的 ${kept.length} 个（比这份 PRD 新）：${kept.join('、')}` : ''}`);
written.forEach(k => console.log('  · ' + k));
if (o.dry) { console.log('（--dry：没有落盘）'); process.exit(0); }
if (fs.existsSync(pdPath)) fs.copyFileSync(pdPath, pdPath + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-'));
const tmp = pdPath + '.tmp-' + process.pid;
fs.writeFileSync(tmp, JSON.stringify(pd, null, 2)); fs.renameSync(tmp, pdPath);   // 原子写：要么旧的完整、要么新的完整
console.log('✅ 已写入 ' + pdPath);
