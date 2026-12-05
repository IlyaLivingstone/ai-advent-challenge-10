/**
 * DSH session history extraction (contract §6.1, §7.1, §14.1).
 *
 * The tool and the Host both read the owning DSH session through
 * `exec.agent.session.snapshotEvents()`. Only real visible turns are kept:
 *
 * - `user/message` with `source.kind === "user"` (the human turn);
 * - `assistant/message` with role `assistant`.
 *
 * `system/*`, `tool/*`, injected/`agent-inject` events and tool-only assistant
 * messages are ignored. The newest messages win; the result is chronological
 * (oldest first) and capped at 12 messages / 6000 characters.
 */

import { HISTORY_MAX_CHARS, HISTORY_MAX_MESSAGES } from './constants.js';
import { truncateChars } from './text.js';

export const EXCLUDED_ASSISTANT_SOURCES = Object.freeze([
  'system',
  'tool',
  'injected',
  'agent-inject',
]);

function contentBlocksText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

/** Text of a DSH message; empty when the message has no visible text. */
export function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  return contentBlocksText(message.content)
    .replace(/\r\n/gu, '\n')
    .replace(/\r/gu, '\n')
    .trim();
}

/**
 * Convert one DSH session event into a history entry, or `null` when the event
 * is not a visible user/assistant turn.
 */
export function historyEntryFromEvent(event) {
  const type = event?.type;
  if (type !== 'user/message' && type !== 'assistant/message') return null;
  const message = event?.data?.message ?? event?.data;
  if (!message || typeof message !== 'object') return null;
  const role = message.role;
  if (role !== 'user' && role !== 'assistant') return null;
  const sourceKind = message.source?.kind;
  if (role === 'user') {
    if (sourceKind !== 'user') return null;
  } else if (EXCLUDED_ASSISTANT_SOURCES.includes(sourceKind)) {
    return null;
  }
  const text = messageText(message);
  if (text.length === 0) return null;
  return { role, text };
}

/**
 * Extract chronological history from raw DSH events, applying the 12/6000
 * caps. Newest messages are kept; the oldest kept message is truncated when
 * the character budget is exhausted.
 */
export function extractHistory(events, options = {}) {
  const maxMessages = options.maxMessages ?? HISTORY_MAX_MESSAGES;
  const maxChars = options.maxChars ?? HISTORY_MAX_CHARS;
  if (!Array.isArray(events) || events.length === 0) return [];
  if (!Number.isInteger(maxMessages) || maxMessages <= 0) return [];
  if (!Number.isInteger(maxChars) || maxChars <= 0) return [];

  const newestFirst = [];
  let totalChars = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const entry = historyEntryFromEvent(events[index]);
    if (!entry) continue;
    if (newestFirst.length >= maxMessages) break;
    const room = maxChars - totalChars;
    if (room <= 0) break;
    if (entry.text.length > room) {
      newestFirst.push({ role: entry.role, text: truncateChars(entry.text, room) });
      totalChars = maxChars;
      break;
    }
    newestFirst.push(entry);
    totalChars += entry.text.length;
  }
  return newestFirst.reverse();
}

/** `true` when the agent exposes a readable DSH session snapshot. */
export function hasSessionSnapshot(agent) {
  const session = agent?.session;
  return Boolean(session && typeof session.snapshotEvents === 'function');
}

/** History of the tool's owning DSH session (empty when unavailable). */
export function extractAgentHistory(agent, options = {}) {
  if (!hasSessionSnapshot(agent)) return [];
  const events = agent.session.snapshotEvents();
  return extractHistory(events, options);
}

/** Latest real human message (`source.kind === "user"`) from raw events. */
export function latestHumanQuestionFromEvents(events) {
  if (!Array.isArray(events)) return null;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const entry = historyEntryFromEvent(events[index]);
    if (entry?.role !== 'user') continue;
    return entry.text;
  }
  return null;
}

/** Latest real human message of the tool's owning DSH session. */
export function latestHumanQuestion(agent) {
  if (!hasSessionSnapshot(agent)) return null;
  const events = agent.session.snapshotEvents();
  return latestHumanQuestionFromEvents(events);
}
