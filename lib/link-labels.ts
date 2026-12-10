/** Cubic Bézier connection geometry, curve projection, momentum flick, and collision-free link label solver. */

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type CubicBezier = { p0: Point; p1: Point; p2: Point; p3: Point };

export const LINK_LABEL_MIN_T = 0.1;
export const LINK_LABEL_MAX_T = 0.9;

const DEFAULT_AUTO_MIN_T = 0.14;
const DEFAULT_AUTO_MAX_T = 0.86;
const DEFAULT_PADDING_X = 10;
const DEFAULT_PADDING_Y = 8;
const CANVAS_SAFE_MARGIN = 8;

const FLICK_VELOCITY_THRESHOLD = 0.22; // px/ms
const APPLE_DECELERATION_RATE = 0.99;
const MAX_FLICK_DISTANCE = 96; // px
const COARSE_PROJECTION_SEGMENTS = 64;
const GOLDEN_REFINEMENT_ITERS = 20;
const INV_PHI = (Math.sqrt(5) - 1) / 2;
const INV_PHI2 = (3 - Math.sqrt(5)) / 2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeTRange(minT: number, maxT: number): [number, number] {
  const safeMin = Number.isFinite(minT) ? minT : LINK_LABEL_MIN_T;
  const safeMax = Number.isFinite(maxT) ? maxT : LINK_LABEL_MAX_T;
  const lo = clamp(Math.min(safeMin, safeMax), 0, 1);
  const hi = clamp(Math.max(safeMin, safeMax), 0, 1);
  return [lo, hi];
}

function roundTo(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

/** Single source of truth for map connection curves (matching MapCanvas node card geometry). */
export function connectionCurve(source: Point, target: Point, zoom: number, isLink: boolean): CubicBezier {
  const delta = (target.x - source.x) * zoom;
  const vertical = Math.abs(delta) < 250;
  const direction = delta < 0 ? -1 : 1;
  const sx = source.x * zoom + (vertical || direction > 0 ? 240 : 0);
  const tx = target.x * zoom + (vertical || direction < 0 ? 240 : 0);
  const sy = source.y * zoom + (isLink ? 66 : 48);
  const ty = target.y * zoom + (isLink ? 66 : 48);
  const bend = vertical ? 56 : Math.max(12, Math.abs(tx - sx) * 0.48) * direction;
  const endBend = vertical ? bend : -bend;
  return {
    p0: { x: sx, y: sy },
    p1: { x: sx + bend, y: sy },
    p2: { x: tx + endBend, y: ty },
    p3: { x: tx, y: ty },
  };
}

export function bezierPath(curve: CubicBezier): string {
  const { p0, p1, p2, p3 } = curve;
  return `M${p0.x},${p0.y} C${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`;
}

export function evaluateBezier(curve: CubicBezier, t: number): Point {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const w0 = uu * u;
  const w1 = 3 * uu * t;
  const w2 = 3 * u * tt;
  const w3 = tt * t;
  return {
    x: w0 * curve.p0.x + w1 * curve.p1.x + w2 * curve.p2.x + w3 * curve.p3.x,
    y: w0 * curve.p0.y + w1 * curve.p1.y + w2 * curve.p2.y + w3 * curve.p3.y,
  };
}

export function bezierTangent(curve: CubicBezier, t: number): Point {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return {
    x: a * (curve.p1.x - curve.p0.x) + b * (curve.p2.x - curve.p1.x) + c * (curve.p3.x - curve.p2.x),
    y: a * (curve.p1.y - curve.p0.y) + b * (curve.p2.y - curve.p1.y) + c * (curve.p3.y - curve.p2.y),
  };
}

function distSqAt(curve: CubicBezier, t: number, point: Point): number {
  const p = evaluateBezier(curve, t);
  const dx = p.x - point.x;
  const dy = p.y - point.y;
  return dx * dx + dy * dy;
}

function goldenSectionMinimize(curve: CubicBezier, point: Point, left: number, right: number): { t: number; distSq: number } {
  let a = left;
  let b = right;
  let c = a + INV_PHI2 * (b - a);
  let d = a + INV_PHI * (b - a);
  let fc = distSqAt(curve, c, point);
  let fd = distSqAt(curve, d, point);

  for (let i = 0; i < GOLDEN_REFINEMENT_ITERS; i++) {
    if (fc <= fd) {
      b = d;
      d = c;
      fd = fc;
      c = a + INV_PHI2 * (b - a);
      fc = distSqAt(curve, c, point);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + INV_PHI * (b - a);
      fd = distSqAt(curve, d, point);
    }
  }

  const mid = 0.5 * (a + b);
  const fMid = distSqAt(curve, mid, point);
  if (fc <= fd && fc <= fMid) return { t: c, distSq: fc };
  if (fd <= fMid) return { t: d, distSq: fd };
  return { t: mid, distSq: fMid };
}

/** Project an arbitrary 2D point onto the closest point on a cubic Bézier curve within [minT, maxT]. */
export function projectPointOntoCurve(
  curve: CubicBezier,
  point: Point,
  minT = LINK_LABEL_MIN_T,
  maxT = LINK_LABEL_MAX_T
): { t: number; point: Point; distance: number } {
  const [lo, hi] = normalizeTRange(minT, maxT);
  if (hi - lo <= 1e-12) {
    const p = evaluateBezier(curve, lo);
    return { t: lo, point: p, distance: Math.hypot(p.x - point.x, p.y - point.y) };
  }

  const samplesT = new Float64Array(COARSE_PROJECTION_SEGMENTS + 1);
  const samplesD = new Float64Array(COARSE_PROJECTION_SEGMENTS + 1);
  const step = (hi - lo) / COARSE_PROJECTION_SEGMENTS;

  let bestIdx = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i <= COARSE_PROJECTION_SEGMENTS; i++) {
    const t = i === COARSE_PROJECTION_SEGMENTS ? hi : lo + i * step;
    const dSq = distSqAt(curve, t, point);
    samplesT[i] = t;
    samplesD[i] = dSq;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }

  // Refine every coarse local minimum (plus global coarse best) to avoid traps on S- or C-shaped curves.
  const localMinIndices: number[] = [];
  for (let i = 0; i <= COARSE_PROJECTION_SEGMENTS; i++) {
    const prevOk = i === 0 || samplesD[i] <= samplesD[i - 1];
    const nextOk = i === COARSE_PROJECTION_SEGMENTS || samplesD[i] <= samplesD[i + 1];
    if (prevOk && nextOk) localMinIndices.push(i);
  }
  if (!localMinIndices.includes(bestIdx)) localMinIndices.push(bestIdx);

  let bestT = samplesT[bestIdx];
  for (const idx of localMinIndices) {
    const bracketLeft = samplesT[Math.max(0, idx - 1)];
    const bracketRight = samplesT[Math.min(COARSE_PROJECTION_SEGMENTS, idx + 1)];
    const refined = goldenSectionMinimize(curve, point, bracketLeft, bracketRight);
    if (refined.distSq < bestDistSq) {
      bestDistSq = refined.distSq;
      bestT = refined.t;
    }
  }

  // Check exact boundaries as well so endpoint minima are exact.
  if (samplesD[0] < bestDistSq) {
    bestDistSq = samplesD[0];
    bestT = lo;
  }
  if (samplesD[COARSE_PROJECTION_SEGMENTS] < bestDistSq) {
    bestDistSq = samplesD[COARSE_PROJECTION_SEGMENTS];
    bestT = hi;
  }

  const projected = evaluateBezier(curve, bestT);
  return { t: bestT, point: projected, distance: Math.sqrt(bestDistSq) };
}

/** Project a pointer release velocity (px/ms) along the curve tangent with bounded Apple-style deceleration. */
export function projectVelocityAlongCurve(
  curve: CubicBezier,
  t: number,
  vx: number,
  vy: number,
  minT = LINK_LABEL_MIN_T,
  maxT = LINK_LABEL_MAX_T
): number {
  const [lo, hi] = normalizeTRange(minT, maxT);
  const startT = clamp(Number.isFinite(t) ? t : 0.5, lo, hi);
  if (!Number.isFinite(vx) || !Number.isFinite(vy)) {
    return clamp(roundTo(startT, 3), lo, hi);
  }

  const tangent = bezierTangent(curve, startT);
  const speed = Math.hypot(tangent.x, tangent.y);
  if (!Number.isFinite(speed) || speed < 1e-6) {
    return clamp(roundTo(startT, 3), lo, hi);
  }

  const ux = tangent.x / speed;
  const uy = tangent.y / speed;
  const vT = vx * ux + vy * uy;
  if (Number.isNaN(vT) || Math.abs(vT) < FLICK_VELOCITY_THRESHOLD) {
    return clamp(roundTo(startT, 3), lo, hi);
  }

  const rawDistance = (vT * APPLE_DECELERATION_RATE) / (1 - APPLE_DECELERATION_RATE);
  const distance = Math.sign(rawDistance) * Math.min(MAX_FLICK_DISTANCE, Math.abs(rawDistance));
  if (!Number.isFinite(distance)) {
    return clamp(roundTo(startT, 3), lo, hi);
  }

  const substeps = 4;
  const stepDist = distance / substeps;
  let curT = startT;
  for (let i = 0; i < substeps; i++) {
    const tan1 = bezierTangent(curve, curT);
    const spd1 = Math.hypot(tan1.x, tan1.y);
    if (spd1 < 1e-6) break;
    const midT = clamp(curT + 0.5 * (stepDist / spd1), lo, hi);
    const tanMid = bezierTangent(curve, midT);
    const spdMid = Math.hypot(tanMid.x, tanMid.y);
    const effectiveSpeed = spdMid >= 1e-6 ? spdMid : spd1;
    curT = clamp(curT + stepDist / effectiveSpeed, lo, hi);
  }

  return clamp(roundTo(curT, 3), lo, hi);
}

/** Estimate rendered link label pill size before DOM measurement (tuned to var(--text) = 12px). */
export function estimateLabelSize(text: string): { width: number; height: number } {
  let contentWidth = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x2e80) {
      // CJK unified ideographs, punctuation, full-width forms, and emoji
      contentWidth += 12.5;
    } else if ("ilI1.,:;'\" -·()[]|!/\\".includes(ch)) {
      contentWidth += 4.5;
    } else if (cp >= 65 && cp <= 90) {
      contentWidth += 8;
    } else {
      contentWidth += 7;
    }
  }
  const width = Math.min(220, Math.max(48, Math.ceil(contentWidth + 24)));
  return { width, height: 28 };
}

export type LinkLabelInput = {
  id: string;
  curve: CubicBezier;
  text: string;
  width?: number;
  height?: number;
  manualT?: number;
  dragging?: boolean;
};

export type SolvedLinkLabel = {
  id: string;
  t: number;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  manual: boolean;
};

type Box = { left: number; top: number; right: number; bottom: number };

type PlacedLabel = {
  x: number;
  y: number;
  width: number;
  height: number;
  actual: Box;
  minClear: Box;
  padded: Box;
};

type CandidateEval = {
  t: number;
  anchorX: number;
  anchorY: number;
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
  actualLabelOverlap: number;
  minClearOverlap: number;
  paddedLabelOverlap: number;
  actualObstacleOverlap: number;
  clipDist: number;
  score: number;
};

function centeredBox(cx: number, cy: number, width: number, height: number): Box {
  const hw = width * 0.5;
  const hh = height * 0.5;
  return { left: cx - hw, top: cy - hh, right: cx + hw, bottom: cy + hh };
}

function rectToBox(rect: Rect): Box {
  return { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height };
}

function overlapArea(a: Box, b: Box): number {
  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  if (ox <= 0) return 0;
  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (oy <= 0) return 0;
  return ox * oy;
}

function approximateCurveLength(curve: CubicBezier, segments = 16): number {
  let length = 0;
  let prev = curve.p0;
  for (let i = 1; i <= segments; i++) {
    const curr = evaluateBezier(curve, i / segments);
    length += Math.hypot(curr.x - prev.x, curr.y - prev.y);
    prev = curr;
  }
  return length;
}

/** Generate a symmetric high-density candidate grid expanding outward from 0.50 across [minT, maxT]. */
function buildCandidateGrid(minT: number, maxT: number): number[] {
  if (maxT - minT <= 1e-9) return [roundTo(minT, 4)];
  const center = clamp(0.5, minT, maxT);
  const halfSpan = Math.max(center - minT, maxT - center);
  const baseStep = (maxT - minT) / 36;
  const steps = Math.max(18, Math.ceil(halfSpan / Math.max(baseStep, 1e-6)));
  const step = halfSpan / steps;

  const candidates: number[] = [roundTo(center, 4)];
  const seen = new Set<number>(candidates);
  const push = (raw: number) => {
    const t = roundTo(clamp(raw, minT, maxT), 4);
    if (!seen.has(t)) {
      seen.add(t);
      candidates.push(t);
    }
  };

  for (let k = 1; k <= steps; k++) {
    const left = center - k * step;
    const right = center + k * step;
    if (left >= minT - 1e-9) push(left);
    if (right <= maxT + 1e-9) push(right);
  }
  push(minT);
  push(maxT);
  return candidates;
}

function evaluateCandidate(
  t: number,
  anchor: Point,
  offsetX: number,
  offsetY: number,
  width: number,
  height: number,
  paddingX: number,
  paddingY: number,
  placed: readonly PlacedLabel[],
  obstacleBoxes: readonly Box[],
  enforceMinX: boolean,
  enforceMinY: boolean
): CandidateEval {
  const x = anchor.x + offsetX;
  const y = anchor.y + offsetY;
  const minGapX = Math.min(3, paddingX);
  const minGapY = Math.min(3, paddingY);

  const actualBox = centeredBox(x, y, width, height);
  const minClearBox = centeredBox(x, y, width + minGapX, height + minGapY);
  const paddedBox = centeredBox(x, y, width + paddingX, height + paddingY);

  let actualLabelOverlap = 0;
  let minClearOverlap = 0;
  let paddedLabelOverlap = 0;
  let proximityPenalty = 0;

  for (let i = 0; i < placed.length; i++) {
    const other = placed[i];
    const aOvl = overlapArea(actualBox, other.actual);
    if (aOvl > 0) actualLabelOverlap += aOvl;

    const mOvl = overlapArea(minClearBox, other.minClear);
    if (mOvl > 0) minClearOverlap += mOvl;

    const pOvl = overlapArea(paddedBox, other.padded);
    if (pOvl > 0) {
      paddedLabelOverlap += pOvl;
    } else {
      const gapX = Math.max(0, Math.abs(x - other.x) - 0.5 * (width + other.width));
      const gapY = Math.max(0, Math.abs(y - other.y) - 0.5 * (height + other.height));
      const edgeDist = Math.hypot(gapX, gapY);
      if (edgeDist < 28) {
        const ratio = (28 - edgeDist) / 28;
        proximityPenalty += ratio * ratio * 18;
      }
    }
  }

  let actualObstacleOverlap = 0;
  let paddedObstacleOverlap = 0;
  for (let i = 0; i < obstacleBoxes.length; i++) {
    const obs = obstacleBoxes[i];
    const aOvl = overlapArea(actualBox, obs);
    if (aOvl > 0) actualObstacleOverlap += aOvl;
    const pOvl = overlapArea(paddedBox, obs);
    if (pOvl > 0) paddedObstacleOverlap += pOvl;
  }

  const clipX = enforceMinX ? Math.max(0, -actualBox.left) : 0;
  const clipY = enforceMinY ? Math.max(0, -actualBox.top) : 0;
  const clipDist = clipX + clipY;
  const marginX = enforceMinX ? Math.max(0, CANVAS_SAFE_MARGIN - actualBox.left) : 0;
  const marginY = enforceMinY ? Math.max(0, CANVAS_SAFE_MARGIN - actualBox.top) : 0;
  const marginViol = marginX + marginY;

  const dt = Math.abs(t - 0.5);
  const centerPenalty = dt * 60 + dt * dt * 140;
  const offsetDist = Math.hypot(offsetX, offsetY);
  const offsetPenalty = offsetDist > 0 ? 200 + offsetDist * 2.5 : 0;

  // Strictly separated tiers (all well within Number.MAX_SAFE_INTEGER):
  // 0: never clip into negative unscrollable board area (left < 0 or top < 0)
  // 1: zero actual label-label overlap
  // 2: safe top/left canvas margin (>= 8px) and minimum 3px inter-label separation
  // 3: avoid node card obstacles
  // 4: preserve soft inter-label padding
  // 5: soft obstacle breathing room, proximity repulsion, center bias, and compact tether length
  const score =
    (clipDist > 0 ? 50_000_000_000 + clipDist * 1_000_000_000 : 0) +
    (actualLabelOverlap > 0 ? 500_000_000 + actualLabelOverlap * 1_000_000 : 0) +
    (marginViol > 0 ? 20_000_000 + marginViol * 1_000_000 : 0) +
    (minClearOverlap > 0 ? 10_000_000 + minClearOverlap * 10_000 : 0) +
    (actualObstacleOverlap > 0 ? 300_000 + actualObstacleOverlap * 100 : 0) +
    (paddedLabelOverlap > 0 ? 50_000 + paddedLabelOverlap * 10 : 0) +
    paddedObstacleOverlap * 2 +
    proximityPenalty +
    centerPenalty +
    offsetPenalty;

  return {
    t,
    anchorX: anchor.x,
    anchorY: anchor.y,
    offsetX,
    offsetY,
    x,
    y,
    actualLabelOverlap,
    minClearOverlap,
    paddedLabelOverlap,
    actualObstacleOverlap,
    clipDist,
    score,
  };
}

function solveNormalFallback(
  curve: CubicBezier,
  onCurveEvals: readonly CandidateEval[],
  width: number,
  height: number,
  paddingX: number,
  paddingY: number,
  placed: readonly PlacedLabel[],
  obstacleBoxes: readonly Box[],
  enforceMinX: boolean,
  enforceMinY: boolean
): CandidateEval {
  // Pick top on-curve candidates plus midpoint (if present) so coincident curves stack cleanly around t=0.5.
  const sorted = [...onCurveEvals].sort((a, b) => a.score - b.score);
  let best = sorted[0];
  const seeds: CandidateEval[] = sorted.slice(0, 6);
  const midCand = onCurveEvals.find((c) => Math.abs(c.t - 0.5) < 1e-4) ?? onCurveEvals[0];
  if (midCand && !seeds.includes(midCand)) seeds.push(midCand);

  const verticalPitch = height + Math.max(10, paddingY + 2);
  const maxTether = Math.max(220, width + paddingX + 48, verticalPitch * 6 + 4);
  const halfW = width * 0.5;
  const halfH = height * 0.5;

  for (const seed of seeds) {
    const tan = bezierTangent(curve, seed.t);
    const len = Math.hypot(tan.x, tan.y);
    const nx = len > 1e-6 ? -tan.y / len : 0;
    const ny = len > 1e-6 ? tan.x / len : 1;

    // Exact separation distance along unit normal for an axis-aligned pill
    const stepX = Math.abs(nx) > 1e-4 ? (width + paddingX) / Math.abs(nx) : Infinity;
    const stepY = Math.abs(ny) > 1e-4 ? verticalPitch / Math.abs(ny) : Infinity;
    const normalStep = Math.min(stepX, stepY);

    const anchor = { x: seed.anchorX, y: seed.anchorY };
    const anchorSafeX = anchor.x - halfW >= CANVAS_SAFE_MARGIN;
    const anchorSafeY = anchor.y - halfH >= CANVAS_SAFE_MARGIN;
    const offsets: Point[] = [];
    const pushOffset = (ox: number, oy: number) => {
      if (Math.hypot(ox, oy) > maxTether + 1e-6) return;
      if (enforceMinX && (anchorSafeX ? anchor.x + ox - halfW < CANVAS_SAFE_MARGIN : ox < 0)) return;
      if (enforceMinY && (anchorSafeY ? anchor.y + oy - halfH < CANVAS_SAFE_MARGIN : oy < 0)) return;
      offsets.push({ x: ox, y: oy });
    };

    for (const mult of [1, 2, 3, 4, 5, 6]) {
      const d1 = mult * verticalPitch;
      pushOffset(nx * d1, ny * d1);
      pushOffset(-nx * d1, -ny * d1);
      if (Number.isFinite(normalStep) && Math.abs(normalStep - verticalPitch) > 4) {
        const d2 = mult * normalStep;
        pushOffset(nx * d2, ny * d2);
        pushOffset(-nx * d2, -ny * d2);
      }
      // For nearly vertical curves, also try compact vertical offsets so wide pills don't drift too far sideways.
      if (Math.abs(nx) > 0.65) {
        pushOffset(0, d1);
        pushOffset(0, -d1);
      }
    }

    for (const off of offsets) {
      const cand = evaluateCandidate(
        seed.t,
        anchor,
        off.x,
        off.y,
        width,
        height,
        paddingX,
        paddingY,
        placed,
        obstacleBoxes,
        enforceMinX,
        enforceMinY
      );
      if (cand.score < best.score) best = cand;
    }
  }

  return best;
}

/**
 * Deterministic collision-free layout solver for Bézier link labels.
 * Priority: (1) dragging label, (2) manually pinned labels, (3) automatic labels ordered by ascending arc length then id.
 */
export function solveLinkLabelLayouts(
  items: readonly LinkLabelInput[],
  obstacles: readonly Rect[],
  options?: { minT?: number; maxT?: number; paddingX?: number; paddingY?: number }
): Map<string, SolvedLinkLabel> {
  if (items.length === 0) return new Map();

  const [autoMinT, autoMaxT] = normalizeTRange(
    options?.minT ?? DEFAULT_AUTO_MIN_T,
    options?.maxT ?? DEFAULT_AUTO_MAX_T
  );
  const paddingX = options?.paddingX !== undefined && Number.isFinite(options.paddingX) && options.paddingX >= 0
    ? options.paddingX
    : DEFAULT_PADDING_X;
  const paddingY = options?.paddingY !== undefined && Number.isFinite(options.paddingY) && options.paddingY >= 0
    ? options.paddingY
    : DEFAULT_PADDING_Y;

  const obstacleBoxes: Box[] = [];
  for (const rect of obstacles) {
    if (
      Number.isFinite(rect.x) &&
      Number.isFinite(rect.y) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height) &&
      rect.width > 0 &&
      rect.height > 0
    ) {
      obstacleBoxes.push(rectToBox(rect));
    }
  }

  type PreparedItem = {
    item: LinkLabelInput;
    width: number;
    height: number;
    priority: 0 | 1 | 2;
    arcLengthKey: number;
  };

  const prepared: PreparedItem[] = items.map((item) => {
    const est = estimateLabelSize(item.text);
    const width = typeof item.width === "number" && Number.isFinite(item.width) && item.width > 0 ? item.width : est.width;
    const height = typeof item.height === "number" && Number.isFinite(item.height) && item.height > 0 ? item.height : est.height;
    const hasManual = typeof item.manualT === "number" && Number.isFinite(item.manualT);
    const priority: 0 | 1 | 2 = item.dragging ? 0 : hasManual ? 1 : 2;
    const rawLen = priority === 2 ? approximateCurveLength(item.curve) : 0;
    const arcLengthKey = Number.isFinite(rawLen) ? Math.round(rawLen * 1e6) : Number.MAX_SAFE_INTEGER;
    return { item, width, height, priority, arcLengthKey };
  });

  prepared.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.priority === 2 && a.arcLengthKey !== b.arcLengthKey) {
      return a.arcLengthKey - b.arcLengthKey;
    }
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });

  const candidateGrid = buildCandidateGrid(autoMinT, autoMaxT);
  const minGapX = Math.min(3, paddingX);
  const minGapY = Math.min(3, paddingY);
  const placed: PlacedLabel[] = [];
  const solvedById = new Map<string, SolvedLinkLabel>();

  for (const entry of prepared) {
    const { item, width, height, priority } = entry;

    if (priority < 2) {
      const manualT = typeof item.manualT === "number" && Number.isFinite(item.manualT)
        ? clamp(item.manualT, 0, 1)
        : 0.5;
      const anchor = evaluateBezier(item.curve, manualT);
      solvedById.set(item.id, {
        id: item.id,
        t: manualT,
        x: anchor.x,
        y: anchor.y,
        anchorX: anchor.x,
        anchorY: anchor.y,
        offsetX: 0,
        offsetY: 0,
        width,
        height,
        manual: true,
      });
      placed.push({
        x: anchor.x,
        y: anchor.y,
        width,
        height,
        actual: centeredBox(anchor.x, anchor.y, width, height),
        minClear: centeredBox(anchor.x, anchor.y, width + minGapX, height + minGapY),
        padded: centeredBox(anchor.x, anchor.y, width + paddingX, height + paddingY),
      });
      continue;
    }

    const enforceMinX = item.curve.p0.x >= 0 && item.curve.p3.x >= 0;
    const enforceMinY = item.curve.p0.y >= 0 && item.curve.p3.y >= 0;

    const onCurveEvals: CandidateEval[] = [];
    let best: CandidateEval | null = null;

    for (let i = 0; i < candidateGrid.length; i++) {
      const t = candidateGrid[i];
      const anchor = evaluateBezier(item.curve, t);
      const evaluation = evaluateCandidate(
        t,
        anchor,
        0,
        0,
        width,
        height,
        paddingX,
        paddingY,
        placed,
        obstacleBoxes,
        enforceMinX,
        enforceMinY
      );
      onCurveEvals.push(evaluation);
      if (best === null || evaluation.score < best.score) {
        best = evaluation;
      }
    }

    let chosen = best!;
    // Trigger bounded normal-offset fallback only when no on-curve candidate eliminates label overlap or negative clipping.
    if (chosen.actualLabelOverlap > 0 || chosen.clipDist > 0) {
      const fallback = solveNormalFallback(
        item.curve,
        onCurveEvals,
        width,
        height,
        paddingX,
        paddingY,
        placed,
        obstacleBoxes,
        enforceMinX,
        enforceMinY
      );
      if (fallback.score < chosen.score) {
        chosen = fallback;
      }
    }

    solvedById.set(item.id, {
      id: item.id,
      t: chosen.t,
      x: chosen.x,
      y: chosen.y,
      anchorX: chosen.anchorX,
      anchorY: chosen.anchorY,
      offsetX: chosen.offsetX,
      offsetY: chosen.offsetY,
      width,
      height,
      manual: false,
    });

    placed.push({
      x: chosen.x,
      y: chosen.y,
      width,
      height,
      actual: centeredBox(chosen.x, chosen.y, width, height),
      minClear: centeredBox(chosen.x, chosen.y, width + minGapX, height + minGapY),
      padded: centeredBox(chosen.x, chosen.y, width + paddingX, height + paddingY),
    });
  }

  // Return entries in the caller's original item order for clean iteration.
  const ordered = new Map<string, SolvedLinkLabel>();
  for (const item of items) {
    const solved = solvedById.get(item.id);
    if (solved) ordered.set(item.id, solved);
  }
  return ordered;
}
