# rebuild-deliverable.ps1
#
# 交付件重建（根治「改了源/骨架，却只验 _bld.html 预览、没重建用户实际打开的离线文件」事故·2026-09-16）
#
# 机制铁律：project-data 里的 "_deliverable" = 用户实际打开的离线 .html 文件路径。
# 改完 project-data / 骨架后【交付】时，必须跑本脚本：
#   全量装配(含体检闸) → make-offline(内联 EP/Vue) → 覆盖到 _deliverable 路径。
# 然后必须在【那个文件本身】里验收（禁把 _bld.html 预览当交付件）。
#
# 用法：
#   .\rebuild-deliverable.ps1 -ProjectData "<你的目录>\OMS复刻-project-data.json"
#   （-Out 可覆盖输出路径；缺省读 project-data 的 _deliverable 字段）

param(
  [Parameter(Mandatory=$true)][string]$ProjectData,
  [string]$Out = "",
  # 迭代期提速：只逐页自检这几页（逗号分隔的 page id），例如 -Pages "issuing,order-main"。
  # 不传 = 全量（默认永远安全）。交付给用户前必须不带 -Pages 再跑一次全量。
  [string]$Pages = "",
  # 快速模式（2026-09-18 提速剥离）：快速装配 0.2s + 离线化 0.2s 直接更新交付件（用户马上能刷新看到）；
  # 布局/保真体检（~10s）和全量逐页自检（~28s）剥离到【后台】跑，结果写到 <交付件>.gate-report.txt。
  # 报告第一行 = RUNNING / PASS / FAIL。说"做完了"之前必须看到 PASS。
  [switch]$Quick
)
$ErrorActionPreference = 'Stop'
# §2026-11-13 计时如实：秒表从脚本第一行开始，报的是用户真正等待的时间（原来从装配才开始计，漏了读 project-data 的 6~20 秒）
$swAll = [Diagnostics.Stopwatch]::StartNew()
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path $ProjectData)) { Write-Error "project-data 不存在: $ProjectData"; exit 1 }

# 读 _deliverable 路径
# §2026-11-13 提速：禁用 ConvertFrom-Json 整份解析（53MB 要 6~20 秒）。改用 qa\pd-top-field.js 单遍字节扫描，
#   只认顶层键（嵌套同名键/字符串里的同名文字都不会误认），约 0.3 秒；输出为纯 ASCII 的 JSON 字符串，不受控制台编码影响。
if ([string]::IsNullOrEmpty($Out)) {
  $rawField = node (Join-Path $here "qa\pd-top-field.js") $ProjectData "_deliverable"
  if ($LASTEXITCODE -eq 1) { Write-Error "读取 project-data 失败: $ProjectData"; exit 1 }
  $Out = ("" + $rawField).Trim() | ConvertFrom-Json
  if ([string]::IsNullOrEmpty($Out)) {
    Write-Error "project-data 未声明 _deliverable（用户实际打开的离线文件路径）。请先在 project-data 顶部加 `"_deliverable`": `"<绝对路径.html>`""
    exit 1
  }
}
Write-Output "交付件目标 = $Out"

# 0) 原型质量闸（2026-11-30·来源/禁套模板/样板确认/菜单确认/对照报告/单据明细/演示链）——不过不出交付件
node (Join-Path $here "qa\prototype-quality-gate.js") $ProjectData
if ($LASTEXITCODE -ne 0) { Write-Error "原型质量闸未过 —— 不生成交付件，按上面红项补齐（规则见 SKILL.md「原型质量铁律」）"; exit 1 }

# §2026-12-14 上一轮后台体检还在跑就先结束它（根治「连续重建几次，后台体检叠好几轮抢机器、旧结果盖新报告」）。
#   只结束报告第一行 RUNNING … pid=<号> 记的那一个进程及其子进程，且核对它确实是后台体检脚本（防进程号被复用误杀）。
#   自测：node qa\_kill-report-pid.js --self-test（交付总闸已登记）
node (Join-Path $here "qa\_kill-report-pid.js") "$Out.gate-report.txt"

$tmp =Join-Path ([System.IO.Path]::GetTempPath()) ("_deliv_bld_" + (Get-Random) + ".html")

if ($Quick) {
  node (Join-Path $here "qa\assemble-prototype.js") $ProjectData $tmp --fast | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Error "快速装配失败 — 交付件未动"; exit 1 }
  # §2026-11-13 提速：新增项对比只读 project-data + 基线、与交付件无关，装配成功后立刻在旁边并行跑（省 ~1.5 秒），
  #   输出照旧放在最后打印。用 UTF-8 收输出，不受控制台编码影响。离线化失败则掐掉它，和原来"失败就不跑"一致。
  $auditPsi = New-Object Diagnostics.ProcessStartInfo
  $auditPsi.FileName = 'node'
  $auditPsi.Arguments = '"' + (Join-Path $here "qa\added-structure-audit.js") + '" "' + $ProjectData + '"'
  $auditPsi.UseShellExecute = $false; $auditPsi.CreateNoWindow = $true
  $auditPsi.RedirectStandardOutput = $true; $auditPsi.RedirectStandardError = $true
  $auditPsi.StandardOutputEncoding = New-Object Text.UTF8Encoding($false)
  $auditPsi.StandardErrorEncoding = New-Object Text.UTF8Encoding($false)
  $audit = [Diagnostics.Process]::Start($auditPsi)
  $auditOut = $audit.StandardOutput.ReadToEndAsync(); $auditErr = $audit.StandardError.ReadToEndAsync()
  try {
    & (Join-Path $here "make-offline.ps1") -InputHtml $tmp -OutputHtml $Out | Out-Null
  } catch {
    try { $audit.Kill() } catch {}
    throw
  }
  Remove-Item $tmp -ErrorAction SilentlyContinue
  Write-Output ("✅ 交付件已更新（快速模式 {0:N1} 秒，从脚本启动算起）：{1}" -f $swAll.Elapsed.TotalSeconds, $Out)
  # §2026-12-07 用户明令「改一处就只扫那个改动点」：没手动指定范围时，自己算出改了哪几页。
  #   算法在 qa/changed-pages.js（源数据和它旁边的改前基线逐页比，48MB 的项目实测 0.9 秒）。
  #   只有明确算出「就这几页」才用；没有基线、全局配置变了、算不出来，一律留空 = 走全量，宁可多验不少验。
  #   注意：后台那次仍是全量，那是有意的兜底（报告里的 PASS 代表全量通过），不是漏改。
  #   §2026-12-14：基线优先用「上次逐页自检通过时」的快照（<名>.verified-base.json，自检 PASS 时自动写），
  #   没有才退回新增项审计基线；菜单/首页改了不再一律全量，只验改到的菜单项对应页 + 首页（第二行输出 MENU）。
  $autoScope = ""
  $menuChange = $false
  if ([string]::IsNullOrEmpty($Pages)) {
    $cp = Join-Path $here "qa\changed-pages.js"
    if (Test-Path $cp) {
      $cpOut = @(node $cp $ProjectData --menu-flag --smoke 2>$null)
      if ($cpOut.Count -gt 0) { $autoScope = ("" + $cpOut[0]).Trim() }
      $menuChange = ($cpOut.Count -gt 1 -and ("" + $cpOut[1]).Trim() -eq "MENU")
      if ($autoScope -and $autoScope -ne "ALL" -and $autoScope -ne "NONE") { $Pages = $autoScope }
    }
  }

  # §2026-12-07 用户选定「按改动类型分级」，§2026-12-14 改为「体检只查改过的页面」：改什么决定验多少，用户一个词都不用说。
  #   · 只改了某几页的内容，或改了菜单/首页 → 后台只验这几页（changed-pages 算出的页；菜单改动 = 改到的菜单项对应页 + 首页），
  #     另加各系统首页当冒烟页（--smoke），目标 1 分钟内出结果。
  #     以前这类改动直接跳过不验、报告写 SKIPPED，可收工检查只认 PASS，最后还是得补一次全量（上千页十几分钟）；
  #     现在只验改过的页，几十秒出 PASS，通过后这几页记进"上次验过"的基线（qa/changed-pages.js）。
  #   · 改了全局配置（系统/主题/语言等）或没有任何基线 → changed-pages 判 ALL → 全量验（多窗口并行）。
  #   · 和基线比一页都没变 → 不验。
  #   · 用户点导出、推 GitHub、生成 Word → 那几个入口自己强制全验（不在这里）。
  #   · 全量 1028 页这种大检查只在正式交付 / 推送工具包时跑（不带 -Quick 的重建、导出、推送入口），
  #     -Quick 不再"连续增量满 5 次补一次全量"（§2026-12-14 用户要求检查要非常快）：
  #     每次只验改过的页、通过后记进"上次验过"的基线，没验过的改动下次照样会被算出来要验，不会漏。
  $verifyState = "$Out.verify-state.json"
  $skipped = 0
  if (Test-Path $verifyState) {
    try { $skipped = [int]((Get-Content $verifyState -Raw | ConvertFrom-Json).skipped) } catch { $skipped = 0 }
  }
  $needFull = ($autoScope -eq "ALL") -or ([string]::IsNullOrEmpty($Pages) -and $autoScope -ne "NONE")
  # 只验改过的页（页内容改动、菜单/首页改动都走这条）
  $pagesOnly = (-not $needFull) -and (-not [string]::IsNullOrEmpty($Pages))
  $menuOnly = $pagesOnly -and $menuChange

  if ($pagesOnly) {
    $skipped = $skipped + 1
    if ($menuOnly) { Write-Output "   这次改了菜单或首页 → 后台只验相关页（$Pages）" }
    else { Write-Output "   这次只改了页内容 → 后台只验改过的页（$Pages）" }
    Write-Output "   （连续第 $skipped 次只验改过的页；全量逐页检查在正式交付 / 推送时跑）"
    [IO.File]::WriteAllText($verifyState, ("{""skipped"":$skipped,""lastKind"":""pages"",""at"":""" + (Get-Date -Format s) + """}"), (New-Object Text.UTF8Encoding($false)))
  } elseif ($autoScope -eq "NONE") {
    Write-Output "   和上次验过的版本比对：页内容一个都没变 → 不验"
  } else {
    Write-Output "   这次动了全局配置或没有基线 → 全量验"
    [IO.File]::WriteAllText($verifyState, ("{""skipped"":0,""lastKind"":""full"",""at"":""" + (Get-Date -Format s) + """}"), (New-Object Text.UTF8Encoding($false)))
  }
  $report = "$Out.gate-report.txt"
  if ($autoScope -eq "NONE" -and -not $needFull) {
    Write-Output ("✅ 交付件已更新（{0:N1} 秒，内容和上次验过的一致，没开后台体检）" -f $swAll.Elapsed.TotalSeconds)
    exit 0
  }
  # 全量体检 + 全量逐页自检剥离到后台
  Set-Content -Path $report -Value "RUNNING $(Get-Date -Format 'HH:mm:ss')" -Encoding UTF8
  $bg = Join-Path ([System.IO.Path]::GetTempPath()) ("_deliv_bg_" + (Get-Random) + ".ps1")
  $asm = Join-Path $here "qa\assemble-prototype.js"; $vg = Join-Path $here "qa\deliverable-verify-gate.js"; $cpj = Join-Path $here "qa\changed-pages.js"
  # §2026-12-14 本轮检查用时记账：后台体检结束时记一行（收工钩子 _shared/qa/_stop-check-time-budget.js 合计本轮用时，超 2 分钟提示）
  $ctb = Join-Path $here "..\_shared\qa\_stop-check-time-budget.js"
  $tmp2 = Join-Path ([System.IO.Path]::GetTempPath()) ("_deliv_chk_" + (Get-Random) + ".html")
  # 报告第一行带后台进程号：读报告时若是 RUNNING 但该进程已不在 = 后台检查被中断（例如父进程被杀），必须重跑，不能当"还在跑"。
  # §2026-11-13 报告乱码根治：PowerShell 5.1 默认按 GBK 解码 node 的 UTF-8 输出、再按 UTF-8 存盘 = 乱码。
  #   后台脚本第一件事把控制台输出编码设成 UTF-8（node 输出按 UTF-8 解码），报告用 UTF-8 写；
  #   第一行 = 状态 + 时间 + 一句中文结论。verify-gate-health-gate.js 卡死这两条，禁改回。
  $body = @"
[Console]::OutputEncoding = New-Object Text.UTF8Encoding(`$false)
`$OutputEncoding = [Console]::OutputEncoding
`$enc = New-Object Text.UTF8Encoding(`$false)
`$bgT0 = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
[IO.File]::WriteAllText('$report', ('RUNNING ' + (Get-Date -Format 'HH:mm:ss') + ' pid=' + `$PID + ' 后台检查进行中'), `$enc)
`$log = @()
# §2026-12-14 全量装配体检和逐页自检互不依赖（一个查源数据装出来的临时件，一个查交付件），改成同时跑，
#   总时长从两段相加变成取较长的一段。装配体检的输出先写到临时文件，跑完按原顺序放进报告。
#   逐页自检通过后只写"待记"文件（--mark-file），两边都通过才记为已验（changed-pages.js --apply-mark）。
`$aOut = '$tmp2.out.txt'; `$aErr = '$tmp2.err.txt'; `$mk = '$tmp2.mark.json'
`$ap = Start-Process -FilePath 'node' -ArgumentList @('"$asm"', '"$ProjectData"', '"$tmp2"') -NoNewWindow -PassThru -RedirectStandardOutput `$aOut -RedirectStandardError `$aErr
`$null = `$ap.Handle
`$vgArgs = @('$vg', '$Out', '$ProjectData', '--mark-file', `$mk)
if ('$pagesOnly' -eq 'True') { `$vgArgs += @('--pages', '$Pages') }
`$vlog = ((node @vgArgs 2>&1 | ForEach-Object { if (`$_ -is [System.Management.Automation.ErrorRecord]) { "" + `$_.TargetObject } else { "" + `$_ } }) -join "`n"); `$v = `$LASTEXITCODE
`$ap.WaitForExit(); `$a = `$ap.ExitCode
`$alog = ''
foreach (`$f in @(`$aOut, `$aErr)) { if (Test-Path `$f) { `$alog += [IO.File]::ReadAllText(`$f, `$enc) } ; Remove-Item `$f -ErrorAction SilentlyContinue }
`$log += `$alog.TrimEnd(); `$log += `$vlog
Remove-Item '$tmp2' -ErrorAction SilentlyContinue
if (`$a -eq 0 -and `$v -eq 0 -and (Test-Path `$mk)) { `$log += ((node '$cpj' '$ProjectData' --apply-mark `$mk 2>&1) -join "`n") }
Remove-Item `$mk -ErrorAction SilentlyContinue
`$why = @()
if (`$a -ne 0) { `$why += ('全量装配体检未过（退出码 ' + `$a + '）') }
if (`$v -ne 0) { `$why += ('逐页自检未过（退出码 ' + `$v + '）') }
`$st = if (`$why.Count -eq 0) { 'PASS' } else { 'FAIL' }
`$okMsg = if ('$pagesOnly' -eq 'True') { '通过：全量装配体检全绿，改过的页（$Pages）逐页自检全绿（只验改过的页）' } else { '通过：全量体检和逐页自检全绿' }
`$msg = if (`$why.Count -eq 0) { `$okMsg } else { '未通过：' + (`$why -join '；') + '，详见下方日志' }
[IO.File]::WriteAllText('$report', ((`$st + ' ' + (Get-Date -Format 'HH:mm:ss') + ' ' + `$msg), (`$log -join "`n")) -join "`n", `$enc)
if (Test-Path '$ctb') { node '$ctb' --record `$bgT0 ([DateTimeOffset]::Now.ToUnixTimeMilliseconds()) rebuild-deliverable-bg 2>`$null | Out-Null }
Remove-Item `$MyInvocation.MyCommand.Path -ErrorAction SilentlyContinue
"@
  [IO.File]::WriteAllText($bg, $body, (New-Object Text.UTF8Encoding($true)))
  Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',$bg -WindowStyle Hidden
  if ($pagesOnly) { Write-Output "⏳ 全量装配体检 + 改过的页逐页自检已在后台运行，结果：$report" } else { Write-Output "⏳ 全量体检+逐页自检已在后台运行，结果：$report" }
  # 新增项对比（用户铁律「没让做的一个都不许加」）：列出比上次认可版本多出来的结构，必须报给用户
  # （上面已并行启动，这里等它结束并按原样打印输出）
  $audit.WaitForExit()
  $ao = $auditOut.Result; $ae = $auditErr.Result
  if ($ao) { $ao.TrimEnd("`r", "`n") -split "`r?`n" | ForEach-Object { Write-Output $_ } }
  if ($ae) { [Console]::Error.Write($ae) }
  Write-Output ("⏱ 前台总耗时 {0:N1} 秒（从脚本启动到返回；后台体检不计）" -f $swAll.Elapsed.TotalSeconds)
  exit 0
}

# 1) 全量装配（含布局/保真体检闸·不加 --fast）
Write-Output "=== ① 全量装配（含体检闸）==="
node (Join-Path $here "qa\assemble-prototype.js") $ProjectData $tmp
if ($LASTEXITCODE -ne 0) { Write-Error "装配失败/体检未过 — 已拦停，不生成交付件"; exit 1 }

# 2) 离线化到交付件路径
Write-Output "=== ② 离线化 → 交付件 ==="
& (Join-Path $here "make-offline.ps1") -InputHtml $tmp -OutputHtml $Out
Remove-Item $tmp -ErrorAction SilentlyContinue

Write-Output ""
Write-Output "✅ 交付件已重建：$Out"

# 3) 自动跑交付件自检闸（逐页渲染 + 新旧检查）——重建=重建+自检，一步到位
if ([string]::IsNullOrEmpty($Pages)) {
  Write-Output "=== ③ 交付件自检（逐页渲染·全量·在交付件本身里验）==="
  node (Join-Path $here "qa\deliverable-verify-gate.js") $Out $ProjectData
} else {
  Write-Output "=== ③ 交付件自检（增量·只验 $Pages）==="
  node (Join-Path $here "qa\deliverable-verify-gate.js") $Out $ProjectData --pages $Pages
}
if ($LASTEXITCODE -ne 0) {
  Write-Error "交付件自检未过 —— 禁说'做完了'，按上面红项修到全绿"
  exit 1
}
Write-Output "✅ 交付件已重建且逐页自检全绿：$Out"
node (Join-Path $here "qa\added-structure-audit.js") $ProjectData
Write-Output ("⏱ 总耗时 {0:N1} 秒（从脚本启动算起）" -f $swAll.Elapsed.TotalSeconds)
