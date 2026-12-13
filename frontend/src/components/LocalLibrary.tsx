import { useEffect, useState } from "react";
import { BookOpenCheck, RefreshCw } from "lucide-react";
import modelLogo from "../assets/model-logo.png";
import type { InvestigationBundle, WorkflowStepEvent } from "../types/audit";

export interface LibraryStatus {
  ready: boolean;
  prepared_at: string;
  expires_at: string;
  papers: number;
  records: number;
  documents: number;
  pending: number;
  reason: string;
}

type LocalLibraryProps = {
  params: string;
  onReview: () => void;
};

export function apiBase() {
  return window.location.protocol === "file:" || import.meta.env.DEV ? "http://127.0.0.1:8000" : "";
}

function localTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {dateStyle: "short", timeStyle: "short", hour12: false});
}

function expired(status: LibraryStatus) {
  return !!status.expires_at && Date.parse(status.expires_at) <= Date.now();
}

export async function checkLibrary(base: string, params: string, signal: AbortSignal): Promise<LibraryStatus> {
  const response = await fetch(base + "/api/library/status?" + params, {signal, cache: "no-store"});
  if (!response.ok) throw new Error("本地资料查询失败");
  const result: LibraryStatus = await response.json();
  if (typeof result.ready !== "boolean") throw new Error("本地资料状态缺失");
  return result;
}

export function LocalLibrary({params, onReview}: LocalLibraryProps) {
  const [status, setStatus] = useState<LibraryStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    setFailed(false);
    setStatus(null);
    setRevision(n => n + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    const timer = window.setTimeout(async () => {
      const deadline = window.setTimeout(() => controller.abort(), 15000);
      try {
        const result = await checkLibrary(apiBase(), params, controller.signal);
        if (!controller.signal.aborted) setStatus(result);
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        window.clearTimeout(deadline);
      }
    }, 350);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [params, revision]);

  useEffect(() => {
    if (!status?.ready || !status.expires_at) return;
    const remaining = Date.parse(status.expires_at) - Date.now();
    if (!(remaining > 0)) return;
    const timer = window.setTimeout(refresh, Math.min(remaining, 2147483647));
    return () => window.clearTimeout(timer);
  }, [status]);

  return <LibraryActions status={status} failed={failed} refresh={refresh} onReview={onReview} />;
}

interface LibraryActionsProps {
  status: LibraryStatus | null;
  failed: boolean;
  refresh: () => void;
  onReview: () => void;
}

export function LibraryActions({status, failed, refresh, onReview}: LibraryActionsProps) {
  const ready = !failed && status?.ready && !expired(status);
  const note = failed ? "暂时无法检查本地资料。" : !status ? "正在检查本地资料…"
    : ready ? "本地资料可用 · " + status.records + " 条记录 · " + status.documents + " 份全文"
      + (status.pending > 0 ? " · " + status.pending + " 条待核查" : "")
    : status.ready ? "本地资料已过期，启动调研可更新资料。"
    : status.reason || "当前范围尚无完整资料，启动调研可补充。";
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 text-xs" style={{color:"var(--text-secondary)"}}>
      <span role="status" className="leading-5" title={ready && status ? [
        status.papers + " 篇代表作",
        status.prepared_at && "资料生成于 " + localTime(status.prepared_at),
        status.expires_at && "有效期至 " + localTime(status.expires_at),
      ].filter(Boolean).join(" · ") : undefined}>{note}</span>
      {ready && status && (
        <button type="button" className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium"
          style={{backgroundColor:"var(--highlight-bg)",color:"var(--status-active)",borderColor:"var(--border-subtle)"}}
          onClick={() => expired(status) ? refresh() : onReview()} title="只使用本地资料，无需请求模型">
          <BookOpenCheck className="h-3.5 w-3.5" />离线复核
        </button>
      )}
      {!ready && (status || failed) && (
        <button type="button" onClick={refresh} className="p-1" aria-label="重新检查本地资料" title="重新检查本地资料">
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

type RunDetailsProps = Pick<InvestigationBundle, "query" | "reuse"> & {latest?: WorkflowStepEvent};

const stages = [
  ["audit", "引用初审"], ["verification", "正向复核"],
  ["credentials", "学者线索"], ["report", "报告终审"],
] as const;

function ModelStage({task, route, calls}: {task: string; route: string; calls?: number}) {
  const split = route.lastIndexOf("/");
  const name = split < 0 ? route : route.slice(0, split);
  const effort = split < 0 ? "" : route.slice(split + 1);
  const display = name.replace(/^gpt-(\d+(?:\.\d+)?)-(sol|astra)$/i,
    (_, version, variant: string) => `GPT-${version} ${variant[0].toUpperCase() + variant.slice(1)}`);
  return <div className="model-stage flex min-w-0 items-center gap-2.5 px-3 py-2.5" title={route}>
    <img src={modelLogo} alt="" className="model-logo h-6 w-6 shrink-0 object-contain" />
    <div className="min-w-0 flex-1">
      <dt className="flex flex-wrap items-center gap-x-2 text-[11px]">
        <span>{task}</span>
        {effort && <span className="rounded px-1.5 font-mono-tabular text-[10px]" style={{background:"var(--bg-subtle)"}}>
          {effort}
        </span>}
      </dt>
      <dd className="mt-0.5 break-words text-[13px] font-semibold" style={{color:"var(--text-primary)"}}>{display}</dd>
    </div>
    {typeof calls === "number" && (
      <span className="ml-auto shrink-0 font-mono-tabular text-lg font-bold leading-none"
        style={{color:"var(--text-primary)"}}>
        {calls}
      </span>
    )}
  </div>;
}

export function RunDetails({reuse, query, latest}: RunDetailsProps) {
  const [fallbackRoutes, setFallbackRoutes] = useState<Record<string, string> | undefined>();
  useEffect(() => {
    if (reuse?.model_routes) return;
    const controller = new AbortController();
    fetch(`${apiBase()}/api/health`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.model_routes && typeof data.model_routes === "object") {
          setFallbackRoutes(data.model_routes);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [reuse?.model_routes]);

  const snapshot = latest?.payloadSnapshot;
  const calls = reuse?.model_calls ?? snapshot?.model_calls;
  if (typeof calls !== "number") return null;
  const budget = query?.model_budget ?? snapshot?.model_budget;
  const routes = reuse?.model_routes ?? fallbackRoutes;
  const snapshotStages = snapshot?.stage_calls as Record<string, number> | undefined;
  const stageCalls = reuse?.stage_calls ?? snapshotStages;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{color:"var(--text-secondary)"}}>
      {reuse && <strong>{reuse.offline ? "离线复核" : "在线调研"}</strong>}
      {reuse && <span>复用 {reuse.reused_records} 条记录</span>}
      <span className="font-mono-tabular" role="status">
        模型请求 {calls} 次{typeof budget === "number" && budget > 0 &&
          `（${reuse?.offline ? "原调研" : ""}上限 ${budget} 次）`}
      </span>
      {reuse && <span>耗时 {(reuse.elapsed_ms / 1000).toFixed(reuse.elapsed_ms < 1000 ? 3 : 2)} 秒</span>}
      {reuse?.prepared_at && <span>资料生成于 {localTime(reuse.prepared_at)}</span>}
      {routes && stages.some(([key]) => routes[key]) && (
        <dl aria-label={reuse?.offline ? "原调研模型配置" : "模型配置"}
          className="mt-1 grid w-full grid-cols-1 gap-px overflow-hidden rounded-xl border sm:grid-cols-2 lg:grid-cols-4"
          style={{borderColor:"var(--border-subtle)", background:"var(--border-subtle)"}}>
          {stages.map(([key, task]) => routes[key] &&
            <ModelStage key={key} task={task} route={routes[key]} calls={stageCalls?.[key] ?? 0} />)}
        </dl>
      )}
    </div>
  );
}
