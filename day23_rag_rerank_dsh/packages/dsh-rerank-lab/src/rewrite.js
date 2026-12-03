import { RewriteError } from './errors.js';

export const DEFAULT_REWRITE_PROVIDER = 'deepseek-official';
export const DEFAULT_REWRITE_MODEL = 'deepseek-flash';
export const REWRITE_TIMEOUT_MS = 30_000;
export const MAX_REWRITE_CHARS = 400;

/**
 * Fixed refusal/commentary prefixes. A rewrite that starts with one of these
 * is a model explanation, not a query; the contract forbids silently falling
 * back to the original question.
 */
export const REFUSAL_MARKERS = Object.freeze([
  'не могу',
  'не получается',
  'не удалось',
  'вот',
  'запрос:',
  'переформулированный',
  'переформулировка',
  'извините',
  'к сожалению',
  'конечно',
  'i cannot',
  "i can't",
  'i’m sorry',
  'sorry',
  'here is',
  "here's",
  'sure,',
  'certainly',
]);

export const REWRITE_SYSTEM_PROMPT = [
  'Переформулируй поисковый запрос для retrieval.',
  'Верни ТОЛЬКО переформулированный запрос одной строкой.',
  'Сохрани язык, термины, идентификаторы, числа, имена файлов и символов.',
  'Не добавляй факты и не отвечай на вопрос.',
  'Без кавычек, markdown и пояснений.',
  'Не длиннее 300 символов.',
].join(' ');

function stripFence(text) {
  return text
    .replace(/^\s*```[A-Za-z0-9_-]*\s*\n?/, '')
    .replace(/\n?\s*```\s*$/, '')
    .trim();
}

function stripQuotes(text) {
  let value = text.trim();
  for (let pass = 0; pass < 2; pass += 1) {
    const first = value[0];
    const last = value[value.length - 1];
    const pairs = { '"': '"', "'": "'", '`': '`' };
    if (value.length >= 2 && pairs[first] && last === pairs[first]) {
      value = value.slice(1, -1).trim();
    } else if (value.length >= 1 && (first === '`' || last === '`')) {
      value = value.replace(/^`+|`+$/g, '').trim();
    } else {
      break;
    }
  }
  return value;
}

/**
 * Normalize and validate one raw model answer. Throws RewriteError; the
 * message describes the shape only and never echoes the model output.
 */
export function validateRewrite(raw) {
  if (typeof raw !== 'string') {
    throw new RewriteError('rewrite: модель вернула не текст');
  }
  let text = stripFence(raw);
  if (text.length === 0) {
    throw new RewriteError('rewrite: пустой ответ модели');
  }
  if (/[\r\n]/.test(text)) {
    throw new RewriteError('rewrite: ответ многострочный');
  }
  text = stripQuotes(text);
  text = text.replace(/[ \t\u00a0]+/g, ' ').trim();
  if (text.length === 0) {
    throw new RewriteError('rewrite: пустой ответ модели');
  }
  if (text.length > MAX_REWRITE_CHARS) {
    throw new RewriteError(`rewrite: ответ длиннее ${MAX_REWRITE_CHARS} символов`);
  }
  if (text.includes('```')) {
    throw new RewriteError('rewrite: ответ содержит markdown-блок');
  }
  const lower = text.toLocaleLowerCase('ru');
  for (const marker of REFUSAL_MARKERS) {
    if (lower.startsWith(marker)) {
      throw new RewriteError('rewrite: ответ начинается с отказа или пояснения');
    }
  }
  return text;
}

function finishFailure(reason) {
  if (!reason) return 'LLM завершилась без причины';
  if (reason.kind === 'stop') return null;
  const failure = reason.failure;
  if (failure) {
    return `${failure.code ?? 'LLM'}: ${failure.message ?? ''}`.trim();
  }
  return `LLM завершилась с ${reason.kind}`;
}

/**
 * Host-side query rewrite. The only Day 23 component that calls a model: one
 * call per question, temperature 0, maxTokens 300, no retry.
 */
export class RewriteService {
  constructor(llm, options = {}) {
    this.llm = llm ?? null;
    this.provider = options.provider
      || process.env.RERANK_REWRITE_PROVIDER
      || DEFAULT_REWRITE_PROVIDER;
    this.model = options.model
      || process.env.RERANK_REWRITE_MODEL
      || DEFAULT_REWRITE_MODEL;
    this.timeoutMs = options.timeoutMs ?? REWRITE_TIMEOUT_MS;
  }

  get available() {
    return Boolean(this.llm && typeof this.llm.stream === 'function');
  }

  describe() {
    return { provider: this.provider, model: this.model };
  }

  async rewrite(question, options = {}) {
    if (!this.available) {
      throw new RewriteError('rewrite: llm service недоступен');
    }
    if (typeof question !== 'string' || question.trim().length === 0) {
      throw new RewriteError('rewrite: пустой вопрос');
    }
    const started = Date.now();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;

    let text = '';
    try {
      for await (const chunk of this.llm.stream({
        provider: this.provider,
        model: this.model,
        system: REWRITE_SYSTEM_PROMPT,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: question }],
        }],
        temperature: 0,
        maxTokens: 300,
        signal,
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text;
        }
        if (chunk?.type === 'finish') {
          const failure = finishFailure(chunk.reason);
          if (failure) throw new RewriteError(`rewrite: ${failure}`);
        }
      }
    } catch (error) {
      if (error instanceof RewriteError) throw error;
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new RewriteError('rewrite: превышено время ожидания модели');
      }
      throw new RewriteError(`rewrite: ошибка модели (${error?.code ?? error?.name ?? 'LLM'})`);
    }

    const query = validateRewrite(text);
    return {
      query,
      provider: this.provider,
      model: this.model,
      durationMs: Date.now() - started,
    };
  }
}
