const { accessSync, constants, copyFileSync } = require('node:fs');
const { join } = require('node:path');
const project = join(__dirname, '..');
copyFileSync(join(project, 'LICENSE'), join(project, 'distribution', 'PIDM-LICENSE.txt'));
const required = [
  'node_modules/electron/dist/electron.exe',
  'bin/yt-dlp.exe',
  'bin/ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe',
  'bin/ffmpeg-9.0.2-essentials_build/bin/ffprobe.exe',
  'bin/ffmpeg-9.0.2-essentials_build/README.txt',
  'bin/ffmpeg-9.0.2-essentials_build/LICENSE',
  'bin/aria2-1.37.0-win-64bit-build1/aria2c.exe',
  'bin/aria2-1.37.0-win-64bit-build1/COPYING',
  'tools/pidm_downloader.py',
  'extension/content.js',
  'extension/popup.html',
  'extension/popup.js',
  'extension/options.html',
  'distribution/installer.nsh',
  'distribution/native-messaging/com.personaldownloader.pidm.json',
  'distribution/native-messaging/com.personaldownloader.pidm.firefox.json',
  'assets/pidm.ico',
  'assets/pidm-256.png',
  'distribution/START-HERE.txt',
  'distribution/THIRD-PARTY-NOTICES.txt'
];
for (const file of required) accessSync(join(project, file), constants.R_OK);
process.stdout.write('Installer resources verified.\n');
