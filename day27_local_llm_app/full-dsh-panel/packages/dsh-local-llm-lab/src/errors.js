/**
 * Error taxonomy: map provider/DSH failures onto the stable lifecycle codes from
 * docs/day27-contract.md §10 and render short Russian user messages.
 *
 * The panel never sees a raw stack: it gets `code`, `message` and a truncated
 * `providerText`. Unknown failures stay `error_unknown` with the raw code kept.
 */

export class LifecycleError extends Error {
  constructor(message, code = 'error', options = {}) {
    super(message, options);
    this.name = 'LifecycleError';
    this.code = code;
    this.status = options.status ?? 400;
    this.providerText = options.providerText ?? null;
  }
}

export class ValidationError extends LifecycleError {
  constructor(message) {
    super(message, 'invalid_request', { status: 400 });
    this.name = 'ValidationError';
  }
}

export class QueueFullError extends LifecycleError {
  constructor(max) {
    super(`Очередь заполнена (${max})`, 'queue_full', { status: 409 });
    this.name = 'QueueFullError';
  }
}

export class BusyError extends LifecycleError {
  constructor() {
    super('Уже идёт генерация; синхронный режим недоступен', 'busy', { status: 409 });
    this.name = 'BusyError';
  }
}

export class InvalidBaseUrlError extends LifecycleError {
  constructor(message) {
    super(message, 'invalid_base_url', { status: 400 });
    this.name = 'InvalidBaseUrlError';
  }
}

export class LifecycleStateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LifecycleStateError';
    this.code = 'INVALID_STATE_TRANSITION';
  }
}

export function truncate(value, max) {
  const text = value === undefined || value === null ? '' : String(value);
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

const MESSAGES = Object.freeze({
  model_missing_catalog: model => `Модель ${model} не описана в профиле`,
  model_missing_installed: model => `Модель ${model} не установлена: выполните \`ollama pull ${model}\` (скачивание — только с вашего разрешения)`,
  model_load_failed: () => 'Модель не загрузилась в память',
  oom: model => `Не хватило памяти на модель ${model}. Выгрузите модели или выберите модель меньше`,
  generation_failed_midstream: chunks => `Генерация прервалась на ${chunks} чанках. Ответ неполный`,
  timeout: seconds => `Провайдер не отвечает > ${seconds} с`,
  provider_unreachable: baseURL => `Ollama недоступна на ${baseURL}`,
  credentials_missing: () => 'Не настроен dummy-ключ маршрута (OLLAMA_API_KEY)',
  unsupported_model: model => `Модель ${model} не поддерживает инструменты; выберите coder:3b или r1:8b`,
  cloud_blocked: () => 'Облачные провайдеры в этом профиле отключены',
  queue_full: max => `Очередь заполнена (${max})`,
  cancelled: () => 'Отменено',
  empty_response: () => 'Модель вернула пустой ответ',
  error_unknown: () => 'Неизвестная ошибка локального провайдера',
});

export const ERROR_ACTIONS = Object.freeze({
  model_missing: 'retry-after-install',
  model_load_failed: 'unload-and-retry',
  oom: 'unload-or-smaller-model',
  generation_failed_midstream: 'retry',
  timeout: 'cancel-or-retry',
  provider_unreachable: 'check-ollama',
  credentials_missing: 'read-readme',
  unsupported_model: 'select-model',
  cloud_blocked: 'none',
  queue_full: 'remove-from-queue',
  cancelled: 'none',
  error_unknown: 'retry',
});

/**
 * Map a provider/DSH failure to a lifecycle code.
 * @param {object} input
 * @param {string} [input.code] raw code (UNKNOWN_MODEL, PI_AI_ERROR, TRANSPORT, ...)
 * @param {string} [input.message] provider/DSH message text
 * @param {number} [input.status] HTTP status when known
 * @param {string} [input.phase] `loading` or `streaming`
 * @param {number} [input.chunkCount] chunks already received
 * @param {string} [input.model] model id for user text
 * @param {string} [input.baseURL] local Ollama base URL for user text
 * @param {number} [input.idleTimeoutMs] configured stream idle timeout
 * @returns {{code:string,message:string,providerText:string|null,rawCode:string|null,action:string}}
 */
export function mapProviderFailure(input = {}) {
  const rawCode = input.code === undefined || input.code === null ? '' : String(input.code);
  const rawMessage = input.message === undefined || input.message === null ? '' : String(input.message);
  const haystack = `${rawCode} ${rawMessage}`;
  const chunkCount = Number.isFinite(input.chunkCount)
    ? input.chunkCount
    : (input.hadChunks === true ? 1 : 0);
  const hadChunks = chunkCount > 0;
  const model = input.model || 'модель';
  const baseURL = input.baseURL || '127.0.0.1:11434';
  const idleSeconds = Math.max(1, Math.round((input.idleTimeoutMs ?? 60_000) / 1000));
  const providerText = truncate(rawMessage || rawCode || null, 300) || null;
  const result = (code, message, rawAction = code) => ({
    code,
    message,
    providerText,
    rawCode: rawCode || null,
    action: ERROR_ACTIONS[rawAction] ?? ERROR_ACTIONS[code] ?? 'retry',
  });

  if (rawCode === 'QUEUE_FULL') return result('queue_full', MESSAGES.queue_full(input.queueMax ?? 5));
  if (rawCode === 'CANCELLED') return result('cancelled', MESSAGES.cancelled());

  // Credentials / cloud isolation: these must never be silently retried.
  if (/no adapter registered|NO_ADAPTER/i.test(haystack) || /cloud provider/i.test(haystack)) {
    return result('cloud_blocked', MESSAGES.cloud_blocked());
  }
  if (/no api key for provider|MISSING_CREDENTIAL|api key[^.]*is not set|OLLAMA_API_KEY/i.test(haystack)) {
    return result('credentials_missing', MESSAGES.credentials_missing());
  }

  // Model capability and existence.
  if (/does not support tools|tools? (?:are )?not supported/i.test(haystack)) {
    return result('unsupported_model', MESSAGES.unsupported_model(model));
  }
  if (/UNKNOWN_MODEL|no configured model/i.test(haystack)) {
    return result('model_missing', MESSAGES.model_missing_catalog(model));
  }
  if (/model ['"`].*['"`] not found|model not found|404.*not found|not found.*model/i.test(haystack)) {
    return result('model_missing', MESSAGES.model_missing_installed(model));
  }

  // Memory / model file failures take precedence over generic server errors.
  if (/failed to allocate|out of memory|\boom\b|not enough memory|insufficient memory|cannot allocate/i.test(haystack)) {
    return result('oom', MESSAGES.oom(model));
  }
  if (/failed to load model|error loading model|load model failed|unable to load model|failed to load.*gguf|invalid model|corrupt/i.test(haystack)) {
    return result('model_load_failed', MESSAGES.model_load_failed());
  }

  // Timeouts.
  if (/LLM_STREAM_IDLE_TIMEOUT|ETIMEDOUT|timed out|timeout/i.test(haystack)) {
    return result('timeout', MESSAGES.timeout(idleSeconds));
  }

  // A broken stream after visible output is a midstream failure; before output
  // the provider simply never became usable.
  if (/terminated|socket hang up|ECONNRESET|other side closed|stream (?:was )?aborted/i.test(haystack)) {
    return hadChunks
      ? result('generation_failed_midstream', MESSAGES.generation_failed_midstream(chunkCount))
      : result('provider_unreachable', MESSAGES.provider_unreachable(baseURL));
  }
  if (/connection error|ECONNREFUSED|fetch failed|ENOTFOUND|EHOSTUNREACH|ECONNABORTED/i.test(haystack)) {
    return hadChunks
      ? result('generation_failed_midstream', MESSAGES.generation_failed_midstream(chunkCount))
      : result('provider_unreachable', MESSAGES.provider_unreachable(baseURL));
  }

  if (rawCode === 'EMPTY_RESPONSE' || /empty response|returned no content/i.test(haystack)) {
    return result('error_unknown', MESSAGES.empty_response());
  }

  // Unknown is not swallowed: keep the raw code in `rawCode`, show the message.
  return result('error_unknown', MESSAGES.error_unknown());
}

/** Watchdog failures use the same taxonomy, but their cause is explicit. */
export function mapWatchdogFailure(reason, context = {}) {
  if (reason === 'model-load-stalled') {
    return {
      code: 'model_load_failed',
      message: MESSAGES.model_load_failed(),
      providerText: truncate(
        `first-token watchdog ${Math.round((context.firstTokenTimeoutMs ?? 90_000) / 1000)} s: model never appeared in /api/ps`,
        300,
      ),
      rawCode: 'FIRST_TOKEN_WATCHDOG',
      action: ERROR_ACTIONS.model_load_failed,
    };
  }
  return {
    code: 'timeout',
    message: MESSAGES.timeout(Math.max(1, Math.round((context.idleTimeoutMs ?? 60_000) / 1000))),
    providerText: reason === 'total-timeout'
      ? truncate(`total request watchdog ${Math.round((context.totalTimeoutMs ?? 300_000) / 1000)} s`, 300)
      : truncate(`stream idle watchdog ${Math.round((context.idleTimeoutMs ?? 60_000) / 1000)} s`, 300),
    rawCode: 'WATCHDOG',
    action: ERROR_ACTIONS.timeout,
  };
}
