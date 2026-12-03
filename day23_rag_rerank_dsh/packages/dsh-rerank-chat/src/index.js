import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PORT = 3084;
const TOOL_TIMEOUT_MS = 150_000;

function configuredQueryMode() {
  try {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const config = JSON.parse(readFileSync(path.join(home, 'rerank-lab', 'config.json'), 'utf8'));
    return config.chatQueryMode === 'original' ? 'original' : 'agent';
  } catch (_) {
    return 'agent';
  }
}

function apiBase() {
  return process.env.RERANK_API_BASE
    || `http://127.0.0.1:${process.env.PORT || DEFAULT_PORT}`;
}

/** Format private chunks for the model; this text never enters matrix summaries. */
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

export function formatChatContext(payload) {
  const hits = Array.isArray(payload?.hits) ? payload.hits : [];
  const lines = [
    `rerank_search: ${hits.length} hit(s), index=${payload.index}, variant=${payload.variant}`
      + `, rewrite=${payload.rewritten ? 'yes' : 'no'}`,
    `params: candidatePool=${payload.params?.candidatePool}`
      + ` preTopK=${payload.params?.preTopK} postTopK=${payload.params?.postTopK}`
      + ` threshold=${payload.params?.similarityThreshold ?? 'off'}`,
  ];
  if (hits.length === 0) {
    lines.push('Ничего не найдено. Скажи, что контекста недостаточно; не выдумывай ответ.');
    return lines.join('\n');
  }
  for (const hit of hits) {
    lines.push(
      `[${hit.rank}] chunk_id=${hit.chunk_id} file=${hit.file}:${hit.lines}`
        + ` section=${hit.section ?? ''}`,
    );
    if (typeof hit.text === 'string' && hit.text.length > 0) {
      lines.push(hit.text.trim());
    }
  }
  return lines.join('\n');
}

export function createRerankSearchTool(options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? apiBase();
  const allowQuery = options.allowQuery !== false;
  return {
    name: 'rerank_search',
    description: allowQuery
      ? 'Search the local Day 21 corpus using the current Rerank Lab panel settings. Call this before answering a corpus question. Returns ranked chunks with file, lines and text. query is optional.'
      : 'Search the local Day 21 corpus using the exact latest user message and the current Rerank Lab panel settings. Call this before answering a corpus question. Returns ranked chunks with file, lines and text.',
    parameters: allowQuery
      ? {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional focused search query.' },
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
      const timeout = AbortSignal.timeout(TOOL_TIMEOUT_MS);
      const signal = exec?.signal ? AbortSignal.any([exec.signal, timeout]) : timeout;
      const originalQuestion = latestHumanQuestion(exec?.agent);
      const modelQuestion = allowQuery && typeof args?.query === 'string'
        ? args.query.trim()
        : null;
      const question = allowQuery ? (modelQuestion || originalQuestion) : originalQuestion;
      if (!question) {
        throw new Error('rerank_search: не удалось получить вопрос пользователя');
      }
      let response;
      try {
        response = await fetchImpl(`${baseUrl}/rerank-lab/api/chat-search`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(allowQuery
            ? { question, ...(originalQuestion ? { originalQuestion } : {}) }
            : { originalQuestion: question }),
          signal,
        });
      } catch (error) {
        if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw new Error('rerank_search: превышено время ожидания retrieval');
        }
        throw new Error(`rerank_search: Host API недоступен (${error?.code ?? error?.name ?? 'network'})`);
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) {
        throw new Error(
          `rerank_search: ${payload?.code ?? `HTTP ${response.status}`}: ${payload?.error ?? 'запрос отклонён'}`,
        );
      }
      return formatChatContext(payload);
    },
  };
}

export const inject = ['tools'];

export function apply(ctx) {
  let dispose = null;
  let allowQuery = null;

  const syncSchema = () => {
    const next = configuredQueryMode() !== 'original';
    if (next === allowQuery) return;
    if (dispose) dispose();
    allowQuery = next;
    dispose = ctx.tools.register(createRerankSearchTool({ allowQuery }));
  };

  syncSchema();
  const timer = setInterval(syncSchema, 250);
  timer.unref?.();
  ctx.effect(() => () => {
    clearInterval(timer);
    if (dispose) dispose();
  }, 'rerank-chat: follow chatQueryMode');
}
