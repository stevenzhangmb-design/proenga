#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
   把 Word 正文里的圈序号染红 · circled-red.js
   （2026-12-10 用户明令：「我截图的这个文档里的序号，也和截图图片的序号颜色一样」）
   ────────────────────────────────────────────────────────────────────────
   为什么要有这一步：
     操作手册的配图上，①②③ 是红底白字的圆圈；正文里写「①是扫描框，②是命中的那一行」时
     却是黑色的。两边颜色不一样，读者的眼睛要在图和字之间来回找，对不上号。
     统一成图上那个红（#FF3B30），一眼就能把正文和图里的位置对起来。

   做法：
     docx 就是一个 zip，正文在 word/document.xml。把文中的 ①～⑳ 从所在的文本块里
     切出来，单独包成一个带红色的文本块，其余格式原样保留。
     不动模板、不动样式表，所以对别的文档没有任何影响。

   用法：node circled-red.js <文件.docx> [颜色，默认 FF3B30]
   零依赖：只用 Node 自带的 zlib 读写 zip。
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const zlib = require('zlib');

const 圈号 = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
/* 配图上的序号是红底白字的实心圆（mark.js 画的）。正文里的 ①②③ 是空心圈字符，
   只染红字色的话，正文是红色空心圈、图上是红底白字，两边看着还是不一样
   （2026-12-10 用户指出）。换成这一组实心圆字符，字符本身就是「底色填满 + 白色数字」，
   再把它染成同一个红，正文和图上就一致了。 */
const 实心圈 = '❶❷❸❹❺❻❼❽❾❿⓫⓬⓭⓮⓯⓰⓱⓲⓳⓴';

/* ── 最小 zip 读写：docx 里的条目都是 deflate 或 store，用不着外部库 ── */
function 读zip(buf) {
  // 从尾部找中央目录
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是合法的 zip（找不到中央目录）');
  const 条目数 = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const 条目 = [];
  for (let i = 0; i < 条目数; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('中央目录项损坏');
    const 压缩法 = buf.readUInt16LE(p + 10);
    const 压缩后 = buf.readUInt32LE(p + 20);
    const 原大小 = buf.readUInt32LE(p + 24);
    const 名长 = buf.readUInt16LE(p + 28);
    const 额外长 = buf.readUInt16LE(p + 30);
    const 注释长 = buf.readUInt16LE(p + 32);
    const 本地偏移 = buf.readUInt32LE(p + 42);
    const 名 = buf.slice(p + 46, p + 46 + 名长).toString('utf8');
    // 到本地头取真正的数据位置
    const ln = buf.readUInt16LE(本地偏移 + 26), le = buf.readUInt16LE(本地偏移 + 28);
    const 数据起 = 本地偏移 + 30 + ln + le;
    const 原始 = buf.slice(数据起, 数据起 + 压缩后);
    条目.push({ 名, 压缩法, 原始, 原大小 });
    p += 46 + 名长 + 额外长 + 注释长;
  }
  return 条目;
}

function 取内容(e) {
  return e.压缩法 === 0 ? e.原始 : zlib.inflateRawSync(e.原始);
}

function 写zip(条目) {
  const 块 = [], 中央 = [];
  let 偏移 = 0;
  for (const e of 条目) {
    const 内容 = e.新内容 !== undefined ? e.新内容 : 取内容(e);
    const 压 = zlib.deflateRawSync(内容, { level: 9 });
    const crc = crc32(内容);
    const 名 = Buffer.from(e.名, 'utf8');
    const 本地 = Buffer.alloc(30);
    本地.writeUInt32LE(0x04034b50, 0); 本地.writeUInt16LE(20, 4); 本地.writeUInt16LE(0, 6);
    本地.writeUInt16LE(8, 8); 本地.writeUInt16LE(0, 10); 本地.writeUInt16LE(0, 12);
    本地.writeUInt32LE(crc, 14); 本地.writeUInt32LE(压.length, 18); 本地.writeUInt32LE(内容.length, 22);
    本地.writeUInt16LE(名.length, 26); 本地.writeUInt16LE(0, 28);
    块.push(本地, 名, 压);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0, 8);
    c.writeUInt16LE(8, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(0, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(压.length, 20); c.writeUInt32LE(内容.length, 24);
    c.writeUInt16LE(名.length, 28); c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36); c.writeUInt32LE(0, 38);
    c.writeUInt32LE(偏移, 42);
    中央.push(c, 名);
    偏移 += 30 + 名.length + 压.length;
  }
  const 中央起 = 偏移;
  let 中央长 = 0; for (const b of 中央) 中央长 += b.length;
  const 尾 = Buffer.alloc(22);
  尾.writeUInt32LE(0x06054b50, 0); 尾.writeUInt16LE(0, 4); 尾.writeUInt16LE(0, 6);
  尾.writeUInt16LE(条目.length, 8); 尾.writeUInt16LE(条目.length, 10);
  尾.writeUInt32LE(中央长, 12); 尾.writeUInt32LE(中央起, 16); 尾.writeUInt16LE(0, 20);
  return Buffer.concat([...块, ...中央, 尾]);
}

let CRC表 = null;
function crc32(buf) {
  if (!CRC表) {
    CRC表 = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC表[n] = c; }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC表[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* ── 把 <w:t> 里的圈序号切出来，单独包一个带红色的 run ── */
function 染红(xml, 色) {
  let 改了 = 0;
  // 逐个 run 处理：<w:r>…<w:t …>文字</w:t></w:r>
  const out = xml.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (run) => {
    if (![...圈号].some(ch => run.includes(ch))) return run;
    const m = /<w:t(\s[^>]*)?>([\s\S]*?)<\/w:t>/.exec(run);
    if (!m) return run;
    const 文本 = m[2];
    if (![...圈号].some(ch => 文本.includes(ch))) return run;
    const 原属性 = (/<w:rPr>[\s\S]*?<\/w:rPr>/.exec(run) || [''])[0];
    // 按圈序号切片，命中的片段额外加一个颜色属性
    const 片 = 文本.split(new RegExp('([' + 圈号 + '])', 'g')).filter(s => s !== '');
    if (片.length <= 1) return run;
    改了++;
    return 片.map(s => {
      const i = 圈号.indexOf(s);
      const 是序号 = i >= 0 && s.length === 1;
      if (!是序号) return `<w:r>${原属性}<w:t xml:space="preserve">${s}</w:t></w:r>`;
      const 字 = 实心圈.charAt(i);     // 空心圈换成实心圆，和配图上的样子一致
      /* 必须给序号单独指定字体：正文字体（微软雅黑这类）没有这个实心圆的字形，
         Word 会回退到别的字体，渲染出来又变回空心圈——文件里明明换对了，
         看着却没变（2026-12-10 实测放大确认）。Segoe UI Symbol 是 Windows 自带的，
         这一组字符在它里面是实心的。 */
      /* eastAsia 也要一起指定，而且要 hint="default"：Word 把这一段码位当东亚字符，
         只设 ascii/hAnsi 时它照样走中文字体，于是又变回空心圈（2026-12-10 实测）。 */
      const 字体 = '<w:rFonts w:ascii="Segoe UI Symbol" w:hAnsi="Segoe UI Symbol" w:eastAsia="Segoe UI Symbol" w:cs="Segoe UI Symbol" w:hint="default"/>';
      const rPr = 原属性
        ? 原属性.replace('</w:rPr>', `${字体}<w:color w:val="${色}"/></w:rPr>`)
        : `<w:rPr>${字体}<w:color w:val="${色}"/></w:rPr>`;
      return `<w:r>${rPr}<w:t xml:space="preserve">${字}</w:t></w:r>`;
    }).join('');
  });
  return { xml: out, 改了 };
}

const 文件 = process.argv[2];
const 色 = (process.argv[3] || 'FF3B30').replace(/^#/, '').toUpperCase();
if (!文件 || !fs.existsSync(文件)) { console.log('用法: node circled-red.js <文件.docx> [颜色，默认 FF3B30]'); process.exit(2); }

const 条目 = 读zip(fs.readFileSync(文件));
const doc = 条目.find(e => e.名 === 'word/document.xml');
if (!doc) { console.log('❌ 这个 docx 里没有 word/document.xml'); process.exit(1); }
const 原 = 取内容(doc).toString('utf8');
const { xml, 改了 } = 染红(原, 色);
if (!改了) { console.log('正文里没有圈序号，不用染'); process.exit(0); }
doc.新内容 = Buffer.from(xml, 'utf8');
fs.writeFileSync(文件, 写zip(条目));
console.log('已把正文里 ' + 改了 + ' 处序号换成实心圆并染成 #' + 色 + '（和配图上的红底白字圆圈一致）');
