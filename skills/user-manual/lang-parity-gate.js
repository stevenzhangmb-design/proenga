#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   四种语言一致性检查 · lang-parity-gate.js
   （2026-12-11 用户明令「我要求四种语言，你在生成操作手册时，是一样的，除了语言不一样外」）
   ────────────────────────────────────────────────────────────────────────
   它拦什么：
     四份手册（中文 / 葡语 / 西语 / 英语）是同一份文档的四种说法。
     客户 A 看中文版有九张图、客户 B 看葡语版只有七张，这不是翻译差异，是交付缺陷。

   怎么出的岔子（2026-12-11 真事，用户问「为什么中文多了 2 张」才翻出来）：
     某几步在中文那轮跑成功、在外语那轮失败，于是中文比外语多出两张图、正文多出两段；
     更坏的是目录里躺着上一轮的同名旧图，取图脚本只判「文件存在」就记成功，
     旧样式、画错地方的图就这么混进了交付的 Word。

   查三样（都是机器能判死的）：
     ① 四个图目录的文件名集合完全相同
     ② 四份 .md 里的配图引用序列完全相同（顺序也要一样）
     ③ 四份 .md 的章节标题条数相同（标题文字是各语言的，不比内容，只比条数和层级）

   用法：
     node lang-parity-gate.js "<中文手册.md>"
       自动按命名找同胞：xxx.md / xxx.pt.md / xxx.es.md / xxx.en.md
     node lang-parity-gate.js a.md b.pt.md c.es.md d.en.md
       也可以直接把四份列出来

   退出码：0 = 一致，1 = 不一致（细节打在屏幕上），2 = 用法或文件问题
   零依赖。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');

const 参数 = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (!参数.length) {
  console.log('用法: node lang-parity-gate.js <中文手册.md>   （自动找 .pt/.es/.en 三份同胞）');
  process.exit(2);
}

/* ── 找齐四份 ── */
let 手册 = [];
if (参数.length >= 2) {
  手册 = 参数.map(p => ({ 名: path.basename(p), 路径: p }));
} else {
  const 主 = 参数[0];
  if (!fs.existsSync(主)) { console.log('❌ 找不到：' + 主); process.exit(2); }
  const 目录 = path.dirname(主);
  const 主名 = path.basename(主, '.md').replace(/\.(pt|es|en)$/, '');  // 传进来的若是外语版也认
  手册.push({ 语言: '中文', 路径: path.join(目录, 主名 + '.md') });
  for (const [码, 名] of [['pt', '葡语'], ['es', '西语'], ['en', '英语']]) {
    手册.push({ 语言: 名, 路径: path.join(目录, 主名 + '.' + 码 + '.md') });
  }
}

const 缺 = 手册.filter(h => !fs.existsSync(h.路径));
if (缺.length) {
  console.log('❌ 这几份不存在，没法比：');
  缺.forEach(h => console.log('   · ' + (h.语言 || '') + ' ' + h.路径));
  process.exit(2);
}

/* ── 从一份 md 里抽出要比的三样 ── */
const 抽 = 路径 => {
  const s = fs.readFileSync(路径, 'utf8');
  const 图 = [];
  const re = /!\[[^\]]*\]\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(s))) {
    const 全 = m[1].trim();
    /* 只比文件名，不比目录——各语言图目录名本来就不同（…图 / …图-pt） */
    图.push(path.basename(全.split(/[?#]/)[0]));
  }
  const 标题 = (s.match(/^#{1,6}\s+\S/gm) || []).map(h => (h.match(/^#+/) || [''])[0].length);
  return { 图, 标题, 文本: s };
};

const 数据 = 手册.map(h => Object.assign({}, h, 抽(h.路径)));
const 基准 = 数据[0];
const 问题 = [];

/* ── ① 图目录文件名集合 ── */
const 图目录 = 路径 => {
  /* 从 md 的第一条图片引用里把目录名取出来 */
  const s = fs.readFileSync(路径, 'utf8');
  const m = /!\[[^\]]*\]\(([^)]+)\)/.exec(s);
  if (!m) return null;
  const d = path.dirname(m[1].trim());
  const abs = path.resolve(path.dirname(路径), d);
  return fs.existsSync(abs) ? abs : null;
};

const 目录集 = 数据.map(d => {
  const dir = 图目录(d.路径);
  return {
    语言: d.语言 || d.名,
    目录: dir,
    文件: dir ? fs.readdirSync(dir).filter(f => /\.(png|jpe?g|gif|webp)$/i.test(f)).sort() : []
  };
});

const 基准图 = 目录集[0];
for (const o of 目录集.slice(1)) {
  if (!o.目录) { 问题.push('【图目录】' + o.语言 + '：md 里没有配图引用，或目录不存在'); continue; }
  const 多 = o.文件.filter(f => !基准图.文件.includes(f));
  const 少 = 基准图.文件.filter(f => !o.文件.includes(f));
  if (多.length || 少.length) {
    问题.push('【图目录】' + o.语言 + ' 比 ' + 基准图.语言 + '：'
      + (少.length ? '少 ' + 少.length + ' 张（' + 少.join('、') + '）' : '')
      + (多.length ? (少.length ? '，' : '') + '多 ' + 多.length + ' 张（' + 多.join('、') + '）' : ''));
  }
}

/* ── ①b 每张图的尺寸 ──
   手册里的图必须一样大。截图那一刻窗口要是被别的程序挤小了，页面会按窄屏重排，
   截出来的既不是手册要讲的那个版式，排进文档里还忽大忽小。
   2026-12-14 实测：西语版有两张截成 720×383、800×450，其余都是 1600×900，
   其中一张连该弹的窗口都没截到——肉眼一张张翻才发现，交给机器一眼就能看出来。 */
const 读尺寸 = f => {
  try {
    const b = fs.readFileSync(f);
    if (b.slice(1, 4).toString() !== 'PNG') return null;      // 只认 PNG，别的格式跳过
    return b.readUInt32BE(16) + '×' + b.readUInt32BE(20);
  } catch (_) { return null; }
};
{
  const 计 = {};
  for (const o of 目录集) {
    if (!o.目录) continue;
    for (const f of o.文件) {
      const s = 读尺寸(path.join(o.目录, f));
      if (!s) continue;
      (计[s] = 计[s] || []).push(o.语言 + '/' + f);
    }
  }
  const 各档 = Object.keys(计).sort((a, b) => 计[b].length - 计[a].length);
  if (各档.length > 1) {
    const 主 = 各档[0];
    for (const s of 各档.slice(1)) {
      问题.push('【图尺寸】这 ' + 计[s].length + ' 张是 ' + s + '，其余 '
        + 计[主].length + ' 张是 ' + 主 + '：' + 计[s].join('、'));
    }
  }
}

/* ── ② 正文里的配图引用序列 ── */
for (const d of 数据.slice(1)) {
  const 名 = d.语言 || d.名;
  if (d.图.length !== 基准.图.length) {
    const 少 = 基准.图.filter(f => !d.图.includes(f));
    const 多 = d.图.filter(f => !基准.图.includes(f));
    问题.push('【正文配图】' + 名 + ' 引用了 ' + d.图.length + ' 张，' + (基准.语言 || '中文') + ' 引用了 ' + 基准.图.length + ' 张'
      + (少.length ? '；' + 名 + ' 缺：' + 少.join('、') : '')
      + (多.length ? '；' + 名 + ' 多：' + 多.join('、') : ''));
  } else {
    const 错位 = d.图.map((f, i) => (f === 基准.图[i] ? null : (i + 1) + ':' + 基准.图[i] + '→' + f)).filter(Boolean);
    if (错位.length) 问题.push('【正文配图】' + 名 + ' 的图顺序和基准不一致：' + 错位.join('，'));
  }
}

/* ── ③ 章节条数与层级 ── */
for (const d of 数据.slice(1)) {
  const 名 = d.语言 || d.名;
  if (d.标题.length !== 基准.标题.length) {
    问题.push('【章节】' + 名 + ' 有 ' + d.标题.length + ' 个标题，' + (基准.语言 || '中文') + ' 有 ' + 基准.标题.length + ' 个');
  } else {
    const 层错 = d.标题.map((lv, i) => (lv === 基准.标题[i] ? null : '第' + (i + 1) + '个(' + 基准.标题[i] + '级→' + lv + '级)')).filter(Boolean);
    if (层错.length) 问题.push('【章节】' + 名 + ' 标题层级和基准不一致：' + 层错.join('，'));
  }
}

/* ── 出结论 ── */
console.log('════════ 四种语言一致性检查 ════════');
数据.forEach((d, i) => {
  console.log('  ' + (d.语言 || d.名) + '：配图引用 ' + d.图.length + ' 处，标题 ' + d.标题.length + ' 个，图目录 ' + 目录集[i].文件.length + ' 张');
});
console.log('──────────────────────────');

if (!问题.length) {
  console.log('✅ 四份一致（章节、配图张数与顺序、图目录文件名都对得上）');
  process.exit(0);
}
console.log('❌ 四份对不上，' + 问题.length + ' 处：');
问题.forEach(p => console.log('   · ' + p));
console.log('');
console.log('铁律（user-manual/SKILL.md）：四份手册除了语言，其它必须一模一样。');
console.log('某种语言有一步没跑通，不是「少一张图」，是四份都不能发——');
console.log('要么把那步修到四种语言都能跑通，要么四份一起删掉那一段，不许单独给某一份补或删。');
process.exit(1);
