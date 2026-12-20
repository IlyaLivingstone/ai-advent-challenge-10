import { chunkKey, noteKey, type SynapseLink, type SynapseMap, type SynapseSelection } from './synapse-model';

export const MAX_POINTS = 1000;
export type Point3 = [number, number, number];
export type Stage = 1 | 2 | 3;
export type GraphNode = {
  key: string;
  selection: SynapseSelection;
  title: string;
  category?: string;
  position: Point3;
  parent?: string;
  degree: number;
};
export type GraphEdge = Pick<SynapseLink, 'kind'> & { a: GraphNode; b: GraphNode; weight: number };
export type SceneGraph = {
  nodes: GraphNode[];
  byKey: Map<string, GraphNode>;
  edges: GraphEdge[];
  children: Map<string, GraphNode[]>;
  radius: number;
};

export const selectionKey = (selection: SynapseSelection) => selection.ordinal === undefined
  ? noteKey(selection.noteId, selection.version)
  : chunkKey({ noteId: selection.noteId, version: selection.version, ordinal: selection.ordinal });

function randomSeed(key: string) {
  let state = 2166136261;
  for (let i = 0; i < key.length; i++) state = Math.imul(state ^ key.charCodeAt(i), 16777619);
  return () => {
    state = Math.imul(state, 1664525) + 1013904223 | 0;
    return (state >>> 0) / 4294967296;
  };
}

function seedPosition(key: string, radius: number): Point3 {
  const next = randomSeed(key);
  const theta = next() * 2 * Math.PI;
  const z = next() * 2 - 1;
  const r = radius * Math.cbrt(0.18 + 0.82 * next());
  const flat = r * Math.sqrt(1 - z * z);
  return [flat * Math.cos(theta), flat * Math.sin(theta), r * z];
}

export function layoutGraph(map: SynapseMap): SceneGraph {
  const byKey = new Map<string, GraphNode>();
  const notes: GraphNode[] = [];
  // Identity and link order must not affect layout. No proximity edge is inferred.
  const stable = <T>(items: readonly T[], key: (item: T) => string) => items.map(item => [key(item), item] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const spread = Math.max(4, Math.cbrt(map.notes.length) * 3.2);
  for (const [key, { noteId, version, title, category }] of stable(map.notes, n => noteKey(n.noteId, n.version))) {
    if (byKey.has(key)) continue;
    const node: GraphNode = { key, selection: { noteId, version }, title, category, degree: 0, position: seedPosition(key, spread) };
    notes.push(node);
    byKey.set(key, node);
  }
  if (notes.length === 1) notes[0].position = [0, 0, 0];

  const edges: GraphEdge[] = [];
  const pairs = new Set<string>();
  const weight = (link: SynapseLink) => link.weight !== undefined && Number.isFinite(link.weight) ? Math.min(1, Math.max(0, link.weight)) : 0.5;
  const links = stable(map.links, l => l.kind === 'semantic' && l.target < l.source ? `${l.kind}:${l.target}|${l.source}` : `${l.kind}:${l.source}|${l.target}`);
  for (const [key, link] of links) {
    if (link.kind !== 'semantic' || pairs.has(key)) continue;
    const [source, target] = link.source < link.target ? [link.source, link.target] : [link.target, link.source];
    const a = byKey.get(source);
    const b = byKey.get(target);
    if (!a || !b || a === b) continue;
    pairs.add(key);
    a.degree++;
    b.degree++;
    edges.push({ a, b, weight: weight(link), kind: link.kind });
  }

  // Relax notes in 3D with short-range collision avoidance and longer-range
  // springs only on real semantic links. Large future snapshots use a bounded
  // deterministic neighbour sample instead of performing all-pairs work.
  const index = new Map(notes.map((n, i) => [n, i]));
  const forces = new Float32Array(notes.length * 3);
  const anchors = notes.map(n => [...n.position]);
  const spring = (a: GraphNode, b: GraphNode, fa: number, fb: number, rest: number, strength: number, repel: boolean) => {
    const dx = b.position[0] - a.position[0];
    const dy = b.position[1] - a.position[1];
    const dz = b.position[2] - a.position[2];
    const d = Math.max(0.02, Math.hypot(dx, dy, dz));
    if (repel && d >= rest) return;
    const scale = Math.max(-1.5, Math.min(1.5, d - rest)) * strength / d;
    forces[fa] += dx * scale; forces[fb] -= dx * scale;
    forces[fa + 1] += dy * scale; forces[fb + 1] -= dy * scale;
    forces[fa + 2] += dz * scale; forces[fb + 2] -= dz * scale;
  };
  for (let step = 0; step < 32; step++) {
    forces.fill(0);
    const gap = Math.max(1, Math.floor(notes.length / 80));
    for (let i = 0; i < notes.length; i++) {
      for (let j = i + 1 + step % gap; j < notes.length; j += gap) spring(notes[i], notes[j], i * 3, j * 3, 3.8, 0.46, true);
    }
    for (const { a, b, weight } of edges) spring(a, b, index.get(a)! * 3, index.get(b)! * 3, 4.5 - weight * 1.3, 0.10 + weight * 0.20, false);
    for (let i = 0; i < notes.length; i++) {
      const { position } = notes[i];
      for (let k = 0; k < 3; k++) {
        const force = forces[i * 3 + k] + (anchors[i][k] - position[k]) * 0.044;
        position[k] += Math.max(-0.75, Math.min(0.75, force)) * (1 - 0.58 * step / 32);
      }
    }
  }

  const nodes = [...notes];
  for (const [key, selection] of stable(map.chunks, chunkKey)) {
    if (byKey.has(key)) continue;
    const node: GraphNode = { key, selection, title: `Фрагмент ${selection.ordinal + 1}`, position: seedPosition(key, spread), degree: 0 };
    byKey.set(key, node);
    nodes.push(node);
  }
  const children = new Map<string, GraphNode[]>();
  for (const [key, link] of links) {
    if (link.kind !== 'contains' || pairs.has(key)) continue;
    const a = byKey.get(link.source);
    const b = byKey.get(link.target);
    if (!a || !b || a.selection.ordinal !== undefined || b.selection.ordinal === undefined || b.parent) continue;
    pairs.add(key);
    b.parent = a.key;
    b.title = a.title;
    b.category = a.category;
    a.degree++;
    const list = children.get(a.key) ?? [];
    list.push(b);
    children.set(a.key, list);
    edges.push({ a, b, weight: weight(link), kind: link.kind });
  }
  for (const [key, list] of children) {
    const { position } = byKey.get(key)!;
    const phase = randomSeed(key)() * 2 * Math.PI;
    for (let i = 0; i < list.length; i++) {
      const z = 1 - 2 * (i + 0.5) / list.length;
      const phi = i * Math.PI * (3 - Math.sqrt(5)) + phase;
      const r = 1.25 + 0.33 * randomSeed(list[i].key)() + 0.09 * Math.sqrt(list.length);
      const flat = Math.sqrt(1 - z * z) * r;
      list[i].position = [position[0] + flat * Math.cos(phi), position[1] + r * z, position[2] + flat * Math.sin(phi)];
    }
  }
  let radius = 3;
  for (const node of nodes) radius = Math.max(radius, Math.hypot(...node.position));
  return { nodes, byKey, edges, children, radius };
}

export function pointBudget(graph: SceneGraph, active: ReadonlyMap<string, Stage>, selected: string | undefined, limit: number) {
  const pinned = new Set<string>();
  const pin = (key: string) => {
    const node = graph.byKey.get(key);
    if (!node) return;
    pinned.add(key);
    if (node.parent) pinned.add(node.parent);
  };
  if (selected) pin(selected);
  for (const key of active.keys()) pin(key);
  const out: GraphNode[] = [];
  const normal: GraphNode[] = [];
  for (const node of graph.nodes) (pinned.has(node.key) ? out : normal).push(node);
  const slots = Math.min(MAX_POINTS, limit) - out.length;
  if (slots >= normal.length) return out.concat(normal);
  // Sample the ordered snapshot uniformly so that reducing the budget does not
  // systematically drop all non-pinned chunks (listed after notes).
  for (let i = 0; i < slots; i++) out.push(normal[Math.floor((i + 0.5) * normal.length / slots)]);
  return out.slice(0, MAX_POINTS);
}
