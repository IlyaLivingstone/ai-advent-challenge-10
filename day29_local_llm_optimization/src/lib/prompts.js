import { HarnessError } from './errors.js';
import { readText, sha256File } from './fsutil.js';

/**
 * Load and verify every frozen system prompt. The prompt bytes are sent to the
 * model verbatim (UTF-8, no trailing newline is added or removed), so the hash
 * is the identity of the prompt variant.
 */
export async function loadPrompts(registry) {
  const prompts = new Map();
  for (const entry of registry.values()) {
    const [text, sha256] = await Promise.all([
      readText(entry.file, `prompt ${entry.id}`),
      sha256File(entry.file),
    ]);
    if (sha256 !== entry.sha256) {
      throw new HarnessError(
        'prompt_changed',
        `prompt ${entry.id} изменился: sha256 не совпадает с матрицей`,
        { promptId: entry.id, expectedSha256: entry.sha256, actualSha256: sha256 },
      );
    }
    if (text.length !== entry.chars) {
      throw new HarnessError(
        'prompt_changed',
        `prompt ${entry.id}: длина ${text.length} символов, в матрице ${entry.chars}`,
        { promptId: entry.id, expectedChars: entry.chars, actualChars: text.length },
      );
    }
    prompts.set(entry.id, {
      id: entry.id,
      text,
      sha256,
      chars: text.length,
      file: entry.file,
    });
  }
  return prompts;
}

export function promptForConfig(config, prompts) {
  const prompt = prompts.get(config.prompt_id);
  if (!prompt) {
    throw new HarnessError('prompt_missing', `нет загруженного prompt ${config.prompt_id}`);
  }
  if (prompt.sha256 !== config.prompt_sha256) {
    throw new HarnessError(
      'prompt_changed',
      `config ${config.id}: prompt_sha256 не совпадает с файлом ${config.prompt_id}`,
    );
  }
  return prompt;
}
