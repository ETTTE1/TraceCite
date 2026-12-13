import { useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, GitFork, Heart, Star } from "lucide-react";
import { RESOURCE_TYPES } from "../data/scholars";
import type { InvestigationBundle } from "../types/audit";
import {
  allEvidence, allResources, filterEvidence, filterResources, metrics, statuses,
  type ResourceFilters,
} from "../utils/resultFilters";
import { AuditReportView, INTENT_ZH } from "./AuditReportView";
import { ImpactConstellation } from "./ImpactConstellation";

const field = "w-full min-w-0 truncate rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)]";
const label = "flex min-w-0 flex-col gap-1 text-xs text-[var(--text-secondary)]";
const action = "rounded-full border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium";
const muted = "text-xs leading-relaxed text-[var(--text-secondary)]";
const sourceKinds = {
  papers: "全部论文正文链接", representatives: "代表作正文链接",
  citations: "引用论文正文链接", positive: "正向引用论文链接", search: "平台补查线索",
};

function GitHubLogo() {
  return (
    <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function HuggingFaceLogo() {
  return (
    <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" fill="#FFD21E" stroke="#E5A100" strokeWidth="1.2" />
      <circle cx="8.7" cy="10.2" r="1.2" fill="#1F2328" />
      <circle cx="15.3" cy="10.2" r="1.2" fill="#1F2328" />
      <path d="M8.5 13.8c1 1.5 2.2 2.2 3.5 2.2s2.5-.7 3.5-2.2" stroke="#1F2328" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M4.2 14.5c.8-.9 2-.7 2.5.4.4.9.1 2.1-.6 2.9-.6.6-1.7.5-2.1-.3-.4-.8-.3-2.3.2-3ZM19.8 14.5c-.8-.9-2-.7-2.5.4-.4.9-.1 2.1.6 2.9.6.6 1.7.5 2.1-.3.4-.8.3-2.3-.2-3Z" fill="#FFD21E" stroke="#E5A100" strokeWidth="1.1" />
    </svg>
  );
}

function openSource(id: string) {
  const target = document.getElementById("source-" + id);
  if (!target) return;
  if (target instanceof HTMLDetailsElement) {
    target.open = true;
    target.querySelector("summary")?.focus({preventScroll:true});
    target.scrollIntoView({block:"center"});
  } else if (target instanceof HTMLButtonElement) {
    target.click();
    target.focus({preventScroll:true});
    document.getElementById("evidence-detail")?.scrollIntoView({block:"start"});
  } else {
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"center"});
  }
}

function PaperSelect({papers, value, change, title}: {
  papers: InvestigationBundle["representativePapers"]; value: string; change: (value:string) => void; title: string;
}) {
  return <label className={label}>{title}
    <select className={field} value={value} onChange={e => change(e.target.value)}>
      <option value="">全部代表作</option>
      {papers.map((p,i) => <option key={p.paper_id} value={p.paper_id}>P{String(i+1).padStart(2,"0")} · {p.title}</option>)}
    </select>
  </label>;
}

function ResourceExplorer({bundle, scope, work, setWork, clearEvidence}: {
  bundle: InvestigationBundle;
  scope: ReturnType<typeof filterEvidence>;
  work: string;
  setWork: (id:string) => void;
  clearEvidence: () => void;
}) {
  const [filters,setFilters] = useState(allResources);
  const [page,setPage] = useState(0);
  useEffect(() => setFilters(allResources), [bundle]);
  const set = (values: Partial<ResourceFilters>) => setFilters(prev => ({...prev,...values}));
  const works = bundle.representativePapers;
  const matching = useMemo(() => filterResources(bundle, scope, work, filters), [bundle, scope, work, filters]);
  const size = 12;
  const pages = Math.ceil(matching.length / size);
  useEffect(() => setPage(0), [matching]);
  const visible = matching.slice(page*size,(page+1)*size);
  const sourceButton = (id:string) => {
    const index = works.findIndex(p => p.paper_id === id);
    return <button type="button" key={id} title={index < 0 ? "回查来源证据" : works[index].title}
      className="rounded-md bg-[var(--highlight-bg)] px-2 py-1 font-mono-tabular underline"
      onClick={() => openSource(id)}>{index < 0 ? id : "P"+String(index+1).padStart(2,"0")}</button>;
  };
  return (
    <section id="section-resources" className="dela-card flex min-w-0 scroll-mt-20 flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold">代表作团队的开源成果与外部应用</h3>
        <span className="text-sm font-medium" role="status">匹配 {matching.length} / {bundle.ecosystemRepos.length} 项</span>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="成果归属">
        {["","团队成果","衍生项目","外部采用"].map(role =>
          <button key={role} type="button" aria-pressed={role===filters.attribution}
            className={action+" aria-pressed:bg-[var(--highlight-bg)] aria-pressed:text-[var(--status-active)]"}
            onClick={()=>set({attribution:role})}>
            {role || "全部归属"} · {bundle.ecosystemRepos.filter(m=>!role || m.attribution===role).length}
          </button>)}
      </div>
      {scope.limited && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-[var(--highlight-bg)] p-3 text-xs">
        仅显示当前证据所含的正文链接。
        <button className="underline" type="button" onClick={clearEvidence}>清除证据筛选</button>
      </div>}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={label}>项目名称
          <input type="search" className={field} placeholder="按名称或组织查找" value={filters.name} onChange={e=>set({name:e.target.value})} />
        </label>
        <label className={label}>平台
          <select className={field} value={filters.platform} onChange={e=>set({platform:e.target.value,type:"",metric:"",minimum:""})}>
            <option value="">全部平台</option><option value="github">GitHub</option><option value="huggingface">Hugging Face</option>
          </select>
        </label>
        <label className={label}>资源类型
          <select className={field} value={filters.type} onChange={e=>set({type:e.target.value,metric:"",minimum:""})}>
            <option value="">全部类型</option>
            {Object.entries(RESOURCE_TYPES).filter(([key]) => !filters.platform ||
              (filters.platform==="github") === (key==="repository")).map(([key,text]) => <option key={key} value={key}>{text}</option>)}
          </select>
        </label>
        <label className={label}>项目来源
          <select className={field} value={filters.source} onChange={e=>set({source:e.target.value})}>
            <option value="">全部来源</option>
            {Object.entries(sourceKinds).map(([key,text])=><option key={key} value={key}>{text}</option>)}
          </select>
        </label>
        <PaperSelect title="关联代表作（同步证据）" papers={works} value={work} change={setWork}/>
        <label className={label}>按指标降序排列
          <select className={field} value={filters.metric} onChange={e=>set({metric:e.target.value as ResourceFilters["metric"],minimum:""})}>
            <option value="">团队成果优先</option>
            {Object.entries(metrics).map(([key,text])=>{
              const github = key==="stars" || key==="forks";
              if ((filters.platform && (filters.platform==="github") !== github) ||
                (filters.type && (filters.type==="repository") !== github) ||
                (key==="derivatives" && filters.type==="dataset")) return null;
              return <option key={key} value={key}>{text} · {github ? "GitHub" : "Hugging Face"}</option>;
            })}
          </select>
        </label>
        <label className={label}>{filters.metric ? metrics[filters.metric] : "指标"}最低值
          <input className={field+" disabled:opacity-60"} type="number" min="0" step="1"
            disabled={!filters.metric} placeholder={filters.metric ? "不限" : "请先选择指标"} value={filters.minimum}
            onChange={e=>set({minimum:e.target.value === "" ? "" : String(Math.max(0, Math.floor(Number(e.target.value))))})} />
        </label>
        <button type="button" className={action+" self-end"} onClick={()=>{setFilters(allResources);setWork("");}}>清除项目筛选</button>
      </div>
      {filters.metric && <p className={muted}>仅显示适用该指标的资源。{filters.metric==="derivatives" && "衍生模型按本次检索列出的数量排序。"}</p>}
      {!matching.length && <p className={muted}>{bundle.ecosystemRepos.length ? "当前条件下没有匹配的资源。" : "本次调研未取得可展示的项目指标。"}</p>}
      {pages > 1 && <nav className="flex flex-wrap items-center gap-2 text-xs" aria-label="开源资源分页">
        <span className="mr-auto">当前显示 {page*size+1}–{page*size+visible.length} 项</span>
        <button type="button" className={action+" disabled:opacity-40"} disabled={page===0} onClick={()=>setPage(page-1)}>上一页</button>
        <select className={field+" max-w-32"} aria-label="资源页码" value={page} onChange={e=>setPage(Number(e.target.value))}>
          {Array.from({length:pages},(_,i)=><option key={i} value={i}>第 {i+1} / {pages} 页</option>)}
        </select>
        <button type="button" className={action+" disabled:opacity-40"} disabled={page>=pages-1} onClick={()=>setPage(page+1)}>下一页</button>
      </nav>}
      <div className="grid min-w-0 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
        {visible.map(({repo,direct,evidence,related})=>{
          const github=repo.platform==="github";
          const search=repo.discovery==="search";
          const derivatives=repo.derivatives || [];
          const attrStyle =
            repo.attribution === "团队成果"
              ? { backgroundColor: "var(--highlight-bg)", color: "var(--status-active)" }
              : repo.attribution === "衍生项目"
                ? { backgroundColor: "var(--tint-success)", color: "var(--status-emerald)" }
                : { backgroundColor: "var(--tint-warning)", color: "var(--status-amber)" };
          return <article key={repo.url} className="flex min-w-0 flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs shadow-sm transition-shadow hover:shadow-md [overflow-wrap:anywhere]">
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold" style={attrStyle}>{repo.attribution}</span>
                <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px]" style={{ backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }}>
                  {github ? <GitHubLogo /> : <HuggingFaceLogo />}
                  <span>{github ? "GitHub" : "Hugging Face"} · {RESOURCE_TYPES[repo.resourceType]}</span>
                </span>
                <span className="ml-auto text-[11px]" style={{ color: "var(--text-muted)" }}>{search ? "平台补查" : "论文链接"}</span>
              </div>
              <h4 className="mt-2.5 text-sm font-semibold leading-snug" style={{ color: "var(--text-primary)" }}>
                {/^https?:\/\//i.test(repo.url)
                  ? <a href={repo.url} target="_blank" rel="noreferrer" className="inline-flex items-baseline gap-1 hover:underline">{repo.name}<ExternalLink className="inline h-3 w-3 shrink-0 opacity-60"/></a>
                  : repo.name}
              </h4>
              {repo.description && <p className={muted+" mt-1.5 line-clamp-3"} title={repo.description}>{repo.description}</p>}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center overflow-hidden rounded-lg border text-[11px]" style={{ borderColor: "var(--border-subtle)" }}>
                  <span className="inline-flex items-center gap-1 px-2 py-1 font-medium" style={{ backgroundColor: github ? "var(--tint-warning)" : "rgba(232,64,38,0.08)", color: github ? "var(--status-amber)" : "#c22e18" }}>
                    {github ? <Star className="h-3 w-3" /> : <Heart className="h-3 w-3" />}
                    {github ? "Star" : "点赞"}
                  </span>
                  <span className="px-2 py-1 font-mono-tabular font-semibold" style={{ color: "var(--text-primary)" }}>
                    {repo.starsOrLikes.toLocaleString()}
                  </span>
                </span>
                <span className="inline-flex items-center overflow-hidden rounded-lg border text-[11px]" style={{ borderColor: "var(--border-subtle)" }}>
                  <span className="inline-flex items-center gap-1 px-2 py-1 font-medium" style={{ backgroundColor: github ? "var(--highlight-bg)" : "var(--tint-success)", color: github ? "var(--status-active)" : "var(--status-emerald)" }}>
                    {github ? <GitFork className="h-3 w-3" /> : <Download className="h-3 w-3" />}
                    {github ? "Fork" : "下载量"}
                  </span>
                  <span className="px-2 py-1 font-mono-tabular font-semibold" style={{ color: "var(--text-primary)" }}>
                    {repo.forksOrDownloads.toLocaleString()}
                  </span>
                </span>
                {repo.resourceType==="model" && (
                  <span className="rounded-lg border px-2 py-1 text-[11px]" style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }}>
                    {repo.derivativesChecked
                      ? "衍生模型 " + derivatives.length + (repo.derivativesTruncated ? "+" : "")
                      : "衍生模型待核查"}
                  </span>
                )}
              </div>
              {repo.matchBasis && <p className={muted+" mt-2.5"}>{repo.matchBasis}</p>}
              <details className="mt-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2">
                <summary className="cursor-pointer font-medium" style={{ color: "var(--status-active)" }}>查看归属依据</summary>
                <blockquote className="my-2 rounded-r-md border-l-2 border-[var(--status-active)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-serif text-xs leading-relaxed" style={{ color: "var(--text-primary)" }}>
                  {repo.attributionQuote}
                </blockquote>
                {/^https:\/\//.test(repo.attributionSource) && <a className="inline-flex items-center gap-1 underline" href={repo.attributionSource}
                  target="_blank" rel="noreferrer">回查来源<ExternalLink className="h-3 w-3" /></a>}
              </details>
            </div>
            <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
              {(direct.length > 0 || evidence.length > 0) && <div className="flex flex-wrap items-center gap-1.5">
                <span style={{ color: "var(--text-muted)" }}>正文来源</span> {[...direct,...evidence].map(sourceButton)}
              </div>}
              {related.some(id=>!direct.includes(id)) && <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span style={{ color: "var(--text-muted)" }}>关联代表作</span> {related.filter(id=>!direct.includes(id)).map(sourceButton)}
              </div>}
              {derivatives.length > 0 && <details className="mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5">
                <summary className="cursor-pointer font-medium">查看衍生模型（{derivatives.length}{repo.derivativesTruncated ? "+" : ""}）</summary>
                <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
                  {derivatives.map(id=><li key={id}><a href={"https://huggingface.co/"+id} target="_blank" rel="noreferrer" className="underline">{id}</a></li>)}
                </ul>
              </details>}
              {repo.checkedAt && <p className="mt-2 text-[11px]" style={{ color: "var(--text-muted)" }}>查询时间 {repo.checkedAt.replace("T"," ")}</p>}
            </div>
          </article>;
        })}
      </div>
      {!!bundle.excludedProjects?.length && <details className={muted}>
        <summary className="cursor-pointer">未计入影响力的资源 · {bundle.excludedProjects.length} 项</summary>
        <ul className="mt-2 max-h-56 overflow-auto [overflow-wrap:anywhere]">
          {[...bundle.excludedProjects].sort((a,b)=>Number(b.attribution==="上游依赖")-Number(a.attribution==="上游依赖"))
            .map((m,i)=><li className="border-t border-[var(--border-subtle)] py-2" key={i}>
              <strong>{m.attribution || "待核实"} · {m.name}</strong>　{m.match_basis}
              {m.attribution_quote && <blockquote>{m.attribution_quote}</blockquote>}
            </li>)}
        </ul>
      </details>}
    </section>
  );
}

export function ResultExplorer({bundle, theme}: {bundle: InvestigationBundle;theme:"dark"|"light"}) {
  const [filters,setFilters]=useState(allEvidence);
  useEffect(()=>setFilters(allEvidence),[bundle]);
  const setWork=(paper:string)=>setFilters(prev=>({...prev,paper}));
  const scope=useMemo(()=>filterEvidence(bundle,filters),[bundle,filters]);
  const all=[...bundle.evidenceItems,...bundle.filteredItems];
  const scholars=[...new Set(all.flatMap(r=>r.verified_scholars.map(a=>a.name)))].sort();
  const followups = bundle.globalDecisions?.filter(t=>t.step==="追踪引用线索") ?? [];
  const stop = bundle.globalDecisions?.find(t=>t.step==="结束追加核查");
  return <>
    {stop && !scope.scoped && <section className="dela-card p-4 text-sm">
      <h3 className="font-semibold">追踪引用线索</h3>
      <p className={muted}>{stop.outcome}。{stop.reason}。</p>
      {followups.map(t=>{
        const row = all.find(r=>r.evidence_id===t.outcome);
        if (!row) return null;
        return <div key={t.outcome} className="mt-3 border-t border-[var(--border-subtle)] pt-3">
          从 <button className="underline" onClick={()=>openSource(t.trigger)}>{t.trigger}</button> 追踪至{" "}
          <button className="underline" onClick={()=>openSource(t.outcome)}>{t.outcome}</button>
          <strong> · {row.valid_citation && row.citation_intent ? INTENT_ZH[row.citation_intent] : "未完成核查"}</strong>
          <p className={muted}>{row.citing_paper_title} · {t.reason}</p>
        </div>;
      })}
    </section>}
    <div id="evidence-filters" className="dela-card flex min-w-0 scroll-mt-20 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">证据筛选</h3>
        <a className="text-xs underline" href="#section-constellation">查看引用关系图</a>
        <a className="text-xs underline" href="#section-resources">查看开源资源</a>
        <span role="status" className="ml-auto text-sm">显示 {scope.visible.length} / {all.length} 条记录</span>
        <button type="button" className={action} onClick={()=>setFilters(allEvidence)}>清除证据筛选</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className={label}>检索证据
          <input type="search" className={field} value={filters.term} placeholder="编号、作者、题名或引文"
            onChange={e=>setFilters({...filters,term:e.target.value})}/>
        </label>
        <PaperSelect title="选择代表作" papers={bundle.representativePapers} value={filters.paper} change={setWork}/>
        <label className={label}>引用用途
          <select className={field} value={filters.intent} onChange={e=>setFilters({...filters,intent:e.target.value})}>
            <option value="">全部用途</option>
            {Object.entries(INTENT_ZH).filter(([code])=>code!=="FULLTEXT_UNAVAILABLE").map(([code,text])=>
              <option key={code} value={code}>{text}</option>)}
          </select>
        </label>
        <label className={label}>核查状态
          <select className={field} value={filters.status} onChange={e=>setFilters({...filters,status:e.target.value})}>
            <option value="">全部状态</option>
            {Object.entries(statuses).map(([code,text])=><option key={code} value={code}>{text}</option>)}
          </select>
        </label>
        <label className={label}>作者头衔核验
          <select className={field} value={filters.credential} onChange={e=>setFilters({...filters,credential:e.target.value})}>
            <option value="">全部作者</option><option value="any">已核实头衔</option>
            {scholars.map(name=><option key={name}>{name}</option>)}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {scope.counts.map(({value,label,count})=>{
          const active=filters.group===value;
          return <button type="button" key={value} aria-pressed={active} onClick={()=>setFilters({...filters,group:value})}
            className="flex flex-col rounded-xl border p-3 text-left text-xs"
            style={{backgroundColor:active?"var(--highlight-bg)":"var(--bg-elevated)",borderColor:active?"var(--status-active)":"var(--border-subtle)"}}>
            {label}<span className="mt-1 font-mono-tabular text-xl font-semibold">{count}</span>
          </button>;
        })}
      </div>
      <p className={muted}>筛选会同步更新证据、漏斗图、引用关系及关联资源。下载报告和导出审计文件保留完整调研范围。</p>
    </div>
    {scope.visible.length ? <AuditReportView bundle={scope.view} scope={scope.scoped} allPapers={bundle.representativePapers}/>
      : <p className={muted}>没有匹配的证据，请调整筛选条件。</p>}
    <section id="section-constellation" className="flex min-w-0 scroll-mt-20 flex-col gap-3">
      <h2 className="text-lg font-semibold">三、引用关系与开源资源</h2>
      {scope.visible.length > 0 && <ImpactConstellation bundle={scope.view} theme={theme} allPapers={bundle.representativePapers} scoped={scope.scoped}/>}
      <ResourceExplorer bundle={bundle} scope={scope} work={filters.paper} setWork={setWork} clearEvidence={()=>setFilters(allEvidence)}/>
    </section>
  </>;
}
