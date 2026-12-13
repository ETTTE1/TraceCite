import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, LoaderCircle, RefreshCw, Upload } from "lucide-react";
import type { InvestigationBundle } from "../types/audit";
import { apiBase } from "./LocalLibrary";
import reportScript from "../../../scholar_agent/report/report.js?raw";

type Result = NonNullable<InvestigationBundle["originalResult"]>;
type Format = "html" | "pdf";
type Metric = {
  n: number;
  quoted: number;
  exact: number;
  correct: number | null;
  abstentions: number;
  accuracy: number | null;
  ai_agreement: number | null;
  semantic_hallucination_rate: number | null;
  ai_unsupported_rate: number | null;
  semantic_decidable: number;
  semantic_unsupported: number | null;
  semantic_undetermined: number | null;
};
const methods = ["single", "retrieval", "full"] as const;
type Source = "human" | "ai_review";
type Review = {source: Source; sample_id: string; task?: string; annotations: unknown[]};
type Reviews = {labels: Review; semantic_labels?: Review};
type ScoreRequest = Reviews & {use_excerpts: boolean};
const scoreScopes = {
  fulltext: {label:"使用本机全文校验", description:"在本机已下载并解析的论文正文中逐字核对短引。"},
  excerpts: {label:"使用随报告保存的原文段落", description:"未下载论文的电脑也可用存档段落重新计分。标注中的短引必须能在存档内逐字找到。"},
};
type ScoreScope = keyof typeof scoreScopes;
type Evaluation = {
  available: boolean;
  sample_id: string;
  source: string;
  semantic_source: Source | null;
  score_scope?: ScoreScope;
  development?: boolean;
  disagreements: number;
  metrics: Record<typeof methods[number], Metric> | null;
};
type Rescore = (reviews: ScoreRequest, signal: AbortSignal) => Promise<Evaluation>;

const action = "dela-btn inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium transition-opacity hover:opacity-80 disabled:cursor-wait disabled:opacity-60";
const secondary = {color:"var(--text-secondary)"};

type ValidationButtonProps = {name: string; busy: boolean; disabled: boolean; onOpen: () => void};

export function ValidationButton({name, busy, disabled, onOpen}: ValidationButtonProps) {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let active: AbortController | undefined;
    async function refresh() {
      active?.abort();
      const controller = active = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      try {
        const params = new URLSearchParams({name, validation:"true"});
        const response = await fetch(apiBase() + "/api/evaluation/status?" + params, {
          signal:controller.signal, cache:"no-store",
        });
        const status: Evaluation | null = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) {
          setAvailable(!!status?.available && !status.development && !!status.sample_id && !!status.metrics?.full?.n);
        }
      } catch {
        if (active === controller) setAvailable(false);
      } finally {
        window.clearTimeout(timeout);
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      active?.abort();
      active = undefined;
    };
  }, [name]);
  if (!available) return null;
  return <button className="rounded-full border px-3 py-1 font-medium disabled:opacity-50" type="button"
    style={{backgroundColor:"var(--bg-surface)", borderColor:"var(--border-strong)"}}
    onClick={onOpen} disabled={disabled}>
    {busy ? "正在读取验证集…" : "查看独立验证集"}
  </button>;
}

async function postResult(url: string, result: Result, signal: AbortSignal) {
  const response = await fetch(url, {
    method: "POST", headers: {"Content-Type":"application/json"},
    body: JSON.stringify(result), signal, cache: "no-store",
  });
  if (!response.ok) {
    const error = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
    if (Array.isArray(error?.detail)) {
      const field = error.detail[0]?.loc?.[1];
      if (field === "semantic_labels") throw new Error("请核对语义核验文件中的主张编号、判定、位置和理由。");
      if (field === "labels") throw new Error("请核对分类标注文件中的证据编号、引用用途、复核者、短引和理由。");
    }
    throw new Error(typeof error?.detail === "string" ? error.detail : "请核对当前调研文件与本地服务。");
  }
  return response;
}

export async function checkEvaluation(base: string, result: Result, signal: AbortSignal, reviews?: ScoreRequest): Promise<Evaluation> {
  const response = reviews
    ? await postResult(base + "/api/evaluation/score", {result, ...reviews}, signal)
    : await postResult(base + "/api/evaluation/status", result, signal);
  const status: Evaluation = await response.json();
  if (typeof status.available !== "boolean" || (status.available && !status.sample_id)) {
    throw new Error("缺少评测样本信息");
  }
  if (status.metrics && methods.some(method => !status.metrics?.[method]?.n)) {
    throw new Error("缺少实验组统计");
  }
  if (reviews && (!status.available || !status.metrics || status.sample_id !== reviews.labels.sample_id)) {
    throw new Error("评测样本已变化，请重新加载调研结果。");
  }
  return status;
}

export function useEvaluation(result: Result | undefined) {
  const [revision, setRevision] = useState(0);
  const [checked, setChecked] = useState<{result: Result; revision: number; status?: Evaluation; failed?: boolean; scoreVersion?: number}>();
  useEffect(() => {
    if (!result) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    let active = true;
    async function check(current: Result) {
      try {
        const status = await checkEvaluation(apiBase(), current, controller.signal);
        if (active) setChecked({result:current, revision, status});
      } catch {
        if (active) setChecked({result:current, revision, failed:true});
      } finally {
        window.clearTimeout(timeout);
      }
    }
    void check(result);
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [result, revision]);
  const current = checked && checked.result === result && checked.revision === revision ? checked : null;
  const rescore: Rescore = async (reviews, signal) => {
    if (!result || reviews.labels.sample_id !== current?.status?.sample_id) throw new Error("请重新选择本批次标注。");
    const status = await checkEvaluation(apiBase(), result, signal, reviews);
    signal.throwIfAborted();
    setChecked(previous => previous && previous === current
      ? {...previous, status, scoreVersion:(previous.scoreVersion ?? 0) + 1} : previous);
    return status;
  };
  return {
    status: current?.status?.available ? {...current.status, rescore} : null,
    scoreVersion: current?.scoreVersion,
    loading: !!result && !current,
    failed: current?.failed,
    retry: () => setRevision(value => value + 1),
  };
}

export async function fetchReport(base: string, result: Result, format: Format, signal: AbortSignal) {
  const response = await postResult(base + "/api/report/" + format, result, signal);
  const file = await response.blob();
  const expected = format === "pdf" ? "application/pdf" : "text/html";
  if (!file.size || !file.type.startsWith(expected)) throw new Error("服务返回的文件格式不匹配，请重新下载。");
  const filename = decodeURIComponent(response.headers.get("X-Report-Filename") || "");
  if (!filename.endsWith("." + format)) throw new Error("服务返回的文件名与报告格式不匹配。");
  return {file, filename};
}

async function readingCopy(file: Blob) {
  const bytes = new TextEncoder().encode(reportScript.replaceAll("\r\n", "\n"));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const doc = new DOMParser().parseFromString(await file.text(), "text/html");
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-" + hash + "'";
  doc.head.prepend(policy);
  return new Blob(["<!doctype html>", doc.documentElement.outerHTML], {type:"text/html;charset=utf-8"});
}

export function ReportDownloads({result, evaluation}: {result: Result; evaluation: ReturnType<typeof useEvaluation>}) {
  const [busy, setBusy] = useState<Format | "read" | null>(null);
  const [link, setLink] = useState("");
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    if (link) URL.revokeObjectURL(link);
  }, [link]);
  useEffect(() => {
    setBusy(null);
    setLink("");
    setNotice("");
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [result, evaluation.scoreVersion]);

  async function download(format: Format | "read") {
    if (active.current) return;
    const reader = format === "read" ? window.open("about:blank", "_blank") : null;
    if (reader) {
      reader.opener = null;
      reader.document.title = "正在生成报告";
      reader.document.body.textContent = "正在生成调研报告…";
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(format);
    setNotice("");
    const timeout = window.setTimeout(() => controller.abort(), 120000);
    try {
      const {file, filename} = await fetchReport(apiBase(), result, format === "read" ? "html" : format, controller.signal);
      if (format === "read") {
        const copy = await readingCopy(file);
        if (controller !== active.current) return;
        const url = URL.createObjectURL(copy);
        setLink(url);
        if (reader && !reader.closed) {
          reader.location.replace(url);
          setNotice("已在新标签页打开报告。");
        } else setNotice("请点击链接打开报告。");
        return;
      }
      if (controller !== active.current) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(file);
      a.download = filename;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      setNotice("已开始下载 " + filename);
    } catch (error) {
      reader?.close();
      if (controller !== active.current) return;
      const reason = controller.signal.aborted ? "生成超时，请重试。" : error instanceof TypeError
        ? "请启动本地服务后重试。" : error instanceof Error ? error.message : "请重试。";
      setNotice((format === "read" ? "报告打开失败。" : "报告下载失败。") + reason);
    } finally {
      window.clearTimeout(timeout);
      if (controller === active.current) {
        active.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-1 text-xs sm:items-end">
      <div className="flex flex-wrap items-center gap-2">
        {evaluation.status && <a className="mr-1 underline underline-offset-4" href="#section-evaluation">查看评测</a>}
        <button type="button" disabled={!!busy} onClick={() => download("read")} className={action}
          style={{background:"var(--highlight-bg)"}}>
          {busy === "read" ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin"/> : <ExternalLink aria-hidden className="h-3.5 w-3.5"/>}
          {busy === "read" ? "正在生成报告" : "阅读报告"}
        </button>
        {(["html","pdf"] as const).map(format => (
          <button type="button" key={format} disabled={!!busy} onClick={() => download(format)} className={action}
            style={format === "pdf" ? {color:"var(--bg-surface)",background:"var(--text-primary)"} : {background:"var(--bg-surface)"}}>
            {busy === format ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Download aria-hidden className="h-3.5 w-3.5" />}
            {busy === format ? "正在生成 " : "下载 "}{format.toUpperCase()} 报告
          </button>
        ))}
      </div>
      <span role="status" className="break-all" style={secondary}>{notice || (evaluation.loading && "正在核对评测样本…")}</span>
      {link && <a href={link} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">直接查看完整报告</a>}
      {evaluation.failed && <button type="button" className="inline-flex items-center gap-1 underline underline-offset-4" onClick={evaluation.retry}>
        <RefreshCw aria-hidden className="h-3.5 w-3.5"/>暂时无法读取评测，重新检查
      </button>}
    </div>
  );
}

function percentage(value: number | null) {
  return value == null ? "待核验" : value.toLocaleString("zh-CN", {style:"percent", maximumFractionDigits:1});
}

type Selection = {review?: Review; error?: string};

async function readReview(file: File, sample: string, semantic: boolean, expected?: number): Promise<Review> {
  const review: Review = JSON.parse(await file.text());
  if (!review || !["human", "ai_review"].includes(review.source)) throw new Error("文件缺少有效标注来源。");
  if (review.sample_id !== sample) throw new Error("样本编号不符，请选择本轮导出的文件。");
  if (semantic ? review.task !== "semantic_support" : review.task !== undefined) {
    throw new Error(semantic ? "请选择语义核验文件。" : "请选择引用用途分类文件。");
  }
  if (!Array.isArray(review.annotations) || !review.annotations.length) throw new Error("文件缺少标注记录。");
  if (expected != null && review.annotations.length !== expected) {
    throw new Error("文件有 " + review.annotations.length + " 条标注，本轮需要 " + expected + " 条。");
  }
  return review;
}

function ReviewImport({evaluation, rescore}: {evaluation: Evaluation; rescore: Rescore}) {
  const [files, setFiles] = useState<Partial<Record<keyof Reviews, Selection>>>({});
  const [scope, setScope] = useState<ScoreScope>("fulltext");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const metrics = evaluation.metrics;
  const answers = metrics && methods.reduce((count, key) => count + metrics[key].n - metrics[key].abstentions, 0);

  async function choose(key: keyof Reviews, input: HTMLInputElement) {
    const file = input.files?.[0];
    const change = (selection?: Selection) => setFiles(previous => ({...previous, [key]: selection}));
    setNotice("");
    change(file ? {} : undefined);
    if (!file) return;
    try {
      const semantic = key === "semantic_labels";
      const review = await readReview(file, evaluation.sample_id, semantic, semantic ? answers ?? undefined : metrics?.full.n);
      if (input.files?.[0] === file) change({review});
    } catch (error) {
      if (input.files?.[0] === file) change({error: error instanceof SyntaxError ? "请选择有效的 JSON 文件。"
        : error instanceof Error ? error.message : "文件读取失败。"});
    }
  }

  const labels = files.labels?.review;
  const semantic = files.semantic_labels?.review;
  const ready = !!labels && (!files.semantic_labels || !!semantic);
  async function submit() {
    if (!ready || !labels || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("");
    const timer = window.setTimeout(() => controller.abort(), 90000);
    try {
      const current = await rescore({labels, semantic_labels:semantic, use_excerpts:scope === "excerpts"}, controller.signal);
      const retained = current.source !== labels.source || current.semantic_source !== (semantic?.source ?? null)
        || (current.score_scope != null && current.score_scope !== scope);
      setNotice(retained ? "已完成复算。页面和下载文件保留优先级更高的复核结果。" : "已更新评测指标、分歧记录和报告下载内容。");
    } catch (error) {
      setNotice(controller.signal.aborted ? "复算超时，请重新核对评测结果。" : error instanceof TypeError
        ? "请启动本地服务后重试。" : error instanceof Error ? error.message : "复算失败。");
    } finally {
      window.clearTimeout(timer);
      active.current = null;
      setBusy(false);
    }
  }

  return <details className="rounded-xl border px-4 py-3 text-xs" style={{borderColor:"var(--border-strong)"}}>
    <summary className="cursor-pointer font-medium">导入标注并重新计分</summary>
    <form onSubmit={event => { event.preventDefault(); void submit(); }} onReset={() => { setFiles({}); setNotice(""); }}>
    <p className="mt-2 leading-5" style={secondary}>请选择本轮导出的 JSON 文件。标注来源由文件记录，系统使用已有预测重新计算三组指标。</p>
    <fieldset disabled={busy} className="mt-3 min-w-0">
      <legend className="font-medium">计分依据</legend>
      <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
        {(["fulltext", "excerpts"] as const).map(key => (
          <label key={key} className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 leading-5"
            style={{borderColor:scope === key ? "var(--text-secondary)" : "var(--border-strong)",
              background:scope === key ? "var(--highlight-bg)" : "var(--bg-surface)"}}>
            <input type="radio" name="score_scope" value={key} checked={scope === key}
              onChange={() => { setScope(key); setNotice(""); }}
              className="mt-1 shrink-0 cursor-pointer" style={{accentColor:"var(--text-primary)"}} />
            <span>
              <span className="block font-medium">{scoreScopes[key].label}</span>
              <span style={secondary}>{scoreScopes[key].description}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
    <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
      {(["labels", "semantic_labels"] as const).map(key => {
        const selected = files[key];
        const review = selected?.review;
        return <label key={key} className="flex min-w-0 flex-col gap-2">
          {key === "labels" ? "引用用途分类（必填）" : "主张语义核验（选填）"}
          {metrics && <span style={secondary}>{key === "labels" ? metrics.full.n + " 篇论文" : answers + " 条非拒答预测"}</span>}
          <input type="file" accept=".json,application/json" required={key === "labels"}
            aria-invalid={!!selected?.error} onChange={e => choose(key, e.currentTarget)}
            className="w-full min-w-0 cursor-pointer truncate rounded-lg border p-2 file:mr-2 file:cursor-pointer file:font-medium"
            style={{background:"var(--bg-surface)",borderColor:"var(--border-strong)"}} />
          {selected && <span role="status" style={secondary}>{selected.error || (review
            ? (review.source === "human" ? "人工标注" : "AI 复核") + " · " + review.annotations.length + " 条"
            : "正在核对文件…")}</span>}
        </label>;
      })}
    </fieldset>
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button type="submit" className={action} disabled={busy || !ready}
        style={{background:"var(--text-primary)",color:"var(--bg-surface)",cursor:busy ? "wait" : ready ? "pointer" : "not-allowed"}}>
        {busy ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Upload aria-hidden className="h-3.5 w-3.5"/>}
        {busy ? "正在复算" : "重新计分"}
      </button>
      {(files.labels || files.semantic_labels) && <button type="reset" disabled={busy}
        className="cursor-pointer underline underline-offset-4 disabled:opacity-50">清除已选文件</button>}
      <span role="status" className="break-words" style={secondary}>{notice}</span>
    </div>
    </form>
  </details>;
}

export function EvaluationPanel({evaluation, name, base, validation = false}: {
  evaluation: Evaluation & {rescore?: Rescore}; name: string; base: string; validation?: boolean;
}) {
  if (!evaluation.available || !evaluation.sample_id) return null;
  const {metrics, sample_id, source, disagreements} = evaluation;
  const human = source === "human";
  const aiSemantic = evaluation.semantic_source === "ai_review";
  const params = new URLSearchParams({name, sample_id});
  if (validation) params.set("validation", "true");
  const url = (kind: string) => base + "/api/evaluation/" + kind + "?" + params;
  const values: [string, (m: Metric) => string][] = [
    ["拒答", m => String(m.abstentions)],
    ["提供短引", m => String(m.quoted)],
    ["逐字匹配", m => String(m.exact)],
  ];
  if (human || source === "ai_review") {
    values.push([human ? "分类准确率" : "与 AI 复核一致", m => {
      const rate = human ? m.accuracy : m.ai_agreement;
      return rate == null || m.correct == null ? "待核验" : percentage(rate) + " (" + m.correct + "/" + m.n + ")";
    }]);
  }
  if (evaluation.semantic_source) {
    values.push(["无法判定", m => m.semantic_undetermined == null ? "待核验" : String(m.semantic_undetermined)]);
  }
  values.push([aiSemantic ? "缺乏原文支持的比例（AI 核验）" : "语义幻觉率（人工核验）", m => {
    if (m.abstentions === m.n) return "无回答";
    if (!m.semantic_decidable) return m.semantic_undetermined ? "无法判定" : "待核验";
    const rate = aiSemantic ? m.ai_unsupported_rate : m.semantic_hallucination_rate;
    return rate == null || m.semantic_unsupported == null ? "待核验"
      : percentage(rate) + " (" + m.semantic_unsupported + "/" + m.semantic_decidable + ")";
  }]);
  return (
    <section id="section-evaluation" className="flex min-w-0 scroll-mt-16 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">四、{validation ? "独立验证集评测与复核" : "引用意图评测与独立复核"}</h2>
          <p className="mt-0.5 text-xs" style={secondary}>
            {metrics && "同一批 " + metrics.full.n + " 篇引用论文 · "}
            {human ? "人工标注" : source === "ai_review" ? "AI 复核，人工标注待完成" : "待独立标注"}
            {" · "}{aiSemantic ? "AI 语义核验" : evaluation.semantic_source === "human" ? "人工语义核验" : "语义待核验"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a className={action} href={url("labels")} target="_blank" rel="noopener noreferrer">
            引用用途盲审 <ExternalLink aria-hidden className="h-3.5 w-3.5"/>
          </a>
          {metrics && <a className={action} href={url("semantic")} target="_blank" rel="noopener noreferrer">
            主张语义核验 <ExternalLink aria-hidden className="h-3.5 w-3.5"/>
          </a>}
        </div>
      </div>
      {metrics && <div className="dela-card min-w-0 p-4 text-xs sm:p-5">
        {evaluation.development && <p className="mb-2 leading-5" style={secondary}>
          开发样本 · 这批论文曾用于改进引用判定规则，复测结果仅反映这些样本上的表现。
        </p>}
        <p className="mb-3 leading-5 font-medium">
          标注核对范围 · {evaluation.score_scope === "excerpts" ? "随报告保存的原文段落"
            : evaluation.score_scope === "fulltext" ? "本机论文全文" : "本次计分未记录核对范围"}
        </p>
        <table className="w-full table-fixed text-center leading-5 sm:text-sm">
          <caption className="sr-only">同一批引用论文的三组实验结果</caption>
          <thead><tr>
            <th scope="col" className="pb-2 text-left font-medium" style={secondary}>指标</th>
            {["单轮问答","普通检索增强","完整系统"].map(title =>
              <th key={title} scope="col" className="pb-2 font-semibold">{title}</th>)}
          </tr></thead>
          <tbody>{values.map(([label, value]) => <tr key={label}>
            <th scope="row" className="py-2 text-left font-medium" style={secondary}>{label}</th>
            {methods.map(method => <td key={method} className="font-mono-tabular break-words py-2"
              style={method === "full" ? {backgroundColor:"var(--highlight-bg)", fontWeight:600} : undefined}>
              {value(metrics[method])}
            </td>)}
          </tr>)}</tbody>
        </table>
        <p className="mt-4 leading-5" style={secondary}>
          分类按全部样本计分，拒答计入分母。逐字匹配检查短引能否在正文找到。
          {aiSemantic ? "AI 核验统计可判定回答中缺乏原文支持的比例，人工语义核验待完成。" : "语义幻觉率只计算人工可判定的回答中缺乏原文支持的比例。"}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
          <a className="inline-flex items-center gap-1.5 font-medium underline underline-offset-4" href={url("metrics")} download>
            <Download aria-hidden className="h-3.5 w-3.5"/>下载评测指标 JSON
          </a>
          {disagreements > 0 && <a className="inline-flex items-center gap-1.5 font-medium underline underline-offset-4"
            href={url("disagreements")} download>
            <Download aria-hidden className="h-3.5 w-3.5"/>下载分歧记录（{disagreements} 条）
          </a>}
        </div>
      </div>}
      {evaluation.rescore && <ReviewImport key={sample_id} evaluation={evaluation} rescore={evaluation.rescore}/>}
    </section>
  );
}
