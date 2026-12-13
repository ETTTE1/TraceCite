import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  Award,
  BookCheck,
  Database,
  FileDown,
  FileSearch2,
  GitMerge,
  ScanText,
  UserCheck,
} from "lucide-react";
import type { NodeStatus } from "../types/audit";

export interface AgentNodeData extends Record<string, unknown> {
  nodeId: string;
  code: string;
  title: string;
  subtitle: string;
  status: NodeStatus;
  paperTitle?: string;
  httpCode?: number;
  durationMs?: number;
  order?: number;
  decisionTag?: string;
  metricSummary?: string;
}

export type CustomAgentNode = Node<AgentNodeData, "agentNode">;

const NODE_ICONS: Record<string, typeof UserCheck> = {
  "node-disambiguate": UserCheck,
  "node-select-works": GitMerge,
  "node-sqlite-cache": Database,
  "node-mcp-search": FileDown,
  "node-mcp-docling": ScanText,
  "node-prestige-eco": Award,
  "node-report": BookCheck,
};

const STATUS_STYLE: Record<
  NodeStatus,
  { ring: string; bg: string; iconColor: string; shadow: string; badgeText: string }
> = {
  idle: {
    ring: "var(--border-strong)",
    bg: "var(--bg-surface)",
    iconColor: "var(--text-muted)",
    shadow: "0 2px 8px rgba(15, 23, 42, 0.05)",
    badgeText: "等待",
  },
  active: {
    ring: "var(--status-active)",
    bg: "var(--bg-surface)",
    iconColor: "var(--status-active)",
    shadow: "0 0 0 6px rgba(2, 133, 255, 0.14), 0 8px 20px -4px rgba(2, 133, 255, 0.22)",
    badgeText: "运行中",
  },
  fallback: {
    ring: "var(--status-amber)",
    bg: "var(--bg-surface)",
    iconColor: "var(--status-amber)",
    shadow: "0 0 0 6px rgba(217, 119, 6, 0.15), 0 8px 20px -4px rgba(217, 119, 6, 0.22)",
    badgeText: "自主降级",
  },
  verified: {
    ring: "var(--status-emerald)",
    bg: "var(--bg-surface)",
    iconColor: "var(--status-emerald)",
    shadow: "0 0 0 4px rgba(5, 150, 105, 0.12), 0 4px 12px rgba(15, 23, 42, 0.06)",
    badgeText: "已完成",
  },
  filtered: {
    ring: "var(--status-filtered)",
    bg: "var(--bg-elevated)",
    iconColor: "var(--status-filtered)",
    shadow: "0 2px 6px rgba(15, 23, 42, 0.04)",
    badgeText: "已过滤",
  },
};

export function AgentNode({ data, selected }: NodeProps<CustomAgentNode>) {
  const style = STATUS_STYLE[data.status];
  const receiving = data.status === "active" && data.nodeId !== "node-disambiguate";
  const Icon =
    NODE_ICONS[data.nodeId] ||
    (data.nodeId.startsWith("node-rep-") ? FileSearch2 : UserCheck);

  return (
    <div
      className="flow-node group flex h-[124px] w-[144px] cursor-pointer flex-col items-center select-none"
      data-state={data.status}
      data-receiving={receiving}
    >
      <div className="relative flex items-center justify-center">
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !opacity-0" />
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !opacity-0" />
        {data.nodeId === "node-mcp-search" && (
          <Handle type="source" position={Position.Right} id="cross-out" style={{ top: "80%", right: 6 }} className="!h-2 !w-2 !opacity-0" />
        )}
        {data.nodeId === "node-mcp-docling" && (
          <Handle type="target" position={Position.Right} id="cross-in" style={{ top: "20%", right: 6 }} className="!h-2 !w-2 !opacity-0" />
        )}

        <div
          className="flow-disc relative flex h-14 w-14 items-center justify-center rounded-full border-2"
          style={{
            backgroundColor: style.bg,
            borderColor: selected ? "var(--status-active)" : style.ring,
            boxShadow: style.shadow,
          }}
        >
          <span aria-hidden="true" className="flow-orbit" />
          <Icon
            className="flow-symbol h-5 w-5"
            strokeWidth={1.75}
            style={{
              color: style.iconColor,
            }}
          />

          {data.httpCode === 403 && (
            <span
              className="absolute -right-2 -top-1 rounded-full px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold text-white"
              style={{ backgroundColor: "var(--status-amber)" }}
            >
              403
            </span>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-col items-center text-center">
        <span
          className="flow-symbol font-mono-tabular text-[10px] font-medium"
          style={{
            color: style.iconColor,
          }}
        >
          {data.code}
        </span>
        <span
          className="mt-0.5 max-w-[144px] line-clamp-1 text-xs font-semibold leading-tight"
          style={{ color: "var(--text-primary)" }}
        >
          {data.title}
        </span>
        {data.status !== "idle" || data.decisionTag ? (
          <span
            className="flow-badge mt-1 rounded-full px-2 py-0.5 font-mono-tabular text-[9px] font-medium"
            style={{
              backgroundColor:
                data.status === "verified" ? "var(--tint-success)" :
                data.status === "fallback" ? "var(--tint-warning)" : "var(--highlight-bg)",
              color: style.iconColor,
            }}
          >
            {data.decisionTag ?? style.badgeText}
          </span>
        ) : null}
      </div>
    </div>
  );
}
