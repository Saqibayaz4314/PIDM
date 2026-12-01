import js from '@eslint/js';

export default [
  { ignores: ['node_modules/', 'bin/', 'release/', '.cache/', 'ui-preview/', 'dist/', '.github/', 'tools/'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,cjs,mjs}'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { browser: 'readonly', chrome: 'readonly', process: 'readonly', Buffer: 'readonly', console: 'readonly', URL: 'readonly', AbortSignal: 'readonly', fetch: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', queueMicrotask: 'readonly', document: 'readonly', window: 'readonly', Element: 'readonly', HTMLAnchorElement: 'readonly', HTMLMediaElement: 'readonly', navigator: 'readonly', innerHeight: 'readonly', innerWidth: 'readonly', requestAnimationFrame: 'readonly', location: 'readonly', crypto: 'readonly' } },
    rules: { 'no-undef': 'off', curly: 'off', quotes: 'off', 'prefer-const': 'off', 'no-unused-vars': 'off', 'no-control-regex': 'off', 'no-empty': 'off' }
  }
];
