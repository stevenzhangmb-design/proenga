#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   prototype-quality-gate.js —— 原型质量闸（2026-11-30 用户明令「如何约束你」后建）
   ────────────────────────────────────────────────────────────────────────
   事故：手里已有竞品真实页面快照，AI 仍用 scaffold 一行一页把 86 页一次性套成通用列表，
        没做样板、没逐页对照真值、把需求图例里的「功能分组（非菜单）」做成菜单、单据新增页无明细表、
        详情页只有只读字段、模拟数据逐页随机。原有闸只验「能打开、没报错」，全部漏过。
   本闸把 6 条规矩做成机器判定，不过就不准出交付件（rebuild-deliverable.ps1 会调它）：

     Q1 来源    每一页（含隐藏页）在 project-data._sources[页id] 写明来源：
                 {kind:'replica'|'reference'|'ppt'|'standard', ref:'真值截图/快照路径或URL', note}
                 replica / reference 必须有 ref；ref 是本地路径时文件必须存在。
     Q2 禁套模板 kind=replica（照真系统一模一样）的页，不许是 scaffold 生成的（pagecfg._gen==='scaffold'）。
     Q3 样板先确认 _sampleGate:{pages:[页id…], approved:true, by, at}；页数多于样板数时，
                 approved 必须为 true（用户确认过样板）才放行。
     Q4 菜单树确认 _menuConfirmed:{by, at}（菜单树先单独给用户确认，再画）。
     Q5 对照报告 qa/compare-report.js 生成的「对照报告.html」存在，且覆盖所有 replica/reference 页。
     Q6 单据结构 单据类整页表单（标题含 新增/新建/编辑 且像单据）必须有明细表分区（sections[].table）；
                 过程型单据详情（带 summary 或 statusSteps）必须有明细表分区或页签。
     Q7 演示链  _demoChain:[单号…] 非空，且每个单号至少出现在 2 个页面里（数据贯穿全链路，不是逐页随机）。

   启用：scaffold.js init 新建的 project-data 自带 _gates:{quality:1}。
        没有 _gates 的旧原型 → 判红，提示二选一：补齐上述字段并加 _gates；或确属 2026-12-01 之前的旧原型，
        写 _legacyQualityGate:"<原因>" 豁免（豁免会在报告里醒目打出，不是静默放行）。
   用法：node prototype-quality-gate.js <project-data.json>     退出码 0 全绿 / 1 有红 / 2 用法错
        node prototype-quality-gate.js --selftest              用内置样例自测判定逻辑（deliver-gate 调这个）
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
require('../../_shared/qa/_tmp-sandbox'); // 临时文件进沙盒·退出自动删（铁律·见 _tmp-sandbox.js）
const fs = require('fs'), path = require('path');

const DOC_TITLE = /(单|订单|单据|DUIMP|报关资料|协议|请款|付款|收款|应付|应收|入库|出库|装箱|调整|补录|发运|缴税)/;
const NEW_TITLE = /(新增|新建|编辑|生成)/;
const zh = v => (v && typeof v === 'object') ? (v.zh || '') : String(v || '');

function check(d, baseDir) {
  const red = [], warn = [];
  if (!d._gates) {
    if (d._legacyQualityGate) { warn.push('⚠ 旧原型豁免质量闸：' + d._legacyQualityGate + '（新原型禁用此豁免）'); return { red, warn }; }
    red.push('没有 _gates：新原型必须用 scaffold.js init 建（自带 _gates），或补齐 _sources/_sampleGate/_menuConfirmed/_demoChain 后手动加 "_gates":{"quality":1}；2026-12-01 前的旧原型可写 "_legacyQualityGate":"<原因>" 豁免');
    return { red, warn };
  }
  const P = d.pagecfg || {}, ids = Object.keys(P), S = d._sources || {};
  // Q1 / Q2
  const noSrc = ids.filter(id => !S[id] || !S[id].kind);
  if (noSrc.length) red.push(`Q1 来源：${noSrc.length} 页没写 _sources（照哪个系统哪张页面做的）：${noSrc.slice(0, 12).join(', ')}${noSrc.length > 12 ? ' …' : ''}`);
  const badRef = [];
  for (const id of ids) {
    const s = S[id]; if (!s) continue;
    if (/^(replica|reference)$/.test(s.kind)) {
      if (!s.ref) badRef.push(id + '（缺 ref）');
      else if (!/^https?:/.test(s.ref) && !fs.existsSync(path.resolve(baseDir, s.ref))) badRef.push(id + '（ref 文件不存在：' + s.ref + '）');
    }
    if (s.kind === 'replica' && P[id] && P[id]._gen === 'scaffold') red.push(`Q2 禁套模板：${id} 标为结构照对方页面（replica），却是 scaffold 模板生成的——必须先抓对方页面，再按默认设计规范逐项实现`);
  }
  if (badRef.length) red.push('Q1 来源：照真值 / 参考竞品的页必须给真值截图或快照：' + badRef.slice(0, 10).join('；'));
  // Q3
  const sg = d._sampleGate;
  if (!sg || !Array.isArray(sg.pages) || !sg.pages.length) red.push('Q3 样板：没有 _sampleGate.pages（先按页型各做 1 张样板页：列表 / 单据新增 / 单据详情 / 弹窗）');
  else {
    const miss = sg.pages.filter(p => !P[p]); if (miss.length) red.push('Q3 样板：_sampleGate.pages 里的页不存在：' + miss.join(', '));
    if (ids.length > sg.pages.length && sg.approved !== true) red.push(`Q3 样板未确认就批量：共 ${ids.length} 页，样板 ${sg.pages.length} 页未经用户确认（_sampleGate.approved≠true）——先交样板给用户看`);
  }
  // Q4
  if (!d._menuConfirmed || !d._menuConfirmed.at) red.push('Q4 菜单树：没有 _menuConfirmed（菜单树先单独给用户确认；需求图例 / 注释逐字核对）');
  // Q5
  const need = ids.filter(id => S[id] && /^(replica|reference)$/.test(S[id].kind));
  if (need.length) {
    const rp = path.resolve(baseDir, d._compareReport || '对照报告.html');
    if (!fs.existsSync(rp)) red.push('Q5 对照报告：没有 ' + path.basename(rp) + '（跑 node qa/compare-report.js <project-data> --shoot 生成「我方截图 vs 真值」对照）');
    else { const h = fs.readFileSync(rp, 'utf8'); const lack = need.filter(id => h.indexOf('data-page="' + id + '"') < 0); if (lack.length) red.push('Q5 对照报告没覆盖：' + lack.slice(0, 10).join(', ') + '（重跑 compare-report）'); }
  }
  // Q6
  const warnQ6 = [];
  for (const id of ids) {
    const pf = P[id].pageForm; if (!pf) continue;
    const t = zh(pf.title) || zh(P[id].banner) || id;
    const hasTable = (pf.sections || []).some(s => s && s.table && s.table.columns && s.table.columns.length);
    if (NEW_TITLE.test(t) && DOC_TITLE.test(t) && !hasTable) red.push(`Q6 单据新增无明细：${id}「${t}」是单据表单，必须有明细表分区（sections[].table：商品 / 费用 / item 行）`);
    if ((pf.summary || pf.statusSteps) && !hasTable && !pf.tabs) red.push(`Q6 单据详情无明细：${id}「${t}」是过程型单据详情，必须有明细表或页签（明细 / 变更记录 / 操作日志）`);
    /* 2026-12-07 用户改·规范 §8.3a：单据详情最底部必须是“操作日志”（4 列 操作 / 操作人 / 时间 / 说明）。
       先只提示不拦（会波及已有原型，是否改成拦截等用户定）。 */
    if (pf.summary || pf.statusSteps) {
      const secs = (pf.sections || []).filter(Boolean), last = secs[secs.length - 1];
      const isLog = s => s && /操作日志/.test(zh(s.title)) && s.table;
      if (!secs.some(isLog)) warnQ6.push(`${id}「${t}」没有操作日志`);
      else if (!isLog(last)) warnQ6.push(`${id}「${t}」操作日志不在最底部`);
    }
  }
  if (warnQ6.length) console.log(`  ⚠ Q6b 单据详情操作日志（规范 §8.3a，暂只提示）：${warnQ6.length} 处 —— ` + warnQ6.slice(0, 8).join('；') + (warnQ6.length > 8 ? ' …' : ''));
  // Q7
  const chain = d._demoChain;
  if (!Array.isArray(chain) || !chain.length) red.push('Q7 演示链：没有 _demoChain（用一条贯穿全链路的演示单据串起各页，不要逐页随机数据）');
  else {
    const txt = ids.map(id => JSON.stringify(P[id]));
    const thin = chain.filter(no => txt.filter(t => t.indexOf(no) >= 0).length < 2);
    if (thin.length) red.push('Q7 演示链断：这些单号出现在不到 2 个页面里：' + thin.join(', '));
  }
  return { red, warn };
}

function selftest() {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pqg-'));
  try {
    fs.writeFileSync(path.join(tmp, 'ref.png'), 'x');
    const good = { _gates: { quality: 1 }, _menuConfirmed: { by: 'u', at: '2026-11-30' }, _demoChain: ['PO-1'],
      _sampleGate: { pages: ['a', 'b'], approved: true },
      _sources: { a: { kind: 'replica', ref: 'ref.png' }, b: { kind: 'ppt' } },
      pagecfg: { a: { listTitle: 'x', rows: [['PO-1']] }, b: { pageForm: { title: '新增采购单', sections: [{ table: { columns: ['SKU'] } }] }, note: 'PO-1' } } };
    fs.writeFileSync(path.join(tmp, '对照报告.html'), '<div data-page="a"></div>');
    const cases = [
      ['全合规 → 绿', good, 0],
      ['无 _gates → 红', Object.assign({}, good, { _gates: undefined }), 1],
      ['旧原型豁免 → 绿(带警告)', { _legacyQualityGate: '旧', pagecfg: {} }, 0],
      ['缺来源 → 红', Object.assign({}, good, { _sources: { a: good._sources.a } }), 1],
      ['复刻页用模板 → 红', Object.assign({}, good, { pagecfg: Object.assign({}, good.pagecfg, { a: { _gen: 'scaffold', rows: [['PO-1']] } }) }), 1],
      ['样板未确认 → 红', Object.assign({}, good, { _sampleGate: { pages: ['a'], approved: false } }), 1],
      ['无菜单确认 → 红', Object.assign({}, good, { _menuConfirmed: undefined }), 1],
      ['单据新增无明细 → 红', Object.assign({}, good, { pagecfg: Object.assign({}, good.pagecfg, { b: { pageForm: { title: '新增采购单', sections: [{ fields: [] }] }, note: 'PO-1' } }) }), 1],
      ['演示链断 → 红', Object.assign({}, good, { _demoChain: ['PO-9'] }), 1]
    ];
    let bad = 0;
    for (const [name, d, want] of cases) { const r = check(d, tmp); const got = r.red.length ? 1 : 0; const ok = got === want; if (!ok) bad++; console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok ? '' : '（判错：' + r.red.join(' | ') + '）')); }
    console.log(bad ? '❌ 质量闸自测失败 ' + bad + ' 项' : '✅ 质量闸自测全绿（' + cases.length + ' 例）');
    return bad ? 1 : 0;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (require.main === module) {
  const a = process.argv[2];
  if (!a || a === '--selftest') process.exit(selftest());
  if (!fs.existsSync(a)) { console.error('用法：node prototype-quality-gate.js <project-data.json> | --selftest'); process.exit(2); }
  const d = JSON.parse(fs.readFileSync(a, 'utf8').replace(/^﻿/, ''));
  const { red, warn } = check(d, path.dirname(path.resolve(a)));
  console.log('原型质量闸（来源 / 禁套模板 / 样板确认 / 菜单确认 / 对照报告 / 单据明细 / 演示链）');
  warn.forEach(w => console.log('  ' + w));
  red.forEach(r => console.log('  ❌ ' + r));
  console.log(red.length ? `  ❌ 原型质量闸未过（${red.length} 项）—— 不准交付` : '  ✅ 原型质量闸全绿');
  process.exit(red.length ? 1 : 0);
}
module.exports = { check };
