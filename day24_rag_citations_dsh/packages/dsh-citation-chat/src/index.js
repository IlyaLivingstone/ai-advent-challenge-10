import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PORT = 3086;
const TOOL_TIMEOUT_MS = 150_000;
export const MIN_QUESTION_CHARS = 3;
export const MAX_QUESTION_CHARS = 1000;

function apiBase() {
  return process.env.CITATION_API_BASE
    || `http://127.0.0.1:${process.env.PORT || DEFAULT_PORT}`;
}

function configuredPanelConfig() {
  try {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    return JSON.parse(readFileSync(path.join(home, 'citation-lab', 'config.json'), 'utf8'));
  } catch (_) {
    return null;
  }
}

/** Optional local mirror of the panel config; only used for diagnostics. */
export function configuredGenerator() {
  const config = configuredPanelConfig();
  return typeof config?.generator === 'string' ? config.generator : null;
}

/** `original` means the tool has no question argument and uses the human turn. */
export function configuredQueryMode() {
  return configuredPanelConfig()?.chatQueryMode === 'original' ? 'original' : 'agent';
}

/** Latest real human message from the tool's owning DSH session. */
export function latestHumanQuestion(agent) {
  const session = agent?.session;
  if (!session || typeof session.snapshotEvents !== 'function') return null;
  const events = session.snapshotEvents();
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== 'user/message') continue;
    const message = event.data?.message ?? event.data;
    if (message?.role !== 'user' || message?.source?.kind !== 'user') continue;
    const text = (Array.isArray(message.content) ? message.content : [])
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim();
    if (text.length > 0) return text;
  }
  return null;
}

function sourceLines(structured) {
  if (!Array.isArray(structured.sources) || structured.sources.length === 0) {
    return ['sources: (пусто)'];
  }
  const lines = ['sources:'];
  for (const [index, source] of structured.sources.entries()) {
    lines.push(
      `  [${index + 1}] ${source.source} · ${source.section} (chunk_id=${source.chunk_id})`,
    );
  }
  return lines;
}

function quoteLines(structured) {
  if (!Array.isArray(structured.quotes) || structured.quotes.length === 0) {
    return ['quotes: (пусто)'];
  }
  const lines = ['quotes:'];
  for (const quote of structured.quotes) {
    lines.push(`  [${quote.chunk_id}] «${quote.quote}»`);
  }
  return lines;
}

/**
 * Format the structured answer for the DSH chat model. `answer` and `quotes`
 * are intentionally visible here: this is the manual chat scenario, not the
 * evaluation panel. Nothing is persisted or logged by the tool.
 */
export function formatStructuredAnswer(payload) {
  const structured = payload?.structured ?? {};
  const verification = payload?.verification ?? {};
  const retrieval = payload?.retrieval ?? {};
  const generator = payload?.generator ?? {};
  const lines = [
    `status: ${structured.status}`,
    `answer: ${structured.answer ?? ''}`,
  ];
  if (structured.status === 'abstain') {
    lines.push(`clarification: ${structured.clarification ?? ''}`);
  }
  lines.push(...sourceLines(structured));
  lines.push(...quoteLines(structured));
  lines.push(
    `verification: ${verification.quoteVerification ?? 'none'}`
      + ` (draft=${verification.draftQuoteCount ?? 0}`
      + ` verified=${verification.verifiedQuoteCount ?? 0}`
      + ` final=${verification.quoteCount ?? 0}`
      + ` unsupported=${verification.unsupportedQuoteCount ?? 0})`,
  );
  lines.push(
    `retrieval: index=${retrieval.index ?? '—'} topK=${retrieval.topK ?? '—'}`
      + ` contextSimilarity=${retrieval.contextSimilarity ?? '—'}`,
  );
  lines.push(
    `generator: ${generator.mode ?? '—'}`
      + ` (${generator.provider ?? 'offline'}/${generator.model ?? 'offline'})`,
  );
  return lines.join('\n');
}

export function createCitationAnswerTool(options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? apiBase();
  const allowQuestion = options.allowQuestion !== false;
  return {
    name: 'citation_answer',
    description: allowQuestion
      ? 'Answer a corpus question with the current Citation Lab settings. Call this before answering a corpus question. question is optional: if omitted, the exact latest user message is used. Returns a structured answer (status, answer, clarification, sources, verbatim quotes) and verification counters. Never invent facts outside its result.'
      : 'Answer the exact latest user message with the current Citation Lab settings. This tool has no question argument; the Host uses the latest human message. Returns a structured answer with sources, verbatim quotes and verification counters. Always call this before answering a corpus question.',
    parameters: allowQuestion
      ? {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            minLength: MIN_QUESTION_CHARS,
            maxLength: MAX_QUESTION_CHARS,
            description: 'Optional focused question. Defaults to the latest user message.',
          },
        },
        additionalProperties: false,
      }
      : {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const originalQuestion = latestHumanQuestion(exec?.agent);
      const candidate = allowQuestion && typeof args?.question === 'string'
        ? args.question.trim()
        : '';
      const modelQuestion = candidate.length >= MIN_QUESTION_CHARS
        && candidate.length <= MAX_QUESTION_CHARS
        ? candidate
        : '';
      const question = allowQuestion ? (modelQuestion || originalQuestion) : originalQuestion;
      if (typeof question !== 'string'
          || question.length < MIN_QUESTION_CHARS
          || question.length > MAX_QUESTION_CHARS) {
        throw new Error(
          `citation_answer: question должен быть строкой ${MIN_QUESTION_CHARS}..${MAX_QUESTION_CHARS} символов`,
        );
      }
      const timeout = AbortSignal.timeout(TOOL_TIMEOUT_MS);
      const signal = exec?.signal ? AbortSignal.any([exec.signal, timeout]) : timeout;
      let response;
      try {
        response = await fetchImpl(`${baseUrl}/citation-lab/api/answer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(allowQuestion
            ? { question, ...(originalQuestion ? { originalQuestion } : {}) }
            : { originalQuestion: question }),
          signal,
        });
      } catch (error) {
        if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw new Error('citation_answer: превышено время ожидания ответа');
        }
        throw new Error(
          `citation_answer: Host API недоступен (${error?.code ?? error?.name ?? 'network'})`,
        );
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) {
        const code = payload?.error ?? payload?.code ?? `HTTP ${response.status}`;
        const message = payload?.message ?? payload?.error ?? 'запрос отклонён';
        throw new Error(`citation_answer: ${code}: ${message}`);
      }
      return formatStructuredAnswer(payload);
    },
  };
}

export const inject = ['tools'];

export function apply(ctx) {
  let dispose = null;
  let allowQuestion = null;

  const syncSchema = () => {
    const next = configuredQueryMode() !== 'original';
    if (next === allowQuestion) return;
    if (dispose) dispose();
    allowQuestion = next;
    dispose = ctx.tools.register(createCitationAnswerTool({ allowQuestion }));
  };

  syncSchema();
  const timer = setInterval(syncSchema, 250);
  timer.unref?.();
  ctx.effect(() => () => {
    clearInterval(timer);
    if (dispose) dispose();
  }, 'citation-chat: follow chatQueryMode');
}
