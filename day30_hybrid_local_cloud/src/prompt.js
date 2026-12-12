/**
 * Prompt assembly (contract §3). The system prompt is format-only and the same
 * for local and cloud. Server-side metadata (required terms, expected routes,
 * thresholds) must never be passed into this module.
 */
const DEFAULT_MAX_HISTORY_TURNS = 4;

function historyLine(turn) {
  const content = String(turn.content ?? '')
    .replace(/\s+/gu, ' ')
    .trim();
  return `${turn.role}: ${content}`;
}

/**
 * Keeps at most the last N turns (one message = one turn) and renders one line
 * per turn: "user: <text>" or "assistant: <text>".
 */
export function renderHistory(history, { maxTurns = DEFAULT_MAX_HISTORY_TURNS } = {}) {
  if (!Array.isArray(history) || history.length === 0) return '';
  const turns = history
    .filter((turn) => turn && (turn.role === 'user' || turn.role === 'assistant'))
    .slice(-maxTurns);
  if (turns.length === 0) return '';
  return `${turns.map(historyLine).join('\n')}\n`;
}

export function buildUserMessage({ question, context, history, promptConfig }) {
  const historyBlock = renderHistory(history, { maxTurns: promptConfig.max_history_turns ?? DEFAULT_MAX_HISTORY_TURNS });
  const contextBlock = context
    ? promptConfig.context_block.replace('{{context}}', String(context))
    : '';
  return promptConfig.user_template
    .replace('{{history}}', historyBlock)
    .replace('{{question}}', String(question ?? ''))
    .replace('{{context_block}}', contextBlock);
}

/**
 * @returns {{system: string, user: string, composed: string, messages: Array<{role: string, content: string}>}}
 */
export function buildPrompt({ config, question, context = null, history = [] }) {
  const promptConfig = config.routing.prompt;
  const system = config.prompt;
  const user = buildUserMessage({ question, context, history, promptConfig });
  return {
    system,
    user,
    composed: `${system}\n\n${user}`,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };
}
