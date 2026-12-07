import {
  CRITERIA,
  SCRIPTS,
} from './constants.js';
import { sha256Hex } from './util.js';

/** Fixed synthetic prompts from docs/day26-contract.md §5.6. Never private. */
export const PROMPTS = Object.freeze({
  P1: {
    id: 'P1',
    category: 'quality',
    text: 'What is 17 * 23? Reply with the number only.',
  },
  P2: {
    id: 'P2',
    category: 'quality',
    text: 'Explain in exactly three bullet points why the sky is blue.',
  },
  P3: {
    id: 'P3',
    category: 'quality',
    text: 'Write a Python function add(a, b) that returns the sum. Output only the code block.',
  },
});

export const SHORT_PROMPT_ID = 'S';
export const LONG_PROMPT_ID = 'L';

export const SHORT_PROMPT_TEXT =
  "Text: Local language models run on the user's own hardware and avoid sending data to remote servers." +
  '\n\nSummarize the text above in one short sentence.';

export const FILLER_SENTENCE = 'The quick brown fox jumps over the lazy dog. ';
export const FILLER_PREFIX = 'Text: ';
export const FILLER_INSTRUCTION = '\n\nSummarize the text above in one short sentence.';

/** Tokenizer estimate for the synthetic filler; the real count comes from prompt_eval_count. */
// Calibrated on qwen2 tokenizer for the repeated filler: 4.0 chars/token
// undershot sweep targets by ~10%; 4.45 keeps actual prompt tokens within ±5%.
export const CHARS_PER_TOKEN = 4.45;

export function buildShortPrompt() {
  return SHORT_PROMPT_TEXT;
}

/**
 * Deterministic long prompt: repeat a full sentence (never cut it mid-sentence)
 * until the estimated token target is reached, then append the instruction.
 */
export function buildFillerPrompt(targetTokens = 1024, { charsPerToken = CHARS_PER_TOKEN } = {}) {
  const targetChars = Math.max(1, Math.round(Number(targetTokens) * charsPerToken));
  const bodyTarget = Math.max(
    FILLER_SENTENCE.length,
    targetChars - FILLER_PREFIX.length - FILLER_INSTRUCTION.length,
  );
  const repeats = Math.ceil(bodyTarget / FILLER_SENTENCE.length);
  return FILLER_PREFIX + FILLER_SENTENCE.repeat(repeats) + FILLER_INSTRUCTION;
}

export function estimatePromptTokens(text, charsPerToken = CHARS_PER_TOKEN) {
  return Math.ceil(String(text ?? '').length / charsPerToken);
}

export function promptHash(text) {
  return `sha256:${sha256Hex(text)}`;
}

/** Metadata that is allowed in reports: ID, hash, lengths — never the text itself. */
export function promptDescriptor(id, text) {
  return {
    promptId: id,
    promptHash: promptHash(text),
    promptChars: String(text).length,
    estimatedPromptTokens: estimatePromptTokens(text),
  };
}

export function qualityPrompts() {
  return Object.values(PROMPTS).map((prompt) => ({ ...prompt }));
}

/**
 * Heuristic quality check (contract §5.6). For thinking models num_predict may be
 * spent on `thinking`, leaving `response` empty with done_reason=length:
 * that is `inconclusive`, not a methodology failure.
 */
export function evaluateQuality(promptId, { responseText = '', doneReason = '', numPredict = 0 } = {}) {
  const text = String(responseText ?? '');
  const trimmed = text.trim();
  const emptyThinkingBudget = trimmed.length === 0 && doneReason === 'length';

  if (promptId === 'P1') {
    if (/\b391\b/.test(text)) return { verdict: 'pass', note: 'expected value present' };
    if (emptyThinkingBudget) return { verdict: 'inconclusive', note: 'empty response, thinking consumed num_predict' };
    return { verdict: 'fail', note: 'expected value missing' };
  }

  if (promptId === 'P2') {
    const markers = text
      .split('\n')
      .filter((line) => /^\s*(?:[-*]|\d+[.)])\s+/.test(line)).length;
    if (trimmed.length > 0 && markers >= 2) {
      return { verdict: 'pass', note: `bullet markers: ${markers}` };
    }
    if (emptyThinkingBudget) return { verdict: 'inconclusive', note: 'empty response, thinking consumed num_predict' };
    return { verdict: 'fail', note: `bullet markers: ${markers}` };
  }

  if (promptId === 'P3') {
    if (/def\s+add\s*\(/.test(text) && /\breturn\b/.test(text)) {
      return { verdict: 'pass', note: 'function signature and return present' };
    }
    if (emptyThinkingBudget) return { verdict: 'inconclusive', note: 'empty response, thinking consumed num_predict' };
    return { verdict: 'fail', note: 'function signature or return missing' };
  }

  return { verdict: 'inconclusive', note: `unknown prompt id ${promptId}` };
}

/** Returns the prompts used by the suite; handy for tests and docs. */
export function buildSuitePrompts({ longTargetTokens = 1024 } = {}) {
  return {
    S: buildShortPrompt(),
    L: buildFillerPrompt(longTargetTokens),
    P1: PROMPTS.P1.text,
    P2: PROMPTS.P2.text,
    P3: PROMPTS.P3.text,
  };
}

export const PROMPT_TOKEN_RANGES = Object.freeze({
  S: { min: CRITERIA.promptShortMinTokens, max: CRITERIA.promptShortMaxTokens },
  L: { min: CRITERIA.promptLongMinTokens, max: CRITERIA.promptLongMaxTokens },
});

export function isPromptWithinRange(promptId, tokens) {
  const range = PROMPT_TOKEN_RANGES[promptId];
  if (!range || !Number.isFinite(tokens)) return null;
  return tokens >= range.min && tokens <= range.max;
}

export const PROMPT_LENGTH_TARGETS = SCRIPTS.promptLengthTargets;
