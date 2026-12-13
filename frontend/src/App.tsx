import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Check, ChevronDown, ScanSearch, CodeXml, Search, SlidersHorizontal } from "lucide-react";
import { CommandHeader } from "./components/CommandHeader";
import { ExecutionCanvas } from "./components/ExecutionCanvas";
import { ResultExplorer } from "./components/ResultExplorer";
import { ImpactConstellation } from "./components/ImpactConstellation";
import { apiBase, LocalLibrary, RunDetails } from "./components/LocalLibrary";
import { EvaluationPanel, ReportDownloads, useEvaluation, ValidationButton } from "./components/ReportDelivery";
import {
  createEmptyBundle, PRESET_SCHOLARS, listTerms, parseIdentity, profileFromQuery, queryFromProfile,
  isValidationQuery, matchingPreset, RESOURCE_TYPES, SCOPES, scholarName, streamParameters, validModelBudget, validateQuery,
} from "./data/scholars";
import type { EcosystemScope, InvestigationBundle, InvestigationQuery, ResourceType, WorkflowStepEvent } from "./types/audit";
import { adaptBackendInvestigationJson, exportAuditJson, exportEvidenceCsv } from "./utils/exportUtils";
import {
  DISPLAY_STAGE_LABELS,
  workflowDisplayStage,
} from "./utils/workflow";

const initial = PRESET_SCHOLARS[0];
const glide = [0.4, 0, 0.2, 1] as const;

function measureScope(panel: HTMLFieldSetElement | null) {
  if (!panel) return;
  const fields = new Map<string, DOMRect>();
  for (const field of document.querySelectorAll<HTMLElement>("[data-flight]")) {
    fields.set(field.dataset.flight!, field.getBoundingClientRect());
  }
  return { box: panel.getBoundingClientRect(), fields };
}

function ScopeToggle({title, hint, checked, onChange}: {
  title: string; hint: string; checked: boolean; onChange: (value: boolean) => void;
}) {
  return <label className="scope-toggle">
    <span>{title}</span>
    <input type="checkbox" aria-label={title + "，" + hint} checked={checked} onChange={event => onChange(event.target.checked)} />
    <small>{hint}</small>
  </label>;
}

export function App() {
  const [bundle, setBundle] = useState<InvestigationBundle>(() => createEmptyBundle(profileFromQuery(initial)));
  const [searchInput, setSearchInput] = useState(scholarName(initial) + " · " + initial.affiliation);
  const [currentBatch, setCurrentBatch] = useState<number>(-1);
  const [{isPlaying, offline}, setRun] = useState({isPlaying: false, offline: false});
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [hasSearched, setHasSearched] = useState<boolean>(false);
  const reduceMotion = useReducedMotion();
  const duration = reduceMotion ? 0 : hasSearched ? 280 : 320;
  const [scopeMoving, setScopeMoving] = useState(false);
  const homeScope = useRef<HTMLFieldSetElement>(null);
  const runScope = useRef<HTMLFieldSetElement>(null);
  const scopeOrigin = useRef<ReturnType<typeof measureScope>>(undefined);

  const showInvestigation = () => {
    if (hasSearched) return;
    scopeOrigin.current = measureScope(homeScope.current);
    setScopeMoving(!!scopeOrigin.current && !reduceMotion);
    setHasSearched(true);
  };

  useLayoutEffect(() => {
    const panel = hasSearched ? runScope.current : homeScope.current;
    const origin = scopeOrigin.current;
    // 起点按点击时的视口记录，在浏览器绘制新页面前固定终点的滚动位置。
    if (origin) window.scrollTo({top: 0, behavior: "instant"});
    if (!panel || !origin || reduceMotion) {
      setScopeMoving(false);
      return;
    }
    const target = panel.getBoundingClientRect();
    const distance = Math.max(-origin.box.height, origin.box.top) - target.top;
    const timing = { duration, easing: `cubic-bezier(${glide.join(",")})` };
    // 先读取全部终点，避免动画中的尺寸影响其他字段的测量。
    const destinations = Array.from(document.querySelectorAll<HTMLElement>("[data-flight]"),
      field => ({field, end: field.getBoundingClientRect(), start: origin.fields.get(field.dataset.flight!)}));
    const animation = panel.animate([
      { transform: `translateY(${distance}px)` },
      { transform: "translateY(0)" },
    ], timing);
    const surface = panel.animate([
      { transform: `scale(${origin.box.width / target.width}, ${origin.box.height / target.height})` },
      { transform: "scale(1)" },
    ], {...timing, pseudoElement: "::before"});
    const transitions = [animation, surface];
    for (const {field, start, end} of destinations) {
      if (!start) continue;
      const x = start.left - end.left;
      if (!panel.contains(field)) {
        if (!start.width || !end.width) continue;
        const y = start.top - end.top;
        const scale = `scale(${start.width / end.width}, ${start.height / end.height})`;
        transitions.push(field.animate([
          { transform: `translate(${x}px, ${y}px) ${scale}`, transformOrigin: "0 0" },
          { transform: "translate(0, 0) scale(1)", transformOrigin: "0 0" },
        ], timing));
        continue;
      }
      const y = start.top - origin.box.top - (end.top - target.top);
      transitions.push(field.animate([
        { transform: `translate(${x}px, ${y}px)`, width: `${start.width}px`, filter: "blur(0)", opacity: 1 },
        { filter: "blur(2px)", opacity: 0.55, offset: 0.45 },
        { transform: "translate(0, 0)", width: `${end.width}px`, filter: "blur(0)", opacity: 1 },
      ], timing));
    }
    animation.onfinish = () => setScopeMoving(false);
    return () => transitions.forEach(item => item.cancel());
  }, [hasSearched, reduceMotion, duration]);
  const [authorId, setAuthorId] = useState(initial.author_id);
  const [orcidInput, setOrcidInput] = useState(initial.orcid);
  const [homepageInput, setHomepageInput] = useState(initial.homepage_url);
  const [yearFrom, setYearFrom] = useState(initial.year_from);
  const [yearTo, setYearTo] = useState(initial.year_to);
  const [maxReps, setMaxReps] = useState(initial.max_representative_papers);
  const [maxCites, setMaxCites] = useState(initial.max_citing_papers_per_work);
  const [budgetInput, setBudgetInput] = useState(String(initial.model_budget ?? 0));
  const modelBudget = budgetInput === "" ? NaN : Number(budgetInput);
  const budgetValid = validModelBudget(modelBudget);
  const [focusQuestion, setFocusQuestion] = useState(initial.focus_topics.join("、"));
  const [watchScholars, setWatchScholars] = useState(initial.watch_scholars.join("、"));
  const [titleTerms, setTitleTerms] = useState(initial.title_terms.join("、"));
  const [laterOnly, setLaterOnly] = useState(initial.later_years_only);
  const [preferOpen, setPreferOpen] = useState(initial.prefer_open_access);
  const [useMcp, setUseMcp] = useState(false);
  const [followupLimit, setFollowupLimit] = useState(0);
  const [resourceTypes, setResourceTypes] = useState(initial.ecosystem_types);
  const [resourceScope, setResourceScope] = useState(initial.ecosystem_scope);
  const [searchLimit, setSearchLimit] = useState(initial.ecosystem_search_limit);
  const canSearchPlatforms = resourceScope === "all" || resourceScope === "representatives";
  const [inputError, setInputError] = useState("");
  const [loadingResult, setLoadingResult] = useState<"saved" | "latest" | "validation" | null>(null);
  const homepagePlaceholder = ({
    "kai-yu-sjtu": "https://x-lance.sjtu.edu.cn/~kaiyu/",
    "lu-chen-sjtu": "https://coai-sjtu.github.io/",
    "rui-wang-sjtu": "https://wangruinlp.github.io/",
  } as Record<string, string>)[parseIdentity(searchInput).preset?.id ?? ""] || "例如：https://x-lance.sjtu.edu.cn/~kaiyu/";
  const identityFields = <>
    <label data-flight="orcid" className="scope-field">ORCID（选填）
      <input value={orcidInput} onChange={e => setOrcidInput(e.target.value)} placeholder="已核实的 ORCID" />
    </label>
    <label data-flight="homepage" className="scope-field">消歧线索 · 学术主页链接
      <input value={homepageInput} onChange={e => setHomepageInput(e.target.value)} placeholder={homepagePlaceholder} />
    </label>
  </>;
  const topicField = <label data-flight="topic" className="scope-field">研究方向关键词（用于消歧和筛选）
    <input placeholder="例如：对话系统、语音合成" value={focusQuestion} onChange={e => setFocusQuestion(e.target.value)} />
  </label>;
  const watchField = <label data-flight="watch" className={hasSearched ? "scope-field col-span-full" : "scope-field"}>关注引用者名单（选填）
    <input value={watchScholars} onChange={e => setWatchScholars(e.target.value)} placeholder="留空时自动识别高声望学者" />
  </label>;
  const scopeFilters = (
    <div data-flight="options" className="scope-options">
      <div className="scope-pair">
      <label className="scope-field">
        代表作标题关键词（匹配任一项）
        <input className="rounded-lg border px-2.5 py-1.5" placeholder="多个关键词用逗号分隔"
          style={{backgroundColor:"var(--bg-elevated)", borderColor:"var(--border-strong)"}}
          value={titleTerms} onChange={e => setTitleTerms(e.target.value)} />
      </label>
      <label className="scope-field">作者编号（选填）
        <input value={authorId} onChange={e => setAuthorId(e.target.value)} placeholder="OpenAlex 或 Semantic Scholar" />
      </label>
      </div>
      <section className="scope-section" aria-label="引用核查">
        <div className="scope-bar">
          <h3><ScanSearch aria-hidden />引用核查</h3>
          <label className="scope-budget">
            模型请求上限
            <input type="number" min={0} max={500} step={1} value={budgetInput}
              aria-label="单次调研模型请求总上限" onChange={e => setBudgetInput(e.target.value)}
              aria-invalid={!budgetValid} className="scope-count" />
            <small style={{color:budgetValid ? undefined : "var(--status-amber)"}}>
              {budgetValid ? "次（0 不限）" : "请输入 0 至 500 的整数"}
            </small>
          </label>
        </div>
        <div className="scope-switches">
          <ScopeToggle title="仅核查后续年份" hint="排除同年发表的论文" checked={laterOnly} onChange={setLaterOnly} />
          <ScopeToggle title="优先开放全文" hint="先核查可获取全文的论文" checked={preferOpen} onChange={setPreferOpen} />
          <ScopeToggle title="追踪引用线索" hint={`预算内最多补查 ${followupLimit || 3} 篇`}
            checked={followupLimit > 0} onChange={value => setFollowupLimit(value ? 3 : 0)} />
          <ScopeToggle title="MCP 核验" hint="缺全文或找不到引文时启用"
            checked={useMcp} onChange={setUseMcp} />
        </div>
      </section>
      <section className="scope-section" aria-label="开源资源调研">
        <div className="scope-bar">
        <h3><CodeXml aria-hidden />开源资源调研</h3>
        <div className="scope-resources">
          {(Object.keys(RESOURCE_TYPES) as ResourceType[]).map(type => (
            <label key={type}>
              <input type="checkbox" className="sr-only" checked={resourceTypes.includes(type)} onChange={e => {
                const checked = e.target.checked;
                setResourceTypes(types => checked ? [...types, type] : types.filter(value => value !== type));
              }} />
              <Check size={14} aria-hidden />{RESOURCE_TYPES[type]}
            </label>
          ))}
        </div>
        </div>
        {!resourceTypes.length && <p role="alert" style={{color:"var(--status-amber)"}}>请至少选择一种开源资源。</p>}
        <div className="scope-bar">
        <label className="scope-source">来源
          <select aria-label="开源资源来源" value={resourceScope} onChange={e => {
            setResourceScope(e.target.value as EcosystemScope);
            if (searchLimit < 0 || searchLimit > 30 || !Number.isInteger(searchLimit)) setSearchLimit(initial.ecosystem_search_limit);
          }}
            className="min-w-0 rounded-lg border px-2 py-1.5" style={{backgroundColor:"var(--bg-surface)",borderColor:"var(--border-strong)"}}>
            {Object.entries(SCOPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <ChevronDown size={15} aria-hidden />
        </label>
        {canSearchPlatforms && <label className="scope-budget" title="每篇代表作在每个平台、每类资源的候选数，填 0 关闭补查">
          每类补查上限
          <input type="number" min={0} max={30} aria-label="每篇代表作在各平台每类补查候选数" value={searchLimit} onChange={e => setSearchLimit(Number(e.target.value))}
            className="scope-count" />
          <small>项（0 关闭）</small>
        </label>}
        </div>
      </section>
    </div>
  );
  const [sources, setSources] = useState(initial.sources);
  const [repRule, setRepRule] = useState(initial.rep_selection_rule);
  const [citeRule, setCiteRule] = useState(initial.cite_selection_rule);
  const [liveError, setLiveError] = useState<string>("");
  const [streamFinished, setStreamFinished] = useState(false);
  const sseRef = useRef<EventSource | null>(null);
  const [controlToken, setControlToken] = useState("");
  const [paused, setPaused] = useState(false);
  const [changingPause, setChangingPause] = useState(false);
  const requestId = useRef(0);
  const invalidateImport = () => {
    requestId.current++;
    setLoadingResult(null);
  };
  const identity = parseIdentity(searchInput);

  const maxBatch = useMemo(() => {
    if (bundle.workflowEvents.length === 0) return 0;
    return Math.max(...bundle.workflowEvents.map(workflowDisplayStage));
  }, [bundle.workflowEvents]);

  const isCompleted =
    streamFinished &&
    !isPlaying &&
    !liveError &&
    currentBatch >= maxBatch &&
    (bundle.workflowEvents.length > 0 || bundle.representativePapers.length > 0);
  const reportResult = isCompleted ? bundle.originalResult : undefined;
  const validation = hasSearched && isValidationQuery(bundle.query);
  const evaluation = useEvaluation(reportResult);

  const activeStageLabel = useMemo(() => {
    if (isPlaying && changingPause) return paused ? "正在继续调研…" : "正在暂停调研…";
    if (isPlaying && paused) return "调研已暂停。已发出的请求可能仍会完成，点击继续可从当前进度恢复。";
    if (liveError) return "调研中断，请检查原因后重新启动。";
    if (!isPlaying && !streamFinished) return "调研已停止。";
    if (isCompleted) {
      const c = bundle.coverage;
      return "有效引用关系 " + c.candidateCitations + " / " + c.targetValidCitations + " 条，实际核查 " + c.candidateAttempts + " 条，正向证据 " + c.positiveImpactVerified + " 条。";
    }
    if (offline) return "正在使用本地资料复核引用证据…";
    return DISPLAY_STAGE_LABELS[currentBatch] || "正在调度智能体…";
  }, [isPlaying, paused, changingPause, currentBatch, isCompleted, bundle, liveError, streamFinished, offline]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => () => sseRef.current?.close(), []);

  const startLiveSseRun = (query: InvestigationQuery, offline = false) => {
    if (sseRef.current) return;
    invalidateImport();
    setInputError("");
    setLiveError("");
    showInvestigation();
    setStreamFinished(false);
    setBundle({ ...createEmptyBundle(profileFromQuery(query)), query });
    setCurrentBatch(-1);
    setRun({isPlaying: true, offline});
    setPaused(false);
    setChangingPause(false);
    setControlToken("");
    const params = streamParameters(query, useMcp);
    params.set("offline", String(offline));
    const source = new EventSource(apiBase() + "/api/investigate/stream?" + params.toString());
    sseRef.current = source;
    source.addEventListener("control", event => {
      if (sseRef.current === source) setControlToken(JSON.parse((event as MessageEvent).data).token);
    });
    const liveEvents: WorkflowStepEvent[] = [];

    source.addEventListener("step", (e) => {
      if (sseRef.current !== source) return;
      const ev: WorkflowStepEvent = JSON.parse((e as MessageEvent).data);
      liveEvents.push(ev);
      const repPayload = Array.isArray(ev.payloadSnapshot?.representative_papers)
        ? (ev.payloadSnapshot.representative_papers as InvestigationBundle["representativePapers"])
        : null;
      const evidenceRaw = ev.payloadSnapshot?.evidence_record;
      const coverageRaw = ev.payloadSnapshot?.coverage;
      setBundle((prev) => {
        const partial = evidenceRaw || coverageRaw
          ? adaptBackendInvestigationJson({
              query,
              representative_papers: repPayload || prev.representativePapers,
              evidence_records: evidenceRaw ? [evidenceRaw] : [],
              coverage: coverageRaw || {},
            })
          : null;
        const nextEvidence = partial?.evidenceItems[0];
        const nextFiltered = partial?.filteredItems[0];
        return {
          ...prev,
          workflowEvents: [...liveEvents],
          ...(repPayload ? { representativePapers: repPayload } : {}),
          ...(coverageRaw && partial ? { coverage: partial.coverage } : {}),
          evidenceItems: nextEvidence
            ? [...prev.evidenceItems.filter((item) => item.evidence_id !== nextEvidence.evidence_id), nextEvidence]
            : prev.evidenceItems,
          filteredItems: nextFiltered
            ? [...prev.filteredItems.filter((item) => item.evidence_id !== nextFiltered.evidence_id), nextFiltered]
            : prev.filteredItems,
        };
      });
      setCurrentBatch(previous => Math.max(previous, workflowDisplayStage(ev)));
    });
    source.addEventListener("complete", (e) => {
      if (sseRef.current !== source) return;
      const raw = JSON.parse((e as MessageEvent).data);
      const adapted = adaptBackendInvestigationJson(raw);
      setBundle({
        ...adapted,
        workflowEvents: liveEvents.length > 0 ? liveEvents : adapted.workflowEvents,
      });
      setStreamFinished(true);
      setCurrentBatch(DISPLAY_STAGE_LABELS.length - 1);
      setRun({isPlaying: false, offline});
      source.close();
      sseRef.current = null;
    });
    source.addEventListener("error", (e) => {
      if (sseRef.current !== source) return;
      const msgEvent = e as MessageEvent;
      if (msgEvent.data) {
        try {
          const parsed = JSON.parse(msgEvent.data);
          setLiveError(parsed.message || "后端调研执行失败");
        } catch {
          setLiveError("后端连接中断，请确认已启动 uv run scholar-agent serve。");
        }
      } else {
        setLiveError("无法连接到后端服务 (http://127.0.0.1:8000)，请先运行 uv run scholar-agent serve。");
      }
      source.close();
      sseRef.current = null;
      setStreamFinished(true);
      setRun({isPlaying: false, offline});
    });
  };

  const togglePause = async () => {
    const source = sseRef.current;
    if (!source || !controlToken || changingPause) return;
    setChangingPause(true);
    setInputError("");
    try {
      const response = await fetch(apiBase() + "/api/investigate/" + controlToken + (paused ? "/resume" : "/pause"),
        {method:"POST", signal:AbortSignal.timeout(10000)});
      if (!response.ok) throw new Error("调研状态未确认");
      const state = await response.json();
      if (sseRef.current === source) setPaused(state.paused);
    } catch {
      if (sseRef.current === source) setInputError("没有收到调研状态确认，请重试。");
    } finally {
      if (sseRef.current === source) setChangingPause(false);
    }
  };

  const handleStopRun = () => {
    invalidateImport();
    sseRef.current?.close();
    sseRef.current = null;
    setStreamFinished(false);
    setRun({isPlaying: false, offline});
  };

  const handleBackToHero = () => {
    scopeOrigin.current = measureScope(runScope.current);
    handleStopRun();
    setInputError("");
    setHasSearched(false);
  };

  const loadQuery = (query: InvestigationQuery) => {
    setUseMcp(false);
    setAuthorId(query.author_id);
    setOrcidInput(query.orcid);
    setHomepageInput(query.homepage_url);
    setFocusQuestion(query.focus_topics.join("、"));
    setYearFrom(query.year_from);
    setYearTo(query.year_to);
    setMaxReps(query.max_representative_papers);
    setMaxCites(query.max_citing_papers_per_work);
    setBudgetInput(String(query.model_budget ?? 0));
    setFollowupLimit(query.followup_limit ?? 0);
    setWatchScholars(query.watch_scholars.join("、"));
    setTitleTerms(query.title_terms.join("、"));
    setLaterOnly(query.later_years_only);
    setPreferOpen(query.prefer_open_access);
    setResourceTypes(query.ecosystem_types);
    setResourceScope(query.ecosystem_scope);
    setSearchLimit(query.ecosystem_search_limit);
    setSources(query.sources);
    setRepRule(query.rep_selection_rule);
    setCiteRule(query.cite_selection_rule);
    setInputError("");
  };

  const changeSearchInput = (value: string) => {
    const next = parseIdentity(value);
    setInputError("");
    if (next.preset && next.preset !== identity.preset) {
      loadQuery(next.preset);
    } else if (next.name !== identity.name || next.affiliation !== identity.affiliation) {
      setAuthorId("");
      setOrcidInput("");
      setHomepageInput("");
      setFocusQuestion("");
      setTitleTerms("");
      setWatchScholars("");
    }
    setSearchInput(value);
  };

  const query: InvestigationQuery = {
    name: identity.name,
    affiliation: identity.affiliation,
    author_id: authorId.trim(),
    orcid: orcidInput.trim(),
    homepage_url: homepageInput.trim(),
    focus_topics: listTerms(focusQuestion),
    title_terms: listTerms(titleTerms),
    watch_scholars: listTerms(watchScholars),
    year_from: yearFrom, year_to: yearTo,
    max_representative_papers: maxReps,
    max_citing_papers_per_work: maxCites,
    model_budget: modelBudget,
    followup_limit: followupLimit,
    sources, rep_selection_rule: repRule, cite_selection_rule: citeRule,
    later_years_only: laterOnly, prefer_open_access: preferOpen,
    ecosystem_types: resourceTypes, ecosystem_scope: resourceScope, ecosystem_search_limit: searchLimit,
  };
  const issue = validateQuery(query);
  const statusParams = issue ? "" : streamParameters(query, useMcp).toString();
  const selectedPreset = !issue && !useMcp && identity.preset ? matchingPreset(query) : undefined;
  useEffect(() => {
    invalidateImport();
    setInputError("");
  }, [statusParams]);
  const library = !isPlaying && !issue && (
    <LocalLibrary key={statusParams} params={statusParams} onReview={() => startLiveSseRun(query, true)} />
  );

  const handleSearchSubmit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (isPlaying || validation) return;
    if (issue) {
      setInputError(issue);
      return;
    }
    startLiveSseRun(query);
  };

  const handleImportJson = async (file?: Blob, presetId?: string, independent = false) => {
    const id = ++requestId.current;
    setInputError("");
    setLoadingResult(file ? null : independent ? "validation" : presetId ? "saved" : "latest");
    let adapted: InvestigationBundle;
    try {
      if (!file) {
        const params = new URLSearchParams();
        if (presetId) params.set("preset_id", presetId);
        if (independent) params.set("validation", "true");
        const route = presetId ? "/api/result/saved?" + params : "/api/result/latest";
        const response = await fetch(apiBase() + route, {cache: "no-store", signal: AbortSignal.timeout(15000)});
        if (id !== requestId.current) return;
        if (!response.ok) {
          if ([404,409,422].includes(response.status)) {
            const {detail} = await response.json();
            if (id === requestId.current) setInputError(typeof detail === "string" ? detail : "无法读取已有结果，请核对调研范围。");
          } else {
            setInputError("读取本地结果失败。");
          }
          return;
        }
        file = await response.blob();
      }
      const raw = JSON.parse(await file.text());
      if (id !== requestId.current) return;
      const serverResult = raw?.query && Array.isArray(raw.representative_papers) && Array.isArray(raw.evidence_records);
      const savedResult = raw?.scholar && Array.isArray(raw.representativePapers) &&
        Array.isArray(raw.evidenceItems) && Array.isArray(raw.filteredItems) && Array.isArray(raw.workflowEvents);
      if (!raw?.coverage || !(serverResult || savedResult)) {
        setInputError("请选择完整调研结果 investigation_result.json 或网页导出的审计文件。");
        return;
      }
      adapted = adaptBackendInvestigationJson(raw);
      const query = adapted.query ?? queryFromProfile(adapted.scholar);
      if (!query.name || !query.affiliation || !Array.isArray(query.sources) ||
          !Array.isArray(query.focus_topics) || !Array.isArray(query.title_terms) || !Array.isArray(query.watch_scholars) ||
          !Array.isArray(query.ecosystem_types)) {
        setInputError("文件缺少学者、机构或文献来源。");
        return;
      }
      if (!validModelBudget(query.model_budget ?? 0)) {
        setInputError("文件中的模型请求总上限应为 0 至 500 的整数。");
        return;
      }
      const ids = query.candidate_ids;
      if (ids !== undefined && (!ids || typeof ids !== "object" || Array.isArray(ids) ||
          Object.values(ids).some(list => !Array.isArray(list) || list.some(id => typeof id !== "string" || !id.trim())))) {
        setInputError("请核对验证集中的代表作及候选论文编号。");
        return;
      }
      const validationInput = isValidationQuery(query);
      if (presetId && (independent !== validationInput ||
          (independent ? adapted.scholar.id : matchingPreset(query)?.id) !== presetId)) {
        setInputError("已有结果的学者或调研范围与当前预设不一致。");
        return;
      }
      if (!validationInput) {
        loadQuery(query);
        setSearchInput(scholarName(adapted.scholar) + " · " + adapted.scholar.affiliation);
      }
    } catch {
      if (id === requestId.current) setInputError(file ? "文件格式有误，请检查调研结果 JSON。" : "无法连接到本地调研服务。");
      return;
    } finally {
      if (id === requestId.current) setLoadingResult(null);
    }
    sseRef.current?.close();
    sseRef.current = null;
    setLiveError("");
    showInvestigation();
    setBundle(adapted);
    setCurrentBatch(DISPLAY_STAGE_LABELS.length - 1);
    setStreamFinished(true);
    setRun({isPlaying: false, offline: adapted.reuse?.offline === true});
  };

  const header = (
        <CommandHeader
          isPlaying={isPlaying}
          validation={validation}
          canExport={isCompleted}
          hasReport={!!reportResult}
          hasEvaluation={!!evaluation.status}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          onExportCsv={() => exportEvidenceCsv(bundle)}
          onExportJson={() => exportAuditJson(bundle)}
          onImportJson={handleImportJson}
          hasSearched={hasSearched}
          searchInput={searchInput}
          onSearchInputChange={changeSearchInput}
          onSearchSubmit={handleSearchSubmit}
          onBackToHero={handleBackToHero}
          onStopRun={handleStopRun}
          paused={paused}
          pauseDisabled={!controlToken || changingPause}
          onTogglePause={togglePause}
        />
  );
  const homeIntro = !hasSearched && (
    <>
                <div className="max-w-3xl">
                  <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
                    <span
                      data-flight="brand"
                      className="font-display inline-block"
                    >
                      TraceCite
                    </span>
                    <motion.span
                      initial={{ opacity: 0, y: 8, filter: "blur(4px)" }}
                      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                      transition={{ duration: 0.3, ease: [0.2, 0, 0, 1], delay: 0.08 }}
                      className="font-display font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      : Evidence-Grounded Scholar Citation Audit System
                    </motion.span>
                  </h1>
                  <motion.p
                    initial={{ opacity: 0, y: 12, filter: "blur(4px)" }}
                    animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                    transition={{ duration: 0.3, ease: [0.2, 0, 0, 1], delay: 0.16 }}
                    className="mt-3 text-sm leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    输入目标学者姓名与机构并按下回车，智能体团队将自动检索后续引用论文正文，核查引用语境与学者声望。
                  </motion.p>
                </div>

                <form
                  data-flight="search"
                  onSubmit={handleSearchSubmit}
                  className="w-full max-w-2xl rounded-full border p-1.5 transition-shadow duration-150 focus-within:shadow-lg"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                    boxShadow: "var(--shadow-card)",
                  }}
                >
                  <div className="flex items-center gap-3 pl-3">
                    <Search className="h-4 w-4 shrink-0" strokeWidth={1.75} style={{ color: "var(--text-muted)" }} />
                    <input
                      type="text"
                      autoFocus={!scopeOrigin.current}
                      value={searchInput}
                      onChange={(e) => changeSearchInput(e.target.value)}
                      placeholder="输入学者姓名与机构，回车启动调研，例如：俞凯 (Kai Yu) · Shanghai Jiao Tong University"
                      className="search-pill-input min-w-0 flex-1 bg-transparent py-2 text-sm"
                      style={{ color: "var(--text-primary)" }}
                    />
                    <button
                      type="submit"
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold transition-transform duration-150 ease-out active:scale-[0.96]"
                      style={{ backgroundColor: "var(--text-primary)", color: "var(--bg-surface)" }}
                    >
                      <span>启动调研</span>
                      <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} />
                    </button>
                  </div>
                </form>

                {library && <div className="grid min-h-[30px] place-items-center max-sm:min-h-[78px]">{library}</div>}
                <div className="flex w-full max-w-3xl flex-col items-center gap-5 text-xs">
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <span style={{ color: "var(--text-muted)" }}>选择调研预设</span>
                    {PRESET_SCHOLARS.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        aria-pressed={selectedPreset?.id === s.id}
                        onClick={() => {
                          invalidateImport();
                          loadQuery(s);
                          setSearchInput(scholarName(s) + " · " + s.affiliation);
                        }}
                        className="rounded-full px-3 py-1 text-xs font-medium dela-btn transition-transform duration-150 ease-out active:scale-[0.96]"
                        style={{
                          backgroundColor: selectedPreset?.id === s.id ? "var(--highlight-bg)" : "var(--bg-surface)",
                          color: selectedPreset?.id === s.id ? "var(--status-active)" : "var(--text-primary)",
                        }}
                      >
                        {s.zhName} · {s.name}
                      </button>
                    ))}
                    <button type="button" disabled={!!loadingResult}
                      className="rounded-full border px-3 py-1 font-medium disabled:opacity-50"
                      style={{backgroundColor:"var(--bg-surface)", borderColor:"var(--border-strong)"}}
                      title={selectedPreset ? "打开" + selectedPreset.zhName + "在此调研范围内的已有结果" : "打开最近一次调研结果"}
                      onClick={() => handleImportJson(undefined, selectedPreset?.id)}>
                      {loadingResult === "saved" || loadingResult === "latest" ? "正在读取…" : selectedPreset ? "查看已有结果" : "查看最近结果"}
                    </button>
                    {selectedPreset && <ValidationButton key={selectedPreset.id} name={selectedPreset.name}
                      disabled={!!loadingResult} busy={loadingResult === "validation"}
                      onOpen={() => handleImportJson(undefined, selectedPreset.id, true)} />}
                  </div>
                  {inputError && <p role="alert" style={{color:"var(--status-amber)"}}>{inputError}</p>}
                </div>
    </>
  );
  const years = (
                        <div data-flight="years" className="grid grid-cols-2 gap-2">
                          <label className="flex flex-col gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                            <span>起始年份</span>
                            <input
                              type="number"
                              value={yearFrom}
                              onChange={(e) => setYearFrom(Number(e.target.value))}
                              className="rounded-lg border px-2.5 py-1.5 font-mono-tabular text-xs"
                              style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                            />
                          </label>
                          <label className="flex flex-col gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                            <span>结束年份</span>
                            <input
                              type="number"
                              value={yearTo}
                              onChange={(e) => setYearTo(Number(e.target.value))}
                              className="rounded-lg border px-2.5 py-1.5 font-mono-tabular text-xs"
                              style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                            />
                          </label>
                        </div>
  );
  const limits = (
                        <div data-flight="limits" className="grid grid-cols-2 gap-2">
                          <label className="flex flex-col gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                            <span>代表作篇数上限</span>
                            <input
                              type="number"
                              min={1}
                              max={15}
                              value={maxReps}
                              onChange={(e) => setMaxReps(Number(e.target.value))}
                              className="rounded-lg border px-2.5 py-1.5 font-mono-tabular text-xs"
                              style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                            />
                          </label>
                          <label className="flex flex-col gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                            <span>每篇有效引用目标</span>
                            <input
                              type="number"
                              min={1}
                              max={30}
                              value={maxCites}
                              onChange={(e) => setMaxCites(Number(e.target.value))}
                              className="rounded-lg border px-2.5 py-1.5 font-mono-tabular text-xs"
                              style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                            />
                          </label>
                        </div>
  );
  const sourceChoices = (
                        <div data-flight="sources" className="flex flex-col gap-1 text-[11px] sm:col-span-2" style={{ color: "var(--text-muted)" }}>
                          <span>文献来源（至少选择一项）</span>
                          <div className="flex flex-wrap gap-2 pt-0.5">
                            {["OpenAlex", "Semantic Scholar", "arXiv", "Crossref"].map((src) => {
                              const checked = sources.includes(src);
                              return (
                                <button
                                  key={src}
                                  aria-pressed={checked}
                                  type="button"
                                  onClick={() =>
                                    setSources((prev) =>
                                      checked ? (prev.length > 1 ? prev.filter((x) => x !== src) : prev) : [...prev, src]
                                    )
                                  }
                                  className="rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors"
                                  style={{
                                    backgroundColor: checked ? "var(--highlight-bg)" : "var(--bg-elevated)",
                                    borderColor: checked ? "var(--status-active)" : "var(--border-strong)",
                                    color: checked ? "var(--status-active)" : "var(--text-secondary)",
                                  }}
                                >
                                  {src}
                                </button>
                              );
                            })}
                          </div>
                        </div>
  );
  const rules = <>
                        <label data-flight="repRule" className="flex flex-col gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                          <span>代表作筛选规则</span>
                          <select
                            value={repRule}
                            onChange={(e) => setRepRule(e.target.value)}
                            className="rounded-lg border px-2.5 py-1.5 text-xs"
                            style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                          >
                            <option value="顶会期刊与高被引综合">顶会期刊与高被引综合</option>
                            <option value="总被引次数优先">总被引次数优先</option>
                            <option value="近年代表作优先">近年代表作优先</option>
                          </select>
                        </label>
                        <label data-flight="citeRule" className="flex flex-col gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                          <span>引用文献筛选规则</span>
                          <select
                            value={citeRule}
                            onChange={(e) => setCiteRule(e.target.value)}
                            className="rounded-lg border px-2.5 py-1.5 text-xs"
                            style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                          >
                            <option value="影响力引用与高被引优先">影响力引用与高被引优先</option>
                            <option value="高声望学者团队优先">高声望学者团队优先</option>
                            <option value="最新发表后续文献优先">最新发表后续文献优先</option>
                          </select>
                        </label>
  </>;

  return (
    <MotionConfig reducedMotion="user" transition={{duration: duration / 1000, ease: glide}}>
      <div className="min-h-screen" style={{ background: "var(--bg-hero-wash)", color: "var(--text-primary)" }}>
        {header}
        <main className="mx-auto flex max-w-[1160px] flex-col gap-10 px-6 py-8">
          {!hasSearched && (
            <section className="research-home flex min-h-[70vh] flex-col items-center justify-center gap-5 text-center">
              {homeIntro}
              <fieldset ref={homeScope} aria-label="调研范围"
                className="scope-panel dela-card grid min-w-0 w-full grid-cols-1 gap-4 p-4 sm:p-6 text-left sm:grid-cols-2">
                <h2 className="col-span-full flex items-center gap-2 text-sm font-semibold">
                  <SlidersHorizontal className="h-4 w-4" aria-hidden />调研范围
                </h2>
                {identityFields}
                {years}
                {limits}
                {sourceChoices}
                {rules}
                {topicField}
                {watchField}
                {scopeFilters}
              </fieldset>
            </section>
          )}

          {hasSearched && (
            <div className="flex min-w-0 flex-col gap-10">
              <section id="section-pipeline" className="flex flex-col gap-3 scroll-mt-16">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-semibold tracking-tight">
                      一、{scholarName(bundle.scholar)} · {validation ? "独立验证集核查记录" : "调研进度与决策记录"}
                    </h2>
                    <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                      {activeStageLabel}
                    </p>
                  </div>
                  {!offline && <span className="font-mono-tabular text-xs" style={{ color: "var(--text-muted)" }}>
                    阶段 {Math.max(1, currentBatch + 1)} / {DISPLAY_STAGE_LABELS.length}
                  </span>}
                </div>

                {inputError && <p className="text-xs" role="alert" style={{color:"var(--status-amber)"}}>{inputError}</p>}
                {liveError && (
                  <div
                    className="rounded-xl border px-4 py-2.5 text-xs"
                    style={{
                      backgroundColor: "var(--tint-warning)",
                      borderColor: "var(--status-amber)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {liveError}
                  </div>
                )}

                {validation ? (
                  <div className="dela-card flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                    <div>
                      <strong>独立验证集输入</strong>
                      <p className="mt-1 text-xs leading-5" style={{color:"var(--text-secondary)"}}>
                        固定候选清单包含 {Object.values(bundle.query?.candidate_ids ?? {}).flat().length} 篇论文，核查结果与主调研分开统计。
                      </p>
                    </div>
                    <div className="flex gap-4 text-xs font-medium underline underline-offset-4">
                      <a href="#section-report">查看验证集报告</a>
                      {evaluation.status && <a href="#section-evaluation">查看评测</a>}
                    </div>
                  </div>
                ) : <>
                      <fieldset ref={runScope} disabled={isPlaying} aria-label="调研范围"
                        className="scope-panel dela-card grid min-w-0 w-full grid-cols-1 gap-4 p-4 sm:p-6 text-left sm:grid-cols-3">
                        {identityFields}
                        {topicField}
                        {years}
                        {rules}
                        {sourceChoices}
                        {limits}
                        {watchField}
                        {scopeFilters}
                      </fieldset>
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-4">
                        {!(offline && isCompleted) && library}
                        <button
                          type="button"
                          disabled={isPlaying}
                          onClick={handleSearchSubmit}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition-transform duration-150 ease-out active:scale-[0.96]"
                          style={{ backgroundColor: "var(--text-primary)", color: "var(--bg-surface)" }}
                        >
                          <span>按此范围重新调研</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                </>}

                <RunDetails reuse={bundle.reuse} query={bundle.query} latest={bundle.workflowEvents.at(-1)} />

                {!scopeMoving && !offline && (
                  <ReactFlowProvider>
                    <ExecutionCanvas
                      events={bundle.workflowEvents}
                      currentBatch={currentBatch}
                      representativePapers={bundle.representativePapers}
                      evidenceItems={bundle.evidenceItems}
                      filteredItems={bundle.filteredItems}
                      isCompleted={isCompleted}
                      isPlaying={isPlaying && !paused}
                      paused={isPlaying && paused}
                    />
                  </ReactFlowProvider>
                )}
              </section>

              <AnimatePresence>
                {currentBatch >= 1 && bundle.representativePapers.length > 0 && (
                  <motion.section
                    key="stage-representative-works"
                    initial={{ opacity: 0, y: 12, filter: "blur(4px)" }}
                    animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                    transition={{ duration: 0.3, ease: [0.2, 0, 0, 1] }}
                    className="flex flex-col gap-3"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <h2 className="text-lg font-semibold tracking-tight">已梳理代表作清单</h2>
                        <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                          {offline ? "本次复核沿用本地资料中的代表作和后续引用记录。" : "完成学者消歧后，逐篇追踪代表作发表之后的引用论文正文。"}
                        </p>
                      </div>
                      <span className="font-mono-tabular text-xs" style={{ color: "var(--text-muted)" }}>
                        共 {bundle.representativePapers.length} 篇代表作
                      </span>
                    </div>

                    <div className="grid gap-3 md:grid-cols-3">
                      {bundle.representativePapers.map((paper, idx) => (
                        <motion.div
                          id={"source-" + paper.paper_id}
                          tabIndex={-1}
                          key={paper.paper_id}
                          initial={{ opacity: 0, y: 12, filter: "blur(4px)" }}
                          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                          transition={{ duration: 0.3, ease: [0.2, 0, 0, 1], delay: idx * 0.08 }}
                          className="dela-card flex flex-col justify-between gap-2 p-4"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2 font-mono-tabular text-[11px]">
                              <span style={{ color: "var(--status-active)" }}>P{String(idx+1).padStart(2,"0")} · {paper.venue}</span>
                              <span style={{ color: "var(--text-muted)" }}>{paper.year}</span>
                            </div>
                            <h3 className="mt-1.5 text-sm font-semibold leading-snug">{paper.title}</h3>
                            <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                              {paper.summary_zh}
                            </p>
                          </div>
                          <div
                            className="mt-2 flex items-center justify-between border-t pt-2 font-mono-tabular text-[11px]"
                            style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
                          >
                            <span>总被引 {paper.cited_by_count}</span>
                            <span>{paper.arxiv_id || paper.doi || paper.paper_id}</span>
                          </div>
                        </motion.div>
                      ))}
                    </div>
                  </motion.section>
                )}
              </AnimatePresence>

              <AnimatePresence>
                {currentBatch >= 2 && isPlaying && !paused && !offline && (
                  <motion.section
                    key="stage-live-progress"
                    initial={{ opacity: 0, y: 12, filter: "blur(4px)" }}
                    animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                    exit={{ opacity: 0, y: -12, filter: "blur(4px)", transition: { duration: 0.15, ease: "easeOut" } }}
                    transition={{ duration: 0.3, ease: [0.2, 0, 0, 1] }}
                    className="dela-card flex flex-col gap-2 p-4"
                  >
                    <div className="flex items-center justify-between text-xs font-medium">
                      <span>正在执行后续引用正文解析、意图分类与高声望学者核验</span>
                      <span className="font-mono-tabular" style={{ color: "var(--status-active)" }}>
                        阶段 {Math.max(1, currentBatch + 1)} / {DISPLAY_STAGE_LABELS.length}
                      </span>
                    </div>
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      {activeStageLabel} · 已核验 {bundle.coverage.candidateCitations} 条有效引用
                    </p>
                  </motion.section>
                )}
              </AnimatePresence>

              <AnimatePresence>
                {isCompleted && !scopeMoving && (
                  <motion.div
                    key="stage-final-report"
                    initial={{ opacity: 0, y: 12, filter: "blur(4px)" }}
                    animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                    transition={{ duration: 0.35, ease: [0.2, 0, 0, 1] }}
                    className="flex flex-col gap-10"
                  >
                    <section id="section-report" className="flex flex-col gap-3 scroll-mt-16">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h2 className="text-lg font-semibold tracking-tight">二、{validation ? "独立验证集报告" : "代表作调研报告"}与原文核验</h2>
                          <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                            点击证据编号查看原文短引、学者头衔来源与决策记录。
                          </p>
                        </div>
                        {reportResult && <ReportDownloads result={reportResult} evaluation={evaluation} />}
                      </div>
                      <ResultExplorer bundle={bundle} theme={theme} />
                    </section>
                  </motion.div>
                )}
              </AnimatePresence>
              {!scopeMoving && !isCompleted && currentBatch >= 4 && bundle.representativePapers.length > 0 && (
                <section id="section-constellation" className="flex min-w-0 flex-col gap-3 scroll-mt-16">
                  <div>
                    <h2 className="text-lg font-semibold tracking-tight">已核验的引用关系</h2>
                    <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                      每篇论文完成核验后，图中会增加对应的论文与团队。
                    </p>
                  </div>
                  <ImpactConstellation bundle={bundle} theme={theme} live />
                </section>
              )}
              {evaluation.status && <EvaluationPanel evaluation={evaluation.status} name={bundle.scholar.name}
                base={apiBase()} validation={validation} />}
            </div>
          )}
        </main>
      </div>
    </MotionConfig>
  );
}

export default App;
