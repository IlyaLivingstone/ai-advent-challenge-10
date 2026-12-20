import { useEffect, useMemo, useRef, useState } from 'react';
import { type SynapseSceneProps, type SynapseSelection } from './synapse-model';
import { layoutGraph, selectionKey, type GraphNode, type Stage } from './synapse-scene-layout';
import { createScene } from './synapse-scene-renderer';
import './synapse-scene.css';

const stageNames = { 1: 'Найдено', 2: 'В контексте', 3: 'Цитируется' } as const;
const stagesInOrder: Stage[] = [1, 2, 3];

export function SynapseScene({ map, trace, citations, focus, onSelect, onOpenNote }: SynapseSceneProps) {
  const graph = useMemo(() => layoutGraph(map), [map]);
  const stageMap = useMemo(() => {
    const result = new Map<string, Stage>();
    const add = (refs: readonly SynapseSelection[] | undefined, stage: Stage) => {
      for (const ref of refs ?? []) {
        const key = selectionKey(ref);
        if (graph.byKey.has(key)) result.set(key, stage);
      }
    };
    add(trace?.retrieved, 1);
    add(trace?.context, 2);
    add(citations, 3);
    return result;
  }, [graph, trace?.retrieved, trace?.context, citations]);
  const [picked, setPicked] = useState<string>();
  const [listed, setListed] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [available, setAvailable] = useState<boolean | undefined>(undefined);
  const stage = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const runtime = useRef<ReturnType<typeof createScene> | undefined>(undefined);
  const selectCallback = useRef(onSelect);
  useEffect(() => { selectCallback.current = onSelect; }, [onSelect]);

  const hasNodes = graph.nodes.length > 0;
  const focusKey = focus ? selectionKey(focus) : undefined;
  const selectedNode = graph.byKey.get((onSelect ? focusKey : focusKey ?? picked) ?? '');
  const sourceNodes = useMemo(() => [...stageMap].sort((a, b) => b[1] - a[1]).map(([key]) => graph.byKey.get(key)!), [stageMap, graph]);
  const showList = listed || available === false;

  function select(node: GraphNode) {
    setPicked(node.key);
    runtime.current?.focus(node);
    selectCallback.current?.(node.selection);
  }

  useEffect(() => {
    if (!hasNodes || !stage.current || !labels.current || !controls.current) return;
    try {
      const current = createScene(stage.current, labels.current, controls.current, select, setAvailable);
      runtime.current = current;
      setAvailable(true);
      return () => { current.dispose(); runtime.current = undefined; };
    } catch { setAvailable(false); }
  }, [hasNodes]);

  useEffect(() => {
    runtime.current?.setGraph(graph, stageMap, selectedNode?.key);
  }, [graph, stageMap, selectedNode]);

  useEffect(() => {
    if (selectedNode) runtime.current?.focus(selectedNode);
  }, [selectedNode]);

  if (!hasNodes) return <p className="synapse-scene__empty">На карте пока нет проиндексированных заметок.</p>;

  const row = (node: GraphNode) => {
    const ordinal = node.selection.ordinal;
    const level = stageMap.get(node.key);
    return <li key={node.key} className="synapse-scene__row" data-chunk={ordinal !== undefined ? 'true' : undefined}>
      <button type="button" className="synapse-scene__pick" onClick={() => select(node)} aria-pressed={selectedNode?.key === node.key}>
        <span className="synapse-scene__node-dot" data-stage={level}/>
        <span>{ordinal === undefined ? node.title : node.parent ? `Фрагмент ${ordinal + 1}` : node.title}{ordinal === undefined && node.category ? <small>{node.category}</small> : null}</span>
        {level ? <span className="synapse-scene__badge" data-stage={level}>{stageNames[level]}</span> : null}
      </button>
      {ordinal === undefined || !node.parent ? <button type="button" className="synapse-scene__open" onClick={() => onOpenNote(node.selection.noteId)} aria-label={`Открыть заметку: ${node.title}`}>↗</button> : null}
    </li>;
  };

  return <section className="synapse-scene" aria-label="Интерактивный граф Synapse">
    <div className="synapse-scene__bar">
      <div className="synapse-scene__legend" role="group" aria-label="Обозначения карты">
        <div>
          <span><i className="legend-note"/>Заметка</span>
          <span><i className="legend-chunk"/>Фрагмент</span>
          <span><i className="legend-edge"/>Связь</span>
          <span><i className="legend-focus"/>Выбрано</span>
        </div>
        <div>
          {stagesInOrder.map(level => <span key={level} data-stage={level}><i/>{['Только найдено', 'В контексте', 'Цитируется в ответе'][level - 1]}</span>)}
        </div>
      </div>
      <div className="synapse-scene__actions">
      <button type="button" className="synapse-scene__list-toggle" aria-expanded={explaining} onClick={() => setExplaining(!explaining)}>Как читать карту?</button>
      {available !== false ? <button type="button" className="synapse-scene__list-toggle" onClick={() => setListed(!listed)} aria-pressed={listed}>{listed ? '3D-карта' : 'Список'}</button> : null}
      </div>
    </div>
    <div className="synapse-scene__body">
      {explaining && <div className="synapse-scene__guide" tabIndex={0} onKeyDown={event => { if (event.key === 'Escape') setExplaining(false); }}>
        <strong>Почему почти всё золотое?</strong>
        <p>Цвет показывает последний этап поиска. Если все найденные источники процитированы, они будут золотыми, хотя прошли и предыдущие этапы.</p>
        <p><b data-stage="1">Голубой</b> — поиск нашёл источник. <b data-stage="2">Мятный</b> — текст передали модели для ответа. <b data-stage="3">Золотой</b> — в ответе есть ссылка на источник.</p>
        <p>Большая точка — заметка, маленькая — фрагмент её текста. Сиреневые точки не выделены в текущем ответе. Кольцо отмечает ваш выбор.</p>
        <p>Линия соединяет заметку с её фрагментом или две похожие по смыслу заметки. Длина линии не показывает степень сходства. Блики — просто анимация.</p>
        <button type="button" className="synapse-scene__list-toggle" onClick={() => setExplaining(false)}>Понятно</button>
      </div>}
      <div hidden={showList} className="synapse-scene__viewport">
        <canvas ref={stage} className="synapse-scene__canvas" role="img" aria-label="3D-граф: перетаскивание вращает карту, жест двумя пальцами или колесо меняют масштаб. Узлы также доступны в списке."/>
        <div ref={labels} className="synapse-scene__labels" aria-hidden="true"/>
        <div ref={controls} className="synapse-scene__controls" aria-label="Управление камерой">
          <button type="button" aria-label="Приблизить" onClick={() => runtime.current?.zoomBy(0.78)}>+</button>
          <button type="button" aria-label="Отдалить" onClick={() => runtime.current?.zoomBy(1.28)}>−</button>
          <button type="button" aria-label="Показать всю карту" onClick={() => runtime.current?.reset()}>◎</button>
        </div>
      </div>
      {!showList && sourceNodes.length > 0 ? <div className="synapse-scene__sources" aria-label="Активные источники на карте">
        {sourceNodes.map(node => <button type="button" key={node.key} onClick={() => select(node)} data-stage={stageMap.get(node.key)} aria-pressed={selectedNode?.key === node.key}>
          <i aria-hidden="true"/><span>{node.title}{node.selection.ordinal !== undefined ? ` · #${node.selection.ordinal + 1}` : ''}</span>
        </button>)}
      </div> : null}
      {showList ? <div className="synapse-scene__directory">
        {available === false ? <p role="status">3D-карта недоступна. Ниже можно выбрать узел или открыть заметку.</p> : null}
        {available !== false ? <p>Линии показывают связи. Расстояние между точками не измеряет сходство.</p> : null}
        <ul aria-label="Список узлов карты">{graph.nodes.filter(n => !n.parent).flatMap(n => [row(n), ...(graph.children.get(n.key) ?? []).map(row)])}</ul>
      </div> : null}
    </div>
    {!onSelect && selectedNode ? <div className="synapse-scene__selection">
      <span>{selectedNode.title}{selectedNode.selection.ordinal !== undefined ? ` · #${selectedNode.selection.ordinal + 1}` : ''}</span>
      <button type="button" onClick={() => onOpenNote(selectedNode.selection.noteId)}>Открыть заметку</button>
    </div> : null}
  </section>;
}
