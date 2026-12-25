$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$directory = Join-Path $project 'bin'
$expected = '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba'
$archive = Join-Path $directory 'ffmpeg-9.0.2-essentials_build.zip'
$executable = Join-Path $directory 'ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe'
$probe = Join-Path (Split-Path -Parent $executable) 'ffprobe.exe'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
if (-not (Test-Path -LiteralPath $archive)) {
  & curl.exe -4 -L --fail --silent --show-error --connect-timeout 30 --speed-time 30 --speed-limit 1024 --retry 5 --retry-delay 5 --output "$archive.download" 'https://github.com/GyanD/codexffmpeg/releases/download/9.0.2/ffmpeg-9.0.2-essentials_build.zip'
  if ($LASTEXITCODE -ne 0) { throw 'FFmpeg download failed' }
  Move-Item -LiteralPath "$archive.download" -Destination $archive -Force
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'FFmpeg archive checksum mismatch' }
$installed = (Test-Path -LiteralPath $executable) -and (Get-Item -LiteralPath $executable).Length -gt 0
if (-not $installed -or -not (Test-Path -LiteralPath $probe) -or (Get-Item -LiteralPath $probe).Length -eq 0) {
  Expand-Archive -LiteralPath $archive -DestinationPath $directory -Force
}
if ((Get-Item -LiteralPath $executable).Length -eq 0) { throw 'FFmpeg extracted an empty binary' }
$version = & $executable -version 2>&1 | Select-Object -First 1
if ($LASTEXITCODE -ne 0 -or -not ("$version" -match 'ffmpeg version')) { throw 'FFmpeg verification failed' }
$probeVersion = & $probe -version 2>&1 | Select-Object -First 1
if ($LASTEXITCODE -ne 0 -or -not ("$probeVersion" -match 'ffprobe version')) { throw 'FFprobe verification failed' }
Write-Host 'FFmpeg 9.0.2 installed from the SHA-256-verified Gyan build published on GitHub.'
