/**
 * Typed errors for restore/memory. The Host maps `code` onto HTTP errors
 * (contract §11.10); diagnostics never carry prompt/answer text.
 */

export class RestoreError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'RestoreError';
    this.code = options.code ?? 'restore_error';
    this.diagnostic = options.diagnostic ?? null;
  }
}

export class MemoryError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'MemoryError';
    this.code = options.code ?? 'memory_error';
    this.diagnostic = options.diagnostic ?? null;
  }
}
