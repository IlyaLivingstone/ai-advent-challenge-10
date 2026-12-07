import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { listOption, numberOption, parseArgv } from './lib/args.js';
import { CRITERIA, DEFAULT_MODELS } from './lib/constants.js';
import { ensureServer, isPortUp, stopHarnessServer } from './lib/server.js';
import { OllamaClient } from './lib/ollama-client.js';
import { collectEnvironment } from './lib/probe.js';
import { findRunnerPids, waitForNoRunners } from './lib/process.js';
import { normalizeModels, runBench } from './lib/bench.js';
import { revalidateFromFile } from './lib/revalidate.js';
import { isoNow, sanitizeMessage } from './lib/util.js';

const USAGE = `Day 26 local LLM harness

Usage:
  npm run probe
  npm run ask -- --model qwen:1.8b --prompt "<prompt>" [--num-ctx 4096] [--num-predict 128]
  npm run bench -- [--models qwen:1.8b,deepseek-r1:8b] [--skip-context] [--skip-prompt-length]
                  [--skip-model-sweep] [--allow-download] [--out-dir reports]
                  [--ctx-grid 512,4096] [--prompt-length-targets 512,2048,4096]
                  [--time-budget-min 120] [--ctx-budget-min 25]
  npm run cleanup
  npm run revalidate -- [--in reports/day26-results.json] [--out-dir reports]

Safety: loopback Ollama only, no sudo, no new software, no commit.
`;

function makeIo(io = {}) {
  return {
    stdout: io.stdout ?? ((text) => process.stdout.write(`${text}\n`)),
    stderr: io.stderr ?? ((text) => process.stderr.write(`${text}\n`)),
  };
}

async function commandProbe({ stdout, stderr }) {
  const client = new OllamaClient();
  const server = await ensureServer({ client, log: stderr });
  try {
    const probe = await collectEnvironment({
      client,
      serverPreexisting: server.serverPreexisting,
      log: stderr,
    });
    stdout(JSON.stringify(probe, null, 2));
    return probe.checks.apiAvailable ? 0 : 1;
  } finally {
    if (server.child) await stopHarnessServer(server.child, { client, log: stderr });
  }
}

async function commandAsk({ options, stdout, stderr }) {
  const model = typeof options.model === 'string' ? options.model : DEFAULT_MODELS[0];
  const prompt = typeof options.prompt === 'string' ? options.prompt : options._[0];
  if (!prompt) {
    stderr('ask: --prompt is required');
    return 2;
  }
  const client = new OllamaClient();
  const server = await ensureServer({ client, log: stderr });
  try {
    const result = await client.generate({
      model,
      prompt,
      numCtx: numberOption(options.numCtx, 4096),
      numPredict: numberOption(options.numPredict, 128),
      temperature: numberOption(options.temperature, 0),
      seed: numberOption(options.seed, 42),
    });
    if (result.responseText) stdout(result.responseText);
    else if (result.thinkingLength > 0) stderr('ask: response is empty (thinking tokens only)');
    stderr(
      JSON.stringify(
        {
          model,
          ttftMs: result.ttftMs,
          loadDurationMs: result.loadDurationMs,
          promptEvalCount: result.promptEvalCount,
          promptEvalTps: result.promptEvalTps,
          evalCount: result.evalCount,
          genTps: result.genTps,
          totalMs: result.totalDurationMs,
          doneReason: result.doneReason,
          answerLength: result.responseLength,
          thinkingLength: result.thinkingLength,
        },
        null,
        2,
      ),
    );
    // Leave no local runner behind after a one-off demo call.
    await client.unload(model).catch(() => {});
    await client.waitUnloaded(model, { timeoutMs: 30_000 }).catch(() => {});
    return 0;
  } finally {
    if (server.child) await stopHarnessServer(server.child, { client, log: stderr });
  }
}

async function commandBench({ options, stdout, stderr }) {
  const models = normalizeModels(listOption(options.models));
  const timeBudgetMin = numberOption(options.timeBudgetMin, CRITERIA.suiteTimeBudgetMs / 60_000);
  const ctxBudgetMin = numberOption(options.ctxBudgetMin, CRITERIA.contextSweepTimeBudgetMs / 60_000);
  const promptLengthTargets = listOption(options.promptLengthTargets)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
  const contextGrid = listOption(options.ctxGrid)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
  const result = await runBench({
    models,
    modelsExplicit: Boolean(options.models),
    outDir: typeof options.outDir === 'string' ? options.outDir : 'reports',
    skipContext: Boolean(options.skipContext),
    skipPromptLength: Boolean(options.skipPromptLength),
    skipModelSweep: Boolean(options.skipModelSweep),
    allowDownload: Boolean(options.allowDownload),
    promptLengthTargets: promptLengthTargets.length > 0 ? promptLengthTargets : null,
    contextGrid: contextGrid.length > 0 ? contextGrid : null,
    suiteTimeBudgetMs: timeBudgetMin * 60_000,
    contextTimeBudgetMs: ctxBudgetMin * 60_000,
    log: stderr,
  });
  stdout(
    JSON.stringify(
      {
        exitCode: result.exitCode,
        reports: result.reportPaths,
        boundaries: result.results.boundaries,
        cleanup: result.results.cleanup,
        errors: result.results.errors.length,
        warnings: result.results.warnings,
        truncatedByTimeBudget: result.results.truncatedByTimeBudget,
      },
      null,
      2,
    ),
  );
  return result.exitCode;
}

async function commandCleanup({ stdout, stderr }) {
  const client = new OllamaClient();
  let apiAvailable = true;
  let loaded = [];
  try {
    loaded = (await client.ps()).map((entry) => entry.name);
  } catch (error) {
    apiAvailable = false;
    stderr(`cleanup: API is not available (${sanitizeMessage(error.message ?? String(error))})`);
  }

  const unloaded = [];
  for (const name of loaded) {
    try {
      await client.unload(name);
      unloaded.push(name);
    } catch {
      // Already unloaded or model missing.
    }
  }
  const noRunners = await waitForNoRunners({ timeoutMs: 30_000 });
  const runners = noRunners ? [] : await findRunnerPids();
  const p3080 = await isPortUp(3080);
  const p3087 = await isPortUp(3087);
  const output = {
    generatedAt: isoNow(),
    apiAvailable,
    modelsUnloaded: runners.length === 0,
    modelsUnloadedNames: unloaded,
    runnerProcessesAfter: runners.length,
    portsChecked: { 3080: p3080.up ? 'up' : 'down', 3087: p3087.up ? 'up' : 'down' },
  };
  stdout(JSON.stringify(output, null, 2));
  return runners.length === 0 ? 0 : 1;
}

async function commandRevalidate({ options, stdout, stderr }) {
  const inPath = typeof options.in === 'string' ? options.in : 'reports/day26-results.json';
  const outDir = typeof options.outDir === 'string' ? options.outDir : path.dirname(inPath) || 'reports';
  const result = revalidateFromFile({ inPath, outDir });
  if (!result.ok) {
    stderr('revalidate: недостаточно данных для честного пересчёта');
    stderr(JSON.stringify({ missing: result.missing, changes: result.changes }, null, 2));
    return 2;
  }
  stdout(
    JSON.stringify(
      {
        ok: true,
        inPath,
        outDir,
        written: result.written,
        reports: result.paths,
        changes: result.changes,
        missing: result.missing,
      },
      null,
      2,
    ),
  );
  return 0;
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const { stdout, stderr } = makeIo(io);
  const { command, options } = parseArgv(argv);
  if (!command || options.help) {
    stdout(USAGE);
    return command ? 0 : 2;
  }

  try {
    switch (command) {
      case 'probe':
        return await commandProbe({ options, stdout, stderr });
      case 'ask':
        return await commandAsk({ options, stdout, stderr });
      case 'bench':
        return await commandBench({ options, stdout, stderr });
      case 'cleanup':
        return await commandCleanup({ options, stdout, stderr });
      case 'revalidate':
      case 'report-from-results':
        return await commandRevalidate({ options, stdout, stderr });
      default:
        stderr(`unknown command: ${command}`);
        stderr(USAGE);
        return 2;
    }
  } catch (error) {
    stderr(`error: ${sanitizeMessage(error?.message ?? String(error))}`);
    return 1;
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`fatal: ${sanitizeMessage(error?.message ?? String(error))}`);
      process.exitCode = 1;
    });
}
