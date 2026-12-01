const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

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

    // Use PowerShell Compress-Archive for standard zip creation
    execSync(`powershell -NoProfile -Command "Compress-Archive -Path '${tempDir}\\*' -DestinationPath '${zipPath}' -Force"`);
    console.log(`Created ${path.basename(zipPath)} (${(fs.statSync(zipPath).size / 1024).toFixed(1)} KB)`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// Build Chrome / Chromium extension zip
zipDirectory(extensionDir, path.join(releaseDir, 'pidm-extension-chromium.zip'));

// Build Firefox extension zip
zipDirectory(extensionDir, path.join(releaseDir, 'pidm-extension-firefox.zip'), 'manifest.firefox.json');
