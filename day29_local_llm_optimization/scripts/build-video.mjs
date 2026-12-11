#!/usr/bin/env node
/**
 * Build Demo29.mov — a narrated slideshow from the real Day 29 artifacts.
 *
 * Honest framing: the video is a slideshow assembled from
 * `reports/day29-table.json` and `reports/raw/C4.json`, narrated with the
 * macOS `say` voice. It is **not** a live screen recording and the script
 * never claims otherwise; the first and last slide say so explicitly.
 *
 * Privacy: only ids, aggregate metrics, gates, provenance and commands are
 * rendered. Question/answer/quote text is never read from the private files.
 *
 * Requirements: Node >= 22, ffmpeg, macOS `say`/`afinfo`. No network.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const TABLE_FILE = path.join(ROOT, 'reports', 'day29-table.json');
const RAW_C4_FILE = path.join(ROOT, 'reports', 'raw', 'C4.json');
const OUT_FILE = path.join(ROOT, 'Demo29.mov');
const META_FILE = path.join(ROOT, 'reports', 'day29-video.json');
const VOICE = 'Milena';
const RATE = 185;
const WIDTH = 1920;
const HEIGHT = 1080;

const FONT_TITLE = '/System/Library/Fonts/Supplemental/Arial Bold.ttf';
const FONT_BODY = '/System/Library/Fonts/Supplemental/Arial.ttf';
const FONT_MONO = '/System/Library/Fonts/Supplemental/Courier New.ttf';

const BG = '0x0B1020';
const ACCENT = '0x2DD4BF';
const TEXT = '0xF8FAFC';
const MUTED = '0xCBD5E1';
const FOOTER = '0x64748B';
const WARN = '0xFBBF24';

function fail(message) {
  process.stderr.write(`[build-video] ${message}\n`);
  process.exit(1);
}

function ffmpeg(args) {
  return execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf8',
    timeout: 300_000,
  });
}

function say(text, file) {
  execFileSync('say', ['-v', VOICE, '-r', String(RATE), '-o', file, text], {
    encoding: 'utf8',
    timeout: 120_000,
  });
}

function audioDuration(file) {
  const info = execFileSync('afinfo', [file], { encoding: 'utf8', timeout: 30_000 });
  const match = /estimated duration:\s+([0-9.]+)\s+sec/.exec(info);
  if (!match) fail(`не удалось определить длительность ${file}`);
  return Number(match[1]);
}

function fmt(value, digits = 1) {
  if (!Number.isFinite(value)) fail(`build-video: нет числа (${value})`);
  return digits === 0 ? String(Math.round(value)) : value.toFixed(digits);
}

async function sha256File(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

const table = JSON.parse(await fs.readFile(TABLE_FILE, 'utf8'));
if (table.selection?.status !== 'decided' || table.selection?.primary?.configId !== 'C4') {
  fail('ожидался завершённый выбор с primary=C4 в reports/day29-table.json');
}
if (!Array.isArray(table.configs) || table.configs.length !== 7) {
  fail('ожидались 7 конфигураций в reports/day29-table.json');
}
const raw = JSON.parse(await fs.readFile(RAW_C4_FILE, 'utf8'));
const q01 = raw.items?.find((item) => item.questionId === 'q01');
if (!q01) fail('в reports/raw/C4.json нет item q01');

const byId = new Map(table.configs.map((config) => [config.configId, config]));
for (const id of ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C1b']) {
  if (!byId.has(id)) fail(`в таблице нет конфигурации ${id}`);
}
const c1 = byId.get('C1');
const c2 = byId.get('C2');
const c3 = byId.get('C3');
const c4 = byId.get('C4');
const c5 = byId.get('C5');
const c6 = byId.get('C6');
const c1b = byId.get('C1b');
const itemVerdict = table.items?.find(
  (item) => item.configId === 'C4' && item.questionId === 'q01',
)?.manualVerdict ?? null;

const p = table.provenance ?? {};
const gpu = p.environment?.gpu ?? {};
const retrieval = p.retrieval ?? {};
const env = p.environment ?? {};

const deltas = {
  c2vram: c2.vramPeakMib - c1.vramPeakMib,
  c2tpsPct: ((c2.genTpsMean - c1.genTpsMean) / c1.genTpsMean) * 100,
  c2ttft: c2.ttftP50Ms - c1.ttftP50Ms,
  c4vram: c1.vramPeakMib - c4.vramPeakMib,
  c4ttft: c1.ttftP50Ms - c4.ttftP50Ms,
};

const q01Facts = {
  similarity: q01.contextSimilarity,
  promptTokens: q01.promptTokens,
  budget: q01.promptBudgetTokens,
  ttft: q01.ttftMs,
  tps: q01.genTpsNative,
  attempts: q01.attempts,
  retries: q01.retryCount,
  factRecall: q01.factRecall,
  autoCorrect: q01.autoCorrect,
  verdict: itemVerdict,
};

function tableRow(id, quant, ctx, manual, auto, vram, ttft, tps, gates) {
  const label = id.padEnd(6);
  return `${label}${String(quant).padEnd(11)}${String(ctx).padEnd(6)}`
    + `${`${manual}/10`.padEnd(7)}${`${auto}/10`.padEnd(7)}`
    + `${fmt(vram, 0).padEnd(6)}${fmt(ttft, 1).padEnd(9)}`
    + `${fmt(tps, 2).padEnd(7)}${gates}`;
}

const tableLines = [
  'Config Quant      ctx   manual auto   VRAM  TTFTp50  tok/s  gates',
  '--------------------------------------------------------------------',
  tableRow('C1', c1.quantization, c1.numCtx, c1.correctManual, c1.correctAuto,
    c1.vramPeakMib, c1.ttftP50Ms, c1.genTpsMean, 'pass'),
  tableRow('C2', c2.quantization, c2.numCtx, c2.correctManual, c2.correctAuto,
    c2.vramPeakMib, c2.ttftP50Ms, c2.genTpsMean, 'pass'),
  tableRow('C3', `2b ${c3.quantization}`, c3.numCtx, c3.correctManual, c3.correctAuto,
    c3.vramPeakMib, c3.ttftP50Ms, c3.genTpsMean, 'G5 fail'),
  `${tableRow('C4', c4.quantization, c4.numCtx, c4.correctManual, c4.correctAuto,
    c4.vramPeakMib, c4.ttftP50Ms, c4.genTpsMean, 'pass')}  <- primary + budget`,
  tableRow('C5', c5.quantization, c5.numCtx, c5.correctManual, c5.correctAuto,
    c5.vramPeakMib, c5.ttftP50Ms, c5.genTpsMean, 'G5 fail'),
  tableRow('C6', `2b ${c6.quantization}`, c6.numCtx, c6.correctManual, c6.correctAuto,
    c6.vramPeakMib, c6.ttftP50Ms, c6.genTpsMean, 'pass'),
  tableRow('C1b', 'drift', c1b.numCtx, c1b.correctManual, c1b.correctAuto,
    c1b.vramPeakMib, c1b.ttftP50Ms, c1b.genTpsMean, 'drift ok'),
];

const slides = [
  {
    id: 'title',
    title: 'Day 29 — оптимизация локальной LLM',
    lines: [
      'Квантование · размер модели · контекстное окно · system prompt',
      '',
      '10 control Day 28 · 7 конфигураций · GPU VPS NVIDIA RTX A4000 16 GB',
      '',
      'Narrated slideshow, собранный из реальных артефактов прогона.',
      'Это НЕ live screen recording: кадры и цифры взяты из',
      'reports/day29-table.json и reports/raw/C4.json.',
    ],
    narration: 'День двадцать девять. Сравниваем локальную модель qwen три точка пять '
      + 'на десяти контрольных вопросах публичного корпуса. Семь конфигураций, '
      + 'одна переменная за раз: квантование, размер модели, контекстное окно и '
      + 'системный промпт. Это narrated slideshow, собранный из реальных артефактов '
      + 'прогона на GPU VPS. Это не запись экрана.',
    source: 'reports/day29-table.json, reports/raw/C4.json',
  },
  {
    id: 'provenance',
    title: 'Где и на чём измерено',
    lines: [
      `VPS: ${retrieval.host ?? '—'}`,
      `GPU: ${gpu.name ?? '—'} · ${fmt(gpu.totalMiB, 0)} MiB · driver ${gpu.driver ?? '—'}`,
      `Ollama ${env.ollama?.version ?? '—'} · Node ${env.node ?? '—'} · ${env.platform ?? '—'} ${env.arch ?? '—'}`,
      '',
      `Индекс: s1 · ${p.corpusIndex?.chunks ?? '—'} chunks · sha ${String(p.chunksSha256 ?? '').slice(0, 12)}…`,
      `Dataset: 10 control · sha ${String(p.datasetSha256 ?? '').slice(0, 12)}…`,
      'Digest всех 4 тегов моделей совпал с матрицей; template/params layers одинаковы.',
      '',
      `Порядок: ${(p.order ?? []).join(' → ')} · warm-up 1 на конфигурацию`,
      `Retrieval snapshot: ${retrieval.createdAt ?? '—'}`,
    ],
    narration: 'Измерения выполнены на VPS с видеокартой NVIDIA RTX A4000 шестнадцать '
      + 'гигабайт, драйвер 595.45.04, Ollama 0.40.22, Node 22. Digest всех четырёх '
      + 'тегов моделей совпал с матрицей. Порядок прогонов: C1, C2, C3, C4, C5, C6 '
      + 'и повтор C1b для проверки дрейфа.',
    source: 'reports/day29-matrix.json provenance, reports/raw/C4.json',
  },
  {
    id: 'rag-q01',
    title: 'RAG q01 на VPS: путь одного ответа',
    lines: [
      `1. retrieve: top-5 · similarity ${fmt(q01Facts.similarity, 3)} · snapshot gold 10/10`,
      `2. prompt: ${fmt(q01Facts.promptTokens, 0)} native prompt tokens ≤ C4 budget ${fmt(q01Facts.budget, 0)}`,
      `3. generate: TTFT ${fmt(q01Facts.ttft, 0)} ms · ${fmt(q01Facts.tps, 2)} tok/s · `
        + `попыток ${q01Facts.attempts} · ретраев ${q01Facts.retries}`,
      `4. strict schema + literal quotes: format ok · fact recall ${fmt(q01Facts.factRecall, 1)}`,
      `5. итог: auto correct=${q01Facts.autoCorrect ? 'true' : 'false'} · manual=${q01Facts.verdict ?? 'pending'}`,
      '',
      'Текст вопроса, ответа и цитат в видео и публичных отчётах не показывается.',
      'Показаны только id, токены, тайминги и вердикт.',
    ],
    narration: 'Путь одного ответа RAG на примере q01. Retrieval вернул top-5, similarity '
      + `${fmt(q01Facts.similarity, 3)}, gold-чанк найден. Промпт занял `
      + `${fmt(q01Facts.promptTokens, 0)} native-токена при бюджете C4 `
      + `${fmt(q01Facts.budget, 0)}. Генерация: TTFT ${fmt(q01Facts.ttft, 0)} миллисекунд, `
      + `${fmt(q01Facts.tps, 2)} токена в секунду, одна попытка, ноль ретраев. `
      + 'Strict-схема и дословные цитаты прошли, fact recall единица, auto correct и '
      + 'ручной correct. Текст вопроса, ответа и цитат не публикуется.',
    source: 'reports/raw/C4.json item q01, reports/day29-items.json (verdict)',
  },
  {
    id: 'chosen',
    title: 'Выбранная конфигурация: C4',
    lines: [
      `${c4.modelTag} · ${c4.quantization} · num_ctx ${c4.numCtx} · ${c4.promptId}`,
      '',
      `correct_manual: ${c4.correctManual}/10 · Wilson 95% CI `
        + `${fmt(c4.interval?.low, 3)}–${fmt(c4.interval?.high, 3)}`,
      `correct_auto: ${c4.correctAuto}/10 · format_ok ${c4.formatOk}/10 · `
        + `retries ${c4.retries} · retry_exhausted ${c4.retryExhausted}`,
      `VRAM ${fmt(c4.vramPeakMib, 0)} MiB · RSS ${fmt(c4.rssPeakMib, 0)} MiB · `
        + `TTFT p50/p95 ${fmt(c4.ttftP50Ms, 1)}/${fmt(c4.ttftP95Ms, 1)} ms`,
      `gen ${fmt(c4.genTpsMean, 2)} tok/s · prompt ${fmt(c4.promptEvalTpsMean, 2)} tok/s`,
      `errors ${c4.errors}/10 · truncation ${c4.contextTruncated}/10 · offload ${fmt(c4.gpuOffloadPct, 1)}%`,
      '',
      'G1–G5 pass; G6/G7 — global pass (privacy + drift).',
      'Бюджетный выбор — та же C4.',
    ],
    narration: 'Выбранная конфигурация C4: qwen три точка пять 4b, квантование Q4_K_M, '
      + 'контекст 6144, промпт strict-v1. Ручная корректность семь из десяти, '
      + 'Wilson интервал 0.397–0.892. VRAM 4000 мебибайт, RSS 4102, TTFT p50 364,5 '
      + 'и p95 933,5 миллисекунды, 94.58 токена в секунду. Ошибок ноль, truncation '
      + 'ноль, offload сто процентов, гейты G1–G5 пройдены.',
    source: 'reports/day29-table.json selection.primary',
  },
  {
    id: 'axes',
    title: 'Почему C4: решения по осям',
    lines: [
      `Квантование: Q4 ${c1.correctManual}/10 vs Q8 ${c2.correctManual}/10; `
        + `Q8 +${fmt(deltas.c2vram, 0)} MiB, ${fmt(deltas.c2tpsPct, 1)}% tok/s, `
        + `+${fmt(deltas.c2ttft, 0)} ms TTFT`,
      `Размер: 2b Q4 ${c3.correctManual}/10 (G5 fail); 2b Q8 ${c6.correctManual}/10 — `
        + `бюджетная альтернатива, −${c1.correctManual - c6.correctManual} correct`,
      `Контекст: 6144 ${c4.correctManual}/10 = 8192 ${c1.correctManual}/10; `
        + `truncation ${c4.contextTruncated}; max prompt ${fmt(c4.promptTokensMax, 0)} < `
        + `${fmt(q01Facts.budget, 0)}; VRAM −${fmt(deltas.c4vram, 0)} MiB`,
      `Prompt: compact ${c5.correctManual}/10 (G5 fail) vs strict-v1 ${c1.correctManual}/10`,
      '',
      'Итог: qwen3.5:4b Q4_K_M · num_ctx 6144 · strict-v1.',
      'C1 (8192) — равнозначная альтернатива по качеству.',
    ],
    narration: 'Почему C4. Q8_0 дал шесть из десяти против семи у Q4, но потребовал '
      + 'на 1750 мебибайт больше VRAM и потерял 27.8 процента скорости. Модель 2b '
      + 'теряет два correct, а 2b Q4 ещё и не проходит G5. Контекст 6144 качества '
      + 'не теряет: truncation ноль, максимум 3422 токена при бюджете 4096, VRAM '
      + '4000 против 4068. Compact-промпт дал пять из десяти и G5 fail, поэтому '
      + 'остаётся strict-v1.',
    source: 'reports/day29-table.json selection.axisDecisions',
  },
  {
    id: 'table',
    title: 'Итоговая таблица (фрагмент)',
    mono: true,
    lines: tableLines,
    narration: 'Итоговая таблица. C4 — единственная конфигурация, которая одновременно '
      + 'проходит гейты, не теряет качество относительно baseline и экономит VRAM. '
      + 'C1 и C4 равнозначны по качеству, но C4 дешевле на 68 мебибайт и на 10.5 '
      + 'миллисекунды по TTFT p50. C2 дороже и медленнее, C3 и C5 исключены по G5, '
      + 'C6 — бюджетная альтернатива с потерей двух correct.',
    source: 'reports/day29-table.md, reports/day29-table.json',
  },
  {
    id: 'drift',
    title: 'Drift check C1b',
    lines: [
      `correct_manual: C1 ${c1.correctManual} = C1b ${c1b.correctManual}`,
      `gen tok/s: ${fmt(c1.genTpsMean, 2)} → ${fmt(c1b.genTpsMean, 2)} `
        + `(${fmt(((c1b.genTpsMean - c1.genTpsMean) / c1.genTpsMean) * 100, 2)}%, допуск ±10%)`,
      `VRAM: ${fmt(c1.vramPeakMib, 0)} = ${fmt(c1b.vramPeakMib, 0)} MiB (0%, допуск ±5%)`,
      '',
      'Оба допуска пройдены → измерения сопоставимы, G7 pass.',
      'C1b в выбор не входит: это только проверка стабильности среды.',
    ],
    narration: 'Drift check: C1b повторил C1 — семь из десяти, генерация минус 2.37 '
      + 'процента, VRAM без изменений. Оба в допуске, значит измерения сопоставимы '
      + 'и G7 пройден.',
    source: 'reports/day29-table.json driftCheck',
  },
  {
    id: 'repro',
    title: 'Воспроизводимость и артефакты',
    lines: [
      'node src/cli.js retrieve          # snapshot контекста на VPS',
      'node src/cli.js run --all --reset-private',
      'node src/cli.js aggregate --verdicts reports/day29-verdicts.json',
      'node src/cli.js table --rebuild --verdicts reports/day29-verdicts.json',
      'npm run build:ui && npm test      # 77/77',
      '',
      'Проверки: check-results 348/348 · validate ok · privacy final pass ·',
      'day21–day28 не изменены (check-scope).',
      '',
      'README · ui/index.html · reports/day29-table.md · day29-matrix.json · raw JSON',
      'Приватность: без текстов вопросов/ответов/цитат и секретов.',
      '',
      'Narrated slideshow из реальных артефактов; не live screen recording.',
    ],
    narration: 'Воспроизводимость: retrieve, run all, aggregate с verdicts, table rebuild, '
      + 'build UI и тесты. Семьдесят семь тестов, триста сорок восемь проверок '
      + 'результатов, privacy final проходит, секретов и текстов в публичных '
      + 'артефактах нет. Артефакты: README, UI, таблица, матрица, raw JSON и это видео.',
    source: 'package.json, reports/day29-verdicts.json, README.md',
  },
];

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'day29-video-'));
const segments = [];
const slideMeta = [];
try {
  for (const [index, slide] of slides.entries()) {
    const number = String(index + 1).padStart(2, '0');
    const titleFile = path.join(tmp, `${number}-title.txt`);
    const bodyFile = path.join(tmp, `${number}-body.txt`);
    const footerFile = path.join(tmp, `${number}-footer.txt`);
    const png = path.join(tmp, `${number}.png`);
    const aiff = path.join(tmp, `${number}.aiff`);
    const segment = path.join(tmp, `${number}.mp4`);
    await fs.writeFile(titleFile, `${slide.title}\n`, 'utf8');
    await fs.writeFile(bodyFile, `${slide.lines.join('\n')}\n`, 'utf8');
    await fs.writeFile(
      footerFile,
      `Day 29 · qwen3.5 на A4000 · реальные артефакты VPS · narrated slideshow, не live screen recording · ${index + 1}/${slides.length}\n`,
      'utf8',
    );
    const titleSize = slide.id === 'title' ? 64 : 52;
    const bodySize = slide.mono ? 27 : 30;
    const titleY = slide.id === 'title' ? 260 : 96;
    const bodyY = slide.id === 'title' ? 430 : 215;
    const lineSpacing = slide.mono ? 12 : 16;
    const filters = [
      `drawbox=x=0:y=0:w=${WIDTH}:h=10:color=${ACCENT}:t=fill`,
      `drawtext=fontfile='${FONT_TITLE}':textfile=${titleFile}:x=90:y=${titleY}:`
        + `fontsize=${titleSize}:fontcolor=${TEXT}:expansion=none`,
      `drawtext=fontfile='${slide.mono ? FONT_MONO : FONT_BODY}':textfile=${bodyFile}:`
        + `x=90:y=${bodyY}:fontsize=${bodySize}:fontcolor=${MUTED}:line_spacing=${lineSpacing}`
        + ':expansion=none',
      `drawtext=fontfile='${FONT_BODY}':textfile=${footerFile}:x=90:y=1024:`
        + 'fontsize=20:fontcolor=' + FOOTER + ':expansion=none',
    ];
    ffmpeg([
      '-f', 'lavfi',
      '-i', `color=c=${BG}:s=${WIDTH}x${HEIGHT}`,
      '-frames:v', '1',
      '-vf', filters.join(','),
      png,
    ]);
    say(slide.narration, aiff);
    const audioSeconds = audioDuration(aiff);
    ffmpeg([
      '-loop', '1',
      '-i', png,
      '-i', aiff,
      '-filter_complex', '[0:v]format=yuv420p[v];[1:a]apad=pad_dur=0.7[a]',
      '-map', '[v]',
      '-map', '[a]',
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-tune', 'stillimage',
      '-crf', '20',
      '-r', '30',
      '-c:a', 'aac',
      '-b:a', '160k',
      '-ar', '44100',
      '-ac', '2',
      '-shortest',
      segment,
    ]);
    segments.push(segment);
    slideMeta.push({
      slide: index + 1,
      id: slide.id,
      title: slide.title,
      durationSeconds: Math.round((audioSeconds + 0.7) * 100) / 100,
      source: slide.source,
    });
    process.stderr.write(`[build-video] слайд ${index + 1}/${slides.length}: `
      + `${slide.id}, ${(audioSeconds + 0.7).toFixed(1)} с\n`);
  }
  const listFile = path.join(tmp, 'list.txt');
  await fs.writeFile(
    listFile,
    `${segments.map((segment) => `file '${segment.replaceAll("'", "'\\''")}'`).join('\n')}\n`,
    'utf8',
  );
  ffmpeg([
    '-f', 'concat',
    '-safe', '0',
    '-i', listFile,
    '-c', 'copy',
    '-movflags', '+faststart',
    OUT_FILE,
  ]);
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}

const stat = await fs.stat(OUT_FILE);
const durationSeconds = Math.round(
  slideMeta.reduce((sum, slide) => sum + slide.durationSeconds, 0) * 100,
) / 100;
const meta = {
  schemaVersion: 1,
  id: 'day29-video-v1',
  generatedAt: new Date().toISOString(),
  file: path.relative(ROOT, OUT_FILE),
  bytes: stat.size,
  sha256: await sha256File(OUT_FILE),
  width: WIDTH,
  height: HEIGHT,
  fps: 30,
  videoCodec: 'h264',
  audioCodec: 'aac',
  narrationVoice: VOICE,
  durationSeconds,
  framing: 'narrated slideshow из реальных артефактов; не live screen recording',
  sourceArtifacts: ['reports/day29-table.json', 'reports/raw/C4.json', 'reports/day29-items.json'],
  slides: slideMeta,
};
await fs.writeFile(META_FILE, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

process.stdout.write(`${JSON.stringify({
  ok: true,
  file: meta.file,
  bytes: meta.bytes,
  sha256: meta.sha256,
  durationSeconds: meta.durationSeconds,
  slides: meta.slides.length,
}, null, 2)}\n`);
