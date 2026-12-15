$ErrorActionPreference = "Continue"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$listFile = Join-Path $here "manuals.txt"
$checker  = Join-Path $here "check-manual.js"
if (-not (Test-Path $listFile)) { exit 0 }

# 2026-12-15 根治「定时任务每天跑，其实一条都没查」：
#   原来这里对「登记了、但文件找不到」的行是 continue 掉、一声不吭。
#   实际发生过的事：手册移到了子目录，manuals.txt 还写着老路径，于是计划任务
#   每天 10:00 照常跑、照常“成功”，可一份手册都没体检，没有任何人知道。
#   现在改成：注释和空行照跳；登记了却找不到的，记下来，最后统一写一张待办，
#   放在登记表旁边（手册目录不一定存在，所以不往那里写）。全都找得到就把旧待办删掉。
$missing = New-Object System.Collections.ArrayList
$lineNo = 0
$encBom = New-Object Text.UTF8Encoding($false)
$listTodo = Join-Path $here "登记表指向的文件不存在.待办.md"

foreach ($line in (Get-Content $listFile -Encoding UTF8)) {
  $lineNo++
  $p = $line.Trim()
  if (-not $p -or $p.StartsWith("#")) { continue }
  if (-not (Test-Path $p)) { [void]$missing.Add("第 " + $lineNo + " 行：" + $p); continue }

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

# 登记表里有找不到的文件 → 写一张待办放在登记表旁边；全都找得到 → 清掉旧的
if ($missing.Count -gt 0) {
  $body = "# 手册体检：登记表指向的文件不存在" + "`n`n" +
          "时间：" + (Get-Date -Format "yyyy-MM-dd HH:mm") + "`n`n" +
          "下面这几行登记在 ``manuals.txt`` 里，但文件找不到。**这几份手册这次一条都没体检。**" + "`n`n" +
          "``````" + "`n" + ($missing -join "`n") + "`n" + "``````" + "`n`n" +
          "处理：把 ``" + $listFile + "`` 里这几行的路径改对，或者删掉不再体检的那几行。" + "`n`n" +
          "改完后手动跑一次确认：`n`n    powershell -NoProfile -ExecutionPolicy Bypass -File `"" + (Join-Path $here 'run-manual-check.ps1') + "`"`n"
  [IO.File]::WriteAllText($listTodo, $body, $encBom)
  Write-Output ("❌ 登记表里有 " + $missing.Count + " 行指向的文件不存在，已写待办：" + $listTodo)
  exit 1
} else {
  if (Test-Path $listTodo) { Remove-Item $listTodo -Force }
}