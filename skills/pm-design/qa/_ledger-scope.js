/* ════════════════════════════════════════════════════════════════════════
   _ledger-scope.js —— 读需求清单里的「只改：…；不动：…」，算出点名范围
   （2026-12-07 七个提速方案的方案 F；2026-12-15 落地）

   为什么要有这个文件：
     「改共用件只动点名位置」是用户 2026-12-02 定的铁律，办法是动手前先在需求清单里
     写明「只改：…；不动：…」。这段解析本来只长在 shared-change-diff.js 里，而且没有
     导出，别的检查够不着 —— 于是「用户点名允许改哪几页」这个信息只有那一个工具知道。
     抽出来之后，任何检查都能拿到它，和「实际改了哪几页」（changed-pages.js）一比，
     就白送一道超范围检查：实际改的页不在点名范围里 = 越界。

   导出：
     findRow(md, item)        按条目号取那一行（item 不传就取最后一条「本轮·待做」）
     parseScope(row)          从一行里抠出 { 只改, 不动, item }
     matchPages(text, pages)  把一句话里的页名/页id 认成页面 id 集合
     scopeOf(mdPath, item, pages)  一步到位：返回 { item, 只改文本, 不动文本, ids, 未认出 }

   pages 的形状：[{ id, label?, names?[] }]，和 shared-change-diff.js 用的一样。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
try { require(+rel+_shared/qa/_tmp-sandbox); } catch (_) {}
const fs = require('fs');

const 待做状态 = /^(本轮[·.]?待做|待做)$/;

/* 取一行。item 不传时取最后一条「本轮·待做」—— 日常就是刚记下的那条，不用每次手填条目号。 */
function findRow(md, item) {
  const 行 = String(md).split(/\r?\n/).filter(l => /^\s*\|/.test(l));
  if (item != null && item !== '') {
    return 行.find(l => l.split('|').map(s => s.trim())[1] === String(item)) || null;
  }
  const 待 = 行.filter(l => 待做状态.test((l.split('|')[4] || '').trim()));
  if (!待.length) return null;
  /* 2026-12-15：从后往前找【写了「只改」的】那一条。
     一轮里常常记好几条，其中纯问答、纯核查的条目本来就不需要写范围（写了反而是凑数）；
     如果死板地只认最后一条，就会因为它没写范围而整道检查跳过 —— 等于白装。 */
  for (let i = 待.length - 1; i >= 0; i--) if (/只改\s*[:：]/.test(待[i])) return 待[i];
  return 待[待.length - 1];
}

/* 一行里抠出「只改」和「不动」两半。
   注意分隔：只改和不动之间必须是分号或逗号，表格列之间是竖线 —— 两者都要当结束符，
   否则「只改」会把后面整列吃进去。 */
function parseScope(row) {
  if (!row) return null;
  const 格 = String(row).split('|').map(s => s.trim());
  const 只 = /只改\s*[:：]([\s\S]*?)(?:[；;,，]\s*不动\s*[:：]|\||$)/.exec(row);
  const 不 = /不动\s*[:：]([\s\S]*?)(?:\||$)/.exec(row);
  return {
    item: 格[1] || '',
    状态: 格[4] || '',
    只改: 只 ? 只[1].trim() : '',
    不动: 不 ? 不[1].trim() : '',
    有范围: !!只
  };
}

/* 把一句话里出现的页名认成页面 id。
   长名字先认、认到就从文本里抠掉 —— 否则「订单列表」会被「销售订单列表」误命中。 */
function matchPages(text, pages) {
  const ids = new Set();
  if (!text) return { ids, 未认出: [] };
  const namesOf = p => [p.id, p.label].concat(p.names || []).filter(Boolean);
  const cands = [];
  for (const p of pages || []) for (const nm of namesOf(p)) cands.push([String(nm), p.id]);
  cands.sort((a, b) => b[0].length - a[0].length);
  let 剩 = String(text);
  for (const [name, id] of cands) {
    if (name && 剩.includes(name)) { ids.add(id); 剩 = 剩.split(name).join('\u0000'); }
  }
  /* 剩下还带中文或字母的片段，报出来让人看一眼 —— 可能是写了页名但拼错，
     也可能本来就是「骨架的某个参数」这类不是页面的东西，不判红只提示。 */
  const 未认出 = 剩.split(/[\u0000、,，;；]+/).map(s => s.trim())
    .filter(s => s && /[一-龥A-Za-z]/.test(s) && s.length <= 24);
  return { ids, 未认出 };
}

function scopeOf(mdPath, item, pages) {
  let md; try { md = fs.readFileSync(mdPath, 'utf8'); } catch (e) { return { 错: '读不到清单：' + mdPath }; }
  const row = findRow(md, item);
  if (!row) return { 错: item ? ('清单里没有第 ' + item + ' 条') : '清单里没有「本轮·待做」的条目' };
  const s = parseScope(row);
  if (!s.有范围) return { 错: '第 ' + s.item + ' 条没写「只改：…；不动：…」', item: s.item };
  const m = matchPages(s.只改, pages);
  return { item: s.item, 状态: s.状态, 只改文本: s.只改, 不动文本: s.不动, ids: m.ids, 未认出: m.未认出 };
}

module.exports = { findRow, parseScope, matchPages, scopeOf };

/* ── 自测：node _ledger-scope.js --self-test ── */
if (require.main === module && process.argv.includes('--self-test')) {
  let 过 = 0, 败 = 0;
  const 查 = (名, 条件, 实际) => { if (条件) { 过++; console.log('  ✓ ' + 名); } else { 败++; console.log('  ✗ ' + 名 + '  实际：' + 实际); } };
  const 表头 = '| # | 日期 | 要求 | 状态 | 证据 |\n|---|---|---|---|---|\n';
  const 页 = [{ id: 'cust', label: '客户列表' }, { id: 'ord', label: '订单列表' }, { id: 'sord', label: '销售订单列表' }];

  const md1 = 表头 + '| 7 | 2026-12-03 | 改标题 | 本轮·待做 | 只改：客户列表 › 列表标题；不动：订单列表 |\n';
  const r1 = scopeOf.call(null, 写临时(md1), '7', 页);
  查('按条目号取到第 7 条', r1.item === '7', JSON.stringify(r1));
  查('只改认出客户列表', r1.ids.has('cust'), [...r1.ids].join(','));
  查('不动里的订单列表不算范围', !r1.ids.has('ord'), [...r1.ids].join(','));

  const md2 = 表头 + '| 1 | d | a | 已做 | 只改：订单列表 |\n| 2 | d | b | 本轮·待做 | 只改：客户列表；不动：订单列表 |\n';
  const r2 = scopeOf.call(null, 写临时(md2), null, 页);
  查('不传条目号时取最后一条本轮·待做', r2.item === '2', JSON.stringify(r2.item));

  const r3 = matchPages('改销售订单列表的表头', 页);
  查('长名字优先：销售订单列表不被订单列表吃掉', r3.ids.has('sord') && !r3.ids.has('ord'), [...r3.ids].join(','));

  const md4 = 表头 + '| 9 | d | c | 本轮·待做 | 没写范围 |\n';
  const r4 = scopeOf.call(null, 写临时(md4), '9', 页);
  查('没写「只改」时如实报错', /没写/.test(r4.错 || ''), JSON.stringify(r4));

  console.log('\n自测：通过 ' + 过 + '，失败 ' + 败);
  process.exit(败 ? 1 : 0);

  function 写临时(内容) {
    const os = require('os'), path = require('path');
    const f = path.join(os.tmpdir(), 'ledger-scope-test-' + Date.now() + Math.random().toString(36).slice(2) + '.md');
    fs.writeFileSync(f, 内容, 'utf8');
    process.on('exit', () => { try { fs.unlinkSync(f); } catch (_) {} });
    return f;
  }
}
