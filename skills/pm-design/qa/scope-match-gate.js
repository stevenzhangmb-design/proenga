#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   scope-match-gate.js —— 实际改了哪几页 vs 用户点名允许改哪几页
   （2026-12-07 七个提速方案的方案 F；2026-12-15 落地）

   两边的信息本来就都有，只是以前没碰过面：
     · changed-pages.js  算出【这一轮实际改了哪几页】（和已验基线逐页比对）
     · _ledger-scope.js  读出【用户在需求清单里点名允许改哪几页】（「只改：…」那半句）
   一比，就白送一道「改共用件只动点名位置」的机器检查（用户 2026-12-02 定的铁律）：
     实际改的页不在点名范围里 = 越界 = 红。

   它不省时间，价值是把一条原本靠自觉的铁律变成机器卡死。

   用法：
     node scope-match-gate.js <project-data.json> [--ledger <清单.md>] [--item <条目号>] [--warn]
       --ledger 不传就按 .claude/ledgers.txt 里登记的、离 project-data 最近的那一份找
       --item   不传就取清单里最后一条「本轮·待做」
       --warn   只提示不判红（存量项目过渡期用）

   判红之外的几种情况一律【不判红但写明】，免得误伤：
     · 清单找不到、条目没写「只改」—— 提示去补，不拦（拦了会把人逼成写一句空话）
     · 没有已验基线（第一次跑）—— 没法算实际改动页，跳过
     · 点名范围里的名字一个页面都对不上 —— 提示，可能是写了"骨架""标注层"这类非页面
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
try { require('../../_shared/qa/_tmp-sandbox'); } catch (_) {}
const fs = require('fs'), path = require('path');
const { scopeOf } = require('./_ledger-scope');

const argv = process.argv.slice(2);
const 取 = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const PDATA = argv.find(a => !a.startsWith('--') && /\.json$/i.test(a));
if (argv.includes('--self-test')) { require('./_scope-match-selftest')(__filename); process.exit(0); }
const WARN = argv.includes('--warn');
if (!PDATA) { console.log('用法: node scope-match-gate.js <project-data.json> [--ledger <清单.md>] [--item <条目号>] [--warn]'); process.exit(0); }

const 收尾 = (红, 话) => {
  console.log(话);
  if (红 && !WARN) process.exit(1);
  process.exit(0);
};

/* ── 找清单 ── */
function 找清单() {
  const 指定 = 取('--ledger');
  if (指定) return fs.existsSync(指定) ? 指定 : null;
  /* .claude/ledgers.txt 登记了本机所有清单。
     两个地方都要找：① project-data 往上几层 ② 工具自己往上几层。
     实测（2026-12-15）：原型常放在别的盘（<你的目录>\发票系统原型\），而 ledgers.txt 登记在
     工具所在的仓库里（…\ai-rules\.claude\），只按 project-data 往上找会一直找不到。 */
  const 候选 = [];
  const 找登记 = 起点 => {
    let d = 起点;
    for (let i = 0; i < 8 && d; i++) {
      const reg = path.join(d, '.claude', 'ledgers.txt');
      if (fs.existsSync(reg)) {
        for (const l of fs.readFileSync(reg, 'utf8').split(/\r?\n/)) {
          const p = l.trim();
          if (p && !p.startsWith('#') && fs.existsSync(p) && !候选.includes(p)) 候选.push(p);
        }
        return true;
      }
      const 上 = path.dirname(d); if (上 === d) break; d = 上;
    }
    return false;
  };
  找登记(path.dirname(path.resolve(PDATA)));
  找登记(__dirname);
  if (!候选.length) return null;
  /* 同目录优先，其次改得最晚的那一份 */
  const 同 = 候选.find(p => path.dirname(p) === path.dirname(path.resolve(PDATA)));
  if (同) return 同;
  return 候选.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

console.log('\n── 改动范围核对（实际改了哪几页 vs 清单里点名允许改哪几页）──');

/* ── 实际改了哪几页 ── */
let 实际;
try { 实际 = require('./changed-pages').changedPages(PDATA); }
catch (e) { 收尾(false, '    ⚠ 跳过（算不出实际改动页：' + e.message + '）'); }

if (实际.mode === 'ALL') 收尾(false, '    ⚠ 跳过（顶层配置有变，本轮按全量算，没有"只改这几页"可比）');
if (实际.mode === 'NONE') 收尾(false, '    ✓ 这一轮源数据没有改动，不用核对范围');
const 改了 = (实际.pages || []).map(p => String(p).split('@')[0]);
if (!改了.length) 收尾(false, '    ⚠ 跳过（没拿到具体改了哪几页，mode=' + 实际.mode + '）');

/* ── 页面清单（拿 id 和中文名，供清单里的文字匹配）── */
let pages = [];
try {
  const pd = JSON.parse(fs.readFileSync(PDATA, 'utf8'));
  const 收 = o => { if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(收);
    if (o.id && (o.label || o.name || o.title)) pages.push({ id: String(o.id), label: String(o.label || o.name || o.title) });
    Object.values(o).forEach(收); };
  收(pd.nav || pd.menus || pd);
  const seen = new Set();
  pages = pages.filter(p => !seen.has(p.id) && seen.add(p.id));
} catch (_) {}
for (const id of 改了) if (!pages.some(p => p.id === id)) pages.push({ id });

/* ── 清单里点名的范围 ── */
const 清单 = 找清单();
if (!清单) 收尾(false, '    ⚠ 跳过（没找到需求清单；要指定就加 --ledger <清单.md>）');
const sc = scopeOf(清单, 取('--item'), pages);
if (sc.错) 收尾(false, '    ⚠ 跳过（' + sc.错 + '）—— 清单：' + path.basename(清单));

const 范围 = sc.ids;
console.log('    清单：' + path.basename(清单) + ' 第 ' + sc.item + ' 条');
console.log('    点名只改：' + (sc.只改文本 || '(空)'));
console.log('    实际改了：' + 改了.join('、'));
if (!范围.size) {
  收尾(false, '    ⚠ 「只改」里一个页面名都没认出来（可能写的是骨架、标注层这类非页面）'
    + (sc.未认出.length ? '；没认出来的词：' + sc.未认出.slice(0, 6).join('、') : '') + ' —— 不判红，但请把页名写清楚');
}

const 越界 = 改了.filter(id => !范围.has(id));
if (!越界.length) 收尾(false, '    ✓ 实际改动全在点名范围内（' + [...范围].join('、') + '）');

const 名 = id => { const p = pages.find(x => x.id === id); return p && p.label ? p.label + '（' + id + '）' : id; };
收尾(true, '    ✗ 改到了点名范围外的页：' + 越界.map(名).join('、')
  + '\n      这违反「改共用件只动点名位置」（用户 2026-12-02 定）。'
  + '\n      要么把这几页从改动里撤掉，要么先问用户、同意后写进清单那条的「只改：…」里再跑。');

/* ── 自测：node scope-match-gate.js --self-test ──
   造一份两页的最小源数据 + 一份清单，真的建基线、真的改一页、真的跑一遍本闸，
   三种结果都要走到：范围内 → 绿；范围外 → 红；清单没写范围 → 跳过不拦。 */
