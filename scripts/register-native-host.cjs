const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { resolve } = require('node:path');
const execute = promisify(execFile);

async function main() {
  const unregister = process.argv.includes('--unregister');
  const chromeManifestPath = resolve(process.argv[2] || 'distribution/native-messaging/com.personaldownloader.pidm.json');
  const firefoxManifestPath = resolve('distribution/native-messaging/com.personaldownloader.pidm.firefox.json');

  const chromiumTargets = [
    'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.personaldownloader.pidm',
    'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.personaldownloader.pidm',
    'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.personaldownloader.pidm',
    'HKCU\\Software\\Vivaldi\\NativeMessagingHosts\\com.personaldownloader.pidm'
  ];

  const firefoxTargets = [
    'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\com.personaldownloader.pidm'
  ];

  for (const key of chromiumTargets) {
    if (unregister) {
      try {
        await execute('reg.exe', ['delete', key, '/f'], { windowsHide: true });
        console.log(`Unregistered ${key}`);
      } catch {
        console.log(`Key ${key} was not present or could not be removed.`);
      }
    } else {
      try {
        await execute('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', chromeManifestPath, '/f'], { windowsHide: true });
        console.log(`Registered ${key} -> ${chromeManifestPath}`);
      } catch (err) {
        console.error(`Failed to register ${key}:`, err.message);
      }
    }
  }

  for (const key of firefoxTargets) {
    if (unregister) {
      try {
        await execute('reg.exe', ['delete', key, '/f'], { windowsHide: true });
        console.log(`Unregistered ${key}`);
      } catch {
        console.log(`Key ${key} was not present or could not be removed.`);
      }
    } else {
      try {
        await execute('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', firefoxManifestPath, '/f'], { windowsHide: true });
        console.log(`Registered ${key} -> ${firefoxManifestPath}`);
      } catch (err) {
        console.error(`Failed to register ${key}:`, err.message);
      }
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
