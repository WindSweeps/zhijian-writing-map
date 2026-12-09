"use client";

import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { ProjectLink, ProjectNode } from "../../lib/workspace";
import { endDrag, startDrag, trackSheen } from "./WorkspaceChrome";

type Position = ProjectNode["position"];
type DragPosition = Position & { id: string };
type NodeDrag = { id: string; pointerId: number; clientX: number; clientY: number; position: Position; zoom: number };
type MapCanvasProps = {
  nodes: ProjectNode[];
  links: ProjectLink[];
  documents: Record<string, string>;
  nodeById: Map<string, ProjectNode>;
  resolvedColorById: Map<string, string>;
  linkCountById: Map<string, number>;
  activeId: string | null;
  zoom: number;
  busy: boolean;
  onSelectNode: (id: string) => void;
  onCommitNodePosition: (id: string, position: Position) => void;
  onZoom: (zoom: number) => void;
  onAutoLayout: () => void;
};

const vectors: Record<string, [number, number]> = { ArrowUp: [0, -20], ArrowDown: [0, 20], ArrowLeft: [-20, 0], ArrowRight: [20, 0] };

function GripIcon() {
  return <svg className="node-drag-grip" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
    <circle cx="5.5" cy="4" r="1.25" />
    <circle cx="10.5" cy="4" r="1.25" />
    <circle cx="5.5" cy="8" r="1.25" />
    <circle cx="10.5" cy="8" r="1.25" />
    <circle cx="5.5" cy="12" r="1.25" />
    <circle cx="10.5" cy="12" r="1.25" />
  </svg>;
}

const MapNode = memo(function MapNode({ node, position, color, selected, busy, zoom, linkCount, length, onSelect, onCommit, onStartDrag, onMoveDrag, onEndDrag }: {
  node: ProjectNode;
  position: Position;
  color: string;
  selected: boolean;
  busy: boolean;
  zoom: number;
  linkCount: number;
  length: number;
  onSelect: MapCanvasProps["onSelectNode"];
  onCommit: MapCanvasProps["onCommitNodePosition"];
  onStartDrag: (event: PointerEvent<HTMLButtonElement>, node: ProjectNode, zoom: number) => void;
  onMoveDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  onEndDrag: (event: PointerEvent<HTMLButtonElement>) => void;
}) {
  return <div className={`map-node ${selected ? "active" : ""}`} onPointerMove={trackSheen}
    style={{ left: position.x * zoom, top: position.y * zoom, borderTopColor: color, "--node-accent": color } as CSSProperties}>
    <button className="node-drag" aria-label={`移动 ${node.title}`} disabled={busy}
      onPointerDown={event => onStartDrag(event, node, zoom)} onPointerMove={onMoveDrag} onPointerUp={onEndDrag} onPointerCancel={onEndDrag} onLostPointerCapture={onEndDrag} onKeyDown={event => {
        if (!Object.hasOwn(vectors, event.key)) return;
        event.preventDefault();
        const [dx, dy] = vectors[event.key];
        onCommit(node.id, { x: Math.max(12, node.position.x + dx), y: Math.max(12, node.position.y + dy) });
      }}><GripIcon /></button>
    <button className="node-content" aria-pressed={selected} onClick={() => onSelect(node.id)}>
      <span className={`file-type ${node.kind}`}>{node.kind === "markdown" ? "M↓" : "PDF"}</span>
      <strong title={node.title}>{node.title}</strong>
      <span>{node.kind === "pdf" ? `第 ${node.page} 页` : `${length} 字符`}<i> · </i>{linkCount} 条关联{node.annotations?.length ? <> · <span className="keep-together">{node.annotations.length} 条批注</span></> : null}</span>
    </button>
  </div>;
});

const MapConnection = memo(function MapConnection({ source, target, color, zoom, related, muted, link }: {
  source: Position;
  target: Position;
  color: string;
  zoom: number;
  related: boolean;
  muted: boolean;
  link?: ProjectLink;
}) {
  const delta = (target.x - source.x) * zoom;
  const vertical = Math.abs(delta) < 250;
  const direction = delta < 0 ? -1 : 1;
  const sx = source.x * zoom + (vertical || direction > 0 ? 240 : 0);
  const tx = target.x * zoom + (vertical || direction < 0 ? 240 : 0);
  const sy = source.y * zoom + (link ? 66 : 48);
  const ty = target.y * zoom + (link ? 66 : 48);
  const bend = vertical ? 56 : Math.max(12, Math.abs(tx - sx) * .48) * direction;
  const endBend = vertical ? bend : -bend;
  const path = `M${sx},${sy} C${sx + bend},${sy} ${tx + endBend},${ty} ${tx},${ty}`;
  return <g className={`${link ? "reference-line" : "parent-line"} ${related ? "related" : muted ? "muted-line" : ""}`} style={{ color }}>
    <path className="line-glow" d={path} />
    <path className="line-stroke" d={path} strokeDasharray={link ? "6 5" : undefined} />
    <circle cx={sx} cy={sy} r={3.5} /><circle cx={tx} cy={ty} r={3.5} />
    {link?.label && <foreignObject x={(sx + tx) / 2 + (bend + endBend) * .375 - 110} y={(sy + ty) / 2 - 43} width={220} height={43}>
      <div className="line-label"><span>{link.label}{link.targetPage ? ` · p.${link.targetPage}` : ""}</span></div>
    </foreignObject>}
  </g>;
});

export const MapCanvas = memo(function MapCanvas({ nodes, links, documents, nodeById, resolvedColorById, linkCountById, activeId, zoom, busy, onSelectNode, onCommitNodePosition, onZoom, onAutoLayout }: MapCanvasProps) {
  const canvas = useRef<HTMLDivElement>(null);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const drag = useRef<NodeDrag | null>(null);
  const nextPosition = useRef<DragPosition | null>(null);
  const frame = useRef(0);
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [draggingPos, setDraggingPos] = useState<DragPosition | null>(null);
  const [layouting, setLayouting] = useState(false);

  const stopLayouting = useMemo(() => () => {
    clearTimeout(layoutTimer.current);
    setLayouting(false);
  }, []);

  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    clearTimeout(layoutTimer.current);
  }, []);

  const boardSize = useMemo(() => {
    let width = 920, height = 620;
    for (const { position } of nodes) {
      width = Math.max(width, position.x * zoom + 320);
      height = Math.max(height, position.y * zoom + 200);
    }
    return { width, height };
  }, [nodes, zoom]);
  const mapWidth = draggingPos ? Math.max(boardSize.width, draggingPos.x * zoom + 320) : boardSize.width;
  const mapHeight = draggingPos ? Math.max(boardSize.height, draggingPos.y * zoom + 200) : boardSize.height;

  const dragHandlers = useMemo(() => ({
    start(event: PointerEvent<HTMLButtonElement>, node: ProjectNode, startZoom: number) {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      stopLayouting();
      event.currentTarget.focus({ preventScroll: true });
      startDrag(event);
      drag.current = { id: node.id, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, position: node.position, zoom: startZoom };
    },
    move(event: PointerEvent<HTMLButtonElement>) {
      const start = drag.current;
      if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      nextPosition.current = {
        id: start.id,
        x: Math.max(12, start.position.x + (event.clientX - start.clientX) / start.zoom),
        y: Math.max(12, start.position.y + (event.clientY - start.clientY) / start.zoom),
      };
      if (!frame.current) frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        setDraggingPos(nextPosition.current);
      });
    },
    end(event: PointerEvent<HTMLButtonElement>) {
      const start = drag.current;
      if (!start || start.pointerId !== event.pointerId) return;
      drag.current = null;
      endDrag(event);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      const next = nextPosition.current;
      nextPosition.current = null;
      setDraggingPos(null);
      if (next && (next.x !== start.position.x || next.y !== start.position.y)) {
        onCommitNodePosition(next.id, { x: next.x, y: next.y });
      }
    },
  }), [onCommitNodePosition, stopLayouting]);

  const commitPosition = useMemo(() => (id: string, position: Position) => {
    stopLayouting();
    onCommitNodePosition(id, position);
  }, [onCommitNodePosition, stopLayouting]);

  const stepZoom = (delta: number) => {
    stopLayouting();
    onZoom(Math.min(1.8, Math.max(0.6, Math.round((zoom + delta) * 10) / 10)));
  };

  function triggerAutoLayout() {
    const prefersReduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      stopLayouting();
    } else {
      clearTimeout(layoutTimer.current);
      setLayouting(true);
      layoutTimer.current = setTimeout(() => setLayouting(false), 260);
    }
    onAutoLayout();
    canvas.current?.scrollTo({ left: 0, top: 0, behavior: prefersReduced ? "auto" : "smooth" });
  }

  function beginPan(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
    if (!(event.target instanceof HTMLElement) || !event.target.matches(".map-board")) return;
    event.preventDefault();
    startDrag(event);
    const { scrollLeft: left, scrollTop: top } = event.currentTarget;
    pan.current = { x: event.clientX, y: event.clientY, left, top };
  }

  function panBoard(event: PointerEvent<HTMLDivElement>) {
    const start = pan.current;
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
  }

  function endPan(event: PointerEvent<HTMLDivElement>) {
    if (!pan.current) return;
    if (event.type === "lostpointercapture" && event.target !== event.currentTarget) return;
    pan.current = null;
    endDrag(event);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function positionOf(node: ProjectNode): Position {
    return draggingPos?.id === node.id ? draggingPos : node.position;
  }

  function line(source: ProjectNode, target: ProjectNode, link?: ProjectLink) {
    const related = activeId === source.id || activeId === target.id;
    return <MapConnection key={link ? `reference-${link.id}` : `parent-${target.id}`} source={positionOf(source)} target={positionOf(target)}
      color={resolvedColorById.get(target.id)!} zoom={zoom} related={related} muted={Boolean(activeId) && !related} link={link} />;
  }

  return <div className="map-viewport">
    <div className="map-scroll" ref={canvas} onPointerDown={beginPan} onPointerMove={panBoard} onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}>
      <div className="map-board" data-layouting={layouting ? "true" : undefined} style={{ width: mapWidth, "--board-height": `${mapHeight}px` } as CSSProperties}>
        <svg className="map-lines" width={mapWidth} height={mapHeight} aria-hidden="true">
          {nodes.map(node => {
            const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
            return parent ? line(parent, node) : null;
          })}
          {links.map(link => {
            const source = nodeById.get(link.source), target = nodeById.get(link.target);
            return source && target ? line(source, target, link) : null;
          })}
        </svg>
        {nodes.map(node => <MapNode key={node.id} node={node} position={positionOf(node)} color={resolvedColorById.get(node.id)!}
          selected={activeId === node.id} busy={busy} zoom={zoom} linkCount={linkCountById.get(node.id) ?? 0}
          length={documents[node.id]?.length ?? 0} onSelect={onSelectNode} onCommit={commitPosition}
          onStartDrag={dragHandlers.start} onMoveDrag={dragHandlers.move} onEndDrag={dragHandlers.end} />)}
      </div>
    </div>
    <div className="map-footer" onPointerMove={trackSheen}>
      <span><i className="legend-line" />层级 <i className="legend-line dashed" />引用</span>
      <div>
        <button disabled={zoom <= .6} aria-label="缩小图间距" onClick={() => stepZoom(-0.2)}>−</button>
        <output>{Math.round(zoom * 100)}%</output>
        <button disabled={zoom >= 1.8} aria-label="放大图间距" onClick={() => stepZoom(0.2)}>＋</button>
        <button onClick={triggerAutoLayout}>整理布局</button>
      </div>
    </div>
  </div>;
});
