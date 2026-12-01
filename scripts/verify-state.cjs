// Final-audit A5: database and state consistency (Phase 9). Engine-level,
// pure-node harness — no UI. Verifies: restart persistence of records,
// segments, categories, queue assignments, scheduler tasks, settings and
// analytics; crash recovery through a real child-process kill; interrupted and
// corrupt state files (quarantine with backup, never silent data loss);
// duplicate records; deleted downloads (records + parts, file preserved);
// deleted/renamed categories; queue updates; and the downloadDir migration.

const { mkdtemp, mkdir, readFile, writeFile, readdir, rm, stat } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { createServer } = require('node:http');
const { createHash, randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawn } = require('node:child_process');

const checks = [];
const results = {};
let failures = 0;
const record = (name, ok, detail = '') => {
  checks.push(name);
  results[name] = ok;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const tempRoot = label => mkdtemp(join(tmpdir(), 'pidm-state-' + label + '-'));

const FIXTURE_BYTES = 2 * 1024 * 1024;
const FIXTURE_RATE = 400 * 1024; // aggregate bytes/sec across all connections
let fixtureHash = null;

function pattern(size, seed) {
  const buffer = Buffer.alloc(size);
  for (let index = 0; index < size; index++) buffer[index] = (index * seed + seed) % 251;
  return buffer;
}

function startFixture() {
  const buffer = pattern(FIXTURE_BYTES, 7);
  fixtureHash = createHash('sha256').update(buffer).digest('hex');
  const etag = '"' + fixtureHash.slice(0, 24) + '"';
  const lastModified = 'Tue, 15 Nov 2023 08:12:31 GMT';
  return new Promise(resolve => {
    const pending = new Set();
    let tokens = 0;
    const tickMs = 20;
    const tokensPerTick = Math.floor(FIXTURE_RATE * tickMs / 1000);
    setInterval(() => {
      tokens = Math.min(tokens + tokensPerTick, 64 * 1024);
      for (const entry of [...pending]) {
        if (tokens <= 0) break;
        if (entry.offset >= entry.body.length) {
          pending.delete(entry);
          if (!entry.response.writableEnded) entry.response.end();
          continue;
        }
        const size = Math.min(tokens, entry.body.length - entry.offset, 16 * 1024);
        entry.response.write(entry.body.subarray(entry.offset, entry.offset + size));
        entry.offset += size;
        tokens -= size;
        if (entry.offset >= entry.body.length) {
          pending.delete(entry);
          if (!entry.response.writableEnded) entry.response.end();
        }
      }
    }, tickMs).unref();
    const server = createServer((request, response) => {
      if (request.url !== '/file.bin') {
        response.writeHead(404, { 'Content-Type': 'text/plain' });
        return response.end('missing');
      }
      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
      const start = match ? Number(match[1]) : 0;
      const end = match ? Math.min(Number(match[2]), buffer.length - 1) : buffer.length - 1;
      if (start >= buffer.length || end < start) {
        response.writeHead(416, { 'Content-Range': `bytes */${buffer.length}` });
        return response.end();
      }
      const body = buffer.subarray(start, end + 1);
      response.writeHead(match ? 206 : 200, {
        'Content-Length': body.length,
        'Content-Type': 'application/octet-stream',
        'ETag': etag,
        'Last-Modified': lastModified,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        ...(match ? { 'Content-Range': `bytes ${start}-${end}/${buffer.length}` } : {})
      });
      if (request.method === 'HEAD') return response.end();
      const entry = { response, body, offset: 0 };
      pending.add(entry);
      response.on('close', () => pending.delete(entry));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function waitFor(expression, timeoutMs = 60000, stepMs = 25) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await expression();
    if (value) return value;
    await delay(stepMs);
  }
  throw new Error('waitFor timed out');
}

const hashFile = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const listCorrupt = async root => (await readdir(root)).filter(name => name.includes('.corrupt-'));
const corruptBackups = async (root, name) => (await listCorrupt(root)).filter(file => file.startsWith(name + '.corrupt-'));
const findJob = (manager, name) => manager.list().find(job => job.name === name);

async function loadManager(root) {
  const { DownloadManager } = await import('../src/downloads.js');
  const manager = new DownloadManager(root, null, { notifyInterval: 50 });
  await manager.init();
  return manager;
}

function legacyRecord(name, extra = {}) {
  return {
    id: randomUUID(), url: 'http://example.test/' + name, name, status: 'completed', total: 100, received: 100,
    error: null, detail: null, mode: 'auto', quality: null, segmentsRequested: 4, queue: 'main', priority: 0,
    category: null, startAt: null, createdAt: 1, startedAt: 2, completedAt: 3, parts: [], usePython: false, ...extra
  };
}

function runCrashWorker(root, baseUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(__dirname, 'verify-state-crash.cjs'), root, baseUrl], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', code => resolve({ code, stderr: stderr.trim() }));
  });
}

async function main() {
  const { DownloadManager } = await import('../src/downloads.js');
  const fixture = await startFixture();
  const base = `http://127.0.0.1:${fixture.address().port}`;
  const roots = [];

  try {
    /* ---------- section 1: restart persistence ---------- */
    const restartRoot = await tempRoot('restart');
    roots.push(restartRoot);
    let manager = await loadManager(restartRoot);

    const aId = await manager.add(base + '/file.bin', 'a.bin', 4);
    await waitFor(() => findJob(manager, 'a.bin')?.status === 'completed');
    const a = findJob(manager, 'a.bin');
    record('restart.completedRecord', a.status === 'completed' && a.total === FIXTURE_BYTES && a.received === FIXTURE_BYTES);
    record('restart.completedFileExists', existsSync(a.path), a.path);

    const bId = await manager.add(base + '/file.bin', 'b.bin', 4);
    await waitFor(() => (findJob(manager, 'b.bin')?.received ?? 0) > 100 * 1024);
    await manager.pause(bId);
    const bPaused = findJob(manager, 'b.bin');
    record('restart.pausedMidTransfer', bPaused.status === 'paused' && bPaused.received > 0, `received=${bPaused.received}`);

    const cId = await manager.add(base + '/missing.bin', 'c.bin', 4);
    await waitFor(() => findJob(manager, 'c.bin')?.status === 'failed');
    record('restart.failedRecord', Boolean(findJob(manager, 'c.bin').error));

    await manager.add(base + '/file.bin', 'd.bin', 6, 'auto', { paused: true, queue: 'video', category: 'work', priority: 5 });
    const d = findJob(manager, 'd.bin');
    record('restart.jobFieldsSet', d.queue === 'video' && d.category === 'work' && d.priority === 5 && d.segments === 6);

    await manager.addCategory('Office Docs');
    await manager.setTask({ action: 'start', repeat: 'weekly', at: Date.now() + 172800000 });
    await manager.setQueueLimit('video', 2);
    await manager.setSettings({ theme: 'dark', defaultQueue: 'video', defaultSegments: 7, overwriteMode: 'replace', preferences: { compact: true } });
    await manager.setSpeedLimit(123456);

    await manager.close();
    manager = await loadManager(restartRoot);
    const a2 = findJob(manager, 'a.bin');
    const b2 = findJob(manager, 'b.bin');
    const c2 = findJob(manager, 'c.bin');
    const d2 = findJob(manager, 'd.bin');
    record('restart.recordsSurvive', Boolean(a2 && b2 && c2 && d2), `jobs=${manager.list().length}`);
    record('restart.statesSurvive', a2?.status === 'completed' && b2?.status === 'paused' && c2?.status === 'failed' && d2?.status === 'paused',
      `${a2?.status}/${b2?.status}/${c2?.status}/${d2?.status}`);
    record('restart.segmentsSurvive', b2?.segments === 4 && d2?.segments === 6);
    record('restart.queueAssignmentSurvives', d2?.queue === 'video' && d2?.priority === 5);
    record('restart.categoriesSurvive', manager.categories.includes('work') && manager.categories.includes('Office Docs'));
    record('restart.queuesSurvive', manager.queues['video']?.maxDownloads === 2 && Boolean(manager.queues['main']));
    record('restart.schedulerSurvives', manager.listTasks().length === 1 && manager.listTasks()[0].action === 'start' && manager.listTasks()[0].repeat === 'weekly');
    const settings = manager.getSettings();
    record('restart.settingsSurvive', settings.theme === 'dark' && settings.defaultQueue === 'video' && settings.defaultSegments === 7
      && settings.overwriteMode === 'replace' && settings.preferences.compact === true && settings.speedLimit === 123456);
    record('restart.analyticsSurvive', Array.isArray(manager.analytics) && manager.analytics.some(event => event.name === 'a.bin' && event.status === 'completed')
      && manager.analytics.some(event => event.name === 'c.bin' && event.status === 'failed'), `events=${manager.analytics.length}`);

    await manager.resume(bId);
    await waitFor(() => findJob(manager, 'b.bin')?.status === 'completed');
    record('restart.resumeCompletesByteExact', await hashFile(findJob(manager, 'b.bin').path) === fixtureHash);
    await manager.close();

    /* ---------- section 2: downloadDir migration ---------- */
    const migA = await tempRoot('mig-a');
    const migB = await tempRoot('mig-b');
    roots.push(migA, migB);
    await mkdir(migB, { recursive: true });
    await writeFile(join(migA, 'settings.json'), JSON.stringify({ downloadDir: migB }));
    await writeFile(join(migB, 'downloads.json'), JSON.stringify([legacyRecord('legacy.bin')]));
    manager = await loadManager(migA);
    record('migration.rootFollowsAnchor', manager.root === migB, manager.root);
    record('migration.recordsMovedWithRoot', manager.list().length === 1 && findJob(manager, 'legacy.bin')?.status === 'completed');
    await manager.setSettings({ theme: 'dark' });
    const migratedSettings = JSON.parse(await readFile(join(migB, 'settings.json'), 'utf8'));
    record('migration.settingsWrittenToNewRoot', migratedSettings.theme === 'dark' && existsSync(join(migB, '.parts')));
    await manager.close();

    /* ---------- section 3: crash recovery (real process kill) ---------- */
    const crashRoot = await tempRoot('crash');
    roots.push(crashRoot);
    const crashed = await runCrashWorker(crashRoot, base);
    record('crash.workerExitedAbruptly', crashed.code === 7, `exit=${crashed.code}${crashed.stderr ? ' stderr: ' + crashed.stderr : ''}`);
    manager = await loadManager(crashRoot);
    const crashJob = findJob(manager, 'crash.bin');
    record('crash.inFlightDowngradedToPaused', crashJob?.status === 'paused' && crashJob.received > 0, `received=${crashJob?.received}`);
    const queuedAfter = findJob(manager, 'queued-after-crash.bin');
    record('crash.otherRecordsIntact', queuedAfter?.status === 'paused' && queuedAfter.queue === 'video' && queuedAfter.category === 'work'
      && manager.categories.includes('work'), `jobs=${manager.list().length}`);
    await manager.resume(crashJob.id);
    await waitFor(() => findJob(manager, 'crash.bin')?.status === 'completed');
    record('crash.resumeCompletesByteExact', await hashFile(findJob(manager, 'crash.bin').path) === fixtureHash);
    await manager.close();

    /* ---------- section 4: interrupted writes and corrupt files ---------- */
    const interruptedRoot = await tempRoot('interrupted');
    roots.push(interruptedRoot);
    await writeFile(join(interruptedRoot, 'downloads.json.tmp'), 'garbage{{{');
    await writeFile(join(interruptedRoot, 'settings.json.tmp'), 'garbage{{{');
    manager = await loadManager(interruptedRoot);
    record('interrupted.tmpLeftoversIgnored', manager.list().length === 0);
    await manager.close();

    await writeFile(join(interruptedRoot, 'downloads.json'), 'not-json{{{');
    manager = await loadManager(interruptedRoot);
    record('interrupted.corruptDownloadsBoots', manager.list().length === 0);
    record('interrupted.corruptDownloadsBackedUp', (await corruptBackups(interruptedRoot, 'downloads.json')).length === 1);
    const rewritten = JSON.parse(await readFile(join(interruptedRoot, 'downloads.json'), 'utf8'));
    record('interrupted.freshDownloadsRewritten', Array.isArray(rewritten) && rewritten.length === 0);
    await manager.close();

    await writeFile(join(interruptedRoot, 'downloads.json'), JSON.stringify([legacyRecord('keep.bin')]));
    await writeFile(join(interruptedRoot, 'settings.json'), 'not-json{{{');
    manager = await loadManager(interruptedRoot);
    record('interrupted.corruptSettingsKeepsRecords', manager.list().length === 1 && findJob(manager, 'keep.bin')?.status === 'completed');
    record('interrupted.corruptSettingsDefaults', manager.getSettings().theme === 'system' && manager.getSettings().speedLimit === 0);
    record('interrupted.settingsBackedUp', (await corruptBackups(interruptedRoot, 'settings.json')).length === 1);
    let settingsValid = false;
    try { JSON.parse(await readFile(join(interruptedRoot, 'settings.json'), 'utf8')); settingsValid = true; } catch { /* corrupt */ }
    record('interrupted.freshSettingsRewritten', settingsValid);
    await manager.close();

    await writeFile(join(interruptedRoot, 'analytics.json'), 'not-json{{{');
    manager = await loadManager(interruptedRoot);
    record('interrupted.corruptAnalyticsDefaults', Array.isArray(manager.analytics) && manager.analytics.length === 0);
    record('interrupted.analyticsBackedUp', (await corruptBackups(interruptedRoot, 'analytics.json')).length === 1);
    const analyticsFresh = JSON.parse(await readFile(join(interruptedRoot, 'analytics.json'), 'utf8'));
    record('interrupted.freshAnalyticsRewritten', Array.isArray(analyticsFresh) && analyticsFresh.length === 0);
    await manager.close();

    await writeFile(join(interruptedRoot, 'downloads.json'), 'x{{');
    await writeFile(join(interruptedRoot, 'settings.json'), 'y{{');
    await writeFile(join(interruptedRoot, 'analytics.json'), 'z{{');
    manager = await loadManager(interruptedRoot);
    record('interrupted.allCorruptStillBoots', manager.list().length === 0 && Array.isArray(manager.analytics));
    record('interrupted.allBackupsPreserved', (await corruptBackups(interruptedRoot, 'downloads.json')).length === 2
      && (await corruptBackups(interruptedRoot, 'settings.json')).length === 2
      && (await corruptBackups(interruptedRoot, 'analytics.json')).length === 2);
    const downloadsBackups = await corruptBackups(interruptedRoot, 'downloads.json');
    const backupContents = await Promise.all(downloadsBackups.map(file => readFile(join(interruptedRoot, file), 'utf8')));
    record('interrupted.backupContentPreserved', backupContents.includes('not-json{{{') && backupContents.includes('x{{'));
    await manager.close();

    /* ---------- section 5: duplicate records ---------- */
    const dupRoot = await tempRoot('dup');
    roots.push(dupRoot);
    manager = await loadManager(dupRoot);
    await manager.add(base + '/file.bin', 'dup.bin', 4);
    let blocked = false;
    try { await manager.add(base + '/file.bin', 'dup.bin', 4); }
    catch (error) { blocked = error.statusCode === 409 || /already in the list/.test(error.message); }
    record('duplicates.activeAddBlocked', blocked && manager.list().length === 1);
    await waitFor(() => findJob(manager, 'dup.bin')?.status === 'completed');
    await manager.add(base + '/file.bin', 'dup.bin', 4);
    await waitFor(() => manager.list().filter(job => job.name === 'dup.bin' || job.name === 'dup (2).bin').every(job => job.status === 'completed'));
    const dups = manager.list().filter(job => job.name === 'dup.bin' || job.name === 'dup (2).bin');
    record('duplicates.reAddAfterCompletion', dups.length === 2 && new Set(dups.map(job => job.path)).size === 2, dups.map(job => job.path).join(' | '));
    record('duplicates.renameAvoidsOverwrite', dups.some(job => job.name === 'dup (2).bin') && dups.every(job => existsSync(job.path)));
    await manager.close();

    await writeFile(join(dupRoot, 'downloads.json'), JSON.stringify([
      { ...legacyRecord('x1.bin'), id: 'same-id' },
      { ...legacyRecord('x2.bin'), id: 'same-id', status: 'paused', received: 5 }
    ]));
    manager = await loadManager(dupRoot);
    record('duplicates.duplicateIdsNoCrash', manager.list().length === 1);
    record('duplicates.lastRecordWins', findJob(manager, 'x2.bin')?.status === 'paused');
    await manager.close();

    /* ---------- section 6: deleted downloads ---------- */
    const delRoot = await tempRoot('del');
    roots.push(delRoot);
    manager = await loadManager(delRoot);
    const delId = await manager.add(base + '/file.bin', 'del.bin', 4);
    await waitFor(() => findJob(manager, 'del.bin')?.status === 'completed');
    const delPath = findJob(manager, 'del.bin').path;
    record('deleted.fileExistsBeforeRemove', existsSync(delPath));
    await manager.remove(delId);
    record('deleted.recordRemoved', !findJob(manager, 'del.bin'));
    record('deleted.filePreservedAfterRecordRemove', existsSync(delPath));
    record('deleted.stagingCleared', (await readdir(join(delRoot, '.parts'))).filter(name => name.includes(delId)).length === 0);
    await manager.close();
    manager = await loadManager(delRoot);
    record('deleted.absentAfterRestart', manager.list().length === 0);
    const pId = await manager.add(base + '/file.bin', 'pdel.bin', 4);
    await waitFor(() => (findJob(manager, 'pdel.bin')?.received ?? 0) > 100 * 1024);
    await manager.pause(pId);
    await manager.remove(pId);
    record('deleted.pausedRemoveClears', !findJob(manager, 'pdel.bin') && (await readdir(join(delRoot, '.parts'))).filter(name => name.includes(pId)).length === 0);
    await manager.close();
    manager = await loadManager(delRoot);
    record('deleted.pausedAbsentAfterRestart', manager.list().length === 0);
    await manager.close();

    /* ---------- section 7: category deletion and rename ---------- */
    const catRoot = await tempRoot('cat');
    roots.push(catRoot);
    manager = await loadManager(catRoot);
    await manager.add(base + '/file.bin', 'c1.bin', 4, 'auto', { paused: true, category: 'work' });
    await manager.add(base + '/file.bin', 'c2.bin', 4, 'auto', { paused: true, category: 'work' });
    record('categories.assignedAndListed', manager.categories.includes('work') && manager.list().filter(job => job.category === 'work').length === 2);
    await manager.renameCategory('work', 'office');
    record('categories.renamePropagates', manager.list().filter(job => job.category === 'office').length === 2 && !manager.categories.includes('work'));
    await manager.close();
    manager = await loadManager(catRoot);
    record('categories.renameSurvivesRestart', manager.list().filter(job => job.category === 'office').length === 2 && manager.categories.includes('office'));
    await manager.removeCategory('office');
    record('categories.removeNullsJobs', manager.list().every(job => job.category === null) && !manager.categories.includes('office'));
    await manager.close();
    manager = await loadManager(catRoot);
    record('categories.removeSurvivesRestart', manager.list().every(job => job.category === null) && !manager.categories.includes('office'));
    await manager.close();

    /* ---------- section 8: queue updates ---------- */
    const queueRoot = await tempRoot('queue');
    roots.push(queueRoot);
    manager = await loadManager(queueRoot);
    await manager.addQueue('bulk', { maxDownloads: 2 });
    await manager.setQueuePaused('video', true);
    const qId = await manager.add(base + '/file.bin', 'q.bin', 4, 'auto', { paused: true, queue: 'bulk' });
    let removed = false;
    try { await manager.removeQueue('bulk'); } catch (error) { removed = /Move the downloads out/.test(error.message); }
    record('queues.removeBlockedWhileReferenced', removed && manager.queues['bulk']?.maxDownloads === 2);
    await manager.setJobQueue(qId, 'main');
    await manager.removeQueue('bulk');
    record('queues.removeAfterDrain', !manager.queues['bulk']);
    await manager.close();
    manager = await loadManager(queueRoot);
    record('queues.removedStaysGone', !manager.queues['bulk']);
    record('queues.pauseFlagPersists', manager.queues['video']?.paused === true);
    record('queues.jobQueueAssignmentSurvives', findJob(manager, 'q.bin')?.queue === 'main');
    await manager.close();

    /* ---------- section 9: final state on graceful close ---------- */
    const closeRoot = await tempRoot('close');
    roots.push(closeRoot);
    manager = await loadManager(closeRoot);
    await manager.add(base + '/file.bin', 'close-a.bin', 4);
    await waitFor(() => (findJob(manager, 'close-a.bin')?.received ?? 0) > 100 * 1024);
    await manager.add(base + '/file.bin', 'close-b.bin', 4, 'auto', { paused: true });
    await manager.setSettings({ theme: 'dark' });
    await manager.close();
    const onDisk = JSON.parse(await readFile(join(closeRoot, 'downloads.json'), 'utf8'));
    record('close.persistsFinalState', onDisk.length === 2 && onDisk.every(job => ['paused', 'completed', 'failed'].includes(job.status))
      && !onDisk.some(job => ['downloading', 'queued'].includes(job.status)));
    record('close.noRecordsLost', onDisk.some(job => job.name === 'close-a.bin' && job.received > 0) && onDisk.some(job => job.name === 'close-b.bin'));
    const closeSettings = JSON.parse(await readFile(join(closeRoot, 'settings.json'), 'utf8'));
    record('close.settingsFileValid', closeSettings && typeof closeSettings === 'object');
  } finally {
    fixture.close();
    for (const root of roots) await rm(root, { recursive: true, force: true }).catch(() => {});
  }

  const failed = checks.filter(name => !results[name]);
  console.log(`\nverify-state: ${checks.length - failures}/${checks.length} checks passed`);
  if (failures) {
    console.log('FAILED: ' + failed.join(', '));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(error => {
  console.error('verify-state crashed:', error);
  process.exit(2);
});
