import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('installer bundles FFmpeg and FFprobe with the matching notices', () => {
  const config = JSON.parse(read('electron-builder.json'));
  const media = config.extraResources.find(resource => resource.from.startsWith('bin/ffmpeg-'));
  assert.ok(media);
  for (const file of ['bin/ffmpeg.exe', 'bin/ffprobe.exe', 'LICENSE', 'README.txt']) {
    assert.ok(media.filter.includes(file), file);
    assert.ok(read('scripts/prepare-release.cjs').includes(media.from + '/' + file), file);
  }
});

test('CI enables real local media regression tests', () => {
  const workflow = read('.github/workflows/ci.yml');
  assert.match(workflow, /- run: npm test\s+env:\s+TEST_REAL_MEDIA: "1"/);
});
