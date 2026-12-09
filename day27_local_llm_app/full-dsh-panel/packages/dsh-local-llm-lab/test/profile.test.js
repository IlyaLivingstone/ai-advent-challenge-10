import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');

async function read(relative) {
  return fs.readFile(path.join(ROOT, relative), 'utf8');
}

test('profile: bundles base, web-app and the local lifecycle plugin only', async () => {
  const profile = JSON.parse(await read('apps/dsh-profile-local-llm/package.json'));
  assert.deepEqual(profile.dsh.profile.bundles, [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    '@ilyalivingstone/dsh-local-llm-lab',
  ]);
  assert.equal(profile.private, true);
});

test('profile: one local Ollama route with contract timeouts and retry policy', async () => {
  const patch = await read('apps/dsh-profile-local-llm/cordis.patch.yml');
  assert.match(patch, /baseURL: http:\/\/127\.0\.0\.1:11434\/v1/);
  assert.match(patch, /apiKeyEnv: OLLAMA_API_KEY/);
  assert.match(patch, /api: openai-completions/);
  assert.match(patch, /streamIdleTimeoutMs: 60000/);
  assert.match(patch, /retryPolicy:\s*\n\s*mode: normal\s*\n\s*maxRetries: 1/);
  assert.match(patch, /retryableCodes: \[RATE_LIMIT, SERVER\]/);
  assert.match(patch, /model: qwen2\.5-coder:3b/);
  assert.equal((patch.match(/^\s+- id: (?:qwen2\.5-coder:3b|deepseek-r1:8b|qwen:1\.8b)$/gm) ?? []).length, 3);
  assert.match(patch, /id: qwen:1\.8b/);
  // Every baseURL in the active patch must be loopback.
  const urls = [...patch.matchAll(/baseURL:\s*(\S+)/g)].map(match => match[1]);
  assert.ok(urls.length > 0);
  for (const url of urls) assert.match(url, /^http:\/\/127\.0\.0\.1:11434\/v1$/);
});

test('profile: all cloud routes/helpers are explicitly disabled', async () => {
  const patch = await read('apps/dsh-profile-local-llm/cordis.patch.yml');
  for (const id of [
    'llm-deepseek',
    'llm-deepseek-account',
    'deepseek-account',
    'web-search-deepseek',
    'web-deepseek-api',
    'account-controller',
    'session-title-llm',
    'session-log-deepseek',
    'plugin-package-inventory-deepseek',
    'otel',
    'session-telemetry-otel',
  ]) {
    assert.match(
      patch,
      new RegExp(`- id: ${id}[^\\n]*\\n\\s*disabled: true`),
      `${id} must be disabled`,
    );
  }
  assert.doesNotMatch(patch, /api\.deepseek\.com|api\.openai\.com|anthropic\.com|generativelanguage/i);
});

test('plugin package: bundle patch, client entry and local name', async () => {
  const pkg = JSON.parse(await read('packages/dsh-local-llm-lab/package.json'));
  assert.equal(pkg.name, '@ilyalivingstone/dsh-local-llm-lab');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.deepEqual(pkg.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-sidebar-right']);
  assert.equal(pkg.exports['.'], './src/index.js');
  assert.equal(pkg.exports['./client'], './src/client.js');
  const patch = await read('packages/dsh-local-llm-lab/cordis.patch.yml');
  assert.match(patch, /id: local-llm-lab/);
  assert.match(patch, /name: '@ilyalivingstone\/dsh-local-llm-lab'/);
  assert.match(patch, /inject: \[webServer, llm, agents\]/);
  // The client bundle exists once t3 lands; the export must not point nowhere.
  await fs.access(path.join(ROOT, 'packages/dsh-local-llm-lab/src/client.js'));
});

test('scripts: isolated DSH_HOME, port 3088, dummy key, no downloads', async () => {
  const dev = await read('scripts/dev.sh');
  assert.match(dev, /DSH_HOME="\$\{DAY27_DSH_HOME:-\$ROOT\/\.dsh-home\}"/);
  assert.match(dev, /OLLAMA_API_KEY="\$\{OLLAMA_API_KEY:-ollama-local\}"/);
  assert.match(dev, /PORT="\$\{PORT:-3088\}"/);
  assert.match(dev, /--profile "\$PROFILE" --no-open --port "\$PORT"/);
  assert.doesNotMatch(dev, /^\s*(?:npm|pnpm) (?:install|add)\b|^\s*ollama pull\b/m);

  const bootstrap = await read('scripts/bootstrap.sh');
  assert.match(bootstrap, /install_profile day27-local/);
  assert.match(bootstrap, /install_profile local-llm/);
  assert.match(bootstrap, /ln -sfn "\$PLUGIN"/);
  assert.doesNotMatch(bootstrap, /^\s*(?:npm|pnpm) (?:install|add)\b|^\s*ollama pull\b/m);

  const stop = await read('scripts/stop.sh');
  assert.match(stop, /qwen2\.5-coder:3b deepseek-r1:8b qwen:1\.8b/);
  assert.match(stop, /keep_alive/);
  assert.match(stop, /--profile \$\{PROFILE\}/);
  assert.doesNotMatch(stop, /(?:curl|kill|killall)[^\n]*308[01]/);
});
