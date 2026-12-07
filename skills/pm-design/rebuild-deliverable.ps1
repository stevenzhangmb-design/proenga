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

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("_deliv_bld_" + (Get-Random) + ".html")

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
  $autoScope = ""
  if ([string]::IsNullOrEmpty($Pages)) {
    $cp = Join-Path $here "qa\changed-pages.js"
    if (Test-Path $cp) {
      $autoScope = (node $cp $ProjectData 2>$null | Select-Object -First 1)
      if ($autoScope -and $autoScope -ne "ALL" -and $autoScope -ne "NONE") { $Pages = $autoScope }
    }
  }

  # §2026-12-07 用户选定「按改动类型分级」：改什么决定验不验，用户一个词都不用说。
  #   · 只改了某几页的内容（字段、文案、列、按钮）→ 不验，直接给用户看。
  #     为什么敢不验：这些页是装配器按配置拼出来的，不是手写的，配置写错会在装配时当场报错，
  #     不会悄悄生成一个坏页；真渲染成空白用户打开一眼就看见。
  #   · 改了全局配置（主题/导航/系统/语言）或没有改前基线 → changed-pages 判 ALL → 全验。
  #   · 用户点导出、推 GitHub、生成 Word → 那几个入口自己强制全验（不在这里）。
  #   · 连着跳过 $SkipLimit 次没验过 → 这次强制全验，防止一路跳到底。
  $verifyState = "$Out.verify-state.json"
  $skipLimit = 5
  $skipped = 0
  if (Test-Path $verifyState) {
    try { $skipped = [int]((Get-Content $verifyState -Raw | ConvertFrom-Json).skipped) } catch { $skipped = 0 }
  }
  $needFull = ($autoScope -eq "ALL") -or ($skipped -ge $skipLimit)
  $pageOnly = (-not $needFull) -and ($autoScope -and $autoScope -ne "NONE")

  if ($pageOnly) {
    $skipped = $skipped + 1
    Write-Output "   这次只改了页内容（$Pages）→ 不验，直接给你看（连续第 $skipped 次；满 $skipLimit 次会自动补验一次）"
    [IO.File]::WriteAllText($verifyState, ("{""skipped"":$skipped,""lastKind"":""page-only"",""at"":""" + (Get-Date -Format s) + """}"), (New-Object Text.UTF8Encoding($false)))
  } elseif ($autoScope -eq "NONE") {
    Write-Output "   和改前基线比对：页内容一个都没变 → 不验"
  } else {
    if ($skipped -ge $skipLimit) { Write-Output "   已连续 $skipped 次没验过 → 这次补一次全量" }
    else { Write-Output "   这次动了全局配置或没有改前基线 → 全量验" }
    [IO.File]::WriteAllText($verifyState, ("{""skipped"":0,""lastKind"":""full"",""at"":""" + (Get-Date -Format s) + """}"), (New-Object Text.UTF8Encoding($false)))
  }
  # §2026-12-07 分级：只改了页内容就连后台这次也不跑——否则「不验」只是不等它，机器照样在转。
  #   报告里写清楚这次为什么没验、下次什么时候会补，别让人以为 PASS 了。
  $report = "$Out.gate-report.txt"
  if ($pageOnly) {
    Set-Content -Path $report -Value ("SKIPPED $(Get-Date -Format 'HH:mm:ss') 这次只改了页内容（$Pages），按分级规则没有验证。`n" +
      "这不是 PASS：连续第 $skipped 次跳过，满 $skipLimit 次会自动补一次全量；`n" +
      "点导出 / 推送 / 生成 Word 时会强制全量验证；`n" +
      "想现在就验：node qa\deliverable-verify-gate.js `"$Out`" `"$ProjectData`"") -Encoding UTF8
    Write-Output ("✅ 交付件已更新（{0:N1} 秒，未验证——见 {1}）" -f $swAll.Elapsed.TotalSeconds, (Split-Path $report -Leaf))
    exit 0
  }
  # 全量体检 + 全量逐页自检剥离到后台
  Set-Content -Path $report -Value "RUNNING $(Get-Date -Format 'HH:mm:ss')" -Encoding UTF8
  $bg = Join-Path ([System.IO.Path]::GetTempPath()) ("_deliv_bg_" + (Get-Random) + ".ps1")
  $asm = Join-Path $here "qa\assemble-prototype.js"; $vg = Join-Path $here "qa\deliverable-verify-gate.js"
  $tmp2 = Join-Path ([System.IO.Path]::GetTempPath()) ("_deliv_chk_" + (Get-Random) + ".html")
  # 报告第一行带后台进程号：读报告时若是 RUNNING 但该进程已不在 = 后台检查被中断（例如父进程被杀），必须重跑，不能当"还在跑"。
  # §2026-11-13 报告乱码根治：PowerShell 5.1 默认按 GBK 解码 node 的 UTF-8 输出、再按 UTF-8 存盘 = 乱码。
  #   后台脚本第一件事把控制台输出编码设成 UTF-8（node 输出按 UTF-8 解码），报告用 UTF-8 写；
  #   第一行 = 状态 + 时间 + 一句中文结论。verify-gate-health-gate.js 卡死这两条，禁改回。
  $body = @"
[Console]::OutputEncoding = New-Object Text.UTF8Encoding(`$false)
`$OutputEncoding = [Console]::OutputEncoding
`$enc = New-Object Text.UTF8Encoding(`$false)
[IO.File]::WriteAllText('$report', ('RUNNING ' + (Get-Date -Format 'HH:mm:ss') + ' pid=' + `$PID + ' 后台检查进行中'), `$enc)
`$log = @()
`$log += ((node '$asm' '$ProjectData' '$tmp2' 2>&1 | ForEach-Object { if (`$_ -is [System.Management.Automation.ErrorRecord]) { "" + `$_.TargetObject } else { "" + `$_ } }) -join "`n"); `$a = `$LASTEXITCODE
Remove-Item '$tmp2' -ErrorAction SilentlyContinue
`$log += ((node '$vg' '$Out' '$ProjectData' 2>&1 | ForEach-Object { if (`$_ -is [System.Management.Automation.ErrorRecord]) { "" + `$_.TargetObject } else { "" + `$_ } }) -join "`n"); `$v = `$LASTEXITCODE
`$why = @()
if (`$a -ne 0) { `$why += ('全量装配体检未过（退出码 ' + `$a + '）') }
if (`$v -ne 0) { `$why += ('逐页自检未过（退出码 ' + `$v + '）') }
`$st = if (`$why.Count -eq 0) { 'PASS' } else { 'FAIL' }
`$msg = if (`$why.Count -eq 0) { '通过：全量体检和逐页自检全绿' } else { '未通过：' + (`$why -join '；') + '，详见下方日志' }
[IO.File]::WriteAllText('$report', ((`$st + ' ' + (Get-Date -Format 'HH:mm:ss') + ' ' + `$msg), (`$log -join "`n")) -join "`n", `$enc)
Remove-Item `$MyInvocation.MyCommand.Path -ErrorAction SilentlyContinue
"@
  [IO.File]::WriteAllText($bg, $body, (New-Object Text.UTF8Encoding($true)))
  Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',$bg -WindowStyle Hidden
  Write-Output "⏳ 全量体检+逐页自检已在后台运行（约 40 秒），结果：$report"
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
