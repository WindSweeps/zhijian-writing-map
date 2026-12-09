"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const widths = {
  files: { min: 174, initial: 220, scale: .153, limit: 300, share: .29 },
  reader: { min: 220, initial: 380, scale: .265, limit: 600, share: .42 },
};
type Side = keyof typeof widths;
const sides = ["files", "reader"] as const;
const widthKey = (side: Side) => `zhijian.pane.${side}`;
let reducedMotion: MediaQueryList | undefined;

function widthLimits(side: Side, viewport: number) {
  const { min, initial, scale, limit, share } = widths[side];
  return {
    min,
    initial: Math.min(initial, Math.max(min, Math.round(viewport * scale))),
    max: Math.max(min, Math.min(limit, Math.floor(viewport * share))),
  };
}

export function useWorkspaceChrome() {
  const [dark, setDark] = useState(false);
  const [appearanceSwitched, setAppearanceSwitched] = useState(false);
  const [preferred, setPreferred] = useState<Partial<Record<Side, number>>>({});
  const [viewport, setViewport] = useState(1440);

  useEffect(() => {
    const measure = () => setViewport(window.innerWidth);
    measure();
    window.addEventListener("resize", measure);
    setDark(localStorage.getItem("zhijian.appearance") === "dark");
    const saved: Partial<Record<Side, number>> = {};
    for (const side of sides) {
      const value = Number(localStorage.getItem(widthKey(side)));
      if (value > 0 && Number.isFinite(value)) saved[side] = value;
    }
    setPreferred(saved);
    return () => window.removeEventListener("resize", measure);
  }, []);

  function toggleAppearance() {
    localStorage.setItem("zhijian.appearance", dark ? "light" : "dark");
    setAppearanceSwitched(true);
    setDark(!dark);
  }

  function pane(side: Side) {
    const { min, initial, max } = widthLimits(side, viewport);
    const clamp = (width: number) => Math.round(Math.max(min, Math.min(max, width)));
    return {
      side, min, max, width: clamp(preferred[side] ?? initial),
      resize(width?: number, remember = true) {
        const value = width === undefined ? undefined : clamp(width);
        setPreferred(previous => ({ ...previous, [side]: value }));
        if (!remember) return;
        if (value === undefined) localStorage.removeItem(widthKey(side));
        else localStorage.setItem(widthKey(side), String(value));
      },
    };
  }

  const files = pane("files"), reader = pane("reader");
  const gridStyle = { "--files-width": `${files.width}px`, "--reader-width": `${reader.width}px` } as CSSProperties;
  return { dark, appearanceSwitched, toggleAppearance, files, reader, gridStyle };
}

export function SegmentedControl({
  as = "div",
  className,
  watch,
  "aria-label": ariaLabel,
  children,
}: {
  as?: "div" | "nav";
  className: string;
  watch: string | number;
  "aria-label"?: string;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement & HTMLElement>(null);
  const readyFrames = useRef({ raf1: 0, raf2: 0 });
  const lastSize = useRef<{ width: number; height: number } | null>(null);

  const measure = useCallback((snap = false) => {
    const container = containerRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!active || active.offsetWidth === 0 || active.offsetHeight === 0 || container.offsetWidth === 0 || container.offsetHeight === 0) {
      cancelAnimationFrame(readyFrames.current.raf1);
      cancelAnimationFrame(readyFrames.current.raf2);
      delete container.dataset.measured;
      delete container.dataset.ready;
      lastSize.current = null;
      return;
    }
    const wasMeasured = container.dataset.measured === "true";
    if (snap && container.dataset.ready === "true") delete container.dataset.ready;
    container.style.setProperty("--seg-x", `${active.offsetLeft}px`);
    container.style.setProperty("--seg-y", `${active.offsetTop}px`);
    container.style.setProperty("--seg-w", `${active.offsetWidth}px`);
    container.style.setProperty("--seg-h", `${active.offsetHeight}px`);
    container.dataset.measured = "true";
    lastSize.current = { width: container.offsetWidth, height: container.offsetHeight };
    if (!wasMeasured || snap) {
      cancelAnimationFrame(readyFrames.current.raf1);
      cancelAnimationFrame(readyFrames.current.raf2);
      readyFrames.current.raf1 = requestAnimationFrame(() => {
        readyFrames.current.raf2 = requestAnimationFrame(() => {
          if (containerRef.current?.dataset.measured === "true") {
            containerRef.current.dataset.ready = "true";
          }
        });
      });
    }
  }, []);

  useIsomorphicLayoutEffect(() => {
    measure(false);
  }, [measure, watch]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const previous = lastSize.current;
      const resized = !previous || previous.width !== container.offsetWidth || previous.height !== container.offsetHeight;
      measure(resized);
    });
    observer.observe(container);
    for (const button of container.querySelectorAll("button")) observer.observe(button);
    const handleResize = () => measure(true);
    window.addEventListener("resize", handleResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", handleResize);
      cancelAnimationFrame(readyFrames.current.raf1);
      cancelAnimationFrame(readyFrames.current.raf2);
    };
  }, [measure]);

  const Tag = as;
  return <Tag ref={containerRef} className={className} aria-label={ariaLabel} data-segmented="true">
    <span className="segment-thumb" aria-hidden="true" />
    {children}
  </Tag>;
}

export function PaneSeparator({ side, width, min, max, resize }: ReturnType<typeof useWorkspaceChrome>[Side]) {
  const gesture = useRef<{ x: number; width: number; next: number } | null>(null);
  const direction = side === "files" ? 1 : -1;
  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = gesture.current;
    if (!drag) return;
    gesture.current = null;
    endDrag(event);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (drag.next !== drag.width) resize(drag.next);
  };
  return <div
    className={`pane-separator ${side}`}
    tabIndex={0}
    role="separator"
    aria-orientation="vertical"
    aria-label={side === "files" ? "调整文件栏宽度" : "调整阅读栏宽度"}
    aria-controls={side === "files" ? "files-pane" : "reader-pane"}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={width}
    aria-keyshortcuts="ArrowLeft ArrowRight Home End Enter"
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      startDrag(event);
      gesture.current = { x: event.clientX, width, next: width };
    }}
    onPointerMove={event => {
      const drag = gesture.current;
      if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      drag.next = drag.width + (event.clientX - drag.x) * direction;
      resize(drag.next, false);
    }}
    onPointerUp={finishDrag}
    onPointerCancel={finishDrag}
    onLostPointerCapture={finishDrag}
    onDoubleClick={() => resize()}
    onKeyDown={event => {
      const next = { ArrowLeft: width - 16 * direction, ArrowRight: width + 16 * direction, Home: min, End: max, Enter: undefined };
      if (!Object.hasOwn(next, event.key)) return;
      event.preventDefault();
      resize(next[event.key as keyof typeof next]);
    }}
  />;
}

export function startDrag(event: PointerEvent<HTMLElement>) {
  event.currentTarget.setPointerCapture(event.pointerId);
  event.currentTarget.dataset.dragging = "";
}

export function endDrag(event: PointerEvent<HTMLElement>) {
  delete event.currentTarget.dataset.dragging;
}

export function trackSheen(event: PointerEvent<HTMLElement>) {
  if (event.pointerType === "touch" || event.buttons) return;
  reducedMotion ??= matchMedia("(prefers-reduced-motion: reduce)");
  if (reducedMotion.matches) return;
  const surface = event.currentTarget;
  const rect = surface.getBoundingClientRect();
  surface.style.setProperty("--mx", `${event.clientX - rect.left}px`);
  surface.style.setProperty("--my", `${event.clientY - rect.top}px`);
}
