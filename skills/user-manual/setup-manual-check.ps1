#Requires -Version 5.1
<#
  手册体检 · 定时任务安装器（2026-12-07 用户明令：周一到周五早上 10:00 自动跑）
  ----------------------------------------------------------------------
  做什么：
    在 Windows 计划任务里登记一条，周一到周五 10:00 自动给登记过的手册做一次体检。
    全对上 → 悄悄更新手册头部的「最后验证日期」，不打扰人。
    有对不上 → 在手册旁边写一张待办（<手册名>.待办.md），人一打开目录就看得见。

  用法：
    .\setup-manual-check.ps1                     装上（默认周一到周五 10:00）
    .\setup-manual-check.ps1 -Time 09:30         换个时间
    .\setup-manual-check.ps1 -Remove             卸掉
    .\setup-manual-check.ps1 -RunNow             立刻跑一次看看效果（不装任务）

  要体检哪些手册：读 <本目录>\manuals.txt，每行一个 .steps.json 的绝对路径。
  第一次用：把同目录的 manuals.example.txt 复制成 manuals.txt，再按你自己的路径改。
  没有这个文件就什么都不做（不瞎猜要体检谁）。
#>
param(
  [string]$Time = "10:00",
  [switch]$Remove,
  [switch]$RunNow
)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$taskName = "Proenga-手册体检"
$listFile = Join-Path $here "manuals.txt"
$runner   = Join-Path $here "run-manual-check.ps1"

if ($Remove) {
  try { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false; Write-Output "已卸掉定时任务：$taskName" }
  catch { Write-Output "没装过这个任务，无需卸载" }
  exit 0
}

# 跑一轮的脚本：逐份体检，按结果写「最后验证日期」或待办
$runnerBody = @'
$ErrorActionPreference = "Continue"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$listFile = Join-Path $here "manuals.txt"
$checker  = Join-Path $here "check-manual.js"
if (-not (Test-Path $listFile)) { exit 0 }

foreach ($line in (Get-Content $listFile -Encoding UTF8)) {
  $p = $line.Trim()
  if (-not $p -or $p.StartsWith("#") -or -not (Test-Path $p)) { continue }

  $out = (node $checker $p 2>&1 | Out-String)
  $bad = ($LASTEXITCODE -ne 0)
  $dir = Split-Path $p -Parent
  $base = [IO.Path]::GetFileNameWithoutExtension([IO.Path]::GetFileNameWithoutExtension($p))
  $todo = Join-Path $dir ($base + ".待办.md")
  $enc = New-Object Text.UTF8Encoding($false)

  if ($bad) {
    # 有对不上 → 写一张待办放在手册旁边，人打开目录就看得见
    $body = "# " + $base + " 体检没过`n`n" +
            "时间：" + (Get-Date -Format "yyyy-MM-dd HH:mm") + "`n`n" +
            "下面这几处，手册里的说法和实际对不上，需要更新手册（文字和截图）：`n`n" +
            "``````" + "`n" + $out.Trim() + "`n" + "``````" + "`n`n" +
            "改完后手动再跑一次确认：`n`n    node `"" + $checker + "`" `"" + $p + "`"`n"
    [IO.File]::WriteAllText($todo, $body, $enc)
  } else {
    # 全对上 → 清掉旧待办，并在手册头部记一笔最后验证日期
    if (Test-Path $todo) { Remove-Item $todo -Force }
    $mdName = (Get-Content $p -Raw -Encoding UTF8 | ConvertFrom-Json).手册
    if ($mdName) {
      $md = Join-Path $dir $mdName
      if (Test-Path $md) {
        $txt = Get-Content $md -Raw -Encoding UTF8
        $stamp = "> 最后验证：" + (Get-Date -Format "yyyy-MM-dd") + "（自动体检通过）"
        if ($txt -match "(?m)^> 最后验证：.*$") {
          $txt = $txt -replace "(?m)^> 最后验证：.*$", $stamp
        } else {
          # -replace 不支持「只替换第 1 处」那个参数（2026-12-09 踩到），所以手工只改第一行标题
          $lines = $txt -split "`r?`n"
          for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match "^# ") { $lines[$i] = $lines[$i] + "`n`n" + $stamp; break }
          }
          $txt = $lines -join "`n"
        }
        [IO.File]::WriteAllText($md, $txt, $enc)
      }
    }
  }
}
'@
[IO.File]::WriteAllText($runner, $runnerBody, (New-Object Text.UTF8Encoding($true)))

if (-not (Test-Path $listFile)) {
  [IO.File]::WriteAllText($listFile,
    "# 每行一个手册定义文件（.steps.json）的绝对路径，# 开头的行会跳过`r`n",
    (New-Object Text.UTF8Encoding($false)))
  Write-Output "已建清单文件：$listFile（现在是空的，把要体检的手册路径加进去）"
}

if ($RunNow) {
  Write-Output "立刻跑一次……"
  & powershell -NoProfile -ExecutionPolicy Bypass -File $runner
  Write-Output "跑完了。有问题会在手册旁边留一张 <手册名>.待办.md"
  exit 0
}

$action  = New-ScheduledTaskAction -Execute "powershell.exe" `
             -Argument ("-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`"")
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At $Time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd `
             -ExecutionTimeLimit (New-TimeSpan -Hours 1)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Settings $settings -Description "周一到周五给登记的操作手册做一次体检，对不上就在手册旁边留待办" -Force | Out-Null

Write-Output "✅ 已登记定时任务：$taskName"
Write-Output "   周一到周五 $Time 自动跑"
Write-Output "   体检名单：$listFile"
Write-Output "   结果：全对上就更新手册头部的「最后验证」日期；有对不上就在手册旁边留 <手册名>.待办.md"
Write-Output "   立刻试跑：.\setup-manual-check.ps1 -RunNow    卸掉：.\setup-manual-check.ps1 -Remove"
