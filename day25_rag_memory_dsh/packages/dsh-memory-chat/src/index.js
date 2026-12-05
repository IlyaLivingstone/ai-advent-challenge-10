/**
 * `@ilyalivingstone/dsh-memory-chat` — scoped `memory_search` tool for the
 * Day 25 `memory-chat` preset (contract §6.1).
 *
 * The tool reads the visible history of the DSH session that owns it, sends
 * `{sessionId, originalQuestion, history, questionHint?}` to the loopback Host
 * API and formats either the verified structured answer (answer + sources +
 * verbatim quotes) or a legacy restored-only result. Raw retrieval, gold ids
 * and comparison fields are never requested or rendered.
 *
 * Generation and literal verification happen Host-side; this tool does not
 * persist anything and does not generate text in the DSH process.
 */

import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Workspace-sibling import: it keeps the offline `node --test` runnable from a
// fresh checkout without a package-manager install. Both packages live inside
// day25_rag_memory_dsh, so this never reaches outside the project.
import {
  MAX_QUESTION_CHARS,
  MIN_QUESTION_CHARS,
  collapseSpaces,
  extractAgentHistory,
  latestHumanQuestion,
} from '../../dsh-memory-core/src/index.js';

const DEFAULT_PORT = 3087;
const TOOL_TIMEOUT_MS = 150_000;
export const MEMORY_SEARCH_PATH = '/memory-lab/api/memory-search';

export function apiBase() {
  return process.env.MEMORY_API_BASE
    || `http://127.0.0.1:${process.env.PORT || DEFAULT_PORT}`;
}

export function panelConfigPath() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'memory-lab', 'config.json');
}

/**
 * Optional read-only mirror of the panel config. The Host remains the source
 * of truth for retrieval/restore settings; the tool only needs the chat query
 * mode to decide whether the model may pass a question hint.
 */
export function configuredQueryMode(options = {}) {
  const configPath = options.configPath ?? panelConfigPath();
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    return config?.chatQueryMode === 'original' ? 'original' : 'agent';
  } catch {
    return 'agent';
  }
}

function listBlock(title, values, indent = '  ') {
  if (!Array.isArray(values) || values.length === 0) return [`${title}: (пусто)`];
  const lines = [`${title}:`];
  for (const value of values) lines.push(`${indent}- ${value}`);
  return lines;
}

function sourceLines(sources) {
  if (!Array.isArray(sources) || sources.length === 0) return ['sources: (пусто)'];
  const lines = ['sources:'];
  for (const [index, source] of sources.entries()) {
    lines.push(
      `  [${index + 1}] ${source?.file ?? source?.source ?? '—'} · ${source?.section ?? '—'}`
        + ` (chunk_id=${source?.chunk_id ?? '—'})`,
    );
  }
  return lines;
}

function quoteLines(quotes) {
  if (!Array.isArray(quotes) || quotes.length === 0) return ['quotes: (пусто)'];
  const lines = ['quotes:'];
  for (const quote of quotes) {
    lines.push(`  [${quote?.chunk_id ?? '—'}] «${quote?.quote ?? ''}»`);
  }
  return lines;
}

function hitLines(hits) {
  if (!Array.isArray(hits) || hits.length === 0) return ['hits: (пусто)'];
  const lines = ['hits:'];
  for (const hit of hits) {
    lines.push(
      `  [${hit?.rank ?? '—'}] ${hit?.file ?? '—'} · ${hit?.section ?? '—'}`
        + ` (chunk_id=${hit?.chunk_id ?? '—'}, similarity=${hit?.vector_similarity ?? '—'})`,
    );
    if (typeof hit?.text === 'string' && hit.text.length > 0) {
      for (const line of hit.text.split('\n')) lines.push(`      ${line}`);
    }
  }
  return lines;
}

/**
 * Format the restored-only Host result. Intentionally ignores `comparison`,
 * raw hits and any gold fields: the model must answer from restored sources.
 */
export function formatMemorySearchResult(payload) {
  const restored = payload?.restored ?? {};
  const memory = payload?.memory ?? {};
  const lines = [
    `restoredQuestion: ${restored.question ?? ''}`,
    `restoreChanged: ${restored.changed === true}`,
    `restoreReason: ${restored.reason ?? 'unknown'}`,
    `restoreFallback: ${restored.fallback === true}`,
    'memory:',
  ];
  lines.push(...listBlock('  goal', memory.goal ? [memory.goal] : []));
  lines.push(...listBlock('  constraints', memory.constraints));
  lines.push(...listBlock('  clarified', memory.clarified));
  lines.push(
    `index: ${payload?.index ?? '—'} topK: ${payload?.topK ?? '—'}`
      + ` contextSimilarity: ${payload?.contextSimilarity ?? '—'}`,
  );
  lines.push(`weakContext: ${payload?.weakContext === true}`);
  lines.push(`emptyContext: ${payload?.emptyContext === true}`);
  if (payload?.weakContext === true || payload?.emptyContext === true) {
    lines.push(
      'warning: контекста недостаточно — скажи об этом прямо и не выдумывай факты.',
    );
  }
  if (payload?.structured && typeof payload.structured === 'object') {
    const structured = payload.structured;
    lines.push(`status: ${structured.status ?? 'abstain'}`);
    lines.push('publicationRule: опубликуй answer/sources/quotes дословно; не переписывай, не сокращай и не добавляй текст от себя.');
    lines.push(`answer: ${structured.answer ?? 'Не знаю.'}`);
    if (structured.status === 'abstain') {
      lines.push(`clarification: ${structured.clarification ?? ''}`);
    }
    lines.push(...sourceLines(structured.sources));
    lines.push(...quoteLines(structured.quotes));
    const verification = payload.verification ?? {};
    lines.push(
      `verification: ${verification.quoteVerification ?? 'none'}`
        + ` (draft=${verification.draftQuoteCount ?? 0}`
        + ` verified=${verification.verifiedQuoteCount ?? 0}`
        + ` final=${verification.quoteCount ?? 0}`
        + ` unsupported=${verification.unsupportedQuoteCount ?? 0})`,
    );
    const generator = payload.generator ?? {};
    lines.push(`generator: ${generator.mode ?? '—'}`);
    return lines.join('\n');
  }
  lines.push(...sourceLines(payload?.sources));
  lines.push(...hitLines(payload?.hits));
  return lines.join('\n');
}

function questionHintFrom(args, allowQuestion) {
  if (!allowQuestion || typeof args?.question !== 'string') return '';
  const hint = collapseSpaces(args.question);
  if (hint.length < MIN_QUESTION_CHARS || hint.length > MAX_QUESTION_CHARS) return '';
  return hint;
}

export function createMemorySearchTool(options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? apiBase();
  const allowQuestion = options.allowQuestion !== false;
  return {
    name: 'memory_search',
    description: allowQuestion
      ? 'Restore the standalone question from visible chat history, retrieve corpus sources and return a Host-generated answer with mandatory sources and verbatim quotes. Always call this before answering. Publish answer, sources and quotes without rewriting or adding facts. question is an optional clarification hint; restored question is rebuilt from history.'
      : 'Restore the standalone question from visible chat history and return a Host-generated answer with mandatory sources and verbatim quotes. This tool has no question argument; the Host uses the latest human message. Always call this before answering. Publish answer, sources and quotes without rewriting or adding facts.',
    parameters: allowQuestion
      ? {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            minLength: MIN_QUESTION_CHARS,
            maxLength: MAX_QUESTION_CHARS,
            description: 'Optional clarification hint. The restored question still comes from history.',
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
      const agent = exec?.agent;
      const originalQuestion = latestHumanQuestion(agent);
      if (typeof originalQuestion !== 'string' || originalQuestion.length === 0) {
        throw new Error('memory_search: в сессии не найден видимый вопрос пользователя');
      }
      const sessionId = agent?.id ?? agent?.session?.id;
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        throw new Error('memory_search: session_id_missing');
      }
      const history = extractAgentHistory(agent);
      const hint = questionHintFrom(args, allowQuestion);
      const body = {
        sessionId,
        originalQuestion,
        history,
        ...(hint.length > 0 ? { questionHint: hint } : {}),
      };

      const timeout = AbortSignal.timeout(TOOL_TIMEOUT_MS);
      const signal = exec?.signal ? AbortSignal.any([exec.signal, timeout]) : timeout;
      let response;
      try {
        response = await fetchImpl(`${baseUrl}${MEMORY_SEARCH_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw new Error('memory_search_timeout: превышено время ожидания Host API');
        }
        throw new Error(
          `memory_search: Host API недоступен (${error?.code ?? error?.name ?? 'network'})`,
        );
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) {
        const code = payload?.error ?? payload?.code ?? `HTTP ${response.status}`;
        const message = payload?.message ?? payload?.error ?? 'запрос отклонён';
        throw new Error(`memory_search: ${code}: ${message}`);
      }
      return formatMemorySearchResult(payload);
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
    dispose = ctx.tools.register(createMemorySearchTool({ allowQuestion }));
  };

  syncSchema();
  const timer = setInterval(syncSchema, 250);
  timer.unref?.();
  ctx.effect(() => () => {
    clearInterval(timer);
    if (dispose) dispose();
  }, 'memory-chat: follow chatQueryMode');
}
