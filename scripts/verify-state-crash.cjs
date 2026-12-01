// A5 crash worker: starts a real download, waits until a checkpoint is durable
// on disk, then exits abruptly (exit 7) without close(), pause(), or cleanup —
// simulating a power loss / process kill. The parent harness verifies recovery.
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const { DownloadManager } = await import('../src/downloads.js');
  const [root, baseUrl] = process.argv.slice(2);
  const manager = new DownloadManager(root, null, { notifyInterval: 50 });
  await manager.init();
  const activeId = await manager.add(baseUrl + '/file.bin', 'crash.bin', 4);
  await manager.add(baseUrl + '/file.bin', 'queued-after-crash.bin', 4, 'auto', { paused: true, queue: 'video', category: 'work' });
  let checkpointSeen = false;
  for (let attempt = 0; attempt < 600; attempt++) {
    const stored = JSON.parse(await readFile(join(root, 'downloads.json'), 'utf8'));
    const job = stored.find(entry => entry.id === activeId);
    if (job && Array.isArray(job.parts) && job.parts.some(part => part.done > 0)) { checkpointSeen = true; break; }
    await delay(50);
  }
  if (!checkpointSeen) {
    console.error('crash-worker: no checkpoint reached before timeout');
    process.exit(9);
  }
  process.exit(7);
}

main().catch(error => {
  console.error('crash-worker:', error && error.stack ? error.stack : String(error));
  process.exit(8);
});
