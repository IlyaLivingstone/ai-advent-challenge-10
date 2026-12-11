#!/usr/bin/env node
/**
 * Release check for the Day 29 video deliverable.
 *
 * Fails when Demo29.mov or VIDEO_SCRIPT.md is missing, when the committed
 * metadata (reports/day29-video.json) does not match the file, or when the
 * script loses the honest "narrated slideshow, not live recording" framing.
 * Pure Node: ffmpeg is optional and only used for an extra duration check.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const VIDEO = path.join(ROOT, 'Demo29.mov');
const SCRIPT = path.join(ROOT, 'VIDEO_SCRIPT.md');
const META = path.join(ROOT, 'reports', 'day29-video.json');
const problems = [];

async function sha256(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

let meta = null;
try {
  meta = JSON.parse(await fs.readFile(META, 'utf8'));
} catch (error) {
  problems.push(`нет/невалиден reports/day29-video.json: ${error.code ?? error.message}`);
}

let stat = null;
try {
  stat = await fs.stat(VIDEO);
} catch (_) {
  problems.push('нет Demo29.mov');
}

let scriptText = '';
try {
  scriptText = await fs.readFile(SCRIPT, 'utf8');
} catch (_) {
  problems.push('нет VIDEO_SCRIPT.md');
}

if (!scriptText.includes('не live screen recording') && !scriptText.includes('не live recording')) {
  problems.push('VIDEO_SCRIPT.md не содержит дисклеймер «не live screen recording»');
}
if (!scriptText.includes('narrated slideshow')) {
  problems.push('VIDEO_SCRIPT.md не называет формат narrated slideshow');
}

let hash = null;
let durationSeconds = null;
if (stat && meta) {
  if (stat.size < 100_000) problems.push(`Demo29.mov слишком мал: ${stat.size} B`);
  if (stat.size !== meta.bytes) {
    problems.push(`размер Demo29.mov ${stat.size} B != meta ${meta.bytes} B`);
  }
  hash = await sha256(VIDEO);
  if (hash !== meta.sha256) {
    problems.push('SHA-256 Demo29.mov не совпадает с reports/day29-video.json');
  }
  if (meta.slides?.length !== 8) problems.push(`в meta ${meta.slides?.length ?? 0} слайдов, ожидались 8`);
  for (const id of ['title', 'provenance', 'rag-q01', 'chosen', 'axes', 'table', 'drift', 'repro']) {
    if (!meta.slides?.some((slide) => slide.id === id)) problems.push(`в meta нет слайда ${id}`);
  }
  const probe = spawnSync('ffmpeg', ['-hide_banner', '-i', VIDEO], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (probe.error?.code === 'ENOENT') {
    process.stderr.write('[check-video] ffmpeg не найден: проверка метаданных пропущена\n');
  } else if (probe.error) {
    problems.push(`ffmpeg не смог прочитать Demo29.mov: ${probe.error.message}`);
  } else {
    const info = `${probe.stdout ?? ''}${probe.stderr ?? ''}`;
    const line = /Duration:\s+(\d+):(\d+):(\d+\.\d+)/.exec(info);
    if (!line) problems.push('ffmpeg не сообщил Duration для Demo29.mov');
    else {
      durationSeconds = Number(line[1]) * 3600 + Number(line[2]) * 60 + Number(line[3]);
      if (Math.abs(durationSeconds - meta.durationSeconds) > 1) {
        problems.push(
          `Duration ${durationSeconds.toFixed(2)} с != meta ${meta.durationSeconds} с`,
        );
      }
    }
    if (!/Audio:\s+aac/.test(info)) problems.push('в Demo29.mov нет AAC-аудиодорожки');
    if (!/Video:\s+h264/.test(info)) problems.push('в Demo29.mov нет H.264-видеодорожки');
  }
}

const report = {
  ok: problems.length === 0,
  video: stat ? { file: 'Demo29.mov', bytes: stat.size, sha256: hash } : null,
  script: scriptText ? { file: 'VIDEO_SCRIPT.md', bytes: scriptText.length } : null,
  durationSeconds,
  meta: meta ? { slides: meta.slides?.length ?? 0, framing: meta.framing } : null,
  problems,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(report.ok ? 0 : 1);
