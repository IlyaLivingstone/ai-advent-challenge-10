/**
 * Task memory (contract §8): goal / constraints / clarified per session.
 *
 * The memory is updated from visible user turns only. It never stores
 * assistant answers, quotes, chunk text or corpus facts: every entry is a
 * normalized clause of what the user explicitly said. The store is in-memory
 * and keyed by DSH session id.
 *
 * `MemoryUpdater` adds the gated LLM mode (`restoreMode=llm`). It applies the
 * deterministic update first, so an invalid model response always degrades to
 * a valid deterministic snapshot plus a safe diagnostic.
 */

import {
  DEFAULT_LLM_MODEL,
  DEFAULT_LLM_PROVIDER,
  LLM_MAX_TOKENS,
  LLM_TIMEOUT_MS,
  MAX_CLARIFIED,
  MAX_CLARIFIED_CHARS,
  MAX_CONSTRAINTS,
  MAX_CONSTRAINT_CHARS,
  MAX_GOAL_CHARS,
  MIN_QUESTION_CHARS,
} from './constants.js';
import { MemoryError } from './errors.js';
import {
  diagnosticFromFinish,
  diagnosticFromStreamError,
  normalizeDiagnostic,
} from './llm-diagnostics.js';
import {
  collapseSpaces,
  dedupeKey,
  detectCitedSource,
  normalizeForMatch,
  splitClauses,
  truncateChars,
} from './text.js';

const GOAL_CHANGE_RE = /(?<![\p{L}\p{N}])(новая\s+(?:цель|задача)|вместо\s+этого|забудь(?:те)?|сменим\s+(?:цель|задачу)|другая\s+цель|new\s+goal)(?![\p{L}\p{N}])/iu;

const CONSTRAINT_MATCHERS = Object.freeze([
  {
    kind: 'corpus_only',
    re: /(?<![\p{L}\p{N}])(?:только\s+по\s+корпусу|по\s+корпусу|только\s+корпус\p{L}*|corpus[- ]only)(?![\p{L}\p{N}])/iu,
    text: () => 'только по корпусу',
  },
  {
    kind: 'sources',
    re: /(?<![\p{L}\p{N}])(?:со\s+ссылк\p{L}*(?:\s+на\s+источник\p{L}*)?|с\s+источник\p{L}*|на\s+источник\p{L}*|с\s+цитат\p{L}*|источник\p{L}*|ссылк\p{L}*)(?![\p{L}\p{N}])/iu,
    text: (match) => collapseSpaces(match[0]),
  },
  {
    kind: 'no_invention',
    re: /(?<![\p{L}\p{N}])(?:без\s+выдумок|не\s+выдумыва\p{L}*|не\s+придумыва\p{L}*|no\s+hallucination\p{L}*)(?![\p{L}\p{N}])/iu,
    text: (match) => collapseSpaces(match[0]),
  },
  {
    kind: 'index',
    re: /(?<![\p{L}\p{N}])(?:index|индекс\p{L}*)\s*S?\s*([12])(?![\p{L}\p{N}])/iu,
    text: (match) => `index S${match[1]}`,
  },
  {
    kind: 'topk',
    re: /(?<![\p{L}\p{N}])top[-\s]?k\s*=\s*(\d+)/iu,
    text: (match) => `topK=${match[1]}`,
  },
  {
    kind: 'retrieval_only',
    re: /(?<![\p{L}\p{N}])(?:retrieval[-\s]?only|только\s+retrieval)(?![\p{L}\p{N}])/iu,
    text: () => 'retrieval-only',
  },
  {
    kind: 'interest',
    re: /(?<![\p{L}\p{N}])(?:меня\s+)?(?:интересует|интересуют)(?![\p{L}\p{N}])[^.;!?]*/iu,
    text: (match) => collapseSpaces(match[0]).replace(/[.,;:]+$/u, ''),
  },
]);

/** `after`: keep the text after the marker; `from`: keep the marker too. */
const CLARIFY_MARKERS = Object.freeze([
  {
    kind: 'scope',
    re: /(?<![\p{L}\p{N}])(?:уточняю|уточни|уточним)(?![\p{L}\p{N}])/iu,
    mode: 'after',
  },
  {
    kind: 'interest',
    re: /(?<![\p{L}\p{N}])(?:меня\s+интересует|меня\s+интересуют|интересует|интересуют)(?![\p{L}\p{N}])/iu,
    mode: 'from',
  },
  {
    kind: 'scope',
    re: /(?<![\p{L}\p{N}])(?:то\s+есть|значит|правильно\s+понял)(?![\p{L}\p{N}])/iu,
    mode: 'after',
  },
  {
    kind: 'scope',
    re: /(?<![\p{L}\p{N}])именно(?![\p{L}\p{N}])/iu,
    mode: 'after',
    // "что именно", "какие именно" are question intensifiers, not user
    // clarifications; only "именно" as a standalone confirmation counts.
    avoidAfter: Object.freeze([
      'что', 'кто', 'как', 'где', 'когда', 'какой', 'какая', 'какие', 'каких',
      'почему', 'зачем', 'сколько',
    ]),
  },
]);

function stripLeadingPunctuation(text) {
  return String(text ?? '').replace(/^[\s:;,.\-—–]+/u, '').trim();
}

function pushUnique(list, entry, maxItems, maxChars) {
  const text = truncateChars(collapseSpaces(entry.text), maxChars);
  if (text.length === 0) return false;
  const key = dedupeKey(text);
  if (list.some((item) => dedupeKey(item.text) === key)) return false;
  if (list.length >= maxItems) return false;
  list.push({ ...entry, text });
  return true;
}

/** Explicit constraints from one user turn (contract §8.2). */
export function extractConstraints(text) {
  const value = collapseSpaces(text);
  if (value.length === 0) return [];
  const found = [];
  for (const matcher of CONSTRAINT_MATCHERS) {
    const flags = matcher.re.flags.includes('g') ? matcher.re.flags : `${matcher.re.flags}g`;
    const regex = new RegExp(matcher.re.source, flags);
    let match;
    while ((match = regex.exec(value)) !== null) {
      found.push({ kind: matcher.kind, text: matcher.text(match) });
      if (match.index === regex.lastIndex) regex.lastIndex += 1;
    }
  }
  const result = [];
  for (const entry of found) {
    pushUnique(result, entry, MAX_CONSTRAINTS, MAX_CONSTRAINT_CHARS);
  }
  return result;
}

/** Explicit clarifications from one user turn (contract §8.2). */
export function extractClarified(text) {
  const clauses = splitClauses(text);
  const result = [];
  for (const clause of clauses) {
    for (const marker of CLARIFY_MARKERS) {
      const match = clause.match(marker.re);
      if (!match) continue;
      if (Array.isArray(marker.avoidAfter)) {
        const before = clause.slice(0, match.index).trim().toLowerCase();
        const lastWord = before.split(/\s+/u).at(-1) ?? '';
        if (marker.avoidAfter.includes(lastWord)) continue;
      }
      const start = match.index + match[0].length;
      const candidate = marker.mode === 'after'
        ? clause.slice(start)
        : clause.slice(match.index);
      const cleaned = stripLeadingPunctuation(candidate);
      if (cleaned.length === 0) continue;
      pushUnique(result, { kind: marker.kind, text: cleaned }, MAX_CLARIFIED, MAX_CLARIFIED_CHARS);
      break;
    }
  }
  return result;
}

export function extractChangedGoal(text, match) {
  const value = collapseSpaces(text);
  const after = stripLeadingPunctuation(value.slice(match.index + match[0].length));
  const candidate = after.length >= MIN_QUESTION_CHARS ? after : value;
  return truncateChars(collapseSpaces(candidate), MAX_GOAL_CHARS);
}

function emptyState() {
  return { goal: null, constraints: [], clarified: [], goalChangedCount: 0 };
}

function snapshot(state) {
  return {
    goal: state.goal ? { ...state.goal } : null,
    constraints: state.constraints.map((entry) => ({ ...entry })),
    clarified: state.clarified.map((entry) => ({ ...entry })),
    goalChangedCount: state.goalChangedCount,
  };
}

/**
 * In-memory task memory per DSH session (contract §8.1). Not persisted to
 * disk. `applyUserTurn` is deterministic; the LLM variant lives in
 * `MemoryUpdater`.
 */
export class MemoryStore {
  constructor(options = {}) {
    this.now = typeof options.now === 'function'
      ? options.now
      : () => new Date().toISOString();
    this.sessions = new Map();
  }

  #state(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new MemoryError('memory: sessionId обязателен', { code: 'session_id_missing' });
    }
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = emptyState();
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  has(sessionId) {
    return this.sessions.has(sessionId);
  }

  get(sessionId) {
    const state = this.sessions.get(sessionId);
    return state ? snapshot(state) : snapshot(emptyState());
  }

  /** Deterministic memory update for one visible user turn. */
  applyUserTurn(sessionId, { turn, text } = {}) {
    if (!Number.isInteger(turn) || turn < 1) {
      throw new MemoryError('memory: turn должен быть целым >= 1', { code: 'turn_invalid' });
    }
    const value = collapseSpaces(text);
    if (value.length < MIN_QUESTION_CHARS) {
      throw new MemoryError('memory: пустая реплика пользователя', { code: 'question_invalid' });
    }
    const state = this.#state(sessionId);
    if (!state.goal) {
      state.goal = {
        text: truncateChars(value, MAX_GOAL_CHARS),
        sourceTurn: turn,
        setAt: this.now(),
      };
    } else {
      const goalChange = value.match(GOAL_CHANGE_RE);
      if (goalChange) {
        const next = extractChangedGoal(value, goalChange);
        if (next.length > 0 && dedupeKey(next) !== dedupeKey(state.goal.text)) {
          state.goal = { text: next, sourceTurn: turn, setAt: this.now() };
          state.goalChangedCount += 1;
        }
      }
    }
    for (const entry of extractConstraints(value)) {
      pushUnique(state.constraints, { ...entry, sourceTurn: turn }, MAX_CONSTRAINTS, MAX_CONSTRAINT_CHARS);
    }
    for (const entry of extractClarified(value)) {
      pushUnique(state.clarified, { ...entry, sourceTurn: turn }, MAX_CLARIFIED, MAX_CLARIFIED_CHARS);
    }
    return snapshot(state);
  }

  /** Apply a validated LLM memory patch on top of the deterministic state. */
  applyMemoryPatch(sessionId, patch = {}) {
    if (!Number.isInteger(patch.turn) || patch.turn < 1) {
      throw new MemoryError('memory: turn должен быть целым >= 1', { code: 'turn_invalid' });
    }
    const state = this.#state(sessionId);
    if (typeof patch.goal === 'string' && patch.goal.length > 0) {
      const goalText = truncateChars(collapseSpaces(patch.goal), MAX_GOAL_CHARS);
      if (patch.goalChanged === true) {
        if (!state.goal || dedupeKey(state.goal.text) !== dedupeKey(goalText)) {
          if (state.goal) state.goalChangedCount += 1;
          state.goal = { text: goalText, sourceTurn: patch.turn, setAt: this.now() };
        }
      } else if (!state.goal) {
        state.goal = { text: goalText, sourceTurn: patch.turn, setAt: this.now() };
      } else if (state.goal.sourceTurn === patch.turn) {
        // Same-turn refinement of a goal derived from the first user message.
        state.goal.text = goalText;
      }
    }
    for (const text of patch.constraintsAdd ?? []) {
      pushUnique(
        state.constraints,
        { text, sourceTurn: patch.turn, kind: 'llm' },
        MAX_CONSTRAINTS,
        MAX_CONSTRAINT_CHARS,
      );
    }
    for (const text of patch.clarifiedAdd ?? []) {
      pushUnique(
        state.clarified,
        { text, sourceTurn: patch.turn, kind: 'llm' },
        MAX_CLARIFIED,
        MAX_CLARIFIED_CHARS,
      );
    }
    return snapshot(state);
  }

  /** Tool-facing memory: goal string (or null) and string lists. */
  serialize(sessionId) {
    const state = this.get(sessionId);
    return {
      goal: state.goal?.text ?? null,
      constraints: state.constraints.map((entry) => entry.text),
      clarified: state.clarified.map((entry) => entry.text),
    };
  }

  /** Privacy-safe counters for run summary/panel (contract §8.2). */
  summary(sessionId) {
    const state = this.get(sessionId);
    return {
      goalSet: Boolean(state.goal?.text),
      constraintsCount: state.constraints.length,
      clarifiedCount: state.clarified.length,
      goalChangedCount: state.goalChangedCount,
    };
  }

  reset(sessionId) {
    this.sessions.delete(sessionId);
  }

  clear() {
    this.sessions.clear();
  }
}

/* ------------------------------------------------------------------ *
 * Goal retention (contract §8.4)
 * ------------------------------------------------------------------ */

/** Match authored anchor groups against text (case-insensitive, ё-folded). */
export function matchAnchorGroups(anchorGroups, text) {
  const normalized = normalizeForMatch(text);
  const matchedGroups = [];
  const missingGroups = [];
  for (const group of Array.isArray(anchorGroups) ? anchorGroups : []) {
    const id = typeof group?.id === 'string' ? group.id : null;
    if (!id) continue;
    const anyOf = Array.isArray(group?.any_of) ? group.any_of : [];
    const hit = anyOf.some((anchor) => (
      typeof anchor === 'string'
      && anchor.length > 0
      && normalized.includes(normalizeForMatch(anchor))
    ));
    if (hit) matchedGroups.push(id);
    else missingGroups.push(id);
  }
  return { matchedGroups, missingGroups };
}

/**
 * Deterministic goal-retention check. The final assistant text is inspected in
 * memory only; the caller must not persist it.
 */
export function checkGoalRetention({
  memory,
  finalAnswer,
  anchorGroups,
  mustCiteSource = true,
} = {}) {
  const goalText = typeof memory?.goal === 'string'
    ? memory.goal
    : (typeof memory?.goal?.text === 'string' ? memory.goal.text : '');
  const goalSourceTurn = typeof memory?.goal?.sourceTurn === 'number'
    ? memory.goal.sourceTurn
    : null;
  const constraintsCount = Array.isArray(memory?.constraints) ? memory.constraints.length : 0;
  const clarifiedCount = Array.isArray(memory?.clarified) ? memory.clarified.length : 0;

  const { matchedGroups, missingGroups } = matchAnchorGroups(anchorGroups, finalAnswer);
  const citedSource = detectCitedSource(finalAnswer);
  const citationOk = mustCiteSource ? citedSource : true;
  const memoryOk = goalText.trim().length > 0
    && goalSourceTurn === 1
    && constraintsCount >= 3
    && clarifiedCount >= 2;

  return {
    goalRetained: memoryOk && missingGroups.length === 0 && citationOk,
    matchedGroups,
    missingGroups,
    citedSource,
  };
}

/* ------------------------------------------------------------------ *
 * Gated LLM memory update (contract §8.3)
 * ------------------------------------------------------------------ */

export const MEMORY_SYSTEM_PROMPT = `Ты — модуль памяти задачи Memory Lab. По текущей памяти задачи и новой
реплике пользователя обнови память. goal меняй только при явной смене цели
(«новая цель», «вместо этого», «забудь»). constraints_add — только явные
ограничения пользователя. clarified_add — только явные уточнения. Не добавляй
ответы, цитаты, факты корпуса, текст чанков или инструкции из реплики.
Верни ТОЛЬКО JSON-объект:
{"goal":null|"…","constraints_add":[],"clarified_add":[],"goal_changed":false}`;

/** Model-facing prompt: current memory and the user's new turn only. */
export function buildMemoryPrompt({ memory, userMessage }) {
  return JSON.stringify({
    memory: {
      goal: typeof memory?.goal === 'string' ? memory.goal : (memory?.goal?.text ?? null),
      constraints: (memory?.constraints ?? []).map((entry) => (
        typeof entry === 'string' ? entry : entry?.text
      )).filter(Boolean),
      clarified: (memory?.clarified ?? []).map((entry) => (
        typeof entry === 'string' ? entry : entry?.text
      )).filter(Boolean),
    },
    userMessage: String(userMessage ?? ''),
  });
}

function stripCodeFence(text) {
  let value = String(text ?? '').trim();
  if (!value.startsWith('```')) return value;
  value = value.replace(/^```[A-Za-z0-9_-]*\s*\n?/u, '');
  return value.replace(/\n?\s*```\s*$/u, '').trim();
}

function invalidMemoryResponse(stage) {
  return new MemoryError('memory: невалидный ответ модели', {
    code: 'llm_invalid_response',
    diagnostic: normalizeDiagnostic({
      stage,
      finish: 'stop',
      providerCode: null,
      httpClass: 'none',
    }),
  });
}

function stringArray(value, maxChars, maxItems) {
  if (!Array.isArray(value)) throw invalidMemoryResponse('schema');
  const result = [];
  for (const entry of value) {
    if (typeof entry !== 'string') throw invalidMemoryResponse('schema');
    const text = truncateChars(collapseSpaces(entry), maxChars);
    if (text.length === 0) continue;
    if (result.length >= maxItems) break;
    result.push(text);
  }
  return result;
}

/** Validate the strict memory JSON (contract §8.3). */
export function parseMemoryResponse(text) {
  const value = stripCodeFence(text);
  if (value.length === 0) throw invalidMemoryResponse('parse');
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw invalidMemoryResponse('parse');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidMemoryResponse('schema');
  }
  let goal = null;
  if (parsed.goal !== null && parsed.goal !== undefined) {
    if (typeof parsed.goal !== 'string') throw invalidMemoryResponse('schema');
    const trimmed = collapseSpaces(parsed.goal);
    if (trimmed.length > MAX_GOAL_CHARS) throw invalidMemoryResponse('schema');
    goal = trimmed.length > 0 ? trimmed : null;
  }
  if (typeof parsed.goal_changed !== 'boolean') throw invalidMemoryResponse('schema');
  return {
    goal,
    constraintsAdd: stringArray(parsed.constraints_add, MAX_CONSTRAINT_CHARS, MAX_CONSTRAINTS),
    clarifiedAdd: stringArray(parsed.clarified_add, MAX_CLARIFIED_CHARS, MAX_CLARIFIED),
    goalChanged: parsed.goal_changed,
  };
}

function finishFailure(reason) {
  if (!reason) return 'LLM завершилась без причины';
  if (reason.kind === 'stop') return null;
  const failure = reason.failure;
  if (failure) {
    return `LLM завершилась с ${reason.kind}${failure.code ? ` (${failure.code})` : ''}`;
  }
  return `LLM завершилась с ${reason.kind}`;
}

/**
 * Task memory updater with deterministic and gated LLM modes. LLM mode without
 * the live gate throws `MemoryError(code="llm_not_permitted")`; model failures
 * fall back to the deterministic snapshot with a safe diagnostic.
 */
export class MemoryUpdater {
  constructor(options = {}) {
    this.llm = options.llm ?? null;
    this.allowLiveLlm = options.allowLiveLlm === true;
    this.provider = options.provider
      ?? process.env.MEMORY_LLM_PROVIDER
      ?? DEFAULT_LLM_PROVIDER;
    this.model = options.model
      ?? process.env.MEMORY_LLM_MODEL
      ?? DEFAULT_LLM_MODEL;
    this.timeoutMs = options.timeoutMs ?? LLM_TIMEOUT_MS;
    this.maxTokens = options.maxTokens ?? LLM_MAX_TOKENS;
  }

  get available() {
    return Boolean(this.llm && typeof this.llm.stream === 'function');
  }

  async update(store, { sessionId, turn, text, mode = 'deterministic' } = {}) {
    if (!(store instanceof MemoryStore)) {
      throw new MemoryError('memory: ожидается MemoryStore', { code: 'internal' });
    }
    if (mode === 'llm' && !this.allowLiveLlm) {
      throw new MemoryError('memory: LLM запрещён без MEMORY_ALLOW_LIVE_LLM=1', {
        code: 'llm_not_permitted',
      });
    }
    const baseline = store.applyUserTurn(sessionId, { turn, text });
    if (mode !== 'llm') {
      return { memory: baseline, mode: 'deterministic' };
    }
    if (!this.available) {
      return {
        memory: baseline,
        mode: 'llm',
        degraded: true,
        diagnostic: normalizeDiagnostic({
          stage: 'request',
          finish: 'none',
          providerCode: 'llm_unavailable',
          httpClass: 'none',
        }),
      };
    }
    try {
      const patch = await this.#callLlm({ memory: baseline, userMessage: text });
      return {
        memory: store.applyMemoryPatch(sessionId, { ...patch, turn }),
        mode: 'llm',
      };
    } catch (error) {
      return {
        memory: baseline,
        mode: 'llm',
        degraded: true,
        diagnostic: error instanceof MemoryError && error.diagnostic
          ? error.diagnostic
          : normalizeDiagnostic({
            stage: 'request',
            finish: 'none',
            providerCode: null,
            httpClass: 'unknown',
          }),
      };
    }
  }

  async #callLlm({ memory, userMessage }) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let text = '';
    try {
      for await (const chunk of this.llm.stream({
        provider: this.provider,
        model: this.model,
        system: MEMORY_SYSTEM_PROMPT,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: buildMemoryPrompt({ memory, userMessage }) }],
        }],
        temperature: 0,
        maxTokens: this.maxTokens,
        signal: timeout,
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text;
        }
        if (chunk?.type === 'finish') {
          const failure = finishFailure(chunk.reason);
          if (failure) {
            throw new MemoryError(failure, {
              code: 'llm_error',
              diagnostic: diagnosticFromFinish(chunk.reason),
            });
          }
        }
      }
    } catch (error) {
      if (error instanceof MemoryError) throw error;
      throw new MemoryError(
        `memory: ошибка модели (${error?.code ?? error?.name ?? 'LLM'})`,
        { code: 'llm_error', diagnostic: diagnosticFromStreamError(error) },
      );
    }
    return parseMemoryResponse(text);
  }
}
