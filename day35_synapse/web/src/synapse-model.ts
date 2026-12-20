export interface ChunkRef {
  noteId: string;
  version: number;
  ordinal: number;
}

export type SynapseSelection = Omit<ChunkRef, 'ordinal'> & { ordinal?: number };

export const noteKey = (noteId: string, version: number) => `note:${noteId}:${version}`;
export const chunkKey = ({ noteId, version, ordinal }: ChunkRef) => `chunk:${noteId}:${version}:${ordinal}`;

export interface SynapseNote {
  noteId: string;
  version: number;
  title: string;
  category?: string;
}

export interface SynapseLink {
  source: string;
  target: string;
  kind: 'contains' | 'semantic';
  weight?: number;
}

export interface SynapseMap {
  notes: SynapseNote[];
  chunks: ChunkRef[];
  links: SynapseLink[];
  truncated: boolean;
}

export interface RagEvent {
  type: 'rag';
  stage: 'retrieve' | 'context';
  chunks: ChunkRef[];
}

export interface SynapseTrace {
  retrieved: ChunkRef[];
  context: ChunkRef[];
  status: 'running' | 'done' | 'cancelled' | 'error';
}

export interface SynapseSceneProps {
  map: SynapseMap;
  trace?: SynapseTrace;
  focus?: SynapseSelection;
  citations?: readonly SynapseSelection[];
  onSelect?(selection: SynapseSelection): void;
  onOpenNote(noteId: string): void;
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const positiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const validNote = (value: unknown): value is Pick<ChunkRef, 'noteId' | 'version'> =>
  object(value) && typeof value.noteId === 'string' && uuid.test(value.noteId) && positiveInt(value.version);
export const isChunkRef = (value: unknown): value is ChunkRef => validNote(value) &&
  'ordinal' in value && typeof value.ordinal === 'number' && Number.isSafeInteger(value.ordinal) && value.ordinal >= 0;

export function isRagEvent(value: unknown): value is RagEvent {
  return object(value) && value.type === 'rag' && (value.stage === 'retrieve' || value.stage === 'context') &&
    Array.isArray(value.chunks) && value.chunks.length <= 6 && value.chunks.every(isChunkRef);
}

export function accumulateRag(trace: SynapseTrace, { stage, chunks }: RagEvent): SynapseTrace {
  const field = stage === 'retrieve' ? 'retrieved' : 'context';
  const refs = new Map(trace[field].map(item => [chunkKey(item), item]));
  for (const item of chunks) {
    if (refs.size >= 24) break;
    if (!refs.has(chunkKey(item))) refs.set(chunkKey(item), item);
  }
  return refs.size === trace[field].length ? trace : { ...trace, [field]: [...refs.values()] };
}

export function parseSynapseMap(raw: unknown): SynapseMap {
  const fail = (): never => { throw new Error('Invalid Synapse map'); };
  if (!object(raw)) return fail();
  const { notes, chunks, links, truncated } = raw;
  if (!Array.isArray(notes) || notes.length > 48 || !Array.isArray(chunks) || chunks.length > 192 ||
    !Array.isArray(links) || links.length > 288 || typeof truncated !== 'boolean') return fail();
  const noteIds = new Set<string>();
  const chunkIds = new Map<string, ChunkRef>();
  const parsedNotes: SynapseNote[] = notes.map((row: unknown) => {
    if (!object(row)) return fail();
    const { noteId, version, title, category } = row;
    if (typeof noteId !== 'string' || !uuid.test(noteId) || !positiveInt(version) || typeof title !== 'string' ||
        (category != null && typeof category !== 'string')) return fail();
    const key = noteKey(noteId, version);
    if (noteIds.has(key)) return fail();
    noteIds.add(key);
    return { noteId, version, title: title.slice(0, 160), category: category?.slice(0, 80) };
  });
  for (const row of chunks) {
    if (!isChunkRef(row) || !noteIds.has(noteKey(row.noteId, row.version))) return fail();
    const key = chunkKey(row);
    if (chunkIds.has(key)) return fail();
    chunkIds.set(key, { noteId: row.noteId, version: row.version, ordinal: row.ordinal });
  }
  const seen = new Set<string>();
  let semantic = 0;
  const parsedLinks: SynapseLink[] = links.map((row: unknown) => {
    if (!object(row)) return fail();
    const { source, target, kind, weight } = row;
    if (typeof source !== 'string' || typeof target !== 'string' || source === target || !noteIds.has(source) ||
        (weight != null && (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1))) return fail();
    if (kind === 'contains') {
      const child = chunkIds.get(target);
      if (!child || noteKey(child.noteId, child.version) !== source) return fail();
    } else if (kind !== 'semantic' || !noteIds.has(target) || ++semantic > 96) return fail();
    const key = kind === 'semantic' ? [source, target].sort().join('/') : `${source}/${target}`;
    if (seen.has(key)) return fail();
    seen.add(key);
    return { source, target, kind, weight: weight == null ? undefined : weight };
  });
  return { notes: parsedNotes, chunks: [...chunkIds.values()], links: parsedLinks, truncated };
}
