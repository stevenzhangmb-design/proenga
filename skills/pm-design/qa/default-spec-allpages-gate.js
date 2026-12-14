#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   默认规范全页实测闸 · default-spec-allpages-gate.js · 2026-12-06
   ────────────────────────────────────────────────────────────────────────
   为什么有这道闸（2026-12-06 用户铁律「选了默认 UI 规范，就只能是默认规范」）：
     一份选了默认规范的原型，从别处搬来的几块页面把别处的样式也一起带了进来
     （筛选按钮靠左、日期分隔符写“-”或“to”、行操作是文字链接、状态是带底色的药丸、
     表头 13px、分页条数不对、弹窗宽度随手写、整页表单 label 在左）。
     现有的样式闸只测首页或前十几页，弹窗也不打开，这些全漏了。
   这道闸做什么：
     只对 __DESIGN_CHOICE__.ui 选了默认规范的原型生效（选“1:1 复刻”的原型跳过）。
     打开交付件，逐页（PAGECFG 里的全部页面）切换，并把每页配置的弹窗逐个打开，
     用浏览器实测值对照 system-design-spec.md 判红：
       F1 筛选区【查询】【重置】在末行、靠右对齐，查询在前；查询蓝底、重置白底   §5.3 / §2.0③
       F2 日期范围分隔符是“至”（中文界面）；筛选区日期范围外框 445px（CSS 宽 425） §2.0③ / §5.3
       T1 表头 底色 #f7f8fa · 文字 #999 · 14px · 字重 600                         §2.0④
       P1 分页 layout = total, sizes, prev, pager, next, jumper                   §4.2 / §5.2b
       P2 分页每页条数 = 10 / 25 / 50 / 100                                       §4.2
       R1 列表主表的行操作是文字（表单明细子表、弹窗内表格不管）；一行露出不超过 2 个，超过收进【更多 ▾】（2026-12-07 改）     §2.0⑧ / §5.3j
       S1 状态列纯文字：不带底色药丸、不带圆点                                     §4.3 状态文字
       E1 空值写“--”，不写“—”                                                    §2.0⑦b / §8.0
       D1 弹窗宽：540 / 580 / 780 / 864 / 1100；带表格另可 1200                     §7.9 / §2.0⑪
       D2 弹窗圆角 4px                                                            §7.9
       D4 弹窗页脚按钮靠右                                                        §7.9
       D3 弹窗控件外高 32、内高 30                                                §7.9
       W1 整页表单 label 在控件上方、控件宽 400、列步进 448                       §7.8
   用法：
     node default-spec-allpages-gate.js <交付件.html> [project-data.json] [--pages a,b] [--warn-only] [--no-dialogs] [--jobs N]
       --jobs N（或环境变量 DSA_TABS）：一个浏览器开 N 个窗口并行实测，默认核数一半、2～8 个；--jobs 1 串行
     node default-spec-allpages-gate.js --self-test     用随包样例交付件现装一份，验“不误报 + 每条规则都抓得到”
   什么时候判红（2026-12-07 用户铁律「选了默认 UI 规范就必须按默认规范，我用和安装包用户用都一样」）：
     project-data 的设计选择（四问第①问）记录为默认 UI 规范（choice.ui==='default'）且不是 1:1 复刻 → 有偏离就红；
     没给 project-data 时看交付件里装配器注入的 const STRICT_SPEC=true（装配器按同一条规则算）。
     没记录设计选择（没有 choice.ui）的原型不猜：照样逐页实测、列出全部偏离，但只提示不判红，报告写“没记录设计选择，仅提示”。
   退出码：0 通过 / 不适用（非默认规范）/ 没记录设计选择仅提示；1 选了默认规范且有红；2 闸自身异常。
   端口：本地服务 listen(0)、Chrome --remote-debugging-port=0，全部由系统分配，不和其它闸抢端口。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
require('../../_shared/qa/_tmp-sandbox'); // 临时文件进沙盒·退出自动删（铁律·见 _tmp-sandbox.js）
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const { findChrome } = require('./_gate-env');
const CHROME = process.env.CHROME_PATH || findChrome();
const sleep = ms => new Promise(z => setTimeout(z, ms));

/* ── 规范值集中在这里（出处见文件头；改值先改 system-design-spec.md 对应节，再同步改骨架的 STRICT_VALS 和 html.strict-spec{--ss-*}）。
   2026-12-07 按参照系统现网只读复核定值（learned-specs/oms-demo-spec-conflicts-20261206.json 现网复核_live）：
   日期范围外框 445（CSS 宽 425）、分隔符“至”（用户定）；表单弹窗宽按内容 540/580/780/864/1100、页脚靠右；确认框 480/圆角 8/内边距 20/标题 18px·700；状态列纯文字。 ── */
const SPEC = {
  dateSep: '至', dateW: 445,
  th: { bg: 'rgb(247, 248, 250)', color: 'rgb(153, 153, 153)', size: '14px', weight: '600' },
  pgLayout: 'total,sizes,prev,pager,next,jumper', pgSizes: '10,25,50,100',
  dlgW: [540, 580, 780, 864, 1100], dlgWTable: [540, 580, 780, 864, 1100, 1200], dlgRadius: '4px', ctlH: 32, ctlInnerH: 30,
  formW: 400, formStep: 448, tol: 2,
  /* 确认框（§7.9）：本闸逐页不点删除类按钮，不在这里量；值与骨架 STRICT_VALS.confirmDlg 一致。状态列（§4.3）：纯文字，S1 判药丸和圆点 */
  confirmDlg: { w: 480, radius: '8px', pad: '20px', titleSize: '18px', titleWeight: '700' }, statusStyle: 'text',
};
const RULE = {
  F1: '筛选按钮位置 §5.3', F2: '日期范围 §2.0③/§5.3', T1: '表头 §2.0④', P1: '分页布局 §4.2', P2: '分页条数 §4.2',
  R1: '行操作文字+更多 §2.0⑧', S1: '状态列药丸 §4.3', E1: '空值写法 §2.0⑦b', D1: '弹窗宽 §7.9', D2: '弹窗圆角 §7.9', D4: '弹窗页脚靠右 §7.9',
  D3: '弹窗控件高 §7.9', W1: '整页表单 §7.8',
};

/* ── 页面内实测（只读 DOM，不改页面） ── */
const MEASURE = `(function(SPEC, scopeSel){
  var out=[];
  function vis(e){ if(!e) return false; var r=e.getBoundingClientRect(), s=getComputedStyle(e);
    return r.width>1&&r.height>1&&s.display!=='none'&&s.visibility!=='hidden'&&parseFloat(s.opacity||'1')>0.05; }
  function $$(root, sel){ return [].slice.call((root||document).querySelectorAll(sel)); }
  function tx(e){ return (e&&e.innerText||'').replace(/\\s+/g,' ').trim(); }
  function px(v){ return Math.round(parseFloat(v)||0); }
  function add(rule, where, msg){ out.push({rule:rule, where:where, msg:msg}); }
  var scope = scopeSel ? [].slice.call(document.querySelectorAll(scopeSel)).filter(vis).pop() : document;
  if(!scope) return out;
  var inDlg = !!scopeSel;
  /* 标注层、浮层不是原型页面本身，不查 */
  function mine(e){ if(e.closest('[id^=anno],[class*=anno-],.el-popper,.el-message-box')) return false; return inDlg ? true : !e.closest('.el-dialog,.el-overlay'); }

  /* F1 筛选区按钮 */
  if(!inDlg) $$(scope,'.search-box').filter(vis).filter(mine).forEach(function(box, bi){
    var btns=$$(box,'.el-button').filter(vis);
    var q=btns.filter(function(b){return /^(查询|Search|Query|Buscar|Pesquisar)$/.test(tx(b));})[0];
    var r=btns.filter(function(b){return /^(重置|Reset|Limpar|Redefinir)$/.test(tx(b));})[0];
    if(!q) return;
    var where='筛选区'+(bi?('#'+(bi+1)):'');
    var br=box.getBoundingClientRect(), bs=getComputedStyle(box);
    var cr=br.right-parseFloat(bs.paddingRight||0)-parseFloat(bs.borderRightWidth||0);
    var last=r&&r.getBoundingClientRect().right>q.getBoundingClientRect().right?r:q;
    var gap=Math.round(cr-last.getBoundingClientRect().right);
    if(gap>24) add('F1',where,'【查询】【重置】没有靠右对齐（离右边还有 '+gap+'px）');
    if(r && r.getBoundingClientRect().left<q.getBoundingClientRect().left) add('F1',where,'【重置】排在【查询】前面（规范是查询在前）');
    var ctl=$$(box,'.el-input__wrapper,.el-select__wrapper,.el-range-editor,.el-checkbox,.el-radio-group').filter(vis)
      .filter(function(c){return !c.closest('.el-button');});
    var maxTop=ctl.reduce(function(m,c){return Math.max(m,c.getBoundingClientRect().top);},-1e9);
    if(ctl.length && q.getBoundingClientRect().top < maxTop-8) add('F1',where,'【查询】【重置】不在最后一行（下面还有筛选字段）');
    var qbg=getComputedStyle(q).backgroundColor; if(qbg!=='rgb(51, 99, 255)') add('F1',where,'【查询】不是主色蓝底（实际 '+qbg+'）');
    if(r){ var rbg=getComputedStyle(r).backgroundColor; if(rbg!=='rgb(255, 255, 255)') add('F1',where,'【重置】不是白底（实际 '+rbg+'）'); }
  });

  /* F2 日期范围：分隔符 + 筛选区宽 */
  $$(scope,'.el-range-editor').filter(vis).filter(mine).forEach(function(d){
    var sep=$$(d,'.el-range-separator')[0]; var st=tx(sep);
    var where=d.closest('.search-box')?'筛选区日期':(d.closest('.el-dialog')?'弹窗日期':'表单日期');
    var ph=($$(d,'input')[0]||{}).placeholder||'';
    if(SPEC.dateSep && st!==SPEC.dateSep) add('F2',where+(ph?'「'+ph+'」':''),'日期范围分隔符是“'+st+'”，规范是“'+SPEC.dateSep+'”');
    if(d.closest('.search-box') && !d.closest('.combo-dt,.zgl-search-box') && !d.classList.contains('combo-dt')){
      var w=Math.round(d.getBoundingClientRect().width);
      if(Math.abs(w-SPEC.dateW)>SPEC.tol) add('F2',where+(ph?'「'+ph+'」':''),'筛选区日期范围宽 '+w+'px，规范是 '+SPEC.dateW+'px');
    }
  });

  /* T1 表头、R1 行操作、S1 状态列 —— 逐个表格 */
  $$(scope,'.el-table').filter(vis).filter(mine).forEach(function(tb, ti){
    var heads=$$(tb,'.el-table__header-wrapper th.el-table__cell, .el-table__header th').filter(vis);
    var where=(inDlg?'弹窗内':'')+'表格'+(ti?('#'+(ti+1)):'');
    var badT={};
    heads.forEach(function(th){
      if(th.classList.contains('el-table-column--selection')) return;
      var cell=th.querySelector('.cell')||th; var c=getComputedStyle(cell), t=getComputedStyle(th);
      var bg=t.backgroundColor;
      if(bg!==SPEC.th.bg && bg!=='rgba(0, 0, 0, 0)') badT['底色 '+bg]=1;
      if(bg==='rgba(0, 0, 0, 0)'){ var tr=th.closest('tr'); var tb2=tr&&getComputedStyle(tr).backgroundColor; if(tb2&&tb2!==SPEC.th.bg&&tb2!=='rgba(0, 0, 0, 0)') badT['底色 '+tb2]=1; }
      if(c.color!==SPEC.th.color) badT['文字色 '+c.color]=1;
      if(c.fontSize!==SPEC.th.size) badT['字号 '+c.fontSize]=1;
      if(String(c.fontWeight)!==SPEC.th.weight) badT['字重 '+c.fontWeight]=1;
    });
    var k=Object.keys(badT); if(k.length) add('T1',where,'表头偏离规范（#f7f8fa / #999 / 14px / 600）：'+k.join('，'));
    heads.forEach(function(th){
      var h=tx(th); var col=[].slice.call(th.classList).filter(function(c){return /^el-table_\\d+_column_\\d+$/.test(c);})[0];
      if(!col) return;
      var tds=$$(tb,'.el-table__body td.'+col).filter(vis);
      if(!inDlg && tb.closest('.el-card.gl-table') && /^(操作|Operation|Operations|Action|Actions|Ações|Ação|Operação|Operações)$/i.test(h)){   /* 12-07 只管列表主表（el-card.gl-table）；表单 / 详情明细子表、弹窗里的表格不在本条范围 */
        /* 2026-12-07 规范改：行操作 = 文字；一格里露出的不超过 2 个，超过的收进【更多 ▾】。判红：格里有图标；或露出的文字操作超过 2 个 */
        var icons={}, many={};
        tds.forEach(function(td){
          if($$(td,'.row-ic,svg,img,i[class*=icon]').filter(vis).length) $$(td,'.row-ic,[title]').filter(vis).forEach(function(e){ icons[e.getAttribute('title')||'图标']=1; }); 
          var shown=$$(td,'.el-link,a,button,.act-lock,[role=button]').filter(vis).filter(function(e){ var t=tx(e); return t && t.length<=10 && !/^(更多|More|Mais)s*▾?$/.test(t) && !e.closest('.el-dropdown'); });
          if(shown.length>2) many[shown.map(tx).join(' / ')]=1;
        });
        var ki=Object.keys(icons); if(ki.length) add('R1',where+'「'+h+'」列','行操作是图标，规范是文字：'+ki.slice(0,6).join(' / '));
        var km=Object.keys(many); if(km.length) add('R1',where+'「'+h+'」列','一行露出超过 2 个操作，没收进【更多 ▾】：'+km.slice(0,3).join('；'));
      }
      if(/状态|Status|Situação|Estado/i.test(h)){
        var pills={}, dots={};
        tds.forEach(function(td){
          $$(td,'*').filter(vis).forEach(function(e){
            if(e.matches('.cell')) return;
            var cs=getComputedStyle(e), r=e.getBoundingClientRect();
            var bg=cs.backgroundColor; if(!bg||bg==='rgba(0, 0, 0, 0)'||bg==='transparent'||bg==='rgb(255, 255, 255)') return;
            if(r.width<=14&&r.height<=14){ dots[tx(td).slice(0,12)]=1; return; }   /* 状态前的小圆点：§4.3（2026-12-07）也不许有 */
            if(!tx(e)) return;
            pills[tx(e).slice(0,12)]=1;
          });
        });
        var ps=Object.keys(pills); if(ps.length) add('S1',where+'「'+h+'」列','状态带底色药丸（规范是纯文字）：'+ps.slice(0,6).join(' / ')); var dt=Object.keys(dots).filter(Boolean); if(dt.length) add('S1',where+'「'+h+'」列','状态带圆点（规范是纯文字，无圆点）：'+dt.slice(0,6).join(' / '));
      }
    });
  });

  /* T1 / R1 / S1 —— 手写的原生表格（不是 el-table，从别处搬来的页面常见）。日期面板、日历里的表格不算 */
  $$(scope,'table').filter(vis).filter(mine).filter(function(t){
    return !t.closest('.el-table,.el-picker-panel,.el-date-table,.el-calendar,.el-month-table,.el-year-table') && t.querySelector('th');
  }).forEach(function(tb, ti){
    var where=(inDlg?'弹窗内':'')+'手写表格'+(ti?('#'+(ti+1)):'');
    var hr=tb.querySelector('thead tr')||tb.querySelector('tr'); if(!hr) return;
    var heads=[].slice.call(hr.children).filter(function(c){return c.tagName==='TH'&&vis(c);});
    if(!heads.length) return;
    var badT={};
    heads.forEach(function(th){
      var c=getComputedStyle(th), bg=c.backgroundColor;
      if(bg==='rgba(0, 0, 0, 0)'){ var p=th.parentElement; while(p&&p!==tb.parentElement&&getComputedStyle(p).backgroundColor==='rgba(0, 0, 0, 0)') p=p.parentElement; bg=p?getComputedStyle(p).backgroundColor:bg; }
      if(bg!==SPEC.th.bg) badT['底色 '+bg]=1;
      if(c.color!==SPEC.th.color) badT['文字色 '+c.color]=1;
      if(c.fontSize!==SPEC.th.size) badT['字号 '+c.fontSize]=1;
      if(String(c.fontWeight)!==SPEC.th.weight) badT['字重 '+c.fontWeight]=1;
    });
    var k=Object.keys(badT); if(k.length) add('T1',where,'表头偏离规范（#f7f8fa / #999 / 14px / 600）：'+k.join('，'));
    var rows=[].slice.call(tb.querySelectorAll('tr')).filter(function(r){return r!==hr&&!r.querySelector('th');});
    heads.forEach(function(th, ci){
      var h=tx(th); var tds=rows.map(function(r){return r.children[ci];}).filter(function(td){return td&&vis(td);});
      if(!inDlg && tb.closest('.el-card.gl-table') && /^(操作|Operation|Operations|Action|Actions|Ações|Ação|Operação|Operações)$/i.test(h)){   /* 12-07 只管列表主表（el-card.gl-table）；表单 / 详情明细子表、弹窗里的表格不在本条范围 */
        var icons={}, many={};
        tds.forEach(function(td){
          if($$(td,'svg,img,i[class*=icon],.row-ic').filter(vis).length) icons['图标']=1;
          var shown=$$(td,'a,button,.el-button,.el-link,[role=button]').filter(vis).filter(function(e){ var t=tx(e); return t && t.length<=10 && !/^(更多|More|Mais)s*▾?$/.test(t) && !e.closest('.el-dropdown'); });
          if(shown.length>2) many[shown.map(tx).join(' / ')]=1; });
        var ki=Object.keys(icons); if(ki.length) add('R1',where+'「'+h+'」列','行操作是图标，规范是文字');
        var km=Object.keys(many); if(km.length) add('R1',where+'「'+h+'」列','一行露出超过 2 个操作，没收进【更多 ▾】：'+km.slice(0,3).join('；'));
      }
      if(/状态|Status|Situação|Estado/i.test(h)){
        var pills={}, dots={};
        tds.forEach(function(td){ $$(td,'*').filter(vis).forEach(function(e){ var cs=getComputedStyle(e), r=e.getBoundingClientRect(), bg=cs.backgroundColor;
          if(!bg||bg==='rgba(0, 0, 0, 0)'||bg==='rgb(255, 255, 255)') return; if(r.width<=14&&r.height<=14){ dots[tx(td).slice(0,12)]=1; return; } if(!tx(e)) return; pills[tx(e).slice(0,12)]=1; }); });
        var ps=Object.keys(pills); if(ps.length) add('S1',where+'「'+h+'」列','状态带底色药丸（规范是纯文字）：'+ps.slice(0,6).join(' / ')); var dt=Object.keys(dots).filter(Boolean); if(dt.length) add('S1',where+'「'+h+'」列','状态带圆点（规范是纯文字，无圆点）：'+dt.slice(0,6).join(' / '));
      }
    });
  });

  /* P1 分页布局 */
  $$(scope,'.el-pagination').filter(vis).filter(mine).forEach(function(pg, pi){
    var map=[['el-pagination__total','total'],['el-pagination__sizes','sizes'],['btn-prev','prev'],['el-pager','pager'],['btn-next','next'],['el-pagination__jump','jumper']];
    var seq=[].slice.call(pg.children).map(function(c){ var m=map.filter(function(x){return c.classList.contains(x[0]);})[0]; return m?m[1]:null; }).filter(Boolean);
    if(seq.join(',')!==SPEC.pgLayout) add('P1',(inDlg?'弹窗内':'')+'分页'+(pi?('#'+(pi+1)):''),'分页布局是 '+(seq.join(', ')||'空')+'，规范是 total, sizes, prev, pager, next, jumper');
  });

  /* E1 空值写成“—” */
  var dash=0, dashAt={};
  $$(scope,'td .cell, .el-descriptions__content, .el-form-item__content, .info-val, .dv-val, .field-val, span, div').filter(mine).forEach(function(e){
    if(e.children.length) return; var t=(e.textContent||'').trim();
    if(/^(—|——|–|－)$/.test(t) && vis(e)){ dash++; var h=e.closest('td')?'表格':(e.closest('.el-dialog')?'弹窗':'页面'); dashAt[h]=1; }
  });
  if(dash) add('E1',(inDlg?'弹窗':'')+Object.keys(dashAt).join('、'),'空值写成“—”共 '+dash+' 处，规范是“--”');

  /* W1 整页表单 */
  if(!inDlg) $$(scope,'.page-form').filter(vis).filter(mine).forEach(function(pf){
    var items=$$(pf,'.el-form-item').filter(vis).filter(function(it){
      return !it.closest('.search-box,.el-table,.el-pagination,.el-dialog') && it.querySelector('.el-form-item__label') && vis(it.querySelector('.el-form-item__label'));
    });
    var left=0, ws=[], xs=[];
    items.forEach(function(it){
      var lb=it.querySelector('.el-form-item__label'), ct=it.querySelector('.el-form-item__content'); if(!ct) return;
      var lr=lb.getBoundingClientRect(), cr=ct.getBoundingClientRect();
      if(lr.bottom>cr.top+2 && lr.right<=cr.left+2) left++;
      var w=ct.querySelector('.el-input__wrapper,.el-select__wrapper,.el-range-editor,.el-date-editor');
      /* 12-07 修量法：“输入框 + 右侧按钮”（el-input 带 append/prepend）规范宽 400 指整组，不是里面的输入框 */
      if(w && w.closest('.el-input-group')) w=w.closest('.el-input-group');
      if(w && vis(w) && !w.closest('.el-table')){ var wr=w.getBoundingClientRect(); if(wr.width<600){ ws.push(Math.round(wr.width)); xs.push(Math.round(wr.left)); } }
    });
    if(left) add('W1','整页表单','有 '+left+' 个字段 label 在控件左边，规范是 label 在控件上方');
    if(ws.length>=3){
      var cnt={}; ws.forEach(function(w){cnt[w]=(cnt[w]||0)+1;});
      var off=Object.keys(cnt).filter(function(w){return Math.abs(+w-SPEC.formW)>SPEC.tol;});
      var offN=off.reduce(function(s,w){return s+cnt[w];},0);
      if(offN) add('W1','整页表单','有 '+offN+' 个控件宽不是 '+SPEC.formW+'px（实测 '+off.map(function(w){return w+'×'+cnt[w];}).join('，')+'）');
      var cols=[]; xs.slice().sort(function(a,b){return a-b;}).forEach(function(x){ if(!cols.length||x-cols[cols.length-1]>30) cols.push(x); });
      for(var i=1;i<cols.length;i++){ var st=cols[i]-cols[i-1]; if(Math.abs(st-SPEC.formStep)>3){ add('W1','整页表单','列步进 '+st+'px，规范是 '+SPEC.formStep+'px（控件 400 + 列间距 48）'); break; } }
    }
  });

  /* D1～D3 弹窗本身 */
  if(inDlg){
    var dg=scope, r=dg.getBoundingClientRect(), cs=getComputedStyle(dg), w=Math.round(r.width);
    var hasTbl=!!$$(dg,'.el-table').filter(vis).length;
    var allow=hasTbl?SPEC.dlgWTable:SPEC.dlgW;
    if(!allow.some(function(a){return Math.abs(a-w)<=SPEC.tol;})) add('D1','弹窗','宽 '+w+'px，规范'+(hasTbl?'（带表格）':'')+'是 '+allow.join(' / ')+'px');
    if(cs.borderRadius!==SPEC.dlgRadius) add('D2','弹窗','圆角 '+cs.borderRadius+'，规范是 '+SPEC.dlgRadius);
    var ft=$$(dg,'.el-dialog__footer')[0]; var fb=ft?$$(ft,'.el-button').filter(vis):[];
    if(fb.length){ var fr=ft.getBoundingClientRect(), fcs=getComputedStyle(ft), right=fr.right-parseFloat(fcs.paddingRight||0), last=Math.max.apply(null,fb.map(function(b){return b.getBoundingClientRect().right;}));
      if(right-last>4) add('D4','弹窗页脚','按钮没有靠右（离右边还有 '+Math.round(right-last)+'px），规范是靠右'); }
    var bad={}, badIn={};
    $$(dg,'.el-dialog__body .el-input__wrapper, .el-dialog__body .el-select__wrapper, .el-dialog__body .el-range-editor').filter(vis)
      .filter(function(c){return !c.closest('.el-pagination,.el-table,.el-input-number,.el-textarea');})
      .forEach(function(c){ var h=Math.round(c.getBoundingClientRect().height); if(Math.abs(h-SPEC.ctlH)>1) bad[h]=(bad[h]||0)+1;
        var inp=c.querySelector('input'); /* 下拉框里那个可搜索输入是组件库自带的 24px，规范说的内高 30 指输入框，不量它（2026-12-06 实测误报） */ if(inp&&!c.classList.contains('el-range-editor')&&!c.classList.contains('el-select__wrapper')){ var ih=Math.round(inp.getBoundingClientRect().height); if(Math.abs(ih-SPEC.ctlInnerH)>1) badIn[ih]=(badIn[ih]||0)+1; } });
    var bk=Object.keys(bad); if(bk.length) add('D3','弹窗','控件外高不是 32px：'+bk.map(function(h){return h+'px×'+bad[h];}).join('，'));
    var bi=Object.keys(badIn); if(bi.length) add('D3','弹窗','控件内高不是 30px：'+bi.map(function(h){return h+'px×'+badIn[h];}).join('，'));
  }
  return out;
})`;

/* ── 读交付件里的四问答案（静态，不开浏览器） ── */
function readChoice(html) {
  const at = html.indexOf('window.__DESIGN_CHOICE__=');
  if (at < 0) return null;
  const m = /window\.__DESIGN_CHOICE__\s*=\s*(\{[\s\S]*?\});/.exec(html.slice(at, at + 4000));
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (_) { return null; }
}
/* 判红规则（与 assemble-prototype.js 的 defaultSpecStrict 同一条）：有 project-data 时看设计选择 choice.ui==='default' 且不是复刻；
   没给 project-data 时看交付件里装配器注入的 STRICT_SPEC 常量 */
function strictOf(html, pd) {
  if (pd && typeof pd === 'object') {
    const c = (pd.choice && typeof pd.choice === 'object') ? pd.choice : null;
    if (!c || c.ui !== 'default') return false;
    return !/模式\s*A|"mode"\s*:\s*"A"|复刻|replica/i.test(JSON.stringify(c) + String(pd._mode || ''));
  }
  return /const STRICT_SPEC=true;/.test(String(html || ''));
}
/* 没记录设计选择（没有 choice.ui）：不猜，只提示 */
function noChoiceRecorded(html, pd) {
  if (pd && typeof pd === 'object') return !(pd.choice && typeof pd.choice === 'object' && pd.choice.ui);
  return false;
}
function applicability(choice, pd) {
  const c = Object.assign({}, choice || {}, (pd && (pd.__DESIGN_CHOICE__ || pd.choice || pd._choice)) || {});
  const s = JSON.stringify(c) + String((pd && pd._mode) || '');
  if (/模式\s*A|"mode"\s*:\s*"A"|复刻|replica/i.test(s)) return { ok: false, why: '选的是“1:1 复刻”模式，按参照系统自己的规范，本闸不查' };
  if (!choice) return { ok: false, why: '交付件里没有 __DESIGN_CHOICE__（不是骨架装配的原型），本闸不查' };
  const ui = String(c.ui || 'default').toLowerCase();
  if (ui !== 'default') return { ok: false, why: 'UI 选的不是默认规范（ui=' + ui + '），本闸不查' };
  return { ok: true, locale: String(c.defaultLocale || 'zh') };
}

/* ── 浏览器 ── */
function listenFree(server) {
  return new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res(server.address().port)); });
}
async function launchChrome(ud) {
  const portFile = path.join(ud, 'DevToolsActivePort');
  const ch = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--window-size=1680,1050',
    '--force-device-scale-factor=1', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--remote-debugging-port=0', '--user-data-dir=' + ud, 'about:blank'], { stdio: 'ignore' });
  ch.on('error', () => {});
  for (let i = 0; i < 100; i++) {
    await sleep(150);
    let dport = 0;
    try { dport = parseInt(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0], 10) || 0; } catch (_) {}
    if (!dport) continue;
    try { const tab = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find(x => x.type === 'page'); if (tab) return { ch, tab }; } catch (_) {}
  }
  try { ch.kill(); } catch (_) {}
  throw new Error('无头浏览器没起来');
}

/* §2026-12-14 并行（根治「上千页的原型，这一道逐页 + 逐弹窗实测串行跑十几分钟，占了整轮后台体检的大头」）：
   一个浏览器开 TABS 个独立前台窗口（newWindow，不是后台标签页：后台标签页 CSS 过渡/定时器会被降速，
   而本闸要打开弹窗、点分页下拉，依赖过渡跑完），页面放共享队列，哪个窗口空了领下一页。
   每个窗口自己加载交付件、自己切页、自己开关弹窗，互不干扰；结果按页面原顺序汇总，报告格式不变。
   同一个弹窗配置多页共用时仍只量一次（谁先碰到谁量），所以并行时这类偏离可能记在另一张共用它的页上，规则和条数不变。
   窗口数：--jobs N 或环境变量 DSA_TABS（默认核数一半、2～8 个）；--jobs 1 = 串行。 */
const DSA_TABS_DEFAULT = Math.min(8, Math.max(2, Math.floor(os.cpus().length / 2)));   // 默认核数一半、2～8 个
async function audit(deliv, opts) {
  const tabsWanted = Math.max(1, Math.min(8, parseInt(opts.jobs || process.env.DSA_TABS || '', 10) || DSA_TABS_DEFAULT));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsa-'));
  const local = path.join(dir, 'deliv.html');
  fs.copyFileSync(deliv, local);
  const server = http.createServer((rq, rs) => {
    const f = path.join(dir, decodeURIComponent(rq.url.split('?')[0]));
    fs.readFile(f, (e, d) => { if (e) { rs.writeHead(404); rs.end(); return; } rs.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }); rs.end(d); });
  });
  const port = await listenFree(server);
  let ch = null;
  const socks = [];
  const findings = [], visited = [], notes = [], seenDlg = new Set();
  const ROOT = `(function(){var a=document.querySelector('#app');return a&&((a.__vue_app__&&a.__vue_app__._instance&&a.__vue_app__._instance.proxy)||(a._vnode&&a._vnode.component&&a._vnode.component.proxy));})()`;
  try {
    const L = await launchChrome(path.join(dir, 'ud')); ch = L.ch;
    const dport = parseInt(fs.readFileSync(path.join(dir, 'ud', 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0], 10) || 0;
    /* 一个窗口 = 一条调试连接；打开并加载交付件、等挂载 */
    const openWin = async wsUrl => {
      const ws = new WebSocket(wsUrl); socks.push(ws);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('调试通道连不上')); });
      let id = 0; const pend = {};
      ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; } };
      const send = (m, p = {}) => new Promise((r, j) => { const i = ++id; const tm = setTimeout(() => { delete pend[i]; j(new Error('浏览器 60 秒没响应：' + m)); }, 60000); pend[i] = d => { clearTimeout(tm); r(d); }; ws.send(JSON.stringify({ id: i, method: m, params: p })); });
      const evalv = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
      await send('Page.enable'); await require('./_anno-isolate').isolateAnnoServer(send); /* 隔离真 anno-server(3799)：防标注层回写用户原型 */
      await send('Runtime.enable');
      await send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 1050, deviceScaleFactor: 1, mobile: false });
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      const settle = async (n, gap) => { let last = -1, st = 0; for (let i = 0; i < n; i++) { await sleep(gap); const len = await evalv(`(document.body.innerText||'').replace(/\\s/g,'').length`); if (len === last) { st++; if (st >= 2) return; } else { last = len; st = 0; } } };
      await send('Page.navigate', { url: `http://127.0.0.1:${port}/deliv.html` });
      for (let i = 0; i < 400; i++) { await sleep(150); if (await evalv(`!!(window.PAGECFG&&Object.keys(window.PAGECFG).length&&document.querySelector('#app')&&document.querySelector('#app').childElementCount)`) === true) break; }
      await settle(40, 150);
      return { evalv, settle };
    };
    const newWinWs = async () => {
      const ver = await (await fetch(`http://127.0.0.1:${dport}/json/version`)).json();
      const b = new WebSocket(ver.webSocketDebuggerUrl);
      await new Promise((r, j) => { b.onopen = r; b.onerror = () => j(new Error('调试通道连不上')); });
      const tid = await new Promise((r, j) => {
        const tm = setTimeout(() => j(new Error('浏览器 60 秒没响应：Target.createTarget')), 60000);
        b.onmessage = m => { const d = JSON.parse(m.data); if (d.id === 1) { clearTimeout(tm); d.error ? j(new Error(d.error.message)) : r(d.result.targetId); } };
        b.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank', newWindow: true } }));
      });
      try { b.close(); } catch (_) {}
      return `ws://127.0.0.1:${dport}/devtools/page/${tid}`;
    };

    const W0 = await openWin(L.tab.webSocketDebuggerUrl);
    const hasRoot = await W0.evalv(`!!${ROOT}&&typeof ${ROOT}.go==='function'`);
    if (!hasRoot) throw new Error('取不到原型根实例（不是骨架装配的原型，或骨架版本太旧）');
    let pages = await W0.evalv(`Object.keys(window.PAGECFG||{})`) || [];
    if (opts.pages) { const miss = opts.pages.filter(p => !pages.includes(p)); if (miss.length) notes.push('--pages 指定了不存在的页：' + miss.join(', ')); pages = pages.filter(p => opts.pages.includes(p)); }
    const nWin = Math.max(1, Math.min(tabsWanted, pages.length || 1));
    const wins = [W0];
    /* 其余窗口并行打开（各自冷加载一次交付件） */
    wins.push(...await Promise.all(Array.from({ length: nWin - 1 }, async () => openWin(await newWinWs()))));

    /* 单页实测（原逐页循环体，原样搬进来；每页结果先放自己格子里，最后按页面原顺序汇总） */
    const doPage = async (W, pg, out) => {
      const { evalv, settle } = W;
      const runMeasure = async (scopeSel) => await evalv(`(${MEASURE})(${JSON.stringify(SPEC)}, ${JSON.stringify(scopeSel || '')})`) || [];
      const ok = await evalv(`(function(){try{var r=${ROOT};r.go(${JSON.stringify(pg)});return r.currentPage===${JSON.stringify(pg)};}catch(e){return 'ERR '+e.message;}})()`);
      if (ok !== true) { out.notes.push('页「' + pg + '」切不过去（' + ok + '），没验'); return; }
      await settle(25, 120);
      const title = await evalv(`(function(){var r=${ROOT};var c=r.cfg||{};var t=c.title||c.name||'';if(t&&typeof t==='object')t=t.zh||t.en||Object.values(t)[0];return String(t||'');})()`) || '';
      const tag = pg + (title ? '（' + title + '）' : '');
      out.visited = true;
      (await runMeasure('')).forEach(f => out.findings.push(Object.assign({ page: tag }, f)));
      /* P2 分页条数：点开第一个分页的条数下拉读选项 */
      const opened = await evalv(`(function(){var p=[].slice.call(document.querySelectorAll('.el-pagination .el-pagination__sizes .el-select__wrapper, .el-pagination .el-pagination__sizes .el-input__wrapper')).filter(function(e){return e.getBoundingClientRect().width>0&&!e.closest('.el-dialog');})[0]; if(!p) return false; p.click(); return true;})()`);
      if (opened) {
        await sleep(350);
        const sizes = await evalv(`(function(){var it=[].slice.call(document.querySelectorAll('.el-select-dropdown__item')).filter(function(e){var r=e.getBoundingClientRect();return r.width>0&&r.height>0;});return it.map(function(e){return (e.innerText||'').replace(/\\D+/g,'');}).filter(Boolean).join(',');})()`);
        await evalv(`(function(){var p=[].slice.call(document.querySelectorAll('.el-pagination .el-pagination__sizes .el-select__wrapper, .el-pagination .el-pagination__sizes .el-input__wrapper')).filter(function(e){return e.getBoundingClientRect().width>0&&!e.closest('.el-dialog');})[0]; if(p) p.click();})()`); /* 再点一次收起下拉，免得残留到下一页 */
        await sleep(150);
        if (sizes && sizes !== SPEC.pgSizes) out.findings.push({ page: tag, rule: 'P2', where: '分页', msg: '每页条数是 ' + sizes.split(',').join(' / ') + '，规范是 10 / 25 / 50 / 100' });
      }
      if (opts.noDialogs) return;
      const dlgs = await evalv(`(function(){var r=${ROOT};var c=r.cfg||{};var n=Object.keys(c.dialogs||{});if(c.formDialog)n.push('@form');return n;})()`) || [];
      for (const dn of dlgs.slice(0, 40)) {
        /* 同一个弹窗配置被多页共用时只量一次，不重复刷屏（取 dkey 后到 add 之间没有 await，多窗口也不会重复量） */
        const dkey = await evalv(`(function(){try{var r=${ROOT};var c=r.cfg||{};var d=${JSON.stringify(dn)}==='@form'?c.formDialog:(c.dialogs||{})[${JSON.stringify(dn)}];return ${JSON.stringify(dn)}+'|'+JSON.stringify(d).length+'|'+JSON.stringify(d&&d.title||'');}catch(e){return ${JSON.stringify(dn)};}})()`);
        if (seenDlg.has(dkey)) continue;
        seenDlg.add(dkey);
        const st = await evalv(`(function(){try{var r=${ROOT};if(${JSON.stringify(dn)}==='@form'){r.formVisible=true;}else{r.dlgRow=null;r.dialogName=${JSON.stringify(dn)};}return true;}catch(e){return 'ERR '+e.message;}})()`);
        if (st !== true) { out.notes.push('页「' + pg + '」弹窗「' + dn + '」打不开（' + st + '）'); continue; }
        await sleep(450);
        const there = await evalv(`[].slice.call(document.querySelectorAll('.el-dialog')).some(function(e){var r=e.getBoundingClientRect();return r.width>0&&r.height>0;})`);
        if (!there) { out.notes.push('页「' + pg + '」弹窗「' + dn + '」设了打开但没出现（可能要先选行），没验'); }
        else {
          const dTitle = await evalv(`(function(){var d=[].slice.call(document.querySelectorAll('.el-dialog')).filter(function(e){return e.getBoundingClientRect().width>0;}).pop();var t=d&&d.querySelector('.el-dialog__title');return t?(t.innerText||'').trim():'';})()`) || '';
          (await runMeasure('.el-dialog')).forEach(f => out.findings.push(Object.assign({ page: tag, dialog: (dTitle || dn) }, f)));
        }
        await evalv(`(function(){try{var r=${ROOT};r.dialogName='';r.formVisible=false;}catch(e){}})()`);
        await sleep(200);
      }
    };
    const slots = pages.map(() => ({ visited: false, findings: [], notes: [] }));
    let next = 0;
    await Promise.all(wins.map(W => (async () => {
      for (;;) { const k = next++; if (k >= pages.length) return; await doPage(W, pages[k], slots[k]); }
    })()));
    pages.forEach((pg, k) => { const s = slots[k]; if (s.visited) visited.push(pg); findings.push(...s.findings); notes.push(...s.notes); });
  } finally {
    for (const ws of socks) { try { ws.close(); } catch (_) {} }
    try { server.close(); } catch (_) {}
    await new Promise(r => { let done = false; const fin = () => { if (!done) { done = true; r(); } }; if (!ch) return fin(); try { ch.once('exit', fin); ch.kill(); } catch (_) { fin(); } setTimeout(fin, 5000); });
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); } catch (_) {}
  }
  return { findings, visited, notes };
}

/* 用户确认过的例外（project-data 顶层 "_specExceptions":[{"page":"<页id>","rule":"<规则号>","reason":"<用户确认的理由>"}]）：
   页 id + 规则号 + 理由三样齐全才认，命中的偏离不判红、单独列出；理由空 / 页或规则对不上一律照常判红。只作用于写了它的那份原型。 */
function applyExceptions(findings, pd) {
  const ex = (pd && Array.isArray(pd._specExceptions) ? pd._specExceptions : []).filter(e => e && e.page && e.rule && String(e.reason || '').trim());
  const kept = [], waived = [];
  for (const f of findings) {
    const pid = String(f.page).split('（')[0];
    const hit = ex.find(e => e.page === pid && e.rule === f.rule);
    (hit ? waived : kept).push(hit ? Object.assign({ reason: hit.reason }, f) : f);
  }
  return { kept, waived };
}

function report(res, label) {
  const { findings, visited, notes } = res;
  const byPage = new Map();
  for (const f of findings) { if (!byPage.has(f.page)) byPage.set(f.page, []); byPage.get(f.page).push(f); }
  console.log('  验了 ' + visited.length + ' 页；有红的页 ' + byPage.size + ' 个，共 ' + findings.length + ' 处');
  for (const [pg, fs2] of byPage) {
    console.log('  ✗ ' + pg);
    const seen = new Set();
    for (const f of fs2) {
      const line = '[' + f.rule + ' ' + RULE[f.rule] + '] ' + (f.dialog ? '弹窗「' + f.dialog + '」› ' : '') + f.where + '：' + f.msg;
      if (seen.has(line)) continue; seen.add(line);
      console.log('      · ' + line);
    }
  }
  const byRule = {};
  findings.forEach(f => { byRule[f.rule] = (byRule[f.rule] || 0) + 1; });
  if (findings.length) console.log('  按规则汇总：' + Object.keys(byRule).sort().map(k => k + ' ' + RULE[k] + ' ×' + byRule[k]).join('；'));
  notes.forEach(n => console.log('  ⚠ ' + n));
}

/* ── 自测：随包样例交付件现装一份 → ① 不误报 ② 每条规则都抓得到（在页面里人为造出违规） ── */
async function selfTest() {
  console.log('\n════════ 默认规范全页实测闸 · 自测 ════════');
  let sample = null;
  try { sample = require('./_sample-deliverable').sampleDeliverable(); } catch (e) { console.log('  ✗ 装不出随包样例：' + e.message); }
  if (!sample) process.exit(2);
  const html = fs.readFileSync(sample, 'utf8');
  const ap = applicability(readChoice(html), null);
  if (!ap.ok) { console.log('  ✗ 随包样例应当是默认规范，结果判成不适用：' + ap.why); process.exit(1); }
  let red = 0;
  /* ② 先造违规：往样例里注入一段脚本，在每页渲染后改坏 DOM，看每条规则是否都报出来 */
  const BREAK = `<script>(function(){function brk(){try{
    document.querySelectorAll('.el-table__header th.el-table__cell .cell').forEach(function(c){c.style.fontSize='13px';});
    document.querySelectorAll('.search-box').forEach(function(b){var q=[].slice.call(b.querySelectorAll('.el-button')).filter(function(x){return (x.innerText||'').trim()==='查询';})[0];if(q){q.style.marginRight='400px';}});
    document.querySelectorAll('.el-range-separator').forEach(function(s){s.textContent='-';});
    var tb=document.querySelector('.el-table__body td .cell');if(tb&&!tb.querySelector('.brk-dash')){var sp=document.createElement('span');sp.className='brk-dash';sp.textContent='—';tb.innerHTML='';tb.appendChild(sp);}
    var host=document.querySelector('.el-table');if(host&&!document.querySelector('.brk-native')){var t=document.createElement('table');t.className='brk-native';
      t.innerHTML='<thead><tr><th style="font-size:13px;color:#333;background:#fff">状态</th><th>操作</th></tr></thead><tbody><tr><td><span style="background:#e1f3d8;padding:2px 8px">已完成</span></td><td><a href="javascript:;" style="cursor:pointer">编辑</a> <a href="javascript:;" style="cursor:pointer">删除</a> <a href="javascript:;" style="cursor:pointer">查看</a></td></tr></tbody>';
      host.parentNode.insertBefore(t,host);}
  }catch(e){}}setInterval(brk,200);})();</script>`;
  const broken = path.join(path.dirname(sample), '_broken-' + path.basename(sample));
  const at = html.lastIndexOf('</body>');           /* 必须插在最后一个 </body> 前：骨架脚本字符串里也出现过 </body> */
  fs.writeFileSync(broken, html.slice(0, at) + BREAK + html.slice(at), 'utf8');
  const clean = await audit(sample, { noDialogs: false });
  console.log('  ① 不误报：随包样例（当前骨架现装）');
  report(clean);
  /* 随包样例眼下已知的偏离（不是闸误报，是骨架或样例数据本身没按规范，见 system-design-spec.md 对应节）。
     骨架或样例修好后，这里对应项会提示“已不再出现”，届时从清单删掉；清单外出现任何新红 = 误报或回归 = 自测红。 */
  const KNOWN = {
    F1: '随包样例没记录设计选择，骨架按原写法把【查询】【重置】紧跟在最后一个筛选字段后面，没有靠右（§5.3 末行右对齐；设计选择=默认规范时会靠右，见⑤）',
  };
  const cleanRules = new Set(clean.findings.map(f => f.rule));
  if (!clean.visited.length) { red++; console.log('  ✗ 一页都没验到'); }
  for (const r of cleanRules) {
    if (KNOWN[r]) console.log('    ⚠ ' + r + ' 已知偏离（不是闸误报）：' + KNOWN[r]);
    else { red++; console.log('    ✗ ' + r + ' ' + RULE[r] + ' 在随包样例上报红，不在已知清单里 —— 本闸误报或骨架回归，逐条核对'); }
  }
  for (const r of Object.keys(KNOWN)) if (!cleanRules.has(r)) console.log('    ℹ ' + r + ' 已不再出现，可从自测已知清单删掉');
  if (clean.visited.length && [...cleanRules].every(r => KNOWN[r])) console.log('  ✓ 随包样例没有清单外的红（' + clean.visited.length + ' 页）');
  const bad = await audit(broken, { noDialogs: true });
  const got = new Set(bad.findings.map(f => f.rule + (/手写表格/.test(f.where) ? '·手写' : '')));
  console.log('  ② 抓得到：人为改坏表头字号 / 查询按钮位置 / 日期分隔符 / 空值 / 手写表格的表头、药丸、一行 3 个操作没收进更多');
  const want = ['T1', 'F1', 'E1', 'T1·手写', 'S1·手写', 'R1·手写'].concat(/el-range-editor|daterange/.test(html) && bad.findings.some(f => /日期/.test(f.where)) ? ['F2'] : []);
  for (const r of want) {
    if (got.has(r)) console.log('    ✓ ' + r + ' 抓到了');
    else { red++; console.log('    ✗ ' + r + ' 没抓到 —— 判定逻辑失灵'); }
  }
  /* ③ 适用范围断言：复刻模式、自定义 UI、无标记 一律不查 */
  const cases = [[{ ui: 'default' }, null, true], [{ ui: 'custom' }, null, false], [{ ui: 'default', mode: 'A' }, null, false],
    [{ ui: 'default' }, { _mode: '模式A·1:1复刻' }, false], [null, null, false]];
  for (const [c, pd, want] of cases) {
    const got2 = applicability(c, pd).ok;
    if (got2 !== want) { red++; console.log('    ✗ 适用范围判错：' + JSON.stringify(c) + ' ' + JSON.stringify(pd) + ' 应 ' + want + ' 实 ' + got2); }
  }
  console.log('  ③ 适用范围（默认查 / 复刻和自定义不查）' + (red ? '' : ' ✓'));
  /* ④ 按设计选择判红：choice.ui=default 且不是复刻 = 判红；参考/自定义、复刻、没记录设计选择 = 只提示；没给 project-data 时看交付件的 STRICT_SPEC 常量 */
  { const sc = [[null, { choice: { ui: 'default' } }, true], [null, {}, false], [null, { choice: { ui: 'custom' } }, false], [null, { choice: { ui: 'reference' } }, false],
      [null, { choice: { ui: 'default', mode: 'A' } }, false], [null, { choice: { ui: 'default' }, _mode: '模式A·1:1复刻' }, false],
      [null, { _strictDefaultSpec: true }, false],
      ['const STRICT_SPEC=true;', null, true], ['const STRICT_SPEC=false;', null, false], ['const STRICT_SPEC=true;', { choice: { ui: 'custom' } }, false]];
    let bad4 = 0; for (const [h, pd, want] of sc) { const g = strictOf(h, pd); if (g !== want) { bad4++; red++; console.log('    ✗ 设计选择判错：' + JSON.stringify(h) + ' ' + JSON.stringify(pd) + ' 应 ' + want + ' 实 ' + g); } }
    console.log('  ④ 按设计选择判红（默认规范判红 / 参考、复刻、未记录只提示）' + (bad4 ? '' : ' ✓'));
    if (strictOf(html, null)) { red++; console.log('    ✗ 随包样例没记录设计选择，交付件里却装配出了 STRICT_SPEC=true'); } }
  /* ⑤ 设计选择=默认规范时，骨架真的把那几处默认写法收到规范值：同一份样例改成 STRICT_SPEC=true 再量，骨架造成的 F1 必须消失，且不许冒出新红 */
  if (/const STRICT_SPEC=false;/.test(html)) {
    const strictF = path.join(path.dirname(sample), '_strict-' + path.basename(sample));
    fs.writeFileSync(strictF, html.replace('const STRICT_SPEC=false;', 'const STRICT_SPEC=true;'), 'utf8');
    const st = await audit(strictF, { noDialogs: false });
    const sr = new Set(st.findings.map(f => f.rule));
    const left = [...sr];   /* 2026-12-07：默认规范下骨架自己把行操作出成文字 + 更多，R1 也必须消失 */
    if (!st.visited.length) { red++; console.log('  ✗ ⑤ 默认规范样例一页都没验到'); }
    else if (left.length) { red++; console.log('  ✗ ⑤ 设计选择=默认规范时，骨架默认写法仍偏离规范：' + left.join('、')); report(st); }
    else console.log('  ⑤ 设计选择=默认规范时骨架默认写法全部符合规范（含行操作文字 + 更多） ✓');
    try { fs.rmSync(strictF, { force: true }); } catch (_) {}
  } else { red++; console.log('  ✗ ⑤ 随包样例里没找到装配器注入的 STRICT_SPEC 常量（装配器没升级？）'); }
  try { fs.rmSync(broken, { force: true }); } catch (_) {}
  /* ⑥ 用户确认的例外：页 + 规则 + 理由齐全才放行，缺理由 / 规则不符照样红 */
  { const fd = [{ page: 'p1（扫描）', rule: 'W1', where: '整页表单', msg: 'x' }, { page: 'p1（扫描）', rule: 'T1', where: '表格', msg: 'y' }, { page: 'p2', rule: 'W1', where: '整页表单', msg: 'z' }];
    const a = applyExceptions(fd, { _specExceptions: [{ page: 'p1', rule: 'W1', reason: '用户确认' }, { page: 'p2', rule: 'W1', reason: ' ' }] });
    const ok6 = a.waived.length === 1 && a.waived[0].page === 'p1（扫描）' && a.kept.length === 2 && applyExceptions(fd, null).kept.length === 3;
    if (!ok6) { red++; console.log('  ✗ ⑥ 例外写法判错：' + JSON.stringify(a)); } else console.log('  ⑥ 用户确认的例外（页+规则+理由齐全才不判红） ✓'); }
  console.log(red ? '  ❌ 自测未过（' + red + ' 项）' : '  ✅ 自测通过');
  process.exit(red ? 1 : 0);
}

(async () => {
  const argv = process.argv.slice(2);
  if (!CHROME) { console.log('⊘ 默认规范全页实测闸：本机没找到 Chrome/Edge，跳过（不算通过）'); process.exit(0); }
  if (argv.includes('--self-test') || !argv.filter(a => !a.startsWith('--')).length) return selfTest();
  const flag = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const deliv = argv.find(a => /\.html?$/i.test(a));
  const pdPath = argv.find(a => /\.json$/i.test(a));
  let warnOnly = argv.includes('--warn-only');
  if (!deliv || !fs.existsSync(deliv)) { console.log('❌ 交付件不存在：' + deliv); process.exit(1); }
  let pd = null; if (pdPath && fs.existsSync(pdPath)) { try { pd = JSON.parse(fs.readFileSync(pdPath, 'utf8').replace(/^﻿/, '')); } catch (_) {} }
  console.log('\n════════ 默认规范全页实测闸 default-spec-allpages-gate ════════');
  console.log('  交付件：' + deliv);
  const html = fs.readFileSync(deliv, 'utf8');
  const ap = applicability(readChoice(html), pd);
  if (!ap.ok) { console.log('  ⊘ ' + ap.why); process.exit(0); }
  const strict = strictOf(html, pd);
  if (!strict) { warnOnly = true; console.log('  ⓘ ' + (noChoiceRecorded(html, pd) ? '没记录设计选择（四问第①问 choice.ui）' : '设计选择不是默认 UI 规范') + '，仅提示：下面列出的偏离不判红'); }
  if (!/^zh/i.test(ap.locale)) { SPEC.dateSep = ''; console.log('  ⚠ 默认语言不是中文（' + ap.locale + '），日期分隔符只在中文界面核对，本次不验'); }
  const pages = flag('--pages') ? flag('--pages').split(',').map(s => s.trim()).filter(Boolean) : null;
  const t0 = Date.now();
  const res = await audit(deliv, { pages, noDialogs: argv.includes('--no-dialogs'), jobs: flag('--jobs') });
  const exr = applyExceptions(res.findings, pd);
  res.findings = exr.kept;
  report(res);
  if (exr.waived.length) { console.log('  ⓘ 用户确认的例外 ' + exr.waived.length + ' 处（_specExceptions，不判红）：'); const sx = new Set(); exr.waived.forEach(f => { const l = '      · ' + f.page + ' [' + f.rule + '] ' + f.where + '：' + f.msg + ' —— 理由：' + f.reason; if (!sx.has(l)) { sx.add(l); console.log(l); } }); }
  console.log('  （耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒）');
  if (!res.visited.length) { console.log('  ❌ 一页都没验到，不算通过'); process.exit(warnOnly ? 0 : 1); }
  if (res.findings.length) {
    if (!strict) { console.log('  ⓘ 未选默认 UI 规范，仅提示（共 ' + res.findings.length + ' 处偏离；设计选择是默认 UI 规范时这些就是红）'); process.exit(0); }
    console.log('  ❌ 选了默认 UI 规范，以上偏离 system-design-spec.md —— 按规范改原型（只改样式，功能不动），改完重跑' + (warnOnly ? '（本次只警告）' : ''));
    process.exit(warnOnly ? 0 : 1);
  }
  if (pages) console.log('  ⚠ 只验了 ' + pages.join(', ') + '，不等于全量通过');
  console.log('  ✅ 全部页面与默认规范一致');
  process.exit(0);
})().catch(e => { console.error('默认规范全页实测闸异常：' + e.message); process.exit(2); });
