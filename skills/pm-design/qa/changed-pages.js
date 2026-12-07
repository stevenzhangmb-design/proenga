#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   算改动页 · changed-pages.js（2026-12-07 用户明令「改一处就只扫那个改动点」）
   ────────────────────────────────────────────────────────────────────────
   为什么要有它：
     交付件逐页自检支持 --pages 只验指定页，但那几个页名一直要人手填。
     机器从来不自己算"这次改了哪一页"，所以日常根本吃不到增量——收工自动重建走的是全量。
     而算这件事的料早就齐了：added-structure-audit.js 一直在源数据旁边维护
     <名>.audit-base.json（上次用户认可的整份数据拷贝），拿它和当前数据逐页比就行。
     实测 39.8MB / 64 页，0.69 秒精确算出改过哪一页。

   判定（宁可多验，绝不少验）：
     · 没有基线文件        → ALL（第一次跑、或基线被删，一律全量，不能当成"没改"）
     · 顶层非 pagecfg 的键有差异（主题/导航/系统/语言…）→ ALL（全局配置影响每一页）
     · 只有某几个页的内容变了 → 列出这几个页 id
     · 一个都没变          → NONE（调用方自己决定是跳过还是照跑）
     · 读不了 / 解析失败    → ALL（出错就全量，这是安全侧）

   用法：
     node changed-pages.js <project-data.json>            打印：ALL ／ NONE ／ 逗号分隔的页 id
     node changed-pages.js <project-data.json> --why      多打印一行原因，便于排查
     require('./changed-pages').changedPages(src)         → { mode:'ALL'|'NONE'|'PAGES', pages:[], why:'' }

   注意：它只回答"数据上实际改了哪几页"。"用户点名允许改哪几页"是另一回事，
   在需求清单的「只改：…」里，由 _scope-from-ledger 负责；两者对不上本身就是该报警的信号。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch (_) { return null; }
}

function changedPages(srcPath) {
  const basePath = String(srcPath).replace(/\.json$/i, '.audit-base.json');
  if (!fs.existsSync(basePath)) return { mode: 'ALL', pages: [], why: '没有改前基线（第一次跑或基线被删），按全量处理' };

  const cur = readJson(srcPath), base = readJson(basePath);
  if (!cur || !base) return { mode: 'ALL', pages: [], why: '源数据或基线读不出来，按全量处理' };

  /* ① 顶层非 pagecfg 的键：主题、导航、系统列表、语言这些一变，每一页都受影响。
     但下划线开头的是工具自己用的元字段（_deliverable 交付件路径、_prd 配对文档、_fidelityPages 对照页…），
     它们不参与渲染，改了不影响任何页面——不排除掉的话，光是给项目补一个 _deliverable 声明
     就会被判成「全局配置变了」而触发全量验证（2026-12-07 实测当场撞到）。 */
  const META = /^_/;
  const topKeys = new Set([...Object.keys(cur), ...Object.keys(base)].filter(k => k !== 'pagecfg' && !META.test(k)));
  const topChanged = [];
  for (const k of topKeys) {
    if (JSON.stringify(cur[k]) !== JSON.stringify(base[k])) topChanged.push(k);
  }
  if (topChanged.length) {
    return { mode: 'ALL', pages: [], why: '全局配置改了（' + topChanged.slice(0, 5).join('、') + (topChanged.length > 5 ? ' 等' : '') + '），每页都受影响' };
  }

  /* ② 逐页比 */
  const cp = cur.pagecfg || {}, bp = base.pagecfg || {};
  const ids = [...new Set([...Object.keys(cp), ...Object.keys(bp)])];
  const changed = [];
  for (const id of ids) {
    if (JSON.stringify(cp[id]) !== JSON.stringify(bp[id])) changed.push(id);
  }
  if (!changed.length) return { mode: 'NONE', pages: [], why: '和基线逐页比对，一个页都没变' };
  /* 删掉的页没法再验，只报还存在的 */
  const alive = changed.filter(id => cp[id] !== undefined);
  if (!alive.length) return { mode: 'ALL', pages: [], why: '只有删除页的改动（' + changed.join('、') + '），按全量复核' };
  return { mode: 'PAGES', pages: alive, why: '改过的页：' + alive.join('、') + (alive.length < changed.length ? '（另有删除的页，已略）' : '') };
}

module.exports = { changedPages };

if (require.main === module) {
  const src = process.argv[2];
  const why = process.argv.includes('--why');
  if (!src) { process.stderr.write('用法: node changed-pages.js <project-data.json> [--why]\n'); process.exit(1); }
  const r = changedPages(src);
  process.stdout.write((r.mode === 'PAGES' ? r.pages.join(',') : r.mode) + '\n');
  if (why) process.stdout.write('# ' + r.why + '\n');
  process.exit(0);
}
