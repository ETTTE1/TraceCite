import { useMemo, useState } from "react";
import {
  Background,
  BackgroundVariant,
  ReactFlow,
  useStore,
  type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronUp, Terminal, X } from "lucide-react";
import type { EvidenceItem, FilteredItem, NodeStatus, RepresentativePaper, WorkflowStepEvent } from "../types/audit";
import { workflowDisplayStage } from "../utils/workflow";
import { AgentNode, type CustomAgentNode } from "./AgentNode";
import { FlowEdge } from "./FlowEdge";

interface ExecutionCanvasProps {
  events: WorkflowStepEvent[];
  currentBatch: number;
  representativePapers: RepresentativePaper[];
  evidenceItems: EvidenceItem[];
  filteredItems: FilteredItem[];
  isCompleted?: boolean;
  isPlaying: boolean;
  paused: boolean;
}

interface DynamicBaseNode {
  id: string;
  code: string;
  title: string;
  subtitle: string;
  position: { x: number; y: number };
}

interface DynamicBaseEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  isBranch?: boolean;
}

const nodeTypes = { agentNode: AgentNode };
const edgeTypes = { flowEdge: FlowEdge };

export function ExecutionCanvas({
  events,
  currentBatch,
  representativePapers,
  evidenceItems,
  filteredItems,
  isCompleted = false,
  isPlaying,
  paused,
}: ExecutionCanvasProps) {
  const [inspectedNodeId, setInspectedNodeId] = useState<string | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);

  const repCount = representativePapers.length;
  const width = useStore((state) => state.width);
  const viewport = useMemo(() => {
    const zoom = Math.min(1, Math.max(0.1, (width - 24) / 1049));
    return { x: width / 2 - 544.5 * zoom, y: 230 - 247 * zoom, zoom };
  }, [width]);

  const { baseNodes, baseEdges } = useMemo(() => {
    const centerY = 185;
    const rowGap = 150;

    const nodes: DynamicBaseNode[] = [
      {
        id: "node-disambiguate",
        code: "01 · 消歧",
        title: "学者实体消歧",
        subtitle: "校验姓名、机构、主页与 ORCID 消歧线索，剔除同名作者",
        position: { x: 20, y: centerY },
      },
      {
        id: "node-select-works",
        code: `02 · 代表作池 (${repCount} 篇)`,
        title: "代表作梳理",
        subtitle: `按时间区间、文献来源与筛选规则锁定 ${repCount} 篇代表作并拉取候选引用`,
        position: { x: 225, y: centerY },
      },
      {
        id: "node-sqlite-cache",
        code: "03 · SQLite 查重",
        title: "精读证据库查重",
        subtitle: "先查本地 SQLite 精读库：筛选范围内命中直接复用，仅缺口派发子智能体精读并写回",
        position: { x: 435, y: centerY },
      },
      {
        id: "node-mcp-search",
        code: "04-A · 全文检索",
        title: "获取全文与预印本",
        subtitle: "下载开放全文，主链接不可用时检索其他版本并核对题名",
        position: { x: 675, y: centerY - rowGap },
      },
      {
        id: "node-mcp-docling",
        code: "04-B · Docling",
        title: "子智能体精读入库",
        subtitle: "核对参考条目和正文引用，扩展上下文并复核正向证据",
        position: { x: 675, y: centerY },
      },
      {
        id: "node-prestige-eco",
        code: "04-C · 声望与生态",
        title: "学者核验与开源生态",
        subtitle: "核验院士与 Fellow 头衔出处，区分共同作者与显性评价，采集 GitHub/HF 生态",
        position: { x: 675, y: centerY + rowGap },
      },
      {
        id: "node-report",
        code: "05 · 终审交付",
        title: "克制过滤与终审报告",
        subtitle: "合并 SQLite 命中与新精读证据，克制过滤并输出中文报告与 CSV/JSON 证据表",
        position: { x: 925, y: centerY },
      },
    ];

    // 零交叉的五列拓扑：消歧 -> 代表作池 -> SQLite 先查 -> 缺口派发三通道精读入库 -> 汇总终审
    const edges: DynamicBaseEdge[] = [
      { id: "e-disambiguate-select", source: "node-disambiguate", target: "node-select-works" },
      { id: "e-select-sqlite", source: "node-select-works", target: "node-sqlite-cache" },
      { id: "e-sqlite-search", source: "node-sqlite-cache", target: "node-mcp-search" },
      { id: "e-sqlite-docling", source: "node-sqlite-cache", target: "node-mcp-docling" },
      { id: "e-sqlite-prestige", source: "node-sqlite-cache", target: "node-prestige-eco" },
      {
        id: "e-search-docling",
        source: "node-mcp-search",
        target: "node-mcp-docling",
        sourceHandle: "cross-out",
        targetHandle: "cross-in",
        isBranch: true,
      },
      { id: "e-search-report", source: "node-mcp-search", target: "node-report" },
      { id: "e-docling-report", source: "node-mcp-docling", target: "node-report" },
      { id: "e-prestige-report", source: "node-prestige-eco", target: "node-report" },
    ];

    return { baseNodes: nodes, baseEdges: edges };
  }, [repCount]);

  const activeEvents = useMemo(
    () => events.filter((event) => workflowDisplayStage(event) <= currentBatch),
    [events, currentBatch]
  );

  const subagentTasks = useMemo(() => {
    const latestBySubagent = new Map<string, WorkflowStepEvent>();
    for (const event of activeEvents) {
      const subagentId = event.payloadSnapshot?.subagent_id;
      if (typeof subagentId === "string" && subagentId) {
        latestBySubagent.set(subagentId, event);
      }
    }
    return [...latestBySubagent.values()].sort((left, right) => {
      const leftId = String(left.payloadSnapshot?.subagent_id || "");
      const rightId = String(right.payloadSnapshot?.subagent_id || "");
      return leftId.localeCompare(rightId);
    });
  }, [activeEvents]);

  const eventByNode = useMemo(() => {
    const map = new Map<string, WorkflowStepEvent>();
    for (const ev of activeEvents) {
      map.set(ev.nodeId, ev);
    }
    return map;
  }, [activeEvents]);

  const nodes: CustomAgentNode[] = useMemo(() => {
    return baseNodes.map((base, idx) => {
      const status: NodeStatus = isCompleted || idx < currentBatch
        ? "verified"
        : idx === currentBatch && isPlaying ? "active" : "idle";
      return {
        id: base.id,
        type: "agentNode",
        position: base.position,
        measured: { width: 144, height: 124 },
        selected: inspectedNodeId === base.id,
        data: {
          nodeId: base.id,
          code: base.code,
          title: base.title,
          subtitle: base.subtitle,
          status,
          decisionTag: idx === currentBatch && !isPlaying && !isCompleted ? (paused ? "已暂停" : "已停止") : undefined,
        },
      };
    });
  }, [baseNodes, currentBatch, inspectedNodeId, isPlaying, isCompleted, paused]);

  const edges: Edge[] = useMemo(() => {
    const deliveries = new Map<string, number>();
    if (isPlaying && currentBatch === 4) {
      for (const event of activeEvents) {
        if (event.nodeId === "node-report" && event.edgeId && event.payloadSnapshot?.evidence_record) {
          deliveries.set(event.edgeId, event.stepIndex);
        }
      }
    }
    return baseEdges.map((e) => {
      const stage = baseNodes.findIndex((node) => node.id === e.target);
      const isVisited = isCompleted || stage < currentBatch;
      const isCurrent = isPlaying && stage === currentBatch;

      const delivery = deliveries.get(e.id);
      const stroke = isCurrent
        ? "var(--status-active)"
        : isVisited
        ? "var(--status-emerald)"
        : "var(--border-strong)";

      return {
        id: e.id,
        type: "flowEdge",
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        targetHandle: e.targetHandle,
        data: { isCurrent, isBranch: Boolean(e.isBranch), delivery },
        style: {
          stroke,
          strokeWidth: isCurrent ? 2.4 : isVisited ? 1.7 : 1.4,
          strokeOpacity: isCurrent ? 0.42 : isVisited ? 0.64 : 0.58,
        },
      };
    });
  }, [baseEdges, baseNodes, currentBatch, isCompleted, isPlaying, activeEvents]);

  const inspectedBase = baseNodes.find((n) => n.id === inspectedNodeId);
  const inspectedEvent = inspectedNodeId ? eventByNode.get(inspectedNodeId) : undefined;

  return (
    <div className="dela-card flex flex-col overflow-hidden">
      <div className="workflow-canvas relative h-[460px] w-full">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodeClick={(_evt, node) => setInspectedNodeId(node.id)}
          onPaneClick={() => setInspectedNodeId(null)}
          onlyRenderVisibleElements={false}
          viewport={viewport}
          minZoom={0.1}
          maxZoom={1}
          zoomOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          panOnDrag={false}
          preventScrolling={false}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          autoPanOnNodeFocus={false}
          deleteKeyCode={null}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.1} color="var(--grid-dot)" />
        </ReactFlow>

        <AnimatePresence>
          {inspectedBase && (
            <motion.div
              initial={{ opacity: 0, x: 12, filter: "blur(4px)" }}
              animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, x: 12, filter: "blur(4px)", transition: { duration: 0.15, ease: "easeOut" } }}
              transition={{ duration: 0.25, ease: [0.2, 0, 0, 1] }}
              className="overscroll-contain absolute right-4 top-4 z-20 max-h-[420px] w-88 overflow-y-auto rounded-2xl border p-4 shadow-lg"
              style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
            >
              <div className="mb-2 flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono-tabular text-[11px] font-semibold" style={{ color: "var(--status-active)" }}>
                    {inspectedBase.code}
                  </div>
                  <div className="text-sm font-semibold">{inspectedBase.title}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedNodeId(null)}
                  className="rounded-md p-1 hover:opacity-70"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {inspectedBase.subtitle}
              </p>

              {inspectedEvent ? (
                <div className="mt-3 space-y-2.5 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
                  <p className="rounded-lg p-2.5 text-xs leading-relaxed" style={{ backgroundColor: "var(--bg-elevated)" }}>
                    {inspectedEvent.message}
                  </p>

                  {inspectedBase.id !== "node-disambiguate" && representativePapers.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>
                        关联代表作逐篇核查明细（共 {representativePapers.length} 篇）
                      </div>
                      {representativePapers.map((rep, idx) => {
                        const matched = evidenceItems.filter(
                          (ev) => ev.target_paper_id === rep.paper_id || ev.target_paper_title === rep.title
                        );
                        const classified = matched.length + filteredItems.filter(
                          ev => ev.valid_citation && (ev.target_paper_id === rep.paper_id || ev.target_paper_title === rep.title)
                        ).length;
                        return (
                          <div
                            key={rep.paper_id}
                            className="rounded-xl border p-2.5 text-xs"
                            style={{ backgroundColor: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                          >
                            <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px]">
                              <span style={{ color: "var(--status-active)" }}>
                                #{idx + 1} · {rep.venue} {rep.year}
                              </span>
                              <span style={{ color: "var(--text-muted)" }}>总被引 {rep.cited_by_count}</span>
                            </div>
                            <div className="mt-1 font-semibold leading-snug">{rep.title}</div>
                            <div className="mt-1 flex items-center justify-between font-mono-tabular text-[10px]" style={{ color: "var(--text-secondary)" }}>
                              <span>完成分类 {classified} 条</span>
                              <span style={{ color: "var(--status-emerald)" }}>正向支持 {matched.length} 条</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <pre
                    className="max-h-28 overflow-auto rounded-lg p-2 font-mono-tabular text-[10px]"
                    style={{ backgroundColor: "var(--bg-canvas)", color: "var(--text-secondary)" }}
                  >
                    {JSON.stringify(inspectedEvent.payloadSnapshot, null, 2)}
                  </pre>
                </div>
              ) : (
                <div
                  className="mt-3 rounded-lg p-2.5 text-xs"
                  style={{ backgroundColor: "var(--bg-elevated)", color: "var(--text-muted)" }}
                >
                  {isCompleted ? "本次结果未附带该阶段的单独事件。" : "等待该阶段的执行记录。"}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {(isPlaying && currentBatch === 4 || subagentTasks.length > 0) && (
        <div
          className="grid gap-2 border-t px-4 py-3 md:grid-cols-3"
          style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-subtle)" }}
        >
          {subagentTasks.length === 0 ? (
            <div className="text-xs md:col-span-3" style={{ color: "var(--text-muted)" }}>
              正在汇集正文核查结果。
            </div>
          ) : (
            subagentTasks.map((event) => {
              const taskStatus = !isPlaying && event.payloadSnapshot?.task_status === "running"
                ? (paused ? "paused" : "stopped") : String(event.payloadSnapshot?.task_status);
              const subagentName = String(event.payloadSnapshot?.subagent_name || "Citation Audit Subagent");
              const evidenceId = String(event.payloadSnapshot?.evidence_id || "");
              const targetTitle = String(event.payloadSnapshot?.target_paper_title || "");
              return (
                <div
                  key={String(event.payloadSnapshot?.subagent_id)}
                  className="min-w-0 rounded-xl border px-3 py-2.5"
                  style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                    <span style={{ color: "var(--status-active)" }}>{subagentName}</span>
                    <span
                      style={{
                        color:
                          taskStatus === "running"
                            ? "var(--status-amber)"
                            : taskStatus === "completed"
                            ? "var(--status-emerald)"
                            : "var(--text-muted)",
                      }}
                    >
                      {taskStatus === "running" ? "精读中" : taskStatus === "completed" ? "已完成" : taskStatus === "failed" ? "待复核" : taskStatus === "paused" ? "已暂停" : "已停止"}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-xs font-medium" title={event.paperTitle}>
                    {evidenceId ? `${evidenceId} · ` : ""}{event.paperTitle}
                  </div>
                  <div className="mt-1 truncate text-[10px]" title={targetTitle} style={{ color: "var(--text-muted)" }}>
                    引用代表作：{targetTitle}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      <div className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
        <button
          type="button"
          onClick={() => setTerminalOpen((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-2 text-xs transition-colors"
          style={{ backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }}
        >
          <span className="flex items-center gap-2 font-mono-tabular">
            <Terminal className="h-3.5 w-3.5" style={{ color: "var(--status-active)" }} />
            <span>
              点击任意圆点查看详情与自主决策记录，或展开执行日志（{activeEvents.length}/{events.length}）
            </span>
          </span>
          {terminalOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </button>

        {terminalOpen && (
          <div
            className="overscroll-contain max-h-44 overflow-y-auto px-4 py-2 font-mono-tabular text-[11px] leading-relaxed"
            style={{ backgroundColor: "var(--bg-surface)" }}
          >
            {activeEvents.length === 0 ? (
              <div style={{ color: "var(--text-muted)" }}>等待启动调研任务...</div>
            ) : (
              activeEvents.map((ev) => (
                <div
                  key={`${ev.stepIndex}-${ev.nodeId}`}
                  className="flex items-start gap-2.5 border-b py-1.5 last:border-b-0"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <span style={{ color: "var(--text-muted)" }}>
                    [S{workflowDisplayStage(ev) + 1}]
                  </span>
                  <span
                    className="w-16 shrink-0 font-semibold"
                    style={{
                      color:
                        ev.logLevel === "WARN"
                          ? "var(--status-amber)"
                          : ev.logLevel === "DECISION"
                          ? "var(--status-active)"
                          : ev.logLevel === "SUCCESS"
                          ? "var(--status-emerald)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {ev.logLevel}
                  </span>
                  <span className="flex-1" style={{ color: "var(--text-primary)" }}>
                    {ev.message}
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>
                    {ev.durationMs > 0 ? ev.durationMs + " ms" : String(ev.payloadSnapshot?.timestamp || "")}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
