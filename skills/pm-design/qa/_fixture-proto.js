/* ════════════════════════════════════════════════════════════════════════
   测试原型装配缓存 · _fixture-proto.js（2026-12-07 用户明令「不要验证那么久」）
   ────────────────────────────────────────────────────────────────────────
   为什么要有它：
     标注与同步那一族有 9 道检查（注入回路、标注功能真机、保存即同步、删除同步、
     对话框实时同步、原型内编辑删除、自动截图、导出分享版、导出保存位置），
     每一道开头都做同一件事：拿 fixtures/roundtrip-data.json 装配出一份测试原型。
     实测**每次 3.2 秒，9 道就是 28.8 秒**，而且装出来的产物**字节完全相同**——纯重复。

   怎么做：
     按「装配器 + 骨架 + 标注层 + 数据文件」的内容指纹缓存产物。
     指纹一致就直接拷贝缓存文件（毫秒级），任何一样变了就重新装配。
     所以这不是"跳过检查"——装出来的东西和每次现装一模一样，只是不再装 9 遍。

   为什么只缓存原型、不共用服务和浏览器：
     那 9 道各自要干净的初始数据（有的注入、有的删除），共用一个同步服务会互相串数据；
     它们本来就是隔离闸，隔离性不能破。浏览器冷启动实测只要 0.5 秒，不值得为它冒险。
     真正的大头就是这 3.2 秒的重复装配。

   用法（各闸把原来那行 execFileSync 装配换成这个）：
     const { fixtureProto } = require('./_fixture-proto');
     fixtureProto(path.join(QA,'fixtures','roundtrip-data.json'), proto);   // 装好放到 proto
   ════════════════════════════════════════════════════════════════════════ */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const QA = __dirname;
const CACHE_DIR = path.join(QA, '.fixture-proto-cache');

function sha(file) {
  try { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 12); }
  catch (_) { return 'x'; }
}

/* 指纹 = 数据文件 + 装配器 + 两个标准件。任何一个变了都要重装，不然会拿旧产物验新骨架。 */
function fingerprint(dataFile) {
  const parts = [
    sha(dataFile),
    sha(path.join(QA, 'assemble-prototype.js')),
    sha(path.join(QA, '..', 'components', 'prototype-skeleton.html')),
    sha(path.join(QA, '..', 'components', 'annotation-layer.html')),
  ];
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

/* 把 dataFile 装配成原型放到 outPath。命中缓存就直接拷，否则真装一次再存进缓存。
   返回 'cache' / 'build'，便于调用方打印。装配失败时原样抛出，行为和直接调装配器一致。 */
function fixtureProto(dataFile, outPath, extraArgs) {
  const fp = fingerprint(dataFile);
  const cached = path.join(CACHE_DIR, fp + '.html');
  if (!extraArgs || !extraArgs.length) {
    try {
      if (fs.existsSync(cached) && fs.statSync(cached).size > 1024) {
        fs.copyFileSync(cached, outPath);
        return 'cache';
      }
    } catch (_) { /* 缓存坏了就重装 */ }
  }
  execFileSync(process.execPath, [path.join(QA, 'assemble-prototype.js'), dataFile, outPath, ...(extraArgs || [])],
    { stdio: 'pipe', timeout: 120000 });
  if (!extraArgs || !extraArgs.length) {
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.copyFileSync(outPath, cached);
      /* 只留最近 3 份，别让缓存目录无限长 */
      const fl = fs.readdirSync(CACHE_DIR).filter(n => n.endsWith('.html'))
        .map(n => ({ n, t: fs.statSync(path.join(CACHE_DIR, n)).mtimeMs }))
        .sort((a, b) => b.t - a.t);
      fl.slice(3).forEach(x => { try { fs.rmSync(path.join(CACHE_DIR, x.n), { force: true }); } catch (_) {} });
    } catch (_) { /* 存不进缓存不影响本次结果 */ }
  }
  return 'build';
}

module.exports = { fixtureProto, fingerprint };

if (require.main === module) {
  const d = process.argv[2] || path.join(QA, 'fixtures', 'roundtrip-data.json');
  const o = process.argv[3] || path.join(require('os').tmpdir(), 'fixture-proto-test.html');
  const t0 = Date.now();
  const how = fixtureProto(d, o);
  console.log((how === 'cache' ? '命中缓存' : '真装了一次') + '：' + (Date.now() - t0) + 'ms → ' + o);
}
