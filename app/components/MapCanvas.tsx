"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import {
  bezierPath,
  connectionCurve,
  LINK_LABEL_MAX_T,
  LINK_LABEL_MIN_T,
  projectPointOntoCurve,
  projectVelocityAlongCurve,
  solveLinkLabelLayouts,
  type CubicBezier,
  type LinkLabelInput,
  type Rect,
  type SolvedLinkLabel,
} from "../../lib/link-labels";
import type { ProjectLink, ProjectNode } from "../../lib/workspace";
import { endDrag, startDrag, trackSheen } from "./WorkspaceChrome";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

type Position = ProjectNode["position"];
type DragPosition = Position & { id: string };
type NodeDrag = { id: string; pointerId: number; clientX: number; clientY: number; position: Position; zoom: number };
type VelocitySample = { time: number; x: number; y: number };
type LabelDrag = {
  id: string;
  pointerId: number;
  curve: CubicBezier;
  startClientX: number;
  startClientY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  liveT: number;
  moved: boolean;
  samples: VelocitySample[];
};
type DraggingLabelState = { id: string; t: number; moved: boolean };
type LabelSize = { width: number; height: number };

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
  onCommitLinkLabelPosition: (id: string, labelPosition?: number) => void;
  onZoom: (zoom: number) => void;
  onAutoLayout: () => void;
};

const vectors: Record<string, [number, number]> = { ArrowUp: [0, -20], ArrowDown: [0, 20], ArrowLeft: [-20, 0], ArrowRight: [20, 0] };
const LABEL_KEYBOARD_STEP = 0.06;

function formatLinkLabel(link: ProjectLink): string {
  const base = link.label.trim();
  if (!base) return "";
  return link.targetPage ? `${base} · p.${link.targetPage}` : base;
}

function clampLabelT(t: number): number {
  return Math.min(LINK_LABEL_MAX_T, Math.max(LINK_LABEL_MIN_T, Math.round(t * 1000) / 1000));
}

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

const MapConnection = memo(function MapConnection({ curve, color, related, activeLink, muted, isLink, solved, draggingAnchor }: {
  curve: CubicBezier;
  color: string;
  related: boolean;
  activeLink: boolean;
  muted: boolean;
  isLink: boolean;
  solved?: SolvedLinkLabel;
  draggingAnchor?: boolean;
}) {
  const path = bezierPath(curve);
  const hasTether = Boolean(solved && (Math.abs(solved.offsetX) > 0.5 || Math.abs(solved.offsetY) > 0.5));
  const stateClass = activeLink ? "related active-link" : related ? "related" : muted ? "muted-line" : "";
  return <g className={`${isLink ? "reference-line" : "parent-line"}${stateClass ? ` ${stateClass}` : ""}`} style={{ color }}>
    <path className="line-glow" d={path} />
    <path className="line-stroke" d={path} strokeDasharray={isLink ? "6 5" : undefined} />
    <circle cx={curve.p0.x} cy={curve.p0.y} r={3.5} />
    <circle cx={curve.p3.x} cy={curve.p3.y} r={3.5} />
    {hasTether && solved && <>
      <line className="line-tether" x1={solved.anchorX} y1={solved.anchorY} x2={solved.x} y2={solved.y} />
      <circle className="line-tether-dot" cx={solved.anchorX} cy={solved.anchorY} r={2.5} />
    </>}
    {activeLink && solved && <circle className="line-anchor-bead" cx={solved.anchorX} cy={solved.anchorY} r={draggingAnchor ? 5 : 4} />}
  </g>;
});

const MapLinkLabel = memo(function MapLinkLabel({
  link,
  text,
  color,
  curve,
  solved,
  related,
  active,
  muted,
  curveMoving,
  busy,
  onStartDrag,
  onMoveDrag,
  onEndDrag,
  onHoverEnter,
  onHoverLeave,
  onFocusLink,
  onBlurLink,
  onResetPosition,
  onKeyMove,
}: {
  link: ProjectLink;
  text: string;
  color: string;
  curve: CubicBezier;
  solved: SolvedLinkLabel;
  related: boolean;
  active: boolean;
  muted: boolean;
  curveMoving: boolean;
  busy: boolean;
  onStartDrag: (event: PointerEvent<HTMLButtonElement>, link: ProjectLink, curve: CubicBezier, solved: SolvedLinkLabel) => void;
  onMoveDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  onEndDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  onHoverEnter: (event: PointerEvent<HTMLButtonElement>, linkId: string) => void;
  onHoverLeave: (linkId: string) => void;
  onFocusLink: (linkId: string) => void;
  onBlurLink: (linkId: string) => void;
  onResetPosition: (link: ProjectLink) => void;
  onKeyMove: (event: KeyboardEvent<HTMLButtonElement>, link: ProjectLink, solved: SolvedLinkLabel) => void;
}) {
  return <button
    type="button"
    className="line-label"
    disabled={busy}
    data-link-id={link.id}
    data-pinned={link.labelPosition !== undefined ? "true" : undefined}
    data-related={related ? "true" : undefined}
    data-active={active ? "true" : undefined}
    data-muted={muted ? "true" : undefined}
    data-curve-moving={curveMoving ? "true" : undefined}
    aria-label={`拖动调整关联标签 ${text} 在连线上的位置`}
    aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End Enter Backspace 0"
    title="拖动可沿连线移动；双击或按 Enter 恢复自动避让"
    style={{
      transform: `translate3d(${solved.x}px, ${solved.y}px, 0) translate(-50%, -50%)`,
      "--link-color": color,
    } as CSSProperties}
    onPointerDown={event => onStartDrag(event, link, curve, solved)}
    onPointerMove={onMoveDrag}
    onPointerUp={onEndDrag}
    onPointerCancel={onEndDrag}
    onLostPointerCapture={onEndDrag}
    onPointerEnter={event => onHoverEnter(event, link.id)}
    onPointerLeave={() => onHoverLeave(link.id)}
    onFocus={() => onFocusLink(link.id)}
    onBlur={() => onBlurLink(link.id)}
    onDoubleClick={event => {
      event.stopPropagation();
      onResetPosition(link);
    }}
    onKeyDown={event => onKeyMove(event, link, solved)}
  >
    <span className="line-label-chip">
      <span className="line-label-text">{text}</span>
    </span>
  </button>;
});

export const MapCanvas = memo(function MapCanvas({
  nodes,
  links,
  documents,
  nodeById,
  resolvedColorById,
  linkCountById,
  activeId,
  zoom,
  busy,
  onSelectNode,
  onCommitNodePosition,
  onCommitLinkLabelPosition,
  onZoom,
  onAutoLayout,
}: MapCanvasProps) {
  const canvas = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const labelsLayerRef = useRef<HTMLDivElement>(null);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const drag = useRef<NodeDrag | null>(null);
  const nextPosition = useRef<DragPosition | null>(null);
  const frame = useRef(0);
  const labelDragRef = useRef<LabelDrag | null>(null);
  const labelFrameRef = useRef(0);
  const labelReadyFrames = useRef({ raf1: 0, raf2: 0 });
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [draggingPos, setDraggingPos] = useState<DragPosition | null>(null);
  const [draggingLabel, setDraggingLabel] = useState<DraggingLabelState | null>(null);
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null);
  const [focusedLinkId, setFocusedLinkId] = useState<string | null>(null);
  const [measuredSizes, setMeasuredSizes] = useState<Record<string, LabelSize>>({});
  const [layouting, setLayouting] = useState(false);

  const stopLayouting = useMemo(() => () => {
    clearTimeout(layoutTimer.current);
    setLayouting(false);
  }, []);

  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    cancelAnimationFrame(labelFrameRef.current);
    cancelAnimationFrame(labelReadyFrames.current.raf1);
    cancelAnimationFrame(labelReadyFrames.current.raf2);
    clearTimeout(layoutTimer.current);
  }, []);

  const labelTextSignature = useMemo(
    () => links.map(link => `${link.id}:${formatLinkLabel(link)}:${link.labelPosition !== undefined ? "1" : "0"}`).join("\n"),
    [links],
  );

  const measureLabels = useCallback(() => {
    const layer = labelsLayerRef.current;
    if (!layer || labelDragRef.current) return;
    const next: Record<string, LabelSize> = {};
    for (const button of layer.querySelectorAll<HTMLButtonElement>(".line-label[data-link-id]")) {
      const id = button.dataset.linkId;
      if (!id) continue;
      const rect = button.getBoundingClientRect();
      const width = Math.ceil(Math.max(button.offsetWidth, rect.width));
      const height = Math.ceil(Math.max(button.offsetHeight, rect.height));
      if (width > 0 && height > 0) next[id] = { width, height };
    }
    setMeasuredSizes(previous => {
      const prevKeys = Object.keys(previous);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every(key => previous[key]?.width === next[key].width && previous[key]?.height === next[key].height)
      ) {
        return previous;
      }
      return next;
    });
  }, []);

  useIsomorphicLayoutEffect(() => {
    const layer = labelsLayerRef.current;
    if (layer) delete layer.dataset.labelsReady;
    measureLabels();
    cancelAnimationFrame(labelReadyFrames.current.raf1);
    cancelAnimationFrame(labelReadyFrames.current.raf2);
    labelReadyFrames.current.raf1 = requestAnimationFrame(() => {
      labelReadyFrames.current.raf2 = requestAnimationFrame(() => {
        if (labelsLayerRef.current) labelsLayerRef.current.dataset.labelsReady = "true";
      });
    });
    return () => {
      cancelAnimationFrame(labelReadyFrames.current.raf1);
      cancelAnimationFrame(labelReadyFrames.current.raf2);
    };
  }, [zoom, measureLabels]);

  useIsomorphicLayoutEffect(() => {
    measureLabels();
  }, [labelTextSignature, measureLabels]);

  useEffect(() => {
    const layer = labelsLayerRef.current;
    if (!layer || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!labelDragRef.current) measureLabels();
    });
    for (const button of layer.querySelectorAll<HTMLButtonElement>(".line-label")) {
      observer.observe(button);
    }
    return () => observer.disconnect();
  }, [labelTextSignature, measureLabels]);

  const boardSize = useMemo(() => {
    let width = 920, height = 620;
    for (const { position } of nodes) {
      width = Math.max(width, position.x * zoom + 320);
      height = Math.max(height, position.y * zoom + 200);
    }
    return { width, height };
  }, [nodes, zoom]);

  const parentConnections = useMemo(() => {
    const list: { key: string; source: ProjectNode; target: ProjectNode; curve: CubicBezier; color: string }[] = [];
    for (const node of nodes) {
      const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
      if (!parent) continue;
      const sourcePos = draggingPos?.id === parent.id ? draggingPos : parent.position;
      const targetPos = draggingPos?.id === node.id ? draggingPos : node.position;
      list.push({
        key: `parent-${node.id}`,
        source: parent,
        target: node,
        curve: connectionCurve(sourcePos, targetPos, zoom, false),
        color: resolvedColorById.get(node.id)!,
      });
    }
    return list;
  }, [nodes, nodeById, draggingPos, zoom, resolvedColorById]);

  const referenceConnections = useMemo(() => {
    const list: {
      link: ProjectLink;
      source: ProjectNode;
      target: ProjectNode;
      curve: CubicBezier;
      color: string;
      text: string;
    }[] = [];
    for (const link of links) {
      const source = nodeById.get(link.source);
      const target = nodeById.get(link.target);
      if (!source || !target) continue;
      const sourcePos = draggingPos?.id === source.id ? draggingPos : source.position;
      const targetPos = draggingPos?.id === target.id ? draggingPos : target.position;
      list.push({
        link,
        source,
        target,
        curve: connectionCurve(sourcePos, targetPos, zoom, true),
        color: resolvedColorById.get(target.id)!,
        text: formatLinkLabel(link),
      });
    }
    return list;
  }, [links, nodeById, draggingPos, zoom, resolvedColorById]);

  const nodeObstacles = useMemo<Rect[]>(
    () => nodes.map(node => {
      const pos = draggingPos?.id === node.id ? draggingPos : node.position;
      return { x: pos.x * zoom, y: pos.y * zoom, width: 240, height: 124 };
    }),
    [nodes, draggingPos, zoom],
  );

  const solvedLabels = useMemo(() => {
    const items: LinkLabelInput[] = [];
    for (const entry of referenceConnections) {
      if (!entry.text) continue;
      const measured = measuredSizes[entry.link.id];
      const isDragging = draggingLabel?.id === entry.link.id && draggingLabel.moved;
      items.push({
        id: entry.link.id,
        curve: entry.curve,
        text: entry.text,
        ...(measured ? { width: measured.width, height: measured.height } : {}),
        manualT: isDragging ? draggingLabel.t : entry.link.labelPosition,
        dragging: isDragging,
      });
    }
    return solveLinkLabelLayouts(items, nodeObstacles);
  }, [referenceConnections, measuredSizes, draggingLabel, nodeObstacles]);

  let mapWidth = draggingPos ? Math.max(boardSize.width, draggingPos.x * zoom + 320) : boardSize.width;
  let mapHeight = draggingPos ? Math.max(boardSize.height, draggingPos.y * zoom + 200) : boardSize.height;
  for (const solved of solvedLabels.values()) {
    mapWidth = Math.max(mapWidth, Math.ceil(solved.x + solved.width / 2 + 24));
    mapHeight = Math.max(mapHeight, Math.ceil(solved.y + solved.height / 2 + 24));
  }

  const activeLinkId = useMemo(() => {
    const candidate = draggingLabel?.id ?? hoveredLinkId ?? focusedLinkId;
    if (!candidate) return null;
    return links.some(link => link.id === candidate) ? candidate : null;
  }, [draggingLabel, hoveredLinkId, focusedLinkId, links]);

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

  const labelHandlers = useMemo(() => ({
    start(event: PointerEvent<HTMLButtonElement>, link: ProjectLink, curve: CubicBezier, solved: SolvedLinkLabel) {
      if (labelDragRef.current || !event.isPrimary || event.button !== 0) return;
      const board = boardRef.current;
      if (!board) return;
      event.stopPropagation();
      event.preventDefault();
      stopLayouting();
      event.currentTarget.focus({ preventScroll: true });
      startDrag(event);
      const boardRect = board.getBoundingClientRect();
      const pointerX = event.clientX - boardRect.left;
      const pointerY = event.clientY - boardRect.top;
      const now = event.timeStamp || performance.now();
      labelDragRef.current = {
        id: link.id,
        pointerId: event.pointerId,
        curve,
        startClientX: event.clientX,
        startClientY: event.clientY,
        grabOffsetX: pointerX - solved.x,
        grabOffsetY: pointerY - solved.y,
        liveT: solved.t,
        moved: false,
        samples: [{ time: now, x: pointerX, y: pointerY }],
      };
      setDraggingLabel({ id: link.id, t: solved.t, moved: false });
    },
    move(event: PointerEvent<HTMLButtonElement>) {
      const current = labelDragRef.current;
      if (!current || current.pointerId !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const board = boardRef.current;
      if (!board) return;
      const boardRect = board.getBoundingClientRect();
      const pointerX = event.clientX - boardRect.left;
      const pointerY = event.clientY - boardRect.top;
      if (!current.moved) {
        if (Math.hypot(event.clientX - current.startClientX, event.clientY - current.startClientY) <= 3) return;
        current.moved = true;
      }
      const now = event.timeStamp || performance.now();
      current.samples.push({ time: now, x: pointerX, y: pointerY });
      const cutoff = now - 80;
      while (current.samples.length > 2 && current.samples[1].time < cutoff) {
        current.samples.shift();
      }
      const projected = projectPointOntoCurve(
        current.curve,
        { x: pointerX - current.grabOffsetX, y: pointerY - current.grabOffsetY },
        LINK_LABEL_MIN_T,
        LINK_LABEL_MAX_T,
      );
      current.liveT = projected.t;
      if (!labelFrameRef.current) {
        labelFrameRef.current = requestAnimationFrame(() => {
          labelFrameRef.current = 0;
          const active = labelDragRef.current;
          if (!active) return;
          setDraggingLabel({ id: active.id, t: active.liveT, moved: active.moved });
        });
      }
    },
    end(event: PointerEvent<HTMLButtonElement>) {
      const current = labelDragRef.current;
      if (!current || current.pointerId !== event.pointerId) return;
      labelDragRef.current = null;
      endDrag(event);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      cancelAnimationFrame(labelFrameRef.current);
      labelFrameRef.current = 0;
      setDraggingLabel(null);
      if (event.type === "pointercancel" || !current.moved) return;

      const prefersReduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      let finalT = current.liveT;
      if (!prefersReduced && current.samples.length >= 2) {
        const now = event.timeStamp || performance.now();
        const last = current.samples[current.samples.length - 1];
        if (now - last.time <= 60) {
          let base = current.samples[current.samples.length - 2];
          for (let index = current.samples.length - 2; index >= 0; index--) {
            const candidate = current.samples[index];
            if (last.time - candidate.time <= 36) base = candidate;
            else break;
          }
          const dt = last.time - base.time;
          if (dt >= 1 && dt <= 80) {
            const vx = (last.x - base.x) / dt;
            const vy = (last.y - base.y) / dt;
            finalT = projectVelocityAlongCurve(current.curve, current.liveT, vx, vy, LINK_LABEL_MIN_T, LINK_LABEL_MAX_T);
          }
        }
      }
      onCommitLinkLabelPosition(current.id, clampLabelT(finalT));
    },
    hoverEnter(event: PointerEvent<HTMLButtonElement>, linkId: string) {
      if (event.pointerType === "touch") return;
      if (typeof matchMedia !== "undefined" && !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
      setHoveredLinkId(linkId);
    },
    hoverLeave(linkId: string) {
      setHoveredLinkId(current => (current === linkId ? null : current));
    },
    focusLink(linkId: string) {
      setFocusedLinkId(linkId);
    },
    blurLink(linkId: string) {
      setFocusedLinkId(current => (current === linkId ? null : current));
    },
    resetPosition(link: ProjectLink) {
      stopLayouting();
      if (link.labelPosition !== undefined) {
        onCommitLinkLabelPosition(link.id, undefined);
      }
    },
    keyMove(event: KeyboardEvent<HTMLButtonElement>, link: ProjectLink, solved: SolvedLinkLabel) {
      if (event.key === "Enter" || event.key === "Backspace" || event.key === "0") {
        event.preventDefault();
        stopLayouting();
        if (link.labelPosition !== undefined) {
          onCommitLinkLabelPosition(link.id, undefined);
        }
        return;
      }
      let nextT: number | null = null;
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextT = solved.t - LABEL_KEYBOARD_STEP;
      else if (event.key === "ArrowRight" || event.key === "ArrowDown") nextT = solved.t + LABEL_KEYBOARD_STEP;
      else if (event.key === "Home") nextT = LINK_LABEL_MIN_T;
      else if (event.key === "End") nextT = LINK_LABEL_MAX_T;
      if (nextT === null) return;
      event.preventDefault();
      stopLayouting();
      onCommitLinkLabelPosition(link.id, clampLabelT(nextT));
    },
  }), [onCommitLinkLabelPosition, stopLayouting]);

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

  const orderedReferences = useMemo(() => {
    if (!activeLinkId) return referenceConnections;
    const inactive: typeof referenceConnections = [];
    const activeEntries: typeof referenceConnections = [];
    for (const entry of referenceConnections) {
      if (entry.link.id === activeLinkId) activeEntries.push(entry);
      else inactive.push(entry);
    }
    return [...inactive, ...activeEntries];
  }, [referenceConnections, activeLinkId]);

  const labelDraggingActive = Boolean(draggingLabel);

  return <div className="map-viewport">
    <div className="map-scroll" ref={canvas} onPointerDown={beginPan} onPointerMove={panBoard} onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}>
      <div className="map-board" ref={boardRef} data-layouting={layouting ? "true" : undefined} style={{ width: mapWidth, "--board-height": `${mapHeight}px` } as CSSProperties}>
        <svg className="map-lines" data-label-dragging={labelDraggingActive ? "true" : undefined} width={mapWidth} height={mapHeight} aria-hidden="true">
          {parentConnections.map(entry => {
            const nodeRelated = activeId === entry.source.id || activeId === entry.target.id;
            const related = !activeLinkId && nodeRelated;
            const muted = Boolean(activeLinkId) || (Boolean(activeId) && !nodeRelated);
            return <MapConnection key={entry.key} curve={entry.curve} color={entry.color} related={related} activeLink={false} muted={muted} isLink={false} />;
          })}
          {orderedReferences.map(entry => {
            const isActiveLink = activeLinkId === entry.link.id;
            const nodeRelated = activeId === entry.source.id || activeId === entry.target.id;
            const related = isActiveLink || (!labelDraggingActive && nodeRelated);
            const muted = labelDraggingActive
              ? !isActiveLink
              : activeLinkId
                ? !isActiveLink
                : Boolean(activeId) && !nodeRelated;
            return <MapConnection
              key={`reference-${entry.link.id}`}
              curve={entry.curve}
              color={entry.color}
              related={related}
              activeLink={isActiveLink}
              muted={muted}
              isLink
              solved={solvedLabels.get(entry.link.id)}
              draggingAnchor={draggingLabel?.id === entry.link.id}
            />;
          })}
        </svg>
        {nodes.map(node => <MapNode key={node.id} node={node} position={positionOf(node)} color={resolvedColorById.get(node.id)!}
          selected={activeId === node.id} busy={busy} zoom={zoom} linkCount={linkCountById.get(node.id) ?? 0}
          length={documents[node.id]?.length ?? 0} onSelect={onSelectNode} onCommit={commitPosition}
          onStartDrag={dragHandlers.start} onMoveDrag={dragHandlers.move} onEndDrag={dragHandlers.end} />)}
        <div className="map-link-labels" ref={labelsLayerRef} data-label-dragging={labelDraggingActive ? "true" : undefined}>
          {referenceConnections.map(entry => {
            const solved = solvedLabels.get(entry.link.id);
            if (!entry.text || !solved) return null;
            const isActiveLink = activeLinkId === entry.link.id;
            const nodeRelated = activeId === entry.source.id || activeId === entry.target.id;
            const related = isActiveLink || (!labelDraggingActive && nodeRelated);
            const muted = labelDraggingActive
              ? !isActiveLink
              : activeLinkId
                ? !isActiveLink
                : Boolean(activeId) && !nodeRelated;
            const curveMoving = Boolean(draggingPos && (draggingPos.id === entry.source.id || draggingPos.id === entry.target.id));
            return <MapLinkLabel
              key={entry.link.id}
              link={entry.link}
              text={entry.text}
              color={entry.color}
              curve={entry.curve}
              solved={solved}
              related={related}
              active={isActiveLink}
              muted={muted}
              curveMoving={curveMoving}
              busy={busy}
              onStartDrag={labelHandlers.start}
              onMoveDrag={labelHandlers.move}
              onEndDrag={labelHandlers.end}
              onHoverEnter={labelHandlers.hoverEnter}
              onHoverLeave={labelHandlers.hoverLeave}
              onFocusLink={labelHandlers.focusLink}
              onBlurLink={labelHandlers.blurLink}
              onResetPosition={labelHandlers.resetPosition}
              onKeyMove={labelHandlers.keyMove}
            />;
          })}
        </div>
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
