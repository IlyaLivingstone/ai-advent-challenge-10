/**
 * One error type for the Day 29 harness: a closed `code` plus an optional
 * machine-readable `details` payload. Messages never contain question text,
 * answer text, quotes, prompts or secrets; they are safe for logs and reports.
 */
export class HarnessError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'HarnessError';
    this.code = code;
    this.details = details;
  }
}

export function isHarnessError(error) {
  return error instanceof HarnessError;
}

export function asHarnessError(error, fallbackCode = 'internal') {
  if (error instanceof HarnessError) return error;
  const code = typeof error?.code === 'string' ? error.code : fallbackCode;
  return new HarnessError(code, error?.message ?? String(error));
}
