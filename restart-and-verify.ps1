# 破妄重启验证 v3：脱离 DSH 进程树（计划任务拉起），端口按「目标路由 200」确认而不是取第一个
$ErrorActionPreference = 'Continue'
$base = 'C:\Users\L1361\Documents\deepseek-harness\default-workspace\plugins\dsh-powang'
$log = Join-Path $base 'restart-verify.log'
function W($m) { Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
W '=== restart-and-verify v3 start ==='
Start-Sleep -Seconds 2

function Get-DshMain {
  Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch 'dsh-desktop-host' -and $_.CommandLine -notmatch 'runner\.js' -and $_.CommandLine -notmatch 'mcp'
  }
}

# 1) 关旧主进程（先优雅、再强制）
$mains = @(Get-DshMain)
if ($mains.Count -gt 0) {
  W ("main pid: " + (($mains | ForEach-Object { $_.ProcessId }) -join ','))
  foreach ($m in $mains) {
    try { (Get-Process -Id $m.ProcessId).CloseMainWindow() | Out-Null } catch { W ('CloseMainWindow failed: ' + $_.Exception.Message) }
  }
  Start-Sleep -Seconds 8
  foreach ($m in @(Get-DshMain)) {
    W ("force stopping " + $m.ProcessId)
    Stop-Process -Id $m.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 4
} else { W 'no dsh main process found' }
W 'old process gone'

# 1.5) 备份 Cookies（welcome 认证故障的现场）
try {
  $src = 'C:\Users\L1361\AppData\Roaming\@deepseek-ai\dsh-desktop\Network'
  $dst = Join-Path $base '_backup\cookies-20261203'
  New-Item -ItemType Directory -Path $dst -Force | Out-Null
  Copy-Item "$src\Cookies" $dst -Force -ErrorAction Stop
  W 'Cookies backed up'
} catch { W ('Cookies backup failed: ' + $_.Exception.Message) }

# 2) 启动新进程
Start-Process -FilePath 'D:\Deepseek Harness\DeepSeek Harness.exe' -WorkingDirectory 'D:\Deepseek Harness'
W 'new process launched'

# 3) 动态找 host 进程和监听端口：
#    ⚠️ v2 的 bug：取 host 的第一个 LISTENING 端口 → 命中 8790 的别的服务，404 空转。
#    v3：遍历该 host 的全部监听端口，用 /__powang/status 返回 ok 且带 dbOk 字段来认。
$deadline = (Get-Date).AddSeconds(180)
$port = 0
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $hostProc = Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" | Where-Object { $_.CommandLine -match 'dsh-desktop-host' } | Select-Object -First 1
  if (-not $hostProc) { continue }
  $hits = netstat -ano | Select-String "LISTENING\s+$($hostProc.ProcessId)\s*$"
  $candidates = @()
  foreach ($hit in $hits) {
    $parts = ($hit.ToString().Trim() -split '\s+')
    if ($parts[1] -match ':(\d+)$') { $candidates += [int]$Matches[1] }
  }
  foreach ($candidate in $candidates) {
    try {
      $r = Invoke-RestMethod -Uri "http://127.0.0.1:$candidate/__powang/status" -TimeoutSec 2
      if ($r.ok -eq $true -and $null -ne $r.dbOk) {
        $port = $candidate
        W ("server up on $port : awake=$($r.awake) dbOk=$($r.dbOk) mode=$($r.mode) projects=$($r.projects) cards=$($r.cards)")
        break
      }
    } catch { W ("host pid $($hostProc.ProcessId) port $candidate not our route: " + $_.Exception.Message) }
  }
  if ($port -gt 0) { break }
}
if ($port -le 0) { W 'SERVER PORT NOT FOUND in 180s'; exit 1 }

# 4) 三个新路由各测一次
try { $w = Invoke-RestMethod -Uri "http://127.0.0.1:$port/__powang/wake" -Method Post -TimeoutSec 10; W ("wake ok: awake=$($w.awake) msg=$($w.message)") } catch { W ('wake failed: ' + $_.Exception.Message) }
try { $sl = Invoke-RestMethod -Uri "http://127.0.0.1:$port/__powang/sleep" -Method Post -TimeoutSec 10; W ("sleep ok: awake=$($sl.awake)") } catch { W ('sleep failed: ' + $_.Exception.Message) }
try { $w2 = Invoke-RestMethod -Uri "http://127.0.0.1:$port/__powang/wake" -Method Post -TimeoutSec 10; W ("re-wake ok: awake=$($w2.awake)") } catch { W ('re-wake failed: ' + $_.Exception.Message) }

# 5) 最终状态
try { $s = Invoke-RestMethod -Uri "http://127.0.0.1:$port/__powang/status" -TimeoutSec 5; W ("final: awake=$($s.awake) mode=$($s.mode) dbOk=$($s.dbOk) vectors=$($s.vectors)") } catch { W ('final failed: ' + $_.Exception.Message) }
W '=== done ==='

