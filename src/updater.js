import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const repository = process.env.PIDM_UPDATE_REPOSITORY;
const GITHUB_API = repository ? `https://api.github.com/repos/${repository}/releases/latest` : null;

export class Updater {
  constructor({ currentVersion, fetch = globalThis.fetch } = {}) {
    this.currentVersion = currentVersion;
    this.fetch = fetch;
  }

  async check() {
    if (!GITHUB_API) return { available: false, current: this.currentVersion, error: 'Updates are not configured for this build.' };
    let response;
    try {
      response = await this.fetch(GITHUB_API, { signal: AbortSignal.timeout(10000), headers: { Accept: 'application/vnd.github+json' }, redirect: 'follow' });
    } catch (error) {
      return { available: false, current: this.currentVersion, error: 'Unable to reach the update server.' };
    }
    if (!response.ok) return { available: false, current: this.currentVersion, error: `Update check failed (HTTP ${response.status}).` };
    const release = await response.json();
    const latest = release.tag_name || release.name || '';
    const available = this._compare(latest, this.currentVersion) > 0;
    const asset = release.assets?.find(a => a.name.endsWith('.exe')) || {};
    return {
      available,
      current: this.currentVersion,
      latest,
      body: release.body || '',
      url: asset.browser_download_url || release.html_url,
      sha256: release.body && asset.name ? this._extractSha256(release.body, asset.name) : null,
      publishedAt: release.published_at
    };
  }

  _compare(a, b) {
    const pa = (a || '').replace(/^v/, '').split('.').map(Number);
    const pb = (b || '').replace(/^v/, '').split('.').map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const x = pa[i] || 0;
      const y = pb[i] || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }

  _extractSha256(body, name) {
    const match = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+([0-9a-fA-F]{64})`).exec(body);
    return match ? match[1] : null;
  }

  static verifySignature(buffer, expectedSha256) {
    const actual = createHash('sha256').update(buffer).digest('hex');
    return actual === expectedSha256.toLowerCase();
  }
}
