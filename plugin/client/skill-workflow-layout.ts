import {
  resolveWorkflowEdges,
  type SkillWorkflowEdge,
  type SkillWorkflowMode,
  type SkillWorkflowStage,
} from "../shared/contracts.ts";

export interface WorkflowNodeBox {
  stage: SkillWorkflowStage;
  orderIndex: number;
  rank: number;
  col: number;
  rankCols: number;
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  topY: number;
  bottomY: number;
  rightX: number;
  hasIncoming: boolean;
  hasOutgoing: boolean;
}

export interface WorkflowDagLayout {
  compact: boolean;
  width: number;
  height: number;
  svgSize: number;
  nodeWidth: number;
  nodeHeight: number;
  loopGutter: number;
  nodes: WorkflowNodeBox[];
  nodesById: ReadonlyMap<string, WorkflowNodeBox>;
  edges: SkillWorkflowEdge[];
}

export interface WorkflowConnectorColors {
  border: string;
  foregroundMuted: string;
  accent: string;
  statusWarning: string;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function safeSvgColor(raw: string, fallback: string): string {
  const cleaned = raw.trim();
  return /^[#A-Za-z0-9(),.\s%-]{1,48}$/.test(cleaned) ? cleaned : fallback;
}

function computeStageRanks(
  stages: readonly SkillWorkflowStage[],
  edges: readonly SkillWorkflowEdge[],
): Map<string, number> {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  const rank = new Map<string, number>();
  for (const st of stages) {
    inDegree.set(st.id, 0);
    adj.set(st.id, []);
    rank.set(st.id, 0);
  }
  for (const edge of edges) {
    if (edge.kind !== "normal") continue;
    if (!adj.has(edge.from) || !inDegree.has(edge.to) || edge.from === edge.to) continue;
    adj.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const st of stages) {
    if ((inDegree.get(st.id) ?? 0) === 0) queue.push(st.id);
  }
  const visited = new Set<string>();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited.add(cur);
    const curRank = rank.get(cur) ?? 0;
    for (const nxt of adj.get(cur) ?? []) {
      if (curRank + 1 > (rank.get(nxt) ?? 0)) {
        rank.set(nxt, curRank + 1);
      }
      const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }
  if (visited.size < stages.length) {
    let fallbackRank = Math.max(0, ...rank.values()) + 1;
    for (const st of stages) {
      if (!visited.has(st.id)) {
        rank.set(st.id, fallbackRank++);
      }
    }
  }
  return rank;
}

function groupStagesByRank(
  stages: readonly SkillWorkflowStage[],
  edges: readonly SkillWorkflowEdge[],
  rankMap: ReadonlyMap<string, number>,
): SkillWorkflowStage[][] {
  const maxRank = Math.max(0, ...rankMap.values());
  const buckets: SkillWorkflowStage[][] = Array.from({ length: maxRank + 1 }, () => []);
  const orderMap = new Map<string, number>();
  stages.forEach((st, idx) => {
    orderMap.set(st.id, idx);
    buckets[rankMap.get(st.id) ?? 0].push(st);
  });
  const parents = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.kind !== "normal") continue;
    const list = parents.get(edge.to) ?? [];
    list.push(edge.from);
    parents.set(edge.to, list);
  }
  const normPos = new Map<string, number>();
  for (let r = 0; r < buckets.length; r++) {
    const row = buckets[r];
    if (r > 0 && row.length > 1) {
      row.sort((a, b) => {
        const pa = parents.get(a.id) ?? [];
        const pb = parents.get(b.id) ?? [];
        const ba =
          pa.length > 0
            ? pa.reduce((acc, id) => acc + (normPos.get(id) ?? 0.5), 0) / pa.length
            : 0.5;
        const bb =
          pb.length > 0
            ? pb.reduce((acc, id) => acc + (normPos.get(id) ?? 0.5), 0) / pb.length
            : 0.5;
        if (Math.abs(ba - bb) > 1e-4) return ba - bb;
        return (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0);
      });
    }
    row.forEach((st, col) => {
      normPos.set(st.id, (col + 0.5) / row.length);
    });
  }
  return buckets.filter((row) => row.length > 0);
}

/** Deterministic vertical layered DAG layout with discrete dimensions (0 layout hooks). */
export function computeWorkflowDagLayout(
  mode: SkillWorkflowMode,
  compact: boolean,
): WorkflowDagLayout {
  const edges = resolveWorkflowEdges(mode);
  const rankMap = computeStageRanks(mode.stages, edges);
  const rows = groupStagesByRank(mode.stages, edges, rankMap);
  const maxCols = Math.max(1, ...rows.map((r) => r.length));
  const hasFeedback = edges.some((e) => e.kind === "feedback");

  const nodeWidth = !compact
    ? maxCols >= 3
      ? 172
      : 198
    : maxCols === 1
      ? 236
      : maxCols === 2
        ? 146
        : 136;
  const nodeHeight = !compact ? 92 : 88;
  const colGap = !compact ? (maxCols >= 3 ? 16 : 24) : 12;
  const rankGap = !compact ? 44 : 38;
  const padX = !compact ? 18 : 12;
  const padY = !compact ? 16 : 14;
  const loopGutter = hasFeedback ? (!compact ? 38 : 28) : 0;

  const innerWidth = maxCols * nodeWidth + (maxCols - 1) * colGap;
  const width = padX * 2 + innerWidth + loopGutter;
  const height = padY * 2 + rows.length * nodeHeight + Math.max(0, rows.length - 1) * rankGap;
  const svgSize = Math.max(width, height);

  const orderIndexMap = new Map<string, number>();
  mode.stages.forEach((st, idx) => orderIndexMap.set(st.id, idx));
  const incomingIds = new Set(edges.map((e) => e.to));
  const outgoingIds = new Set(edges.map((e) => e.from));

  const nodes: WorkflowNodeBox[] = [];
  const nodesById = new Map<string, WorkflowNodeBox>();
  rows.forEach((row, rIdx) => {
    const rowWidth = row.length * nodeWidth + (row.length - 1) * colGap;
    const rowLeft = padX + Math.round((innerWidth - rowWidth) / 2);
    const y = padY + rIdx * (nodeHeight + rankGap);
    row.forEach((stage, cIdx) => {
      const x = rowLeft + cIdx * (nodeWidth + colGap);
      const box: WorkflowNodeBox = {
        stage,
        orderIndex: orderIndexMap.get(stage.id) ?? 0,
        rank: rIdx,
        col: cIdx,
        rankCols: row.length,
        x,
        y,
        width: nodeWidth,
        height: nodeHeight,
        cx: x + Math.round(nodeWidth / 2),
        topY: y,
        bottomY: y + nodeHeight,
        rightX: x + nodeWidth,
        hasIncoming: incomingIds.has(stage.id),
        hasOutgoing: outgoingIds.has(stage.id),
      };
      nodes.push(box);
      nodesById.set(stage.id, box);
    });
  });

  return {
    compact,
    width,
    height,
    svgSize,
    nodeWidth,
    nodeHeight,
    loopGutter,
    nodes,
    nodesById,
    edges,
  };
}

interface EdgePathSpec {
  curvePath: string;
  arrowPath: string;
  feedback: boolean;
  active: boolean;
}

function buildNormalEdgeSpec(options: {
  src: WorkflowNodeBox;
  dst: WorkflowNodeBox;
  outSlot: number;
  outTotal: number;
  inSlot: number;
  inTotal: number;
  innerCenterX: number;
  active: boolean;
}): EdgePathSpec {
  const { src, dst, outSlot, outTotal, inSlot, inTotal, innerCenterX, active } = options;
  const outOffset = outTotal > 1 ? (outSlot - (outTotal - 1) / 2) * 12 : 0;
  const inOffset = inTotal > 1 ? (inSlot - (inTotal - 1) / 2) * 12 : 0;
  const x1 = round1(src.cx + outOffset);
  const y1 = round1(src.bottomY + 1);
  const x2 = round1(dst.cx + inOffset);
  const y2 = round1(dst.topY - 2);
  const dy = Math.max(24, y2 - y1);

  let curvePath: string;
  if (dst.rank > src.rank + 1 && Math.abs(x1 - x2) < 20) {
    const dir = x1 >= innerCenterX ? 1 : -1;
    const detourX = round1(x1 + dir * (src.width * 0.62));
    curvePath = `M ${x1} ${y1} C ${detourX} ${round1(y1 + dy * 0.28)}, ${detourX} ${round1(y2 - dy * 0.28)}, ${x2} ${y2}`;
  } else {
    const cy1 = round1(y1 + dy * 0.52);
    const cy2 = round1(y2 - dy * 0.52);
    curvePath = `M ${x1} ${y1} C ${x1} ${cy1}, ${x2} ${cy2}, ${x2} ${y2}`;
  }
  const arrowPath = `M ${round1(x2 - 4.5)} ${round1(y2 - 5.5)} L ${x2} ${y2} L ${round1(x2 + 4.5)} ${round1(y2 - 5.5)}`;
  return { curvePath, arrowPath, feedback: false, active };
}

function buildFeedbackEdgeSpec(options: {
  src: WorkflowNodeBox;
  dst: WorkflowNodeBox;
  railX: number;
  active: boolean;
}): EdgePathSpec {
  const { src, dst, railX, active } = options;
  const sx = round1(src.rightX + 1);
  const sy = round1(src.y + src.height * 0.56);
  const tx = round1(dst.rightX + 3);
  const ty = round1(dst.y + dst.height * 0.5);
  const midY = round1((sy + ty) / 2);
  const rx = round1(railX);
  const ctrlOut = round1(Math.min(rx, sx + 22));
  const ctrlIn = round1(Math.min(rx, tx + 22));
  const curvePath = [
    `M ${sx} ${sy}`,
    `C ${ctrlOut} ${sy}, ${rx} ${sy}, ${rx} ${midY}`,
    `C ${rx} ${ty}, ${ctrlIn} ${ty}, ${tx} ${ty}`,
  ].join(" ");
  const arrowPath = `M ${round1(tx + 5.5)} ${round1(ty - 4)} L ${tx} ${ty} L ${round1(tx + 5.5)} ${round1(ty + 4)}`;
  return { curvePath, arrowPath, feedback: true, active };
}

function renderEdgeSvgGroup(
  spec: EdgePathSpec,
  palette: { muted: string; accent: string; warning: string },
): string {
  const stroke = spec.active ? palette.accent : spec.feedback ? palette.warning : palette.muted;
  const opacity = spec.active ? "0.96" : spec.feedback ? "0.78" : "0.62";
  const width = spec.active ? "2.1" : "1.65";
  const dash = spec.feedback ? ' stroke-dasharray="5 4"' : "";
  const halo = spec.active
    ? `<path d="${spec.curvePath}" stroke="${palette.accent}" stroke-width="6" stroke-opacity="0.14" stroke-linecap="round" fill="none"/>`
    : "";
  const main = `<path d="${spec.curvePath}" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linecap="round"${dash} fill="none"/>`;
  const arrow = `<path d="${spec.arrowPath}" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
  return `${halo}${main}${arrow}`;
}

/** Generates a self-contained square-viewBox SVG matching React Native absolute coordinates 1:1. */
export function buildWorkflowConnectorSvg(options: {
  layout: WorkflowDagLayout;
  selectedStageId?: string;
  colors: WorkflowConnectorColors;
}): string {
  const { layout, selectedStageId, colors } = options;
  const palette = {
    muted: safeSvgColor(colors.foregroundMuted, "#8e8e98"),
    border: safeSvgColor(colors.border, "#34343c"),
    accent: safeSvgColor(colors.accent, "#e07a3c"),
    warning: safeSvgColor(colors.statusWarning, "#d99b26"),
  };

  const outByStage = new Map<string, SkillWorkflowEdge[]>();
  const inByStage = new Map<string, SkillWorkflowEdge[]>();
  for (const edge of layout.edges) {
    if (edge.kind !== "normal") continue;
    if (!layout.nodesById.has(edge.from) || !layout.nodesById.has(edge.to)) continue;
    const outs = outByStage.get(edge.from) ?? [];
    outs.push(edge);
    outByStage.set(edge.from, outs);
    const ins = inByStage.get(edge.to) ?? [];
    ins.push(edge);
    inByStage.set(edge.to, ins);
  }
  for (const list of outByStage.values()) {
    list.sort(
      (a, b) => (layout.nodesById.get(a.to)?.cx ?? 0) - (layout.nodesById.get(b.to)?.cx ?? 0),
    );
  }
  for (const list of inByStage.values()) {
    list.sort(
      (a, b) => (layout.nodesById.get(a.from)?.cx ?? 0) - (layout.nodesById.get(b.from)?.cx ?? 0),
    );
  }

  const innerCenterX = (layout.width - layout.loopGutter) / 2;
  const specs: EdgePathSpec[] = [];
  let feedbackSlot = 0;

  for (const edge of layout.edges) {
    const src = layout.nodesById.get(edge.from);
    const dst = layout.nodesById.get(edge.to);
    if (!src || !dst) continue;
    const active = Boolean(
      selectedStageId && (edge.from === selectedStageId || edge.to === selectedStageId),
    );
    if (edge.kind === "feedback") {
      const baseRail = layout.width - (layout.compact ? 10 : 15);
      const railX = Math.max(src.rightX + 14, baseRail - feedbackSlot * 8);
      feedbackSlot += 1;
      specs.push(buildFeedbackEdgeSpec({ src, dst, railX, active }));
    } else {
      const outs = outByStage.get(edge.from) ?? [edge];
      const ins = inByStage.get(edge.to) ?? [edge];
      specs.push(
        buildNormalEdgeSpec({
          src,
          dst,
          outSlot: Math.max(0, outs.indexOf(edge)),
          outTotal: outs.length,
          inSlot: Math.max(0, ins.indexOf(edge)),
          inTotal: ins.length,
          innerCenterX,
          active,
        }),
      );
    }
  }

  const inactiveSvg = specs
    .filter((sp) => !sp.active)
    .map((sp) => renderEdgeSvgGroup(sp, { ...palette, muted: palette.border }))
    .join("");
  const activeSvg = specs
    .filter((sp) => sp.active)
    .map((sp) => renderEdgeSvgGroup(sp, palette))
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.svgSize} ${layout.svgSize}" fill="none">${inactiveSvg}${activeSvg}</svg>`;
}
