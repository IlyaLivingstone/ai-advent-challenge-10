import { createHash } from 'node:crypto';
import { MIB, GIB } from './constants.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function round(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function median(values) {
  const list = (values ?? []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (list.length === 0) return null;
  const middle = Math.floor(list.length / 2);
  return list.length % 2 === 1 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
}

export function minOf(values) {
  const list = (values ?? []).filter((v) => Number.isFinite(v));
  return list.length ? Math.min(...list) : null;
}

export function maxOf(values) {
  const list = (values ?? []).filter((v) => Number.isFinite(v));
  return list.length ? Math.max(...list) : null;
}

/** Median with min/max and relative spread, the shape used in reports. */
export function summarize(values) {
  const list = (values ?? []).filter((v) => Number.isFinite(v));
  const med = median(list);
  const min = minOf(list);
  const max = maxOf(list);
  return {
    median: round(med),
    min: round(min),
    max: round(max),
    n: list.length,
    spreadPct: med && med !== 0 && min !== null && max !== null ? round(((max - min) / med) * 100, 1) : null,
  };
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function formatMib(bytes, digits = 1) {
  return Number.isFinite(bytes) ? `${round(bytes / MIB, digits)} MiB` : '—';
}

export function formatGib(bytes, digits = 1) {
  return Number.isFinite(bytes) ? `${round(bytes / GIB, digits)} GiB` : '—';
}

export function formatGb(bytes, digits = 1) {
  return Number.isFinite(bytes) ? `${round(bytes / 1e9, digits)} GB` : '—';
}

/** `ollama list` and the API show decimal rounded sizes; this mirrors that column. */
export function formatOllamaListSize(bytes) {
  return Number.isFinite(bytes) ? `${(bytes / 1e9).toFixed(1)} GB` : '—';
}

export function isoNow(date = new Date()) {
  return date.toISOString();
}

export function truncate(text, max = 300) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** Strip the prompt text from an error message before it reaches a report. */
export function sanitizeMessage(message, prompt = null) {
  let text = truncate(message, 300);
  if (prompt && prompt.length >= 8) {
    text = text.split(prompt).join('[prompt]');
  }
  // Collapse runs of whitespace so a long prompt cannot leak in fragments.
  return text.replace(/\s+/g, ' ').trim();
}

export function toFiniteNumber(value, fallback = null) {
  const number = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(number) ? number : fallback;
}

/** Recursively replace non-finite numbers with null so JSON.stringify stays valid. */
export function jsonSafe(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = jsonSafe(item);
    return out;
  }
  return value;
}
