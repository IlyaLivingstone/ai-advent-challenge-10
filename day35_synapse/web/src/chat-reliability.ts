export type ChatIssue = { reason: string; next: string; retryAt?: number; checkHistory?: boolean };

export function retrySeconds(value: unknown): number | undefined {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
  // The protocol sends whole seconds (at most one UTC day for budget resets).
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 86_400 ? value : undefined;
}

export function chatIssue(code: unknown, text: unknown, seconds: unknown, now = Date.now(), status?: number): ChatIssue {
  const retry = retrySeconds(seconds);
  const retryAt = retry === undefined ? undefined : now + retry * 1000;
  const fallback = typeof text === 'string' && text.trim() ? text : undefined;
  if (code === 'llm_budget_exhausted') return { reason: 'Дневной бюджет ИИ исчерпан.',
    next: 'Повторите после сброса бюджета. Пока доступны заметки и обычный поиск.', retryAt };
  if (code === 'llm_rate_limited') return { reason: 'Достигнут ваш лимит запросов.',
    next: 'Повторите вручную' + (retryAt === undefined ? ' позже.' : ' после окончания ожидания.'), retryAt };
  if (code === 'llm_busy') return { reason: 'ИИ перегружен: нет свободного места для запроса.',
    next: 'Повторите вручную' + (retryAt === undefined ? ' позже.' : ' после окончания ожидания.'), retryAt };
  if (code === 'llm_timeout') return { reason: 'Модель не ответила вовремя.', next: 'Повторите вручную позже.', retryAt };
  if (code === 'llm_unavailable') return { reason: 'Модель временно недоступна.',
    next: 'Повторите позже или воспользуйтесь обычным поиском и заметками.', retryAt };
  if (status === 429) return { reason: fallback ?? 'Достигнут ваш лимит запросов.',
    next: 'Повторите вручную' + (retryAt === undefined ? ' позже.' : ' после окончания ожидания.'), retryAt };
  if (status === 408 || status === 504) return { reason: fallback ?? 'Время ожидания ответа истекло.',
    next: 'Проверьте историю диалога перед повтором.', retryAt, checkHistory: true };
  return { reason: fallback ?? (status === 503 ? 'Чат временно недоступен.' : 'Не удалось завершить ответ.'),
    next: status === 401 ? 'Войдите снова.' : 'Повторите вручную позже.', retryAt };
}

export const interrupted = (timeout: boolean): ChatIssue => ({
  reason: timeout ? 'Время ожидания ответа истекло.' : 'Поток ответа прерван.',
  next: 'Сообщение осталось в поле ввода. Перед повтором проверьте историю диалога.',
  checkHistory: true,
});

export const CHAT_TIMEOUT_MS = 120_000;
