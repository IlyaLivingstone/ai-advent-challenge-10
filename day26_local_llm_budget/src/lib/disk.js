import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST_REGISTRY_DIR } from './constants.js';
import { formatGib, formatGb, formatOllamaListSize, round, toFiniteNumber } from './util.js';

export const MEDIA_TYPE_MODEL = 'application/vnd.ollama.image.model';
export const MEDIA_TYPE_CONFIG = 'application/vnd.docker.container.image.v1+json';

export function splitModelName(modelName) {
  const source = String(modelName ?? '').trim();
  const lastColon = source.lastIndexOf(':');
  if (lastColon === -1) return { name: source, tag: 'latest' };
  return { name: source.slice(0, lastColon), tag: source.slice(lastColon + 1) };
}

export function manifestPathFor(modelName, modelsDir) {
  const { name, tag } = splitModelName(modelName);
  const candidates = [
    path.join(modelsDir, 'manifests', MANIFEST_REGISTRY_DIR, 'library', name, tag),
    path.join(modelsDir, 'manifests', MANIFEST_REGISTRY_DIR, name, tag),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

/**
 * Parse one Ollama manifest. Deduplicates by digest *inside the manifest* and
 * separates the weights layer (`...image.model`) from auxiliary layers/config.
 * This is what prevents the "double counted model size" mistake.
 */
export function parseManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') throw new Error('manifest is not an object');
  const entries = [];
  if (manifest.config) {
    entries.push({
      kind: 'config',
      mediaType: manifest.config.mediaType ?? '',
      digest: manifest.config.digest,
      size: toFiniteNumber(manifest.config.size, 0),
    });
  }
  for (const layer of manifest.layers ?? []) {
    const mediaType = layer.mediaType ?? '';
    entries.push({
      kind: mediaType === MEDIA_TYPE_MODEL ? 'weights' : 'aux',
      mediaType,
      digest: layer.digest,
      size: toFiniteNumber(layer.size, 0),
    });
  }

  const seen = new Map();
  const duplicates = [];
  for (const entry of entries) {
    if (!entry.digest) throw new Error('manifest entry without digest');
    if (seen.has(entry.digest)) {
      duplicates.push(entry.digest);
      continue;
    }
    seen.set(entry.digest, entry);
  }
  const unique = [...seen.values()];
  const weights = unique.filter((entry) => entry.kind === 'weights');
  const aux = unique.filter((entry) => entry.kind !== 'weights');
  const sum = (list) => list.reduce((total, entry) => total + entry.size, 0);

  return {
    schemaVersion: manifest.schemaVersion ?? null,
    mediaType: manifest.mediaType ?? null,
    entries,
    uniqueEntries: unique,
    duplicateDigests: duplicates,
    weightsBytes: sum(weights),
    auxBytes: sum(aux),
    uniqueTotalBytes: sum(unique),
    weightsLayers: weights.length,
    auxLayers: aux.length,
  };
}

export function blobPathFor(modelsDir, digest) {
  return path.join(modelsDir, 'blobs', String(digest).replace(':', '-'));
}

/**
 * Full on-disk size record for one model: manifest parse, exact bytes, blob
 * stat control (each blob must match the manifest size) and readable units.
 */
export function readModelDisk(modelName, { modelsDir, digest = null, display = null, details = null } = {}) {
  const manifestPath = manifestPathFor(modelName, modelsDir);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest not found for ${modelName}: ${manifestPath}`);
  }
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  const parsed = parseManifest(manifest);

  const blobChecks = parsed.uniqueEntries.map((entry) => {
    const file = blobPathFor(modelsDir, entry.digest);
    let fileSize = null;
    try {
      fileSize = fs.statSync(file).size;
    } catch {
      fileSize = null;
    }
    return {
      digest: entry.digest,
      kind: entry.kind,
      manifestSize: entry.size,
      fileSize,
      match: fileSize !== null && fileSize === entry.size,
    };
  });

  const manifestStat = fs.statSync(manifestPath);
  const listDisplay = display ?? formatOllamaListSize(parsed.uniqueTotalBytes);

  return {
    name: modelName,
    digest,
    family: details?.family ?? null,
    parameters: details?.parameter_size ?? null,
    quantization: details?.quantization_level ?? null,
    contextLength: details?.context_length ?? null,
    disk: {
      manifestPath,
      manifestSizeBytes: manifestStat.size,
      weightsBytes: parsed.weightsBytes,
      auxBytes: parsed.auxBytes,
      uniqueTotalBytes: parsed.uniqueTotalBytes,
      gib: round(parsed.uniqueTotalBytes / 1024 ** 3, 3),
      gb: round(parsed.uniqueTotalBytes / 1e9, 3),
      ollamaListDisplay: listDisplay,
      blobChecks,
      duplicateDigests: parsed.duplicateDigests,
      weightLayers: parsed.weightsLayers,
      auxLayers: parsed.auxLayers,
      blobsMatchManifest: blobChecks.every((check) => check.match),
    },
  };
}

function walkManifestFiles(root) {
  const files = [];
  if (!fs.existsSync(root)) return files;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  return files;
}

export function modelNameFromManifestPath(manifestPath, manifestsRoot) {
  const relative = path.relative(manifestsRoot, manifestPath);
  const parts = relative.split(path.sep);
  if (parts.length < 4) return null;
  const [registry, namespace, ...rest] = parts;
  if (!registry || !namespace || rest.length < 2) return null;
  const tag = rest.pop();
  const modelParts = rest;
  const name = namespace === 'library' ? modelParts.join('/') : `${namespace}/${modelParts.join('/')}`;
  return tag === 'latest' ? name : `${name}:${tag}`;
}

/**
 * Global (cross-manifest) dedupe for the whole model store:
 * sum unique config+layer digests over every manifest. Used as a control for
 * `du -sk ~/.ollama/models/blobs` with the 1% tolerance from the contract.
 */
export function scanStore(modelsDir) {
  const manifestsRoot = path.join(modelsDir, 'manifests');
  const files = walkManifestFiles(manifestsRoot);
  const blobs = new Map();
  const models = [];
  let manifestFilesBytes = 0;

  for (const file of files) {
    try {
      const stat = fs.statSync(file);
      manifestFilesBytes += stat.size;
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      const parsed = parseManifest(manifest);
      for (const entry of parsed.uniqueEntries) {
        if (!blobs.has(entry.digest)) blobs.set(entry.digest, entry.size);
      }
      const name = modelNameFromManifestPath(file, manifestsRoot);
      if (name) models.push(name);
    } catch {
      // A broken/partial manifest must not break the probe; it is simply skipped.
    }
  }

  const uniqueBytes = [...blobs.values()].reduce((total, size) => total + size, 0);
  return {
    manifestsRoot,
    manifestCount: files.length,
    modelCount: models.length,
    models: models.sort(),
    uniqueBlobCount: blobs.size,
    uniqueBytes,
    manifestFilesBytes,
  };
}

/** `ollama list` parser (reference column only; exact bytes come from manifests). */
export function parseOllamaList(text) {
  const rows = {};
  for (const line of String(text ?? '').split('\n')) {
    const match = /^(\S+)\s+(\S+)\s+([\d.]+)\s+(B|KB|MB|GB|TB)\b/.exec(line.trim());
    if (!match || match[1] === 'NAME') continue;
    rows[match[1]] = {
      id: match[2],
      sizeText: `${match[3]} ${match[4]}`,
      sizeBytes: Number(match[3]) * { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[match[4]],
    };
  }
  return rows;
}

export function describeModelSize(bytes) {
  return { bytes, gib: formatGib(bytes, 2), gb: formatGb(bytes, 2) };
}
