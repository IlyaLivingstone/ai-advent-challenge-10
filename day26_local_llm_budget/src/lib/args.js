const BOOLEAN_FLAGS = new Set([
  'skip-context',
  'skip-prompt-length',
  'skip-model-sweep',
  'allow-download',
  'help',
  'json',
]);

function camelCase(key) {
  return key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function normalizeValue(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * Tiny CLI parser: `--flag`, `--key value`, `--key=value`. Values are kept as
 * strings; numeric/list coercion lives in the command handlers.
 */
export function parseArgv(argv = []) {
  const [command = null, ...tokens] = argv;
  const options = { _: [] };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--') {
      options._.push(...tokens.slice(index + 1));
      break;
    }
    if (!token.startsWith('--')) {
      options._.push(token);
      continue;
    }

    let key = token.slice(2);
    let value;
    const equals = key.indexOf('=');
    if (equals !== -1) {
      value = key.slice(equals + 1);
      key = key.slice(0, equals);
    }
    if (value === undefined) {
      if (BOOLEAN_FLAGS.has(key)) {
        value = true;
      } else {
        const next = tokens[index + 1];
        if (next === undefined || next.startsWith('--')) value = true;
        else {
          value = next;
          index += 1;
        }
      }
    }
    options[camelCase(key)] = normalizeValue(value);
  }

  return { command, options };
}

export function listOption(value) {
  if (Array.isArray(value)) return value.map((entry) => String(entry).trim()).filter(Boolean);
  if (typeof value !== 'string') return [];
  return value.split(',').map((entry) => entry.trim()).filter(Boolean);
}

export function numberOption(value, fallback = null) {
  if (value === undefined || value === null || value === true) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
