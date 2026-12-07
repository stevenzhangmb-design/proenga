/* ════════════════════════════════════════════════════════════════════════
   ㊼ 临时文件铁律闸 · tmp-cleanup-gate.js（2026-10-27 · 根治检查工具残留把 C 盘撑满约 150GB）
   静态扫 skills/ 下所有 .js：凡用到 os.tmpdir() / mkdtemp 的工具，必须在【第一次用临时目录之前】
   接上沙盒（直接 require _tmp-sandbox，或 require 已接沙盒的 _gate-env）——退出整目录自动删、
   崩了下次启动兜底清。否则 = 红。
   豁免：只引 _tmp-root 取根的长期档案（RPA 登录态浏览器）。规则见 fix-and-upstream-protocol.md A8。
   ════════════════════════════════════════════════════════════════════════ */
const fs = require('fs'), path = require('path');
const SKILLS = path.join(__dirname, '..', '..');
const SKIP_DIR = new Set(['node_modules', 'vendor', 'fixtures', 'examples']);
const bad = [];
let n = 0;
(function walk(d) {
  for (const name of fs.readdirSync(d)) {
    const p = path.join(d, name);
    if (fs.statSync(p).isDirectory()) { if (!SKIP_DIR.has(name)) walk(p); continue; }
    if (!/\.js$/.test(name) || /^_tmp-(sandbox|root)\.js$/.test(name) || p === __filename) continue;
    const s = fs.readFileSync(p, 'utf8');
    const use = s.search(/os\.tmpdir\(\)|mkdtempSync?\(/);
    if (use < 0) continue;
    n++;
    const rel = path.relative(SKILLS, p).replace(/\\/g, '/');
    const hook = [s.indexOf('_tmp-sandbox'), s.search(/require\(\s*['"]\.\/_gate-env['"]\s*\)/), s.indexOf('_tmp-root')].filter(i => i >= 0);
    if (!hook.length) bad.push(rel + '：用了临时目录，但没接沙盒（顶部加 require("…/_shared/qa/_tmp-sandbox")）');
    else if (Math.min(...hook) > use) bad.push(rel + '：接沙盒的那行在第一次用临时目录之后（要挪到文件顶部）');
  }
})(SKILLS);
console.log('㊼ 临时文件铁律：扫到 ' + n + ' 个用临时目录的工具');
if (bad.length) { bad.forEach(b => console.log('  ✗ ' + b)); console.log('❌ ' + bad.length + ' 个工具会把临时文件留在硬盘上'); process.exit(1); }
console.log('✅ 代码检查：全部接了沙盒，临时文件进配置的临时根，退出自动删');

/* ──────────────────────────────────────────────────────────────────────
   第一道之二：禁再替用户挑盘（2026-12-07 用户明令「不要默认」·防复发静态断言）
   事故：_tmp-root.js 原来首次运行会扫一遍本地硬盘、挑非系统盘里剩余空间最大的那个，
   自己在人家盘根目录建 proenga-temp。这是替用户决定往哪个盘写东西。
   现在的规矩：环境变量 > 用户自己写的 .proenga-tmp 第一行 > 操作系统自带临时目录，三者之外不许有别的来源。
   所以这里卡死两件事：① 不许再出现枚举硬盘的代码；② 兜底必须是 os.tmpdir()。
   ────────────────────────────────────────────────────────────────────── */
{
  const rootFile = path.join(SKILLS, '_shared', 'qa', '_tmp-root.js');
  const src = fs.readFileSync(rootFile, 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');   // 去注释再判，免得说明文字误伤
  const sins = [];
  if (/Win32_LogicalDisk|DriveType|FreeSpace/i.test(code)) sins.push('又出现了枚举本地硬盘的代码（禁替用户挑盘）');
  if (/function\s+pickDrive|pickDrive\s*\(/.test(code)) sins.push('又出现了 pickDrive（禁替用户挑盘）');
  if (!/os\.tmpdir\(\)/.test(code)) sins.push('兜底不是 os.tmpdir()（没写配置时必须落操作系统自带临时目录）');
  if (sins.length) {
    sins.forEach(s => console.log('  ✗ _shared/qa/_tmp-root.js：' + s));
    console.log('❌ 临时目录的落点规矩被破坏了');
    process.exit(1);
  }
  console.log('✅ 落点规矩：没写配置就走操作系统自带临时目录，不替用户挑盘');
}

/* ──────────────────────────────────────────────────────────────────────
   第一道之三：清道夫真跑一遍（2026-12-07 补·语法检查抓不到的那种错）
   事故：给清道夫加「清完空了连根删」时，用到的变量只在「只看不删」那条分支里定义过，
   正常清理那条路上它是未定义的——**每次收工跑清道夫都会崩**，而崩在钩子里不显眼，
   语法检查（node --check）也照样绿，于是带着这个错发布了出去。
   教训：改过的脚本必须真跑一遍，不能只看代码。这里把分支空跑一次，非 0 退出码就判红。

   ⚠️ 冒烟只许跑【不删东西】的分支（2026-12-07 当场又踩一次）：第一版冒烟里放了一条真清理，
   结果总闸并行跑时，它把另一道闸正在用的浏览器数据顺手清掉了，那道闸当场判红。
   而且清道夫动的不止临时根——RPA 登录档案和更新备份用的是真实路径，不受临时根设置影响，
   真跑一次就会动用户的东西。所以这里只用 --report（只看不删）和 --dry-run（整条流程照走但不删）。
   --dry-run 会走到最后一行，正是上面那个变量作用域的错会犯的地方，覆盖得到。
   ────────────────────────────────────────────────────────────────────── */
{
  const { execFileSync } = require('child_process');
  const reaper = path.join(SKILLS, '_shared', 'qa', '_tmp-reaper.js');
  const runs = [['--report'], ['--dry-run'], ['--dry-run', '--all']];   // 三条都不删东西
  const broke = [];
  for (const args of runs) {
    try { execFileSync(process.execPath, [reaper, ...args], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 }); }
    catch (e) {
      const why = String((e.stderr || '') + ' ' + (e.message || '')).split('\n').find(l => /Error|错误/.test(l)) || e.message;
      broke.push('node _tmp-reaper.js ' + args.join(' ') + ' → ' + String(why).trim().slice(0, 120));
    }
  }
  if (broke.length) {
    broke.forEach(b => console.log('  ✗ ' + b));
    console.log('❌ 清道夫跑不起来（它是每轮收工都要跑的，崩了等于临时文件根本没人清）');
    process.exit(1);
  }
  console.log('✅ 清道夫冒烟：三条分支都能跑通');
}

/* ──────────────────────────────────────────────────────────────────────
   第二道：查【磁盘上实际堆了多少】（2026-12-04 加·用户逮到的盲区）
   为什么补这段：上面那段只是静态扫代码，查「工具有没有接沙盒」。
   可 AI 干活时会直接往临时根写截图、中间 HTML、版本快照，这些不经过沙盒，
   于是磁盘堆到 2.3GB、RPA 浏览器档案堆到 4.4GB／66 个目录，这道闸照样全绿。
   用户原话：「我不希望安装了 proenga 智能体后，电脑的空间越来越小。」
   所以这里不再只看代码，直接量磁盘：超阈值 = 红，并告诉怎么一键清。
   ────────────────────────────────────────────────────────────────────── */
const { tmpRoot } = require(path.join(SKILLS, '_shared', 'qa', '_tmp-root.js'));
const LIMIT_TMP_MB = 500;        // 临时根上限：清道夫正常跑的话根本到不了
const LIMIT_PROF_MB = 1500;      // RPA 浏览器档案上限（留最近 3 个约几百 MB）
const LIMIT_PROF_N = 6;          // RPA 档案目录个数上限

function duMB(p) {               // 算占用，带预算上限，别让闸自己拖慢机器
  const budget = { n: 0 };
  const walk = q => {
    let st; try { st = fs.lstatSync(q); } catch (_) { return 0; }
    if (!st.isDirectory()) { budget.n++; return st.size; }
    let names = []; try { names = fs.readdirSync(q); } catch (_) { return 0; }
    let t = 0; for (const x of names) { if (budget.n > 60000) break; t += walk(path.join(q, x)); }
    return t;
  };
  return walk(p) / 1024 / 1024;
}

const over = [];
let tmpDir = '', profDir = '';
try { tmpDir = tmpRoot(); } catch (_) {}
if (tmpDir) {
  const mb = duMB(tmpDir);
  console.log('   临时根 ' + tmpDir + '：' + mb.toFixed(0) + ' MB（上限 ' + LIMIT_TMP_MB + '）');
  if (mb > LIMIT_TMP_MB) over.push('临时根堆了 ' + mb.toFixed(0) + ' MB，超过 ' + LIMIT_TMP_MB + ' MB');
}
profDir = path.join(path.resolve(SKILLS, '..', '..'), 'rpa-profiles');
if (fs.existsSync(profDir)) {
  const cnt = fs.readdirSync(profDir).filter(x => /^rpa-chrome-/.test(x)).length;
  const mb = duMB(profDir);
  console.log('   RPA 浏览器档案 ' + profDir + '：' + mb.toFixed(0) + ' MB / ' + cnt + ' 个（上限 ' + LIMIT_PROF_MB + ' MB、' + LIMIT_PROF_N + ' 个）');
  if (mb > LIMIT_PROF_MB) over.push('RPA 浏览器档案堆了 ' + mb.toFixed(0) + ' MB，超过 ' + LIMIT_PROF_MB + ' MB');
  if (cnt > LIMIT_PROF_N) over.push('RPA 浏览器档案有 ' + cnt + ' 个目录，超过 ' + LIMIT_PROF_N + ' 个（每个两三百 MB）');
}
if (over.length) {
  over.forEach(o => console.log('  ✗ ' + o));
  console.log('❌ 磁盘检查没过：临时文件在堆积，用户的硬盘会越用越小');
  console.log('   一键清：node "' + path.join(SKILLS, '_shared', 'qa', '_tmp-reaper.js') + '" --all');
  process.exit(1);
}
console.log('✅ 磁盘检查：临时文件没有堆积');
