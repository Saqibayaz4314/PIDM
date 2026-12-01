import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const nativeHostPath = fileURLToPath(new URL('../src/native-host.cjs', import.meta.url));

test('native messaging host responds to ping and handles length-prefixed stdio framing', async () => {
  const host = spawn(process.execPath, [nativeHostPath], {
    stdio: ['pipe', 'pipe', 'pipe']
  });

  function sendMessage(msg) {
    const payload = Buffer.from(JSON.stringify(msg), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    host.stdin.write(header);
    host.stdin.write(payload);
  }

  const responsePromise = new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length >= 4) {
        const len = buffer.readUInt32LE(0);
        if (buffer.length >= 4 + len) {
          const body = buffer.subarray(4, 4 + len);
          host.stdout.removeListener('data', onData);
          try {
            resolve(JSON.parse(body.toString('utf8')));
          } catch (e) {
            reject(e);
          }
        }
      }
    };
    host.stdout.on('data', onData);
    host.on('error', reject);
  });

  sendMessage({ type: 'ping' });
  const reply = await responsePromise;

  assert.equal(reply.ok, true);
  assert.equal(reply.version, '0.3.0');

  // Test malformed payload handling
  const errorPromise = new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length >= 4) {
        const len = buffer.readUInt32LE(0);
        if (buffer.length >= 4 + len) {
          const body = buffer.subarray(4, 4 + len);
          host.stdout.removeListener('data', onData);
          try {
            resolve(JSON.parse(body.toString('utf8')));
          } catch (e) {
            reject(e);
          }
        }
      }
    };
    host.stdout.on('data', onData);
    host.on('error', reject);
  });

  const badPayload = Buffer.from('{not json', 'utf8');
  const badHeader = Buffer.alloc(4);
  badHeader.writeUInt32LE(badPayload.length, 0);
  host.stdin.write(badHeader);
  host.stdin.write(badPayload);

  const errorReply = await errorPromise;
  assert.equal(errorReply.ok, false);
  assert.match(errorReply.error, /Malformed JSON/);

  host.stdin.end();
  await new Promise(resolve => host.on('close', resolve));
});
