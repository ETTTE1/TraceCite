import type { WorkflowStepEvent } from "../types/audit";

export function workflowDisplayStage(event: WorkflowStepEvent): number {
  if (event.nodeId === "node-disambiguate") return 0;
  if (event.nodeId === "node-select-works") return 1;
  if (event.nodeId === "node-sqlite-cache") return 2;
  if (event.nodeId === "node-mcp-search") return 3;
  if (event.nodeId === "node-mcp-docling") return 4;
  if (event.nodeId === "node-prestige-eco") return 5;
  if (event.nodeId === "node-report") {
    return event.payloadSnapshot?.evidence_id || event.payloadSnapshot?.evidence_record ? 4 : 6;
  }
  return event.batch ?? 0;
}

export const DISPLAY_STAGE_LABELS = [
  "学者实体消歧",
  "代表作池与外部引用候选",
  "SQLite 精读证据库查重",
  "获取全文与预印本",
  "解析正文并核查引用",
  "学者头衔与开源生态核验",
  "终审报告与证据表",
] as const;
