/* scope-match-gate.js 的端到端自测（单独一个文件，免得把主流程撑乱） */
'use strict';
try { require(+rel+_shared/qa/_tmp-sandbox); } catch (_) {}
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');

module.exports = function (gateFile) {
  const 根 = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-gate-'));
  const 清 = () => { try { fs.rmSync(根, { recursive: true, force: true }); } catch (_) {} };
  process.on('exit', 清);
  let 过 = 0, 败 = 0;
  const 查 = (名, 条件, 实际) => { if (条件) { 过++; console.log('  ✓ ' + 名); } else { 败++; console.log('  ✗ ' + 名 + '\n      实际：' + String(实际).replace(/\n/g, '\n      ')); } };

  const src = path.join(根, 'pd.json');
  const 写源 = 标题 => fs.writeFileSync(src, JSON.stringify({
    system_name: '测试', home: 'cust',
    nav: [{ id: 'cust', label: '客户列表' }, { id: 'ord', label: '订单列表' }],
    pagecfg: { cust: { title: '客户列表', cols: ['名称'] }, ord: { title: 标题, cols: ['单号'] } }
  }, null, 1), 'utf8');

  写源('订单列表');
  /* 建"上次验过"的基线 */
  const cp = require('./changed-pages');
  cp.markVerified(src, cp.snapshotOf(JSON.parse(fs.readFileSync(src, 'utf8'))));
  const r0 = cp.changedPages(src);
  查('建完基线后算出没有改动', r0.mode === 'NONE', JSON.stringify(r0));

  /* 只改订单列表这一页 */
  写源('订单列表（改过）');
  const r1 = cp.changedPages(src);
  查('改了订单列表后能算出就是这一页', r1.mode === 'PAGES' && r1.pages.map(p => String(p).split('@')[0]).includes('ord'), JSON.stringify(r1));

  const 跑 = 清单内容 => {
    const md = path.join(根, '原型改动清单.md');
    fs.writeFileSync(md, '| # | 日期 | 要求 | 状态 | 证据 |\n|---|---|---|---|---|\n' + 清单内容, 'utf8');
    try { return { c: 0, out: execFileSync(process.execPath, [gateFile, src, '--ledger', md], { encoding: 'utf8' }) }; }
    catch (e) { return { c: e.status == null ? 2 : e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
  };

  const a = 跑('| 1 | d | 改订单 | 本轮·待做 | 只改：订单列表 › 页签名；不动：客户列表 |\n');
  查('实际改的页在点名范围内 → 绿（退出 0）', a.c === 0 && /全在点名范围内/.test(a.out), a.c + ' / ' + a.out.trim());

  const b = 跑('| 1 | d | 改客户 | 本轮·待做 | 只改：客户列表 › 列表标题；不动：订单列表 |\n');
  查('实际改的页在点名范围外 → 红（退出 1）', b.c === 1 && /点名范围外的页/.test(b.out), b.c + ' / ' + b.out.trim());
  查('判红时点名了违反的是哪条铁律', /只动点名位置/.test(b.out), b.out.trim());

  const c = 跑('| 1 | d | 没写范围 | 本轮·待做 | 已在对话框回答 |\n');
  查('清单没写「只改」→ 跳过不拦（退出 0）', c.c === 0 && /跳过/.test(c.out), c.c + ' / ' + c.out.trim());

  const d = 跑('| 1 | d | 改客户 | 本轮·待做 | 只改：客户列表；不动：订单列表 |\n');
  const e = (() => {
    const md = path.join(根, '原型改动清单.md');
    try { return { c: 0, out: execFileSync(process.execPath, [gateFile, src, '--ledger', md, '--warn'], { encoding: 'utf8' }) }; }
    catch (x) { return { c: x.status == null ? 2 : x.status, out: String(x.stdout || '') }; }
  })();
  查('--warn 时越界只提示不拦（退出 0）', e.c === 0 && /点名范围外的页/.test(e.out), e.c + ' / ' + e.out.trim());

  console.log('\n自测：通过 ' + 过 + '，失败 ' + 败);
  清();
  process.exit(败 ? 1 : 0);
};
