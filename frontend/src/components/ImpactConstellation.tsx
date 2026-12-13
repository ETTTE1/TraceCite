import { useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import type { InvestigationBundle } from "../types/audit";
import { citingTeamMergeKey, layoutConstellation } from "../utils/constellationLayout";

interface ImpactConstellationProps {
  bundle: InvestigationBundle;
  theme: "dark" | "light";
  live?: boolean;
  allPapers?: InvestigationBundle["representativePapers"];
  scoped?: boolean;
}

type ConstellationFilter = "all" | "high" | "positive";
type GraphCenter = [number, number];
type GraphNode = {
  id: string;
  name: string;
  x: number;
  y: number;
  category: number;
  fixed: boolean;
  symbolSize: number;
  workNumber?: number;
  value: string;
  itemStyle: Record<string, unknown> & { borderWidth: number };
  label: Record<string, unknown> & { fontSize: number; fontWeight: number };
};

const GRAPH_SERIES_ID = "impact-constellation-graph";
const MIN_ZOOM = 0.75;
const MAX_ZOOM = 24;

// 在屏幕坐标中为圆点和文字预留位置。缩放时重新判断哪些标签可以完整显示。
function sizeGraph(nodes: GraphNode[], width: number, height: number, scale: number, zoom: number) {
  const canvas = document.createElement("canvas").getContext("2d")!;
  const sized = nodes.map(node => {
    const cap = [118, 110, 34, 42, 36][node.category] * scale;
    const symbolSize = Math.min(node.symbolSize, cap);
    const borderWidth = Math.min(node.itemStyle.borderWidth, symbolSize * 0.1);
    return {
      ...node, symbolSize, itemStyle: { ...node.itemStyle, borderWidth },
      label: { ...node.label, show: false, position: "inside" },
    };
  });
  const boxes = sized.map(n => ({
    x: n.x * scale, y: n.y * scale,
    w: n.symbolSize + n.itemStyle.borderWidth + 4,
    h: n.symbolSize + n.itemStyle.borderWidth + 4,
  }));
  const priority = [0, 1, 4, 2, 3];
  const order = sized.map((_, i) => i).sort((a, b) => priority[sized[a].category] - priority[sized[b].category]);
  for (const index of order) {
    const node = sized[index];
    const label = node.label;
    const box = boxes[index];
    if (node.workNumber && node.symbolSize >= 13) {
      Object.assign(label, { show: true, formatter: String(node.workNumber), color: "#ffffff",
        fontSize: Math.min(11, node.symbolSize * 0.54), backgroundColor: "transparent",
        padding: 0, borderWidth: 0, distance: 0 });
      continue;
    }
    if (node.category > 1 && node.symbolSize < 11) continue;
    canvas.font = `${label.fontWeight} ${label.fontSize}px sans-serif`;
    const lines = node.name.split("\n");
    const textWidth = Math.max(...lines.map(line => canvas.measureText(line).width));
    if (node.category === 0 && Math.hypot(textWidth, lines.length * 15) <= node.symbolSize) {
      label.show = true;
      continue;
    }
    if (node.category === 0) Object.assign(label, { backgroundColor: "#0369c9", padding: 4, borderRadius: 6 });
    const w = textWidth + 24;
    const h = 15 * lines.length + 12;
    const dx = (w + box.w) / 2 + 2;
    const dy = (h + box.h) / 2 + 2;
    for (const [position, x, y] of [
      ["bottom", box.x, box.y + dy], ["top", box.x, box.y - dy],
      ["right", box.x + dx, box.y], ["left", box.x - dx, box.y],
    ] as const) {
      if (zoom <= 1 && (Math.abs(x) * 2 + w > width || Math.abs(y) * 2 + h > height)) continue;
      if (boxes.some(b => 2 * Math.abs(b.x - x) < w + b.w && 2 * Math.abs(b.y - y) < h + b.h)) continue;
      boxes.push({ x, y, w, h });
      label.show = true;
      label.position = position;
      break;
    }
  }
  return sized;
}

function shortLabel(text: string, maxLen = 16): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}…`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatGraphTooltip(value: string): string {
  return `<div style="width:min(310px,60vw);max-height:280px;overflow:auto;white-space:normal;overflow-wrap:anywhere;line-height:1.55">${escapeHtml(
    value,
  ).replaceAll("\n", "<br/>")}</div>`;
}

function readGraphViewState(chart: echarts.ECharts): { center: GraphCenter; zoom: number } {
  const option = chart.getOption() as {
    series?: Array<{ center?: GraphCenter; zoom?: number }>;
  };
  const graphSeries = option.series?.[0];
  return {
    center: graphSeries?.center || [0, 0],
    zoom: Number(graphSeries?.zoom || 1),
  };
}

export function ImpactConstellation({ bundle, theme, live = false, allPapers = bundle.representativePapers, scoped = false }: ImpactConstellationProps) {
  const graphRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const autoFit = useRef(true);
  const livePositions = useRef(new Map<string, { x: number; y: number }>());
  const [aspect, setAspect] = useState(1.45);
  const changeZoom = useRef<(factor: number) => void>(() => {});
  const graphViewStateRef = useRef<{ center: GraphCenter; zoom: number }>({
    center: [0, 0],
    zoom: 1,
  });
  const sankeyRef = useRef<HTMLDivElement | null>(null);
  const [filterMode, setFilterMode] = useState<ConstellationFilter>("all");
  const [workId, setWorkId] = useState("");
  const workNumbers = useMemo(() => new Map(allPapers.map(
    (work, i) => [work.paper_id, i + 1])), [allPapers]);
  const works = useMemo(() => workId
    ? bundle.representativePapers.filter(work => work.paper_id === workId)
    : bundle.representativePapers, [bundle.representativePapers, workId]);

  const graphEvidence = useMemo(
    () => [
      ...bundle.evidenceItems.filter(item => item.valid_citation),
      ...bundle.filteredItems.filter((item) => item.valid_citation).map((item) => ({
        evidence_id: item.evidence_id,
        target_paper_id: item.target_paper_id,
        citing_paper_title: item.citing_paper_title,
        citing_team: item.citing_team || "机构待核验",
        verified_scholars: item.verified_scholars,
        citation_intent: item.citation_intent,
        include_in_positive_summary: false,
      })),
    ],
    [bundle.evidenceItems, bundle.filteredItems],
  );

  const filteredEvidence = useMemo(() => {
    const ids = new Set(works.map(work => work.paper_id));
    const evidenceForWorks = graphEvidence.filter(row => ids.has(row.target_paper_id));
    if (filterMode === "high") {
      return evidenceForWorks.filter(ev => ev.verified_scholars.length > 0);
    }
    if (filterMode === "positive") {
      return evidenceForWorks.filter((ev) => ev.include_in_positive_summary);
    }
    return evidenceForWorks;
  }, [graphEvidence, works, filterMode]);

  useEffect(() => {
    if (!graphRef.current) return;
    const chart = echarts.init(graphRef.current);
    chartRef.current = chart;
    const resize = new ResizeObserver(() => {
      chart.resize();
      if (chart.getWidth() && chart.getHeight()) setAspect(chart.getWidth() / chart.getHeight());
    });
    resize.observe(graphRef.current);
    return () => {
      resize.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    autoFit.current = true;
    livePositions.current.clear();
  }, [filterMode, workId, aspect, bundle.scholar.name, live ? null : filteredEvidence]);

  useEffect(() => {
    const chart = chartRef.current!;
    const textColor = theme === "dark" ? "#f4f4f5" : "#1f2124";
    const subTextColor = theme === "dark" ? "#a1a1aa" : "#62656b";
    const surfaceBg = theme === "dark" ? "#18191c" : "#ffffff";
    const pillBg = theme === "dark" ? "rgba(24,25,28,0.92)" : "rgba(255,255,255,0.95)";
    const borderCol = theme === "dark" ? "rgba(255,255,255,0.12)" : "#e0e2e5";
    const layout = layoutConstellation(works.map(work => work.paper_id), filteredEvidence, aspect,
      live || livePositions.current.size > 0
        ? { capacity: bundle.scholar.budget.maxCitingPerWork, previous: livePositions.current } : undefined);
    const home: GraphCenter = [layout.middleX, layout.middleY];
    if (autoFit.current) graphViewStateRef.current = { center: home, zoom: 1 };
    const root = layout.positions.get("scholar-root")!;
    const names = [...new Set([bundle.scholar.zhName, bundle.scholar.name].filter(Boolean))];

    const nodes: GraphNode[] = [
      {
        id: "scholar-root",
        name: names.map(name => shortLabel(name, 9)).join("\n"),
        symbolSize: 62,
        x: root.x,
        y: root.y,
        fixed: true,
        category: 0,
        value: [...names, bundle.scholar.affiliation, bundle.scholar.lab].filter(Boolean).join("\n"),
        itemStyle: {
          color: new echarts.graphic.RadialGradient(0.4, 0.35, 0.9, [
            { offset: 0, color: "#3898ff" },
            { offset: 1, color: "#0285ff" },
          ]),
          borderColor: theme === "dark" ? "rgba(56,152,255,0.35)" : "rgba(2,133,255,0.22)",
          borderWidth: 6,
          shadowBlur: 24,
          shadowColor: "rgba(2, 133, 255, 0.28)",
        },
        label: {
          show: true,
          position: "inside",
          color: "#ffffff",
          fontSize: 11.5,
          fontWeight: 600,
          lineHeight: 15,
        },
      },
    ];
    const links: Array<Record<string, unknown>> = [];
    for (const rep of works) {
      const position = layout.positions.get(rep.paper_id)!;
      nodes.push({
        id: rep.paper_id,
        workNumber: workNumbers.get(rep.paper_id),
        name: `${workNumbers.get(rep.paper_id)} · ${shortLabel(rep.title.split(":")[0], 18)}`,
        symbolSize: 34,
        x: position.x,
        y: position.y,
        fixed: true,
        category: 1,
        value: `${rep.title}\n${rep.venue} ${rep.year} · 总被引 ${rep.cited_by_count}`,
        itemStyle: {
          color: "#199a4d",
          borderColor: surfaceBg,
          borderWidth: 2.5,
          shadowBlur: 12,
          shadowColor: "rgba(25, 154, 77, 0.22)",
        },
        label: {
          show: true,
          position: "bottom",
          distance: 6,
          color: textColor,
          fontSize: 11,
          fontWeight: 600,
          backgroundColor: pillBg,
          borderColor: borderCol,
          borderWidth: 1,
          borderRadius: 8,
          padding: [3, 8],
        },
      });
      links.push({
        source: "scholar-root",
        target: rep.paper_id,
        lineStyle: {
          color: theme === "dark" ? "rgba(255,255,255,0.18)" : "#d4d7dd",
          width: 1.8,
          curveness: 0,
        },
      });
    }

    const teamGroups = new Map<
      string,
      {
        id: string;
        label: string;
        paperNodeIds: string[];
        paperTitles: string[];
        highImpactLabels: string[];
      }
    >();
    for (const ev of filteredEvidence) {
      const credentials = ev.verified_scholars.map(c => `${ev.evidence_id} · ${c.name}（${c.role}）· ${c.credential}`);
      const citationEdgeColor =
        ev.citation_intent === "METHOD_ADOPTION"
          ? "#199a4d"
          : ev.citation_intent === "METHOD_EXTENSION"
          ? "#0285ff"
          : subTextColor;

      const paperNodeId = `paper:${ev.evidence_id}`;
      const paper = layout.positions.get(paperNodeId)!;

      nodes.push({
        id: paperNodeId,
        name: ev.evidence_id,
        symbolSize: 16,
        x: paper.x,
        y: paper.y,
        fixed: true,
        category: 2,
        value: [`${ev.evidence_id} · 引用论文`, ev.citing_paper_title, `引用关系：${ev.citation_intent}`, ...credentials].join("\n"),
        itemStyle: {
          color: "#64748b",
          borderColor: surfaceBg,
          borderWidth: 2,
        },
        label: {
          show: true,
          position: "bottom",
          distance: 6,
          color: subTextColor,
          fontSize: 10,
          fontWeight: 400,
          backgroundColor: pillBg,
          borderColor: borderCol,
          borderWidth: 1,
          borderRadius: 8,
          padding: [3, 7],
        },
      });
      links.push({
        source: ev.target_paper_id,
        target: paperNodeId,
        lineStyle: {
          color: citationEdgeColor,
          width: 1.5,
          opacity: 0.58,
          curveness: 0,
        },
      });

      const teamLabel = ev.citing_team || "机构待核验";
      const mergeKey = citingTeamMergeKey(teamLabel, ev.evidence_id);
      const existingGroup = teamGroups.get(mergeKey);
      if (existingGroup) {
        existingGroup.paperNodeIds.push(paperNodeId);
        existingGroup.paperTitles.push(ev.citing_paper_title);
        existingGroup.highImpactLabels.push(...credentials);
      } else {
        teamGroups.set(mergeKey, {
          id: `team:${mergeKey}`,
          label: teamLabel,
          paperNodeIds: [paperNodeId],
          paperTitles: [ev.citing_paper_title],
          highImpactLabels: credentials,
        });
      }
    }

    for (const team of teamGroups.values()) {
      const position = layout.positions.get(team.id)!;
      const highlighted = team.highImpactLabels.length > 0;
      const color = highlighted ? "#ef720d" : "#94a3b8";
      const uniqueHighImpactLabels = [...new Set(team.highImpactLabels)];
      const uniquePaperTitles = [...new Set(team.paperTitles)];
      const displayedPaperTitles = uniquePaperTitles.slice(0, 8);

      nodes.push({
        id: team.id,
        name: `${shortLabel(team.label.split(" 团队")[0], 18)}${highlighted ? " ★" : ""}`,
        symbolSize: highlighted ? 26 : 20,
        x: position.x,
        y: position.y,
        fixed: true,
        category: highlighted ? 3 : 4,
        value: [
          team.label,
          ...uniqueHighImpactLabels,
          `关联引用论文 ${uniquePaperTitles.length} 篇：`,
          ...displayedPaperTitles,
          ...(uniquePaperTitles.length > displayedPaperTitles.length
            ? [`另有 ${uniquePaperTitles.length - displayedPaperTitles.length} 篇，请点击相邻论文节点查看。`]
            : []),
        ].join("\n"),
        itemStyle: {
          color,
          borderColor: highlighted
            ? theme === "dark"
              ? "rgba(239,114,13,0.45)"
              : "rgba(239,114,13,0.28)"
            : surfaceBg,
          borderWidth: highlighted ? 4 : 2,
          shadowBlur: highlighted ? 14 : 0,
          shadowColor: highlighted ? color + "66" : "transparent",
        },
        label: {
          show: true,
          position: "bottom",
          distance: 6,
          color: highlighted ? textColor : subTextColor,
          fontSize: 10.5,
          fontWeight: highlighted ? 600 : 400,
          backgroundColor: pillBg,
          borderColor: highlighted ? "rgba(239,114,13,0.35)" : borderCol,
          borderWidth: 1,
          borderRadius: 8,
          padding: [3, 7],
        },
      });
      for (const paperNodeId of team.paperNodeIds) {
        links.push({
          source: paperNodeId,
          target: team.id,
          lineStyle: {
            color: highlighted ? color : subTextColor,
            width: highlighted ? 2 : 1.2,
            opacity: highlighted ? 0.8 : 0.42,
            curveness: 0,
          },
        });
      }
    }

    const view = () => {
      const width = chart.getWidth(), height = chart.getHeight();
      const fit = Math.min(Math.max(1, width - 94) / Math.max(1, layout.fitWidth),
        Math.max(1, height - 106) / Math.max(1, layout.fitHeight));
      const { center, zoom } = graphViewStateRef.current;
      return {
        id: GRAPH_SERIES_ID, center, zoom,
        left: "center", top: "middle",
        width: Math.max(1, layout.width * fit), height: Math.max(1, layout.height * fit),
        data: sizeGraph(nodes, width, height, fit * zoom, zoom),
      };
    };
    chart.setOption({
      tooltip: {
        trigger: "item",
        confine: true,
        enterable: true,
        extraCssText: "max-width: 340px; white-space: normal; overflow-wrap: anywhere; line-height: 1.55;",
        backgroundColor: surfaceBg,
        borderColor: borderCol,
        borderWidth: 1,
        textStyle: { color: textColor, fontSize: 12 },
        formatter: (params: { data?: { value?: string; name?: string } }) =>
          formatGraphTooltip(params.data?.value || params.data?.name || ""),
      },
      series: [
        {
          ...view(),
          type: "graph",
          layout: "none",
          roam: true,
          draggable: false,
          nodeScaleRatio: 0,
          links,
          scaleLimit: { min: MIN_ZOOM, max: MAX_ZOOM },
          animation: false,
          labelLayout: { hideOverlap: true },
          emphasis: {
            focus: "adjacency",
            lineStyle: { width: 3 },
          },
        },
      ],
    }, { notMerge: true });

    const centerNode = (rawParams: unknown) => {
      const params = rawParams as { dataType?: string; data?: { x?: number; y?: number } | null };
      if (params.dataType !== "node" || params.data?.x === undefined || params.data?.y === undefined) return;
      autoFit.current = false;
      graphViewStateRef.current = { center: [params.data.x, params.data.y], zoom: readGraphViewState(chart).zoom };
      chart.setOption({ series: [view()] });
    };
    chart.on("click", centerNode);
    changeZoom.current = (factor) => {
      const state = readGraphViewState(chart);
      autoFit.current = factor === 0;
      graphViewStateRef.current = factor === 0 ? { center: home, zoom: 1 } :
        { center: state.center, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, state.zoom * factor)) };
      chart.setOption({ series: [view()] });
    };
    let timer: number | undefined;
    const onRoam = () => {
      autoFit.current = false;
      const state = readGraphViewState(chart);
      if (state.zoom !== graphViewStateRef.current.zoom) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => chart.setOption({ series: [view()] }), 100);
      }
      graphViewStateRef.current = state;
    };
    chart.on("graphroam", onRoam);
    return () => {
      chart.off("click", centerNode);
      chart.off("graphroam", onRoam);
      window.clearTimeout(timer);
    };
  }, [bundle.scholar, works, workNumbers, filteredEvidence, theme, live, aspect]);

  useEffect(() => {
    if (!sankeyRef.current || live) return;
    const chart = echarts.init(sankeyRef.current);
    const textColor = theme === "dark" ? "#f4f4f5" : "#1f2124";
    const surfaceBg = theme === "dark" ? "#18191c" : "#ffffff";
    const borderCol = theme === "dark" ? "rgba(255,255,255,0.12)" : "#e0e2e5";

    const cov = bundle.coverage;
    const fetched = cov.fulltextFetched;
    const unavailable = cov.fulltextUnavailable;
    const uses = [
      ["METHOD_ADOPTION", "方法采用", "#199a4d"],
      ["METHOD_EXTENSION", "方法扩展", "#0285ff"],
      ["POSITIVE_EVALUATION", "明确正面评价", "#0d9488"],
      ["DATA_RESOURCE_REUSE", "资源复用", "#38bdf8"],
      ["BASELINE_COMPARISON", "基线对比或局限", "#64748b"],
      ["BACKGROUND_MENTION", "背景提及", "#9a9da3"],
    ].map(([code, name, color]) => ({name, color, count: graphEvidence.filter(r=>r.citation_intent===code).length}))
      .filter(row=>row.count > 0);
    const pending = [
      { name: "解析失败", status: "PARSE_FAILED", source: "实际核查候选" },
      { name: "未定位引文", status: "ANCHOR_MISSING", source: "正文解析成功" },
      { name: "审查待复核", status: "ANALYSIS_FAILED", source: "正文解析成功" },
    ].map(row => ({...row, count: bundle.filteredItems.filter(r => r.check_status === row.status).length}))
      .filter(row => row.count > 0);

    const sankeyNodes = [
      { name: "实际核查候选", itemStyle: { color: "#6366f1", borderRadius: 4 } },
      { name: "正文解析成功", itemStyle: { color: "#0285ff", borderRadius: 4 } },
      ...uses.map(({name,color})=>({name,itemStyle:{color,borderRadius:4}})),
      ...pending.map(row => ({ name: row.name, itemStyle: { color: "#be842c", borderRadius: 4 } })),
      { name: "未取得全文", itemStyle: { color: "#ef720d", borderRadius: 4 } },
    ];

    const sankeyLinks = [
      ...(fetched > 0 ? [{ source: "实际核查候选", target: "正文解析成功", value: fetched }] : []),
      ...(unavailable > 0 ? [{ source: "实际核查候选", target: "未取得全文", value: unavailable }] : []),
      ...uses.map(row => ({source:"正文解析成功",target:row.name,value:row.count})),
      ...pending.map(row => ({ source: row.source, target: row.name, value: row.count })),
    ];

    chart.setOption({
      title: sankeyLinks.length ? undefined : { text: "暂无引用核查数据", left: "center", top: "middle" },
      tooltip: {
        trigger: "item",
        backgroundColor: surfaceBg,
        borderColor: borderCol,
        borderWidth: 1,
        textStyle: { color: textColor, fontSize: 12 },
      },
      series: [
        {
          type: "sankey",
          left: 16,
          right: 170,
          top: 20,
          bottom: 20,
          nodeWidth: 14,
          nodeGap: 20,
          layoutIterations: 0,
          draggable: false,
          emphasis: { focus: "adjacency" },
          lineStyle: {
            color: "gradient",
            curveness: 0.48,
            opacity: 0.38,
          },
          label: {
            color: textColor,
            fontSize: 12,
            fontWeight: 500,
            formatter: (params: { name: string; value?: number }) =>
              params.value ? `${params.name}  ${params.value} 条` : params.name,
          },
          data: sankeyNodes.filter(node => sankeyLinks.some(link => link.source === node.name || link.target === node.name)),
          links: sankeyLinks,
        },
      ],
    });

    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [bundle.coverage, bundle.filteredItems, graphEvidence, theme, live]);

  const legendItems = [
    { label: "目标学者", color: "#0285ff" },
    { label: "代表作", color: "#199a4d" },
    { label: "引用论文", color: "#64748b" },
    { label: "高声望学者参与", color: "#ef720d" },
    { label: "其他引用团队", color: "#94a3b8" },
  ];

  const cov = bundle.coverage;
  const kpis = scoped ? [
    { label: "当前核查记录", value: cov.candidateAttempts + " 条", color: "var(--text-primary)" },
    { label: "完成分类", value: cov.candidateCitations + " 条", color: "var(--status-active)" },
    { label: "正向证据", value: cov.positiveImpactVerified + " 条", color: "var(--status-emerald)" },
  ] : [
    { label: "检索到的论文", value: `${cov.totalPublications} 篇`, color: "var(--text-primary)" },
    { label: "筛选代表作", value: `${cov.representativePapers} 篇`, color: "#6366f1" },
    {
      label: "有效引用进度",
      value: `${cov.candidateCitations}/${cov.targetValidCitations}`,
      color: "var(--status-active)",
    },
    {
      label: "内部引用排除",
      value: `${cov.internalCitationsExcluded} 条`,
      color: "var(--text-secondary)",
    },
    { label: "实质正向证据", value: `${cov.positiveImpactVerified} 条`, color: "var(--status-emerald)" },
  ];

  return (
    <div className="mx-auto flex w-full flex-col gap-6 pb-10">
      <div className="dela-card flex min-w-0 flex-col p-3 sm:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">哪些团队引用了这些代表作？</h3>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              从中心向外看，依次是学者、代表作、引用证据和署名团队。橙色星号表示有已核验头衔的作者参与。
            </p>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              绿线表示方法采用，蓝线表示方法扩展。悬停查看论文和引用用途。
            </p>
          </div>

          <div className="flex flex-col items-start gap-2 sm:items-end">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              {legendItems.map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
            {live && <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: "全部团队" },
                  { id: "high", label: "高声望学者" },
                  { id: "positive", label: "仅看正向证据" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className="rounded-full px-3 py-1 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: filterMode === tab.id ? "var(--highlight-bg)" : "var(--bg-elevated)",
                    color: filterMode === tab.id ? "var(--status-active)" : "var(--text-secondary)",
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>}
          </div>
        </div>

        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          {live ? <select
            aria-label="选择代表作"
            value={workId}
            onChange={event => setWorkId(event.target.value)}
            className="min-w-0 max-w-full truncate rounded-lg border px-3 py-2 text-xs sm:max-w-[55%]"
            style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
          >
            <option value="">全部代表作（{bundle.representativePapers.length} 篇）</option>
            {bundle.representativePapers.map(work => (
              <option key={work.paper_id} value={work.paper_id}>{workNumbers.get(work.paper_id)} · {work.title}</option>
            ))}
          </select> : <a className="text-xs underline" href="#evidence-filters">调整证据筛选</a>}
          <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {filteredEvidence.length ? "引用关系 " + filteredEvidence.length + " 条" : "当前范围内暂无已核验的引用论文"}
          </span>
          <div
            className="flex items-center gap-1 rounded-xl border p-1 shadow-sm"
            style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
          >
            <button
              type="button"
              onClick={() => changeZoom.current(1.25)}
              className="rounded-lg p-2 transition-colors hover:bg-[var(--bg-elevated)]"
              title="放大关系图"
              aria-label="放大关系图"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => changeZoom.current(0.8)}
              className="rounded-lg p-2 transition-colors hover:bg-[var(--bg-elevated)]"
              title="缩小关系图"
              aria-label="缩小关系图"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => changeZoom.current(0)}
              className="rounded-lg p-2 transition-colors hover:bg-[var(--bg-elevated)]"
              title="重置关系图"
              aria-label="重置关系图"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div ref={graphRef} className="w-full" style={{ height: "clamp(520px, 76vh, 780px)" }} />
        <details className="mt-2 text-xs leading-relaxed">
          <summary className="cursor-pointer font-medium">高声望学者核验依据与来源</summary>
          <p className="my-2" style={{ color: "var(--text-secondary)" }}>
            橙色表示引用论文的署名作者中有已核实的院士或 IEEE、ACM、ACL、ISCA、AAAI Fellow。引用性质根据论文正文独立判定。
          </p>
          {filteredEvidence.flatMap(ev => ev.verified_scholars.map(c => (
            <p key={ev.evidence_id + c.name + c.source_url} className="mt-1 break-words">
              {ev.evidence_id} · {c.name}（{c.role}）· {c.affiliation} ·{" "}
              <a className="underline" href={c.source_url} target="_blank" rel="noreferrer">{c.credential}</a>
            </p>
          )))}
        </details>
      </div>

      {!live && <>
      <div className="dela-card flex flex-col p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">后续论文怎样使用了这些工作？</h3>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              方法采用、方法扩展和明确正面评价计入正向证据。同一篇论文引用多篇代表作时分别统计。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {kpis.map((kpi) => (
              <div
                key={kpi.label}
                className="flex items-baseline gap-1.5 rounded-xl px-3 py-1.5"
                style={{ backgroundColor: "var(--bg-elevated)" }}
              >
                <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {kpi.label}
                </span>
                <span className="font-mono-tabular text-xs font-semibold" style={{ color: kpi.color }}>
                  {kpi.value}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div ref={sankeyRef} className="h-[340px] w-full" />
      </div>

      </>}
    </div>
  );
}
