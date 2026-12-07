import { spawn } from 'node:child_process';

const DEFAULT_MAX_BUFFER = 4 * 1024 * 1024;

/**
 * Run one local command without a shell. No sudo, no pipes, no interpolation.
 * Returns stdout/stderr captured up to maxBuffer, exit code and duration.
 */
export function runCommand(
  command,
  args = [],
  { timeoutMs = 30_000, env = process.env, cwd, stdinText, maxBuffer = DEFAULT_MAX_BUFFER } = {},
) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError = null;
    let settled = false;

    let child;
    try {
      child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({
        command,
        args,
        code: null,
        signal: null,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        error: error?.message ?? String(error),
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, Math.max(1, timeoutMs));

    child.stdout.on('data', (chunk) => {
      if (stdout.length < maxBuffer) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < maxBuffer) stderr += chunk.toString('utf8');
    });

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        args,
        code,
        signal,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        error: spawnError,
      });
    };

    child.on('error', (error) => {
      spawnError = error?.message ?? String(error);
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));

    if (stdinText !== undefined) child.stdin.end(stdinText);
    else child.stdin.end();
  });
}
