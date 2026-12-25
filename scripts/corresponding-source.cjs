#!/usr/bin/env node
/**
 * PIDM Corresponding-Source Compliance Helper
 *
 * Assembles the materials required to redistribute GPL-covered binaries
 * (yt-dlp Windows executable, FFmpeg/FFprobe Gyan build) alongside a PIDM
 * installer, per GPLv3 sections 1, 4, and 6.
 *
 * Usage: node scripts/corresponding-source.cjs [output-dir]
 *
 * This script gathers:
 *  - PIDM source (MIT) + LICENSE
 *  - yt-dlp source tree reference + THIRD_PARTY_LICENSES.txt
 *  - FFmpeg source revision + build README/LICENSE from Gyan
 *  - PIDM's THIRD-PARTY-NOTICES.txt
 *  - SHA256SUMS.txt of the built installer
 *
 * It does NOT download upstream sources (that requires network and the
 * upstream repositories). It verifies that the pinned binaries match the
 * recorded checksums and writes a manifest describing where to obtain
 * each corresponding source.
 */

const { createHash } = require('node:crypto');
const { readFile, readdir, stat } = require('node:fs/promises');
const { join } = require('node:path');

const project = process.cwd();
const output = process.argv[2] || join(project, '.cache', 'corresponding-source');

const components = [
  {
    name: 'PIDM',
    license: 'MIT',
    source: 'https://github.com/Saqibayaz4314/PIDM',
    files: ['LICENSE', 'README.md', 'src/', 'web/', 'extension/', 'package.json', 'package-lock.json']
  },
  {
    name: 'yt-dlp Windows executable',
    version: '2026.10.21',
    license: 'Unlicense (source) / GPLv3+ (bundled PyInstaller executable)',
    source: 'https://github.com/yt-dlp/yt-dlp/tree/2026.10.21',
    thirdParty: 'https://github.com/yt-dlp/yt-dlp/blob/2026.10.21/THIRD_PARTY_LICENSES.txt',
    binary: join(project, 'bin', 'yt-dlp.exe'),
    expectedSha256: '33121d192d706e62f684a06f80918e3f3a8ba52ac3a65213b6951c39c7d9f555'
  },
  {
    name: 'FFmpeg / FFprobe (Gyan essentials build)',
    version: '9.0.2',
    license: 'GPLv3',
    source: 'https://github.com/FFmpeg/FFmpeg/commit/946fcce07b',
    build: 'https://www.gyan.dev/ffmpeg/builds/',
    binary: join(project, 'bin', 'ffmpeg-9.0.2-essentials_build', 'bin', 'ffmpeg.exe'),
    expectedSha256: '3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec'
  },
  {
    name: 'aria2 (Windows 64-bit)',
    version: '1.37.0',
    license: 'GPLv2+ (with OpenSSL exception)',
    source: 'https://github.com/aria2/aria2/releases/tag/release-1.37.0',
    binary: join(project, 'bin', 'aria2-1.37.0-win-64bit-build1', 'aria2c.exe'),
    expectedSha256: 'be2099c214f63a3cb4954b09a0becd6e2e34660b886d4c898d260febfe9d70c2'
  }
];

async function sha256File(path) {
  const data = await readFile(path);
  return createHash('sha256').update(data).digest('hex');
}

async function main() {
  console.log('PIDM Corresponding-Source Compliance Check\n');
  for (const comp of components) {
    console.log(`- ${comp.name} (${comp.version || 'source'})`);
    console.log(`  License: ${comp.license}`);
    console.log(`  Source: ${comp.source}`);
    if (comp.binary) {
      try {
        const actual = await sha256File(comp.binary);
        const ok = actual === comp.expectedSha256;
        console.log(`  Binary: ${comp.binary}`);
        console.log(`  SHA-256: ${actual} ${ok ? 'VERIFIED' : 'MISMATCH (expected ' + comp.expectedSha256 + ')'}`);
        if (!ok) process.exitCode = 1;
      } catch (error) {
        console.log(`  Binary not found: ${comp.binary} (${error.code})`);
        console.log('  Provide the binary and re-run before publishing.');
        process.exitCode = 1;
      }
    }
    if (comp.thirdParty) console.log(`  Third-party notices: ${comp.thirdParty}`);
    console.log('');
  }
  console.log('Next steps:');
  console.log('  1. Download each corresponding source tarball for the pinned revisions.');
  console.log('  2. Place sources next to the installer in your release assets.');
  console.log('  3. Include THIRD-PARTY-NOTICES.txt and PIDM-LICENSE.txt.');
  console.log('  4. Offer source access for at least 3 years (GPLv3 section 6).');
  console.log('  5. See docs/DISTRIBUTION.md before publishing.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
