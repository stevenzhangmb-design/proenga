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