import test from "node:test";
import assert from "node:assert/strict";
// @ts-ignore -- the application uses bundler resolution; this test runs directly in Node 24.
import {
  LINK_LABEL_MAX_T,
  LINK_LABEL_MIN_T,
  bezierPath,
  bezierTangent,
  connectionCurve,
  estimateLabelSize,
  evaluateBezier,
  projectPointOntoCurve,
  projectVelocityAlongCurve,
  solveLinkLabelLayouts,
} from "../lib/link-labels.ts";
import type { CubicBezier, LinkLabelInput, Rect, SolvedLinkLabel } from "../lib/link-labels";

function labelRect(label: SolvedLinkLabel): Rect {
  return {
    x: label.x - label.width / 2,
    y: label.y - label.height / 2,
    width: label.width,
    height: label.height,
  };
}

function rectOverlapArea(a: Rect, b: Rect): number {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (oy <= 0) return 0;
  return ox * oy;
}

function assertNoPairwiseLabelOverlap(layouts: Map<string, SolvedLinkLabel>, context: string) {
  const list = [...layouts.values()];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const area = rectOverlapArea(labelRect(list[i]), labelRect(list[j]));
      assert.equal(
        area,
        0,
        `${context}: labels "${list[i].id}" and "${list[j].id}" overlap by ${area.toFixed(2)}px²`
      );
    }
  }
}

test("connectionCurve and bezierPath match MapCanvas geometry for forward, reverse, vertical, parent, and zoomed curves", () => {
  // Forward horizontal link
  const forward = connectionCurve({ x: 60, y: 100 }, { x: 460, y: 260 }, 1, true);
  assert.deepEqual(forward, {
    p0: { x: 300, y: 166 },
    p1: { x: 300 + 160 * 0.48, y: 166 },
    p2: { x: 460 - 160 * 0.48, y: 326 },
    p3: { x: 460, y: 326 },
  });
  assert.equal(
    bezierPath(forward),
    `M300,166 C${300 + 160 * 0.48},166 ${460 - 160 * 0.48},326 460,326`
  );

  // Reverse right-to-left link
  const reverse = connectionCurve({ x: 500, y: 80 }, { x: 100, y: 240 }, 1, true);
  assert.equal(reverse.p0.x, 500);
  assert.equal(reverse.p3.x, 340);
  assert.equal(reverse.p1.x, 500 - 160 * 0.48);
  assert.equal(reverse.p2.x, 340 + 160 * 0.48);

  // Vertical C-curve (|delta| < 250)
  const vertical = connectionCurve({ x: 100, y: 60 }, { x: 180, y: 300 }, 1, true);
  assert.deepEqual(vertical, {
    p0: { x: 340, y: 126 },
    p1: { x: 396, y: 126 },
    p2: { x: 476, y: 366 },
    p3: { x: 420, y: 366 },
  });
  const mid = evaluateBezier(vertical, 0.5);
  assert.ok(Math.abs(mid.x - ((340 + 420) / 2 + (56 + 56) * 0.375)) < 1e-9);
  assert.ok(Math.abs(mid.y - (126 + 366) / 2) < 1e-9);

  // Parent line uses y offset 48 instead of 66 and scales positions by zoom
  const parent = connectionCurve({ x: 50, y: 100 }, { x: 550, y: 200 }, 0.8, false);
  assert.equal(parent.p0.x, 50 * 0.8 + 240);
  assert.equal(parent.p0.y, 100 * 0.8 + 48);
  assert.equal(parent.p3.x, 550 * 0.8);
  assert.equal(parent.p3.y, 200 * 0.8 + 48);
});

test("evaluateBezier, bezierTangent, and projectPointOntoCurve achieve <1e-4 accuracy across horizontal, reverse, and vertical C-curves", () => {
  const curves: [string, CubicBezier][] = [
    ["horizontal", connectionCurve({ x: 60, y: 80 }, { x: 520, y: 360 }, 1, true)],
    ["reverse", connectionCurve({ x: 560, y: 120 }, { x: 80, y: 420 }, 1, true)],
    ["vertical-C", connectionCurve({ x: 100, y: 60 }, { x: 100, y: 380 }, 1, true)],
  ];

  const probeTs = [0.1, 0.17, 0.28, 0.43, 0.5, 0.64, 0.79, 0.9];
  const eps = 1e-6;

  for (const [name, curve] of curves) {
    assert.deepEqual(evaluateBezier(curve, 0), curve.p0);
    assert.deepEqual(evaluateBezier(curve, 1), curve.p3);

    for (const t of probeTs) {
      const pt = evaluateBezier(curve, t);
      const tan = bezierTangent(curve, t);
      const pPlus = evaluateBezier(curve, t + eps);
      const pMinus = evaluateBezier(curve, t - eps);
      assert.ok(Math.abs(tan.x - (pPlus.x - pMinus.x) / (2 * eps)) < 1e-4, `${name} tangent x at t=${t}`);
      assert.ok(Math.abs(tan.y - (pPlus.y - pMinus.y) / (2 * eps)) < 1e-4, `${name} tangent y at t=${t}`);

      const proj = projectPointOntoCurve(curve, pt, LINK_LABEL_MIN_T, LINK_LABEL_MAX_T);
      assert.ok(Math.abs(proj.t - t) < 1e-4, `${name} inverse t error at t=${t}: got ${proj.t}`);
      assert.ok(proj.distance < 1e-3, `${name} distance error at t=${t}: got ${proj.distance}`);
    }

    // Off-curve point projection should beat or match dense brute-force sampling
    const offPoint = { x: curve.p0.x + 120, y: (curve.p0.y + curve.p3.y) * 0.5 + 37 };
    const proj = projectPointOntoCurve(curve, offPoint, 0.05, 0.95);
    let bruteBest = Infinity;
    for (let i = 0; i <= 1000; i++) {
      const t = 0.05 + (0.9 * i) / 1000;
      const p = evaluateBezier(curve, t);
      bruteBest = Math.min(bruteBest, Math.hypot(p.x - offPoint.x, p.y - offPoint.y));
    }
    assert.ok(proj.distance <= bruteBest + 1e-3, `${name} global minimum check`);
  }

  // Projection clamps cleanly to [minT, maxT]
  const horiz = curves[0][1];
  const startProj = projectPointOntoCurve(horiz, horiz.p0);
  const endProj = projectPointOntoCurve(horiz, horiz.p3);
  assert.equal(startProj.t, LINK_LABEL_MIN_T);
  assert.equal(endProj.t, LINK_LABEL_MAX_T);
});

test("projectVelocityAlongCurve prevents drift below flick threshold, projects tangentially, bounds glide distance, and clamps to [minT, maxT]", () => {
  const forward = connectionCurve({ x: 60, y: 100 }, { x: 660, y: 100 }, 1, true);
  const reverse = connectionCurve({ x: 660, y: 100 }, { x: 60, y: 100 }, 1, true);
  const verticalC = connectionCurve({ x: 100, y: 60 }, { x: 100, y: 420 }, 1, true);

  // Slow release below threshold does not drift
  assert.equal(projectVelocityAlongCurve(forward, 0.5, 0.15, 0), 0.5);
  assert.equal(projectVelocityAlongCurve(forward, 0.42, -0.2, 0.05), 0.42);

  // Fast perpendicular velocity on horizontal line has 0 tangential component -> no drift
  assert.equal(projectVelocityAlongCurve(forward, 0.5, 0, 2.5), 0.5);

  // Forward flick increases t, backward flick decreases t
  const forwardFlick = projectVelocityAlongCurve(forward, 0.5, 0.6, 0);
  const backwardFlick = projectVelocityAlongCurve(forward, 0.5, -0.6, 0);
  assert.ok(forwardFlick > 0.55 && forwardFlick < LINK_LABEL_MAX_T, `unexpected forwardFlick=${forwardFlick}`);
  assert.ok(backwardFlick < 0.45 && backwardFlick > LINK_LABEL_MIN_T, `unexpected backwardFlick=${backwardFlick}`);
  assert.equal(forwardFlick, Math.round(forwardFlick * 1000) / 1000);

  // Reverse curve goes right-to-left: negative vx points along +t
  const revForward = projectVelocityAlongCurve(reverse, 0.5, -0.6, 0);
  const revBackward = projectVelocityAlongCurve(reverse, 0.5, 0.6, 0);
  assert.ok(revForward > 0.55);
  assert.ok(revBackward < 0.45);

  // Vertical C-curve midpoint has vertical tangent: horizontal velocity does not drift, downward velocity increases t
  assert.equal(projectVelocityAlongCurve(verticalC, 0.5, 1.8, 0), 0.5);
  assert.ok(projectVelocityAlongCurve(verticalC, 0.5, 0, 0.7) > 0.55);

  // Huge velocity is bounded to <= ~96px arc-length travel and safely clamped
  const longCurve = connectionCurve({ x: 0, y: 100 }, { x: 1200, y: 100 }, 1, true);
  const hugeFlickT = projectVelocityAlongCurve(longCurve, 0.5, 15, 0);
  const startPt = evaluateBezier(longCurve, 0.5);
  const endPt = evaluateBezier(longCurve, hugeFlickT);
  const traveled = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);
  assert.ok(traveled > 70 && traveled <= 102, `expected bounded glide ~96px, got ${traveled.toFixed(1)}px`);

  // Boundary clamping
  assert.equal(projectVelocityAlongCurve(forward, 0.88, 5, 0), LINK_LABEL_MAX_T);
  assert.equal(projectVelocityAlongCurve(forward, 0.12, -5, 0), LINK_LABEL_MIN_T);
});

test("estimateLabelSize scales reasonably for CJK, mixed text, and caps very long strings", () => {
  const shortSize = estimateLabelSize("引用");
  const mixedSize = estimateLabelSize("核心论据 · p.12");
  const longSize = estimateLabelSize("这是一条非常非常长的连线说明文字用于验证宽度上限截断逻辑");
  assert.ok(shortSize.width >= 48 && shortSize.height >= 24);
  assert.ok(mixedSize.width > shortSize.width);
  assert.ok(longSize.width <= 220);
});

test("solveLinkLabelLayouts separates 10 dense crossing links between two columns with zero label overlap and minimal node overlap", () => {
  const leftNodes = [
    { id: "L0", x: 56, y: 56 },
    { id: "L1", x: 56, y: 216 },
    { id: "L2", x: 56, y: 376 },
    { id: "L3", x: 56, y: 536 },
  ];
  const rightNodes = [
    { id: "R0", x: 486, y: 56 },
    { id: "R1", x: 486, y: 216 },
    { id: "R2", x: 486, y: 376 },
    { id: "R3", x: 486, y: 536 },
  ];
  const obstacles: Rect[] = [...leftNodes, ...rightNodes].map((n) => ({
    x: n.x,
    y: n.y,
    width: 240,
    height: 124,
  }));

  // 10 crossing bipartite connections (heavy X-crossings in the middle gutter)
  const pairs: [number, number, string][] = [
    [0, 0, "背景综述 · p.1"],
    [0, 2, "核心论点"],
    [0, 3, "跨章呼应 · p.8"],
    [1, 0, "反例对比"],
    [1, 1, "实验数据 · p.4"],
    [1, 3, "方法借鉴"],
    [2, 0, "概念定义"],
    [2, 2, "文献印证 · p.11"],
    [3, 1, "延伸讨论"],
    [3, 2, "结论收敛 · p.15"],
  ];

  const items: LinkLabelInput[] = pairs.map(([l, r, text], index) => ({
    id: `link-${index + 1}`,
    curve: connectionCurve(leftNodes[l], rightNodes[r], 1, true),
    text,
  }));

  const layouts = solveLinkLabelLayouts(items, obstacles);
  assert.equal(layouts.size, 10);
  assertNoPairwiseLabelOverlap(layouts, "10-crossing-links");

  // All 10 crossing links should stay cleanly on their curves and avoid node cards
  let totalObstacleOverlap = 0;
  for (const solved of layouts.values()) {
    assert.equal(solved.offsetX, 0, `${solved.id} should stay on-curve`);
    assert.equal(solved.offsetY, 0, `${solved.id} should stay on-curve`);
    assert.equal(solved.manual, false);
    const rect = labelRect(solved);
    for (const obs of obstacles) totalObstacleOverlap += rectOverlapArea(rect, obs);
  }
  assert.equal(totalObstacleOverlap, 0, `expected zero node card overlap, got ${totalObstacleOverlap.toFixed(1)}px²`);

  // Determinism: shuffled input order produces identical solved coordinates
  const shuffled = [...items].reverse();
  const layouts2 = solveLinkLabelLayouts(shuffled, obstacles);
  for (const item of items) {
    assert.deepEqual(layouts2.get(item.id), layouts.get(item.id));
  }
});

test("solveLinkLabelLayouts keeps zero label overlap even in tight autoLayout column spacing with 10 crossing links", () => {
  // Matches autoLayout column step of 330px (only 90px clear horizontal gutter)
  const leftNodes = [0, 1, 2, 3].map((i) => ({ x: 56, y: 56 + i * 160 }));
  const rightNodes = [0, 1, 2, 3].map((i) => ({ x: 386, y: 56 + i * 160 }));
  const obstacles: Rect[] = [...leftNodes, ...rightNodes].map((n) => ({ x: n.x, y: n.y, width: 240, height: 124 }));

  const pairs: [number, number, string][] = [
    [0, 0, "关联一"], [0, 2, "关联二 · p.2"], [0, 3, "关联三"],
    [1, 0, "关联四"], [1, 1, "关联五 · p.5"], [1, 3, "关联六"],
    [2, 0, "关联七"], [2, 2, "关联八"], [3, 1, "关联九"], [3, 3, "关联十"],
  ];

  const items: LinkLabelInput[] = pairs.map(([l, r, text], i) => ({
    id: `tight-${i + 1}`,
    curve: connectionCurve(leftNodes[l], rightNodes[r], 1, true),
    text,
  }));

  const layouts = solveLinkLabelLayouts(items, obstacles);
  assert.equal(layouts.size, 10);
  assertNoPairwiseLabelOverlap(layouts, "tight-10-crossing-links");
});

test("automatic neighbor yields along its own curve when another label is dragged or manually pinned onto it", () => {
  const curveA = connectionCurve({ x: 60, y: 60 }, { x: 520, y: 320 }, 1, true);
  const curveB = connectionCurve({ x: 60, y: 320 }, { x: 520, y: 60 }, 1, true);

  // Baseline: both automatic
  const base = solveLinkLabelLayouts([
    { id: "a", curve: curveA, text: "引用来源 A", width: 104, height: 28 },
    { id: "b", curve: curveB, text: "引用来源 B", width: 104, height: 28 },
  ], []);
  assertNoPairwiseLabelOverlap(base, "baseline-crossing");
  const baseB = base.get("b")!;

  // Drag A directly to the midpoint where B intersects (or onto B's exact spot)
  const hitT = projectPointOntoCurve(curveA, { x: baseB.x, y: baseB.y }, LINK_LABEL_MIN_T, LINK_LABEL_MAX_T).t;
  const duringDrag = solveLinkLabelLayouts([
    { id: "a", curve: curveA, text: "引用来源 A", width: 104, height: 28, manualT: hitT, dragging: true },
    { id: "b", curve: curveB, text: "引用来源 B", width: 104, height: 28 },
  ], []);
  const dragA = duringDrag.get("a")!;
  const dragB = duringDrag.get("b")!;
  assert.equal(dragA.t, hitT);
  assert.equal(dragA.manual, true);
  assert.equal(dragB.manual, false);
  assert.equal(dragB.offsetX, 0);
  assert.equal(dragB.offsetY, 0);
  assert.notEqual(dragB.t, baseB.t);
  assertNoPairwiseLabelOverlap(duringDrag, "during-drag");

  // Same behavior when A is manually pinned (not dragging)
  const pinned = solveLinkLabelLayouts([
    { id: "a", curve: curveA, text: "引用来源 A", width: 104, height: 28, manualT: hitT },
    { id: "b", curve: curveB, text: "引用来源 B", width: 104, height: 28 },
  ], []);
  assert.equal(pinned.get("a")!.t, hitT);
  assert.equal(pinned.get("a")!.manual, true);
  assertNoPairwiseLabelOverlap(pinned, "manual-pin");
});

test("coincident curves with identical endpoints resolve to zero overlap via bounded normal-offset fallback", () => {
  // Short horizontal curve where two 120px labels cannot both fit on-curve
  const shortCurve = connectionCurve({ x: 60, y: 120 }, { x: 400, y: 120 }, 1, true);
  const layouts = solveLinkLabelLayouts([
    { id: "dup-1", curve: shortCurve, text: "第一条重合说明", width: 120, height: 28 },
    { id: "dup-2", curve: shortCurve, text: "第二条重合说明", width: 120, height: 28 },
  ], []);

  const first = layouts.get("dup-1")!;
  const second = layouts.get("dup-2")!;
  assertNoPairwiseLabelOverlap(layouts, "coincident-horizontal");
  assert.equal(first.offsetX, 0);
  assert.equal(first.offsetY, 0);
  assert.ok(second.offsetX !== 0 || second.offsetY !== 0, "second coincident label should use normal fallback");
  const exactAnchor = evaluateBezier(shortCurve, second.t);
  assert.ok(Math.abs(second.anchorX - exactAnchor.x) < 1e-9);
  assert.ok(Math.abs(second.anchorY - exactAnchor.y) < 1e-9);
  assert.ok(Math.abs(second.x - (second.anchorX + second.offsetX)) < 1e-9);
  assert.ok(Math.abs(second.y - (second.anchorY + second.offsetY)) < 1e-9);

  // Also test two coincident very short vertical C-curves where no on-curve separation fits
  const shortVert = connectionCurve({ x: 100, y: 80 }, { x: 100, y: 120 }, 1, true);
  const vertLayouts = solveLinkLabelLayouts([
    { id: "v-1", curve: shortVert, text: "垂直重合一", width: 110, height: 28 },
    { id: "v-2", curve: shortVert, text: "垂直重合二", width: 110, height: 28 },
  ], []);
  assertNoPairwiseLabelOverlap(vertLayouts, "coincident-vertical");
  assert.ok(vertLayouts.get("v-2")!.offsetX !== 0 || vertLayouts.get("v-2")!.offsetY !== 0);
});

test("single automatic label slides along curve to avoid an obstacle covering the midpoint", () => {
  const curve = connectionCurve({ x: 40, y: 100 }, { x: 820, y: 100 }, 1, true);
  const mid = evaluateBezier(curve, 0.5);
  const blocker: Rect = { x: mid.x - 90, y: mid.y - 50, width: 180, height: 100 };

  const layouts = solveLinkLabelLayouts(
    [{ id: "avoid-card", curve, text: "绕开中间卡片", width: 108, height: 28 }],
    [blocker]
  );
  const solved = layouts.get("avoid-card")!;
  assert.equal(solved.offsetX, 0);
  assert.equal(solved.offsetY, 0);
  assert.notEqual(solved.t, 0.5);
  assert.equal(rectOverlapArea(labelRect(solved), blocker), 0);
});

test("solveLinkLabelLayouts keeps dense crossing labels at zoom=0.6 and top-row coincident curves inside non-negative board bounds", () => {
  const nodes = [
    { id: "Draft A", x: 40, y: 40 },
    { id: "Draft B", x: 40, y: 220 },
    { id: "Draft C", x: 40, y: 400 },
    { id: "Draft D", x: 40, y: 580 },
    { id: "Source 1", x: 520, y: 40 },
    { id: "Source 2", x: 520, y: 220 },
    { id: "Source 3", x: 520, y: 400 },
    { id: "Source 4", x: 520, y: 580 },
  ];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = [
    { id: "l1", source: "Draft A", target: "Source 2", label: "核心论证依据 Core thesis · p.1", domW: 162, domH: 26 },
    { id: "l2", source: "Draft A", target: "Source 3", label: "结构对照与方法论", domW: 112, domH: 26 },
    { id: "l3", source: "Draft B", target: "Source 1", label: "历史脉络引证 Context · p.2", domW: 152, domH: 26 },
    { id: "l4", source: "Draft B", target: "Source 3", label: "田野案例交叉核验", domW: 112, domH: 26 },
    { id: "l5", source: "Draft B", target: "Source 4", label: "反向例证 Counterexample", domW: 146, domH: 26 },
    { id: "l6", source: "Draft C", target: "Source 1", label: "原始文献摘录 · p.1", domW: 94, domH: 26 },
    { id: "l7", source: "Draft C", target: "Source 2", label: "实验数据对照 Benchmark · p.2", domW: 168, domH: 26 },
    { id: "l8", source: "Draft D", target: "Source 2", label: "延伸讨论与后续问题 · p.1", domW: 138, domH: 26 },
  ];

  for (const zoom of [0.6, 0.8, 1]) {
    const obstacles: Rect[] = nodes.map((n) => ({ x: n.x * zoom, y: n.y * zoom, width: 240, height: 124 }));
    for (const useMeasured of [false, true]) {
      const items: LinkLabelInput[] = links.map((l) => ({
        id: l.id,
        curve: connectionCurve(byId.get(l.source)!, byId.get(l.target)!, zoom, true),
        text: l.label,
        ...(useMeasured ? { width: l.domW, height: l.domH } : {}),
      }));
      const layouts = solveLinkLabelLayouts(items, obstacles);
      assertNoPairwiseLabelOverlap(layouts, `dense-zoom-${zoom}-measured-${useMeasured}`);
      for (const solved of layouts.values()) {
        assert.ok(
          solved.x - solved.width / 2 >= 0,
          `zoom=${zoom} ${solved.id} clipped left: ${(solved.x - solved.width / 2).toFixed(1)}`
        );
        assert.ok(
          solved.y - solved.height / 2 >= 0,
          `zoom=${zoom} ${solved.id} clipped top: ${(solved.y - solved.height / 2).toFixed(1)}`
        );
      }
    }
  }

  // Top-row coincident links at y=12 (both zoom=1 and zoom=0.6) must stack downward/in-bounds without clipping top
  for (const zoom of [1, 0.6]) {
    const topCurve = connectionCurve({ x: 12, y: 12 }, { x: 350, y: 12 }, zoom, true);
    const obstacles: Rect[] = [
      { x: 12 * zoom, y: 12 * zoom, width: 240, height: 124 },
      { x: 350 * zoom, y: 12 * zoom, width: 240, height: 124 },
    ];
    const topItems: LinkLabelInput[] = Array.from({ length: 4 }, (_, i) => ({
      id: `top-dup-${i + 1}`,
      curve: topCurve,
      text: `顶行重合说明 ${i + 1}`,
      width: 120,
      height: 28,
    }));
    const layouts = solveLinkLabelLayouts(topItems, obstacles);
    assertNoPairwiseLabelOverlap(layouts, `top-row-coincident-zoom-${zoom}`);
    for (const solved of layouts.values()) {
      assert.ok(solved.x - solved.width / 2 >= 0, `top-row ${solved.id} clipped left`);
      assert.ok(solved.y - solved.height / 2 >= 0, `top-row ${solved.id} clipped top`);
    }
  }
});

test("projectVelocityAlongCurve handles extreme MAX_VALUE velocities without NaN and solver sort stays strictly transitive", () => {
  const diag45: CubicBezier = {
    p0: { x: 0, y: 0 },
    p1: { x: 100, y: 100 },
    p2: { x: 200, y: 200 },
    p3: { x: 300, y: 300 },
  };
  // Exact perpendicular extreme velocity must not produce NaN from Infinity + (-Infinity)
  assert.equal(projectVelocityAlongCurve(diag45, 0.5, Number.MAX_VALUE, -Number.MAX_VALUE), 0.5);
  assert.equal(projectVelocityAlongCurve(diag45, 0.5, -Number.MAX_VALUE, Number.MAX_VALUE), 0.5);

  // Parallel extreme velocities saturate safely inside [minT, maxT]
  const forwardMax = projectVelocityAlongCurve(diag45, 0.5, Number.MAX_VALUE, Number.MAX_VALUE);
  const backwardMax = projectVelocityAlongCurve(diag45, 0.5, -Number.MAX_VALUE, -Number.MAX_VALUE);
  assert.ok(Number.isFinite(forwardMax) && forwardMax > 0.5 && forwardMax <= LINK_LABEL_MAX_T);
  assert.ok(Number.isFinite(backwardMax) && backwardMax < 0.5 && backwardMax >= LINK_LABEL_MIN_T);

  // Non-finite velocities fall back cleanly to clamped start t
  assert.equal(projectVelocityAlongCurve(diag45, 0.42, Infinity, -Infinity), 0.42);
  assert.equal(projectVelocityAlongCurve(diag45, 0.42, NaN, 1), 0.42);

  // Near-equal curve lengths differing by <1e-6 each must sort transitively and identically across permutations
  const makeNearlyEqual = (id: string, dx: number): LinkLabelInput => ({
    id,
    curve: { p0: { x: 200, y: 200 }, p1: { x: 250, y: 200 }, p2: { x: 260, y: 200 }, p3: { x: 300 + dx, y: 200 } },
    text: id,
    width: 96,
    height: 28,
  });
  const baseOrder = [
    makeNearlyEqual("id-c", 0),
    makeNearlyEqual("id-b", 0.7e-6),
    makeNearlyEqual("id-a", 1.4e-6),
  ];
  const reversed = [...baseOrder].reverse();
  const rotated = [baseOrder[1], baseOrder[2], baseOrder[0]];
  const expected = solveLinkLabelLayouts(baseOrder, []);
  assertNoPairwiseLabelOverlap(expected, "transitive-sort");
  for (const perm of [reversed, rotated]) {
    const solved = solveLinkLabelLayouts(perm, []);
    for (const item of baseOrder) {
      assert.deepEqual(solved.get(item.id), expected.get(item.id));
    }
  }
});
