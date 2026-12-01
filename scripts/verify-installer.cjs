const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const installerPath = path.resolve(__dirname, '..', 'release', 'PIDM-Setup-0.3.0-x64.exe');
if (!fs.existsSync(installerPath)) {
  console.error('Installer not found at:', installerPath);
  process.exit(1);
}

const stats = fs.statSync(installerPath);
const fileBuffer = fs.readFileSync(installerPath);
const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

const result = {
  installerPath,
  sizeBytes: stats.size,
  sizeMB: (stats.size / (1024 * 1024)).toFixed(2) + ' MB',
  lastModified: stats.mtime.toISOString(),
  sha256: hash
};

console.log(JSON.stringify(result, null, 2));

// Update SHA256SUMS.txt
fs.writeFileSync(path.resolve(__dirname, '..', 'release', 'SHA256SUMS.txt'), `${hash} *PIDM-Setup-0.3.0-x64.exe\n`);
