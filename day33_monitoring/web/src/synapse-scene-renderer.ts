import * as THREE from 'three';
import { MAX_POINTS, pointBudget, type GraphEdge, type GraphNode, type SceneGraph, type Stage } from './synapse-scene-layout';

const MAX_EDGES = 768;
const PULSE_MS = 850;
const LABELS = 5;
const VERTEX = `
  attribute float aNote, aStage, aSelected, aPulse;
  uniform float uDpr, uNow, uDistance;
  varying float vStage, vSelected, vPulse, vNote, vDepth;
  void main() {
    vStage = aStage; vSelected = aSelected; vNote = aNote;
    vPulse = 1.0 - clamp((uNow - aPulse) / 0.85, 0.0, 1.0);
    vec4 projected = modelViewMatrix * vec4(position, 1.0);
    vDepth = clamp(uDistance / max(0.1, -projected.z), 0.66, 1.35);
    float base = mix(10.0, 20.0, aNote) + aSelected * 9.0 + min(1.0, aStage) * 7.0;
    gl_PointSize = uDpr * (base * vDepth + 22.0 * vPulse * (1.0 - vPulse));
    gl_Position = projectionMatrix * projected;
  }`;
const FRAGMENT = `
  varying float vStage, vSelected, vPulse, vNote, vDepth;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r > 1.0) discard;
    vec3 color = mix(vec3(0.43, 0.54, 0.98), vec3(0.63, 0.49, 1.0), vNote);
    if (vStage > 0.5) color = vec3(0.32, 0.78, 1.0);
    if (vStage > 1.5) color = vec3(0.25, 0.99, 0.78);
    if (vStage > 2.5) color = vec3(1.0, 0.73, 0.29);
    float core = 1.0 - smoothstep(0.21, 0.33, r);
    float glow = (1.0 - r) * (1.0 - r);
    float ring = 1.0 - smoothstep(0.015, 0.075, abs(r - (0.50 + (1.0 - vPulse) * 0.42)));
    float selectedRing = 1.0 - smoothstep(0.015, 0.075, abs(r - 0.58));
    float alpha = (core * 0.82 + glow * 0.59) * min(1.0, vDepth)
      + ring * vPulse * 0.78 + selectedRing * vSelected * 0.70;
    if (vStage < 0.5 && vNote < 0.5) alpha *= 0.75;
    gl_FragColor = vec4(mix(color, vec3(1.0), core * 0.60 + selectedRing * vSelected * 0.2), alpha);
  }`;

// One screen-aligned sprite per edge. Project its direction so the tail follows camera rotation.
const GLINT_VERTEX = `
  attribute vec3 aEnd, aTint;
  uniform float uNow, uDpr, uAspect;
  varying vec2 vAxis;
  varying vec3 vTint;
  varying float vFade;
  void main() {
    float seed = fract(float(gl_VertexID) * 0.618034 + 0.17);
    float t = fract(seed + uNow * (0.18 + 0.09 * fract(seed * 13.0))) * 2.7;
    vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vec4 b = projectionMatrix * modelViewMatrix * vec4(aEnd, 1.0);
    vec2 delta = (b.xy * a.w - a.xy * b.w) * vec2(uAspect, 1.0);
    vAxis = delta / max(0.00001, length(delta));
    vTint = aTint;
    vFade = smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.90, 1.0, t));
    gl_Position = t < 1.0 ? mix(a, b, t) : vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 42.0 * uDpr;
  }`;
const GLINT_FRAGMENT = `
  varying vec2 vAxis;
  varying vec3 vTint;
  varying float vFade;
  void main() {
    vec2 p = (gl_PointCoord - 0.5) * vec2(42.0, -42.0);
    float along = dot(p, vAxis);
    float side = dot(p, vec2(-vAxis.y, vAxis.x));
    float tail = smoothstep(-20.0, 0.0, along) * (1.0 - smoothstep(0.0, 2.0, along));
    float core = exp(-dot(p,p) * 0.45);
    float glow = 0.36 * exp(-dot(p,p) * 0.044) + 0.72 * tail * exp(-side * side * 0.8);
    gl_FragColor = vec4(mix(vTint, vec3(1.0), core), (core + glow) * vFade);
  }`;

const COLORS = {
  contains: new THREE.Color('#30365e'), semantic: new THREE.Color('#66549e'),
  1: new THREE.Color('#3ca4cf'), 2: new THREE.Color('#36cdb0'), 3: new THREE.Color('#dba451'),
  selected: new THREE.Color('#a295d8'),
};
const pointAttribute = (size = 1) => new THREE.BufferAttribute(new Float32Array(MAX_POINTS * size), size).setUsage(THREE.DynamicDrawUsage);
const lineAttribute = () => new THREE.BufferAttribute(new Float32Array(MAX_EDGES * 6), 3).setUsage(THREE.DynamicDrawUsage);
const emptyStages = new Map<string, Stage>();
const near = (a: number, b: number, size: number) => Math.abs(a - b) < size;

export function createScene(
  canvas: HTMLCanvasElement,
  labelHost: HTMLDivElement,
  controls: HTMLDivElement,
  onSelect: (node: GraphNode) => void,
  onAvailable: (available: boolean) => void,
) {
  const context = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  if (!context) throw new Error('WebGL 2 unavailable');
  const renderer = new THREE.WebGLRenderer({ canvas, context, alpha: false, antialias: false, depth: false });
  renderer.setClearColor(0x0b1024, 1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 500);
  const target = new THREE.Vector3();
  const goal = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const projected = new THREE.Vector3();
  const start = performance.now();
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let graph: SceneGraph | undefined;
  let selected: string | undefined;
  let stages: ReadonlyMap<string, Stage> = emptyStages;
  const pulses = new Map<string, number>();
  let lastPulse = -Infinity;
  let visibleNodes: GraphNode[] = [];
  let width = 0, height = 0, dpr = 0;
  let controlsLeft = Infinity, controlsTop = 0, controlsBottom = 0;
  let quality = 0, measurements = 0, frameMs = 16.7, lastFrame = 0;
  let raf = 0, disposed = false, lost = false, pageHidden = false;
  let yaw = 0.25, pitch = 0.22, zoom = 1.09, zoomGoal = 1.09;
  const sensitive = { buttons: new Map<number, { x: number; y: number }>(), dragging: false, x: 0, y: 0 };

  const positions = pointAttribute(3);
  const notes = pointAttribute();
  const pointStages = pointAttribute();
  const pointSelected = pointAttribute();
  const pointPulse = pointAttribute();
  const pointGeometry = new THREE.BufferGeometry().setAttribute('position', positions)
    .setAttribute('aNote', notes).setAttribute('aStage', pointStages)
    .setAttribute('aSelected', pointSelected).setAttribute('aPulse', pointPulse);
  const pointMaterial = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT,
    uniforms: { uDpr: { value: 1 }, uNow: { value: 0 }, uDistance: { value: 1 } },
    transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
  });
  const points = new THREE.Points(pointGeometry, pointMaterial);
  points.frustumCulled = false;
  points.renderOrder = 1;

  const segments = lineAttribute();
  const colors = lineAttribute();
  const lineGeometry = new THREE.BufferGeometry().setAttribute('position', segments).setAttribute('color', colors);
  const lineMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.76, depthTest: false, depthWrite: false });
  const lines = new THREE.LineSegments(lineGeometry, lineMaterial);
  lines.frustumCulled = false;
  const glintStart = lineAttribute(), glintEnd = lineAttribute(), glintTint = lineAttribute();
  const glintGeometry = new THREE.BufferGeometry().setAttribute('position', glintStart)
    .setAttribute('aEnd', glintEnd).setAttribute('aTint', glintTint);
  const glintMaterial = new THREE.ShaderMaterial({
    vertexShader: GLINT_VERTEX, fragmentShader: GLINT_FRAGMENT,
    uniforms: { uNow: pointMaterial.uniforms.uNow, uDpr: pointMaterial.uniforms.uDpr, uAspect: { value: 1 } },
    transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
  });
  const glints = new THREE.Points(glintGeometry, glintMaterial);
  glints.frustumCulled = false;
  glints.renderOrder = 2;
  scene.add(lines, points, glints);

  const labels = Array.from({ length: LABELS }, () => {
    const element = document.createElement('span');
    element.className = 'synapse-scene__label';
    element.hidden = true;
    labelHost.append(element);
    return element;
  });
  let labelNodes: GraphNode[] = [];
  const noLabelOverlap: { x: number; y: number; w: number }[] = [];

  function updateBuffers() {
    if (!graph) return;
    const limit = [MAX_POINTS, 640, 360][quality];
    visibleNodes = pointBudget(graph, stages, selected, limit);
    const visible = new Set(visibleNodes.map(n => n.key));
    for (let i = 0; i < visibleNodes.length; i++) {
      const { key, position, selection } = visibleNodes[i];
      positions.setXYZ(i, ...position);
      notes.setX(i, selection.ordinal === undefined ? 1 : 0);
      pointStages.setX(i, stages.get(key) ?? 0);
      pointSelected.setX(i, key === selected ? 1 : 0);
      pointPulse.setX(i, pulses.get(key) ?? -100);
    }
    for (const attr of [positions, notes, pointStages, pointSelected, pointPulse]) attr.needsUpdate = true;
    pointGeometry.setDrawRange(0, visibleNodes.length);

    const strong: GraphEdge[] = [], semantic: GraphEdge[] = [], structure: GraphEdge[] = [];
    const grouped = new Set<string>();
    for (const edge of graph.edges) {
      const { a, b, kind } = edge;
      if (!visible.has(a.key) || !visible.has(b.key)) continue;
      const hasSelection = a.key === selected || b.key === selected;
      const actualStage = kind === 'contains' ? stages.has(b.key) : stages.has(a.key) && stages.has(b.key);
      if (hasSelection || actualStage) strong.push(edge);
      else if (kind === 'semantic') semantic.push(edge);
      else if (!grouped.has(a.key)) { grouped.add(a.key); structure.push(edge); }
    }
    semantic.sort((a, b) => b.weight - a.weight);
    const displayedEdges = strong.concat(semantic.slice(0, [96, 56, 22][quality]), structure.slice(0, [100, 54, 24][quality])).slice(0, MAX_EDGES);
    for (let i = 0; i < displayedEdges.length; i++) {
      const { a, b, kind } = displayedEdges[i];
      const stage = kind === 'contains' ? stages.get(b.key) : stages.get(a.key) && stages.get(b.key);
      const color = stage ? COLORS[stage] : a.key === selected || b.key === selected ? COLORS.selected : COLORS[kind];
      segments.setXYZ(i * 2, ...a.position);
      segments.setXYZ(i * 2 + 1, ...b.position);
      colors.setXYZ(i * 2, color.r, color.g, color.b);
      colors.setXYZ(i * 2 + 1, color.r, color.g, color.b);
      glintStart.setXYZ(i, ...a.position);
      glintEnd.setXYZ(i, ...b.position);
      const tint = stage ? COLORS[stage] : COLORS.selected;
      glintTint.setXYZ(i, Math.sqrt(tint.r), Math.sqrt(tint.g), Math.sqrt(tint.b));
    }
    glintStart.needsUpdate = glintEnd.needsUpdate = glintTint.needsUpdate = true;
    glintGeometry.setDrawRange(0, Math.min(displayedEdges.length, [96, 56, 32][quality]));
    segments.needsUpdate = colors.needsUpdate = true;
    lineGeometry.setDrawRange(0, displayedEdges.length * 2);

    labelNodes = visibleNodes.filter(n => n.key === selected || n.selection.ordinal === undefined || stages.has(n.key))
      .sort((a, b) => Number(b.key === selected) - Number(a.key === selected)
        || (stages.get(b.key) ?? 0) - (stages.get(a.key) ?? 0)
        || Number(a.selection.ordinal === undefined) - Number(b.selection.ordinal === undefined)
        || b.degree - a.degree).slice(0, 32);
  }

  function fit() {
    const radius = graph?.radius ?? 3;
    const v = THREE.MathUtils.degToRad(camera.fov / 2);
    return radius / Math.sin(Math.min(v, Math.atan(Math.tan(v) * camera.aspect)));
  }

  function project(node: GraphNode) {
    projected.set(...node.position).project(camera);
    if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1) return false;
    projected.x = (projected.x / 2 + 0.5) * width;
    projected.y = (0.5 - projected.y / 2) * height;
    return true;
  }

  function drawLabels() {
    let used = 0;
    noLabelOverlap.length = 0;
    // 11px × 1.35 line height + 2px vertical padding + 2px border, plus slack.
    const labelHeight = 20, inset = 4;
    for (const node of labelNodes) {
      if (used >= [LABELS, 4, 2][quality] || height < labelHeight + inset * 2 || width < 32 || !project(node)) continue;
      const { x, y } = projected;
      const { ordinal } = node.selection;
      const text = ordinal === undefined ? node.title : `${node.title} · #${ordinal + 1}`;
      const w = Math.min(140, width - inset * 2, text.length * 7 + 10);
      const left = Math.max(inset, Math.min(width - w - inset, x + 10));
      let top = Math.max(inset, Math.min(height - labelHeight - inset, y - 8));
      if (left + w > controlsLeft - inset && top < controlsBottom + inset && top + labelHeight > controlsTop - inset) {
        top = controlsBottom + inset;
        if (top + labelHeight > height - inset) continue;
      }
      if (noLabelOverlap.some(other => near(top, other.y, 23) && left < other.x + other.w + 8 && left + w + 8 > other.x)) continue;
      noLabelOverlap.push({ x: left, y: top, w });
      const label = labels[used++];
      if (label.textContent !== text) label.textContent = text;
      label.dataset.stage = String(stages.get(node.key) ?? 0);
      label.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
      label.hidden = false;
    }
    for (let i = used; i < labels.length; i++) labels[i].hidden = true;
  }

  function canDraw() { return !disposed && !lost && !pageHidden && !document.hidden && width > 0 && height > 0; }
  let glintOnly = false;
  function schedule() { glintOnly = false; if (canDraw() && !raf) raf = requestAnimationFrame(draw); }
  function pause() { cancelAnimationFrame(raf); raf = 0; lastFrame = 0; }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const w = Math.round(rect.width), h = Math.round(rect.height);
    if (w < 1 || h < 1) { width = height = 0; pause(); return; }
    const overlay = controls.getBoundingClientRect();
    controlsLeft = overlay.left - rect.left;
    controlsTop = overlay.top - rect.top;
    controlsBottom = overlay.bottom - rect.top;
    const ratio = Math.min(window.devicePixelRatio || 1, [1.5, 1.15, 0.85][quality], Math.sqrt(1400000 / (w * h)));
    if (w === width && h === height && ratio === dpr) { schedule(); return; }
    width = w; height = h; dpr = ratio;
    camera.aspect = w / h;
    glintMaterial.uniforms.uAspect.value = camera.aspect;
    // Keep near/far well separated even in large snapshots and narrow viewports.
    camera.far = Math.max(100, fit() * 5 + (graph?.radius ?? 3));
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    pointMaterial.uniforms.uDpr.value = dpr;
    schedule();
  }

  function draw(now: number) {
    raf = 0;
    if (!canDraw() || !graph) return;
    const elapsed = lastFrame ? now - lastFrame : 0;
    if (glintOnly) {
      // Stationary camera: cap ambient motion without re-projecting DOM labels.
      if (elapsed >= 32) {
        pointMaterial.uniforms.uNow.value = (now - start) / 1000;
        renderer.render(scene, camera);
        lastFrame = now;
      }
      raf = requestAnimationFrame(draw);
      return;
    }
    lastFrame = now;
    if (elapsed > 4 && elapsed < 130) {
      frameMs = frameMs * 0.88 + elapsed * 0.12;
      const slower = quality === 0 ? 23 : 31;
      const trial = measurements > 100 && frameMs < 18.5;
      const next = frameMs > slower && measurements > 8 ? Math.min(2, quality + 1) : trial ? Math.max(0, quality - 1) : quality;
      measurements = trial ? 0 : measurements + 1;
      if (next !== quality) { quality = next; measurements = 0; frameMs = 16.7; updateBuffers(); resize(); }
    }
    const interpolate = !motion.matches && (target.distanceToSquared(goal) > 0.00005 || !near(zoom, zoomGoal, 0.0005));
    if (interpolate) {
      const ease = 1 - Math.exp(-Math.min(elapsed || 16.7, 45) / 78);
      target.lerp(goal, ease);
      zoom += (zoomGoal - zoom) * ease;
    } else { target.copy(goal); zoom = zoomGoal; }
    const distance = fit() * zoom;
    camera.position.copy(offset.setFromSphericalCoords(distance, Math.PI / 2 - pitch, yaw)).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    pointMaterial.uniforms.uNow.value = (now - start) / 1000;
    pointMaterial.uniforms.uDistance.value = distance;
    glints.visible = !motion.matches && glintGeometry.drawRange.count > 0;
    renderer.render(scene, camera);
    drawLabels();
    if (interpolate || !motion.matches && now - lastPulse < PULSE_MS) schedule();
    else if (glints.visible && !sensitive.buttons.size) { glintOnly = true; raf = requestAnimationFrame(draw); lastFrame = now; }
    // Subsequent independent redraws should not count hidden/idle time as frame cost.
    else if (!sensitive.buttons.size) lastFrame = 0;
  }

  function pick(x: number, y: number, touch: boolean) {
    const rect = canvas.getBoundingClientRect();
    let best: GraphNode | undefined;
    let score = Infinity;
    for (const node of visibleNodes) {
      if (!project(node)) continue;
      const distance = Math.hypot(projected.x - x + rect.left, projected.y - y + rect.top);
      const radius = touch ? 24 : 14;
      if (distance > radius) continue;
      const rank = distance + (projected.z + 1) * 3 - (stages.get(node.key) ?? 0) * 0.62;
      if (rank < score) { best = node; score = rank; }
    }
    if (best) onSelect(best);
  }

  function zoomBy(factor: number) {
    zoom = zoomGoal = THREE.MathUtils.clamp(zoomGoal * factor, 0.17, 3.2);
    schedule();
  }

  function reset() {
    yaw = 0.25; pitch = 0.22;
    zoomGoal = 1.09;
    goal.set(0, 0, 0);
    schedule();
  }

  function pointerDown(event: PointerEvent) {
    if (event.button !== 0 || !canDraw()) return;
    const { pointerId, clientX: x, clientY: y } = event;
    if (!sensitive.buttons.size) { sensitive.x = x; sensitive.y = y; sensitive.dragging = false; }
    else sensitive.dragging = true;
    sensitive.buttons.set(pointerId, { x, y });
    canvas.setPointerCapture(pointerId);
  }

  function pointerMove(event: PointerEvent) {
    const previous = sensitive.buttons.get(event.pointerId);
    if (!previous) return;
    const { clientX: x, clientY: y } = event;
    const size = sensitive.buttons.size;
    sensitive.buttons.set(event.pointerId, { x, y });
    if (size === 2) {
      const other = [...sensitive.buttons].find(([id]) => id !== event.pointerId)![1];
      const next = Math.hypot(x - other.x, y - other.y);
      if (next >= 10) zoomBy(Math.max(10, Math.hypot(previous.x - other.x, previous.y - other.y)) / next);
    } else if (size === 1) {
      const wasDragging = sensitive.dragging;
      if (wasDragging || Math.hypot(x - sensitive.x, y - sensitive.y) > 5) {
        sensitive.dragging = true;
        yaw -= (x - (wasDragging ? previous.x : sensitive.x)) * 0.008;
        pitch = THREE.MathUtils.clamp(pitch + (y - (wasDragging ? previous.y : sensitive.y)) * 0.008, -1.46, 1.46);
        schedule();
      }
    }
  }

  function pointerEnd(event: PointerEvent) {
    if (!sensitive.buttons.delete(event.pointerId)) return;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (!sensitive.buttons.size) {
      if (event.type === 'pointerup' && !sensitive.dragging && Math.hypot(event.clientX - sensitive.x, event.clientY - sensitive.y) <= 5) pick(event.clientX, event.clientY, event.pointerType !== 'mouse');
      lastFrame = 0;
      schedule();
    }
  }

  function wheel(event: WheelEvent) {
    if (!canDraw() || event.ctrlKey) return;
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
    zoomBy(Math.exp(THREE.MathUtils.clamp(pixels, -300, 300) / 650));
  }

  function clearPointers() { sensitive.buttons.clear(); sensitive.dragging = false; }
  function visibility() { if (document.hidden) { clearPointers(); pause(); } else resize(); }
  function hide() { pageHidden = true; clearPointers(); pause(); }
  function show() { pageHidden = false; resize(); }
  function motionChanged() {
    if (motion.matches) { pulses.clear(); lastPulse = -Infinity; updateBuffers(); }
    schedule();
  }
  function onLost(event: Event) { event.preventDefault(); lost = true; clearPointers(); pause(); onAvailable(false); }
  function onRestore() { lost = false; updateBuffers(); dpr = 0; resize(); onAvailable(true); }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  observer.observe(controls);
  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  for (const e of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(e, pointerEnd);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestore);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  window.addEventListener('resize', resize);
  if (motion.addEventListener) motion.addEventListener('change', motionChanged); else motion.addListener(motionChanged);

  return {
    setGraph(next: SceneGraph, nextStages: ReadonlyMap<string, Stage>, nextSelected?: string) {
      if (graph !== next) {
        graph = next;
        for (const key of pulses.keys()) if (!graph.byKey.has(key)) pulses.delete(key);
        dpr = 0;
        resize();
      }
      const now = performance.now();
      for (const key of pulses.keys()) if (!nextStages.has(key) || (now - start) / 1000 - pulses.get(key)! >= PULSE_MS / 1000) pulses.delete(key);
      if (!motion.matches) for (const [key, stage] of nextStages) {
        if (stages.get(key) !== stage) { pulses.set(key, (now - start) / 1000); lastPulse = now; }
      }
      stages = nextStages;
      selected = nextSelected;
      updateBuffers();
      schedule();
    },
    focus(node: GraphNode) {
      goal.set(...node.position);
      zoomGoal = Math.min(zoomGoal, node.selection.ordinal === undefined ? 0.58 : 0.46);
      schedule();
    },
    zoomBy, reset,
    dispose() {
      disposed = true; pause(); clearPointers(); observer.disconnect();
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointermove', pointerMove);
      for (const e of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.removeEventListener(e, pointerEnd);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestore);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('resize', resize);
      if (motion.removeEventListener) motion.removeEventListener('change', motionChanged); else motion.removeListener(motionChanged);
      pointGeometry.dispose(); pointMaterial.dispose(); lineGeometry.dispose(); lineMaterial.dispose();
      glintGeometry.dispose(); glintMaterial.dispose();
      renderer.dispose();
      // Do not explicitly lose the canvas context: React StrictMode reuses it on
      // the immediate setup/cleanup cycle. Dispose all GL resources above.
      for (const label of labels) label.remove();
    },
  };
}
