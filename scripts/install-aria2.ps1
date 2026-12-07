$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$directory = Join-Path $project 'bin'
$expected = '67d015301eef0b612191212d564c5bb0a14b5b9c4796b76454276a4d28d9b288'
$archive = Join-Path $directory 'aria2-1.37.0-win-64bit-build1.zip'
$executable = Join-Path $directory 'aria2-1.37.0-win-64bit-build1\aria2c.exe'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
if (-not (Test-Path -LiteralPath $archive)) {
  & curl.exe -4 -L --fail --silent --show-error --connect-timeout 30 --speed-time 30 --speed-limit 1024 --retry 5 --retry-delay 5 --output "$archive.download" 'https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip'
  if ($LASTEXITCODE -ne 0) { throw 'aria2 download failed' }
  Move-Item -LiteralPath "$archive.download" -Destination $archive -Force
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'aria2 archive checksum mismatch' }
$installed = (Test-Path -LiteralPath $executable) -and (Get-Item -LiteralPath $executable).Length -gt 0
if (-not $installed) {
  Expand-Archive -LiteralPath $archive -DestinationPath $directory -Force
}
if ((Get-Item -LiteralPath $executable).Length -eq 0) { throw 'aria2 extracted an empty binary' }
$version = & $executable --version 2>&1 | Select-Object -First 1
if ($LASTEXITCODE -ne 0 -or -not ("$version" -match 'aria2 version')) { throw 'aria2 verification failed' }
Write-Host 'aria2 1.37.0 installed from the SHA-256-verified official release on GitHub.'
