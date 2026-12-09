import test from 'node:test';
import assert from 'node:assert/strict';

import { mapProviderFailure, mapWatchdogFailure } from '../src/errors.js';

function map(input) {
  return mapProviderFailure({
    model: 'qwen2.5-coder:3b',
    baseURL: '127.0.0.1:11434',
    ...input,
  });
}

test('error mapping: actual spike codes map to contract codes', () => {
  const cases = [
    [{ code: 'UNKNOWN_MODEL', message: 'pi-ai provider "ollama" has no configured model "llama3:8b"' }, 'model_missing'],
    [{ code: 'PI_AI_ERROR', message: "404 model 'llama3:8b' not found", model: 'llama3:8b' }, 'model_missing'],
    [{ code: 'INVALID_REQUEST', message: 'registry.ollama.ai/library/qwen:1.8b does not support tools' }, 'unsupported_model'],
    [{ code: 'NO_ADAPTER', message: 'no adapter registered for provider "deepseek-official"' }, 'cloud_blocked'],
    [{ code: 'MISSING_CREDENTIAL', message: 'OLLAMA_API_KEY is not set' }, 'credentials_missing'],
    [{ code: 'PI_AI_ERROR', message: 'No API key for provider: ollama' }, 'credentials_missing'],
    [{ code: 'TRANSPORT', message: 'Connection error.', chunkCount: 0 }, 'provider_unreachable'],
    [{ code: 'TRANSPORT', message: 'terminated', chunkCount: 3 }, 'generation_failed_midstream'],
    [{ code: 'LLM_STREAM_IDLE_TIMEOUT', message: 'stream idle timeout' }, 'timeout'],
    [{ code: 'PI_AI_ERROR', message: 'failed to allocate memory for model' }, 'oom'],
    [{ code: 'PI_AI_ERROR', message: 'failed to load model: invalid gguf header' }, 'model_load_failed'],
    [{ code: 'WEIRD_CODE', message: 'unexpected' }, 'error_unknown'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(map(input).code, expected, `${input.code}: ${input.message}`);
  }
});

test('error mapping: user text and provider text respect the contract limits', () => {
  const midstream = map({ code: 'TRANSPORT', message: 'terminated', chunkCount: 7 });
  assert.match(midstream.message, /Генерация прервалась на 7 чанках/);
  assert.ok(midstream.message.length <= 200);
  assert.equal(midstream.action, 'retry');

  const missing = map({ code: 'PI_AI_ERROR', message: "404 model 'llama3:8b' not found", model: 'llama3:8b' });
  assert.match(missing.message, /ollama pull llama3:8b/);
  assert.match(missing.message, /скачивание — только с вашего разрешения/);

  const unreachable = map({ code: 'TRANSPORT', message: 'ECONNREFUSED' });
  assert.match(unreachable.message, /Ollama недоступна на 127\.0\.0\.1:11434/);

  const timeout = map({ code: 'TIMEOUT', message: 'timed out', idleTimeoutMs: 60_000 });
  assert.match(timeout.message, /> 60 с/);

  const long = map({ code: 'PI_AI_ERROR', message: 'x'.repeat(1_000) });
  assert.equal(long.providerText.length, 300);
  assert.equal(long.rawCode, 'PI_AI_ERROR');
});

test('error mapping: unknown is not swallowed', () => {
  const unknown = map({ code: 'SOMETHING_NEW', message: 'provider said no' });
  assert.equal(unknown.code, 'error_unknown');
  assert.equal(unknown.rawCode, 'SOMETHING_NEW');
  assert.equal(unknown.providerText, 'provider said no');
});

test('watchdog mapping: model load stall vs stream/total timeout', () => {
  const stalled = mapWatchdogFailure('model-load-stalled', { firstTokenTimeoutMs: 90_000 });
  assert.equal(stalled.code, 'model_load_failed');
  assert.match(stalled.providerText, /first-token watchdog 90 s/);

  const idle = mapWatchdogFailure('stream-idle', { idleTimeoutMs: 60_000 });
  assert.equal(idle.code, 'timeout');
  assert.match(idle.message, /> 60 с/);

  const total = mapWatchdogFailure('total-timeout', { totalTimeoutMs: 300_000 });
  assert.equal(total.code, 'timeout');
  assert.match(total.providerText, /300 s/);
});
