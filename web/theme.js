(() => {
  const saved = (() => { try { return localStorage.getItem('pidm-theme'); } catch { return null; } })();
  const system = matchMedia('(prefers-color-scheme: dark)');
  let current = 'system';
  const apply = theme => {
    const resolved = theme === 'system' ? (system.matches ? 'dark' : 'light') : theme;
    document.documentElement.dataset.theme = resolved;
    document.querySelectorAll('[data-theme-choice]').forEach(button => {
      const active = button.dataset.themeChoice === theme;
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('active', active);
    });
  };
  const choose = theme => {
    if (!['light', 'dark', 'system'].includes(theme)) return;
    current = theme;
    apply(theme);
    try { localStorage.setItem('pidm-theme', theme); } catch {}
    const token = document.body?.dataset.token;
    if (token) fetch('/api/settings', {
      method: 'POST',
      headers: { 'X-Download-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme })
    }).catch(() => {});
  };
  apply(saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system');
  system.addEventListener('change', () => { if (current === 'system') apply('system'); });
  document.addEventListener('DOMContentLoaded', () => {
    apply(current);
    const token = document.body?.dataset.token;
    if (token) fetch('/api/settings', { headers: { 'X-Download-Token': token } }).then(response => {
      if (!response.ok) return;
      return response.json();
    }).then(settings => {
      if (settings && ['light', 'dark', 'system'].includes(settings.theme) && settings.theme !== current) choose(settings.theme);
    }).catch(() => {});
    document.querySelectorAll('[data-theme-choice]').forEach(button => button.addEventListener('click', () => choose(button.dataset.themeChoice)));
  });
})();
