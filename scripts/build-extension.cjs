const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const extensionDir = path.join(root, 'extension');
const releaseDir = path.join(root, 'release');

if (!fs.existsSync(releaseDir)) fs.mkdirSync(releaseDir, { recursive: true });

function zipDirectory(sourceDir, zipPath, manifestOverride) {
  const tempDir = path.join(releaseDir, `temp-ext-${Date.now()}`);
  fs.mkdirSync(tempDir, { recursive: true });

  try {
    // Copy all extension files
    fs.cpSync(sourceDir, tempDir, { recursive: true });
    if (manifestOverride) {
      fs.copyFileSync(path.join(sourceDir, manifestOverride), path.join(tempDir, 'manifest.json'));
    }
    // Remove extra manifests from zip
    if (fs.existsSync(path.join(tempDir, 'manifest.firefox.json'))) {
      fs.rmSync(path.join(tempDir, 'manifest.firefox.json'));
    }

    if (fs.existsSync(zipPath)) fs.rmSync(zipPath);

    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', 'Compress-Archive -Path (Join-Path $env:PIDM_EXT_SRC "*") -DestinationPath $env:PIDM_EXT_ZIP -Force'],
      { env: { ...process.env, PIDM_EXT_SRC: tempDir, PIDM_EXT_ZIP: zipPath }, windowsHide: true }
    );
    console.log(`Created ${path.basename(zipPath)} (${(fs.statSync(zipPath).size / 1024).toFixed(1)} KB)`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// Build Chrome / Chromium extension zip
zipDirectory(extensionDir, path.join(releaseDir, 'pidm-extension-chromium.zip'));

// Build Firefox extension zip
zipDirectory(extensionDir, path.join(releaseDir, 'pidm-extension-firefox.zip'), 'manifest.firefox.json');
