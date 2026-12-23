# A fake computer-use executor for the E2E: speaks the executor's wire (one JSON per line each way) and touches nothing
# (no screen, no mouse, no keyboard). Every op it receives is appended to the file named by TETHER_FAKE_EXECUTOR_LOG.
# While the file named by TETHER_FAKE_EXECUTOR_PERSON exists, `input` says the person's hands are on the machine now.
$log = $env:TETHER_FAKE_EXECUTOR_LOG
$person = $env:TETHER_FAKE_EXECUTOR_PERSON
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ($line.Trim().Length -eq 0) { continue }
  $req = $line | ConvertFrom-Json
  if ($log) { Add-Content -LiteralPath $log -Value $req.op -Encoding ascii }
  if ($req.op -eq 'input') {
    $idle = $null
    if ($person -and (Test-Path -LiteralPath $person)) { $idle = 0 }
    $res = @{ hook = 'fake'; idleMs = $idle }
  }
  elseif ($req.op -eq 'displays') {
    $res = @{
      monitors = @(@{ index = 0; primary = $true; x = 0; y = 0; w = 1920; h = 1080; workArea = @{ x = 0; y = 0; w = 1920; h = 1040 }; dpi = 96; scale = 1; logicalW = 1920; logicalH = 1080 })
      virtual = @{ x = 0; y = 0; w = 1920; h = 1080 }
      dpiAwareness = 'PerMonitorV2'
    }
  }
  else { $res = @{} }
  $out = @{ id = $req.id; ok = $true; result = $res; ms = 0.1 } | ConvertTo-Json -Compress -Depth 5
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
}
