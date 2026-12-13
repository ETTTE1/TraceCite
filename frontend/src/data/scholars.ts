import type { InvestigationBundle, InvestigationQuery, ResourceType, EcosystemScope, ScholarProfile } from "../types/audit";
import presets from "../../../scholar_agent/presets.json";

export const RESOURCE_TYPES: Record<ResourceType, string> = {repository:"代码仓库",model:"模型",dataset:"数据集"};
export const SCOPES: Record<EcosystemScope, string> = {
  all: "全部论文链接和平台补查",
  representatives: "代表作链接和平台补查",
  positive: "仅正向引用论文链接",
  papers: "仅全部论文链接",
};
export const ecosystemDefaults: Pick<InvestigationQuery,"ecosystem_types"|"ecosystem_scope"|"ecosystem_search_limit"> = {
  ecosystem_types: ["repository","model","dataset"],
  ecosystem_scope: "all",
  ecosystem_search_limit: 12,
};
type Preset = InvestigationQuery & Pick<ScholarProfile, "id" | "zhName" | "lab">;
export const PRESET_SCHOLARS = presets.map(p => ({...ecosystemDefaults, ...p})) as Preset[];

export function scholarName(s: Pick<ScholarProfile, "name" | "zhName">): string {
  return s.zhName && s.zhName !== s.name ? s.zhName + " (" + s.name + ")" : s.name;
}

export function parseIdentity(value: string) {
  const [label, ...parts] = value.split("·").map(t => t.trim());
  const alias = label.match(/^(.+?)\s*[（(]([^()（）]+)[）)]$/);
  const name = alias?.[2].trim() || label;
  const affiliation = parts.join(" · ");
  const preset = PRESET_SCHOLARS.find(s =>
    (s.zhName === name || s.name.toLowerCase() === name.toLowerCase()) &&
    (!alias || alias[1].trim() === s.zhName) &&
    (!parts.length || s.affiliation.toLowerCase() === affiliation.toLowerCase())
  );
  return {
    name: preset?.name || name,
    affiliation: preset?.affiliation || affiliation,
    preset,
  };
}

export function profileFromQuery(query: InvestigationQuery): ScholarProfile {
  const preset = PRESET_SCHOLARS.find(s => s.name === query.name && s.affiliation === query.affiliation);
  return {
    id: preset?.id || "custom",
    name: query.name,
    zhName: preset?.zhName || query.name,
    affiliation: query.affiliation,
    lab: preset?.lab || "",
    orcid: query.orcid,
    homepageUrl: query.homepage_url,
    focusTopics: query.focus_topics,
    budget: {
      yearFrom: query.year_from,
      yearTo: query.year_to,
      maxRepresentativePapers: query.max_representative_papers,
      maxCitingPerWork: query.max_citing_papers_per_work,
      maxModelRequests: query.model_budget ?? 0,
    },
  };
}

export function queryFromProfile(profile: ScholarProfile): InvestigationQuery {
  return {
    ...ecosystemDefaults,
    name: profile.name,
    affiliation: profile.affiliation,
    author_id: "",
    sources: ["OpenAlex", "arXiv"],
    rep_selection_rule: "总被引次数优先",
    cite_selection_rule: "影响力引用与高被引优先",
    later_years_only: true,
    prefer_open_access: true,
    watch_scholars: [],
    orcid: profile.orcid || "",
    homepage_url: profile.homepageUrl,
    focus_topics: profile.focusTopics,
    title_terms: [],
    year_from: profile.budget.yearFrom,
    year_to: profile.budget.yearTo,
    max_representative_papers: profile.budget.maxRepresentativePapers,
    max_citing_papers_per_work: profile.budget.maxCitingPerWork,
    model_budget: profile.budget.maxModelRequests ?? 0,
  };
}

export function listTerms(value: string) {
  return [...new Set(value.split(/[,，、]/).map(s => s.trim()).filter(Boolean))];
}

export function validModelBudget(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 500;
}

export function validateQuery(query: InvestigationQuery): string {
  if (!query.name || !query.affiliation || /[/\\]/.test(query.name))
    return "请按“学者姓名 · 所属机构”填写搜索内容。";
  if (![query.year_from, query.year_to].every(y => Number.isInteger(y) && y >= 1800 && y <= 2100)
      || query.year_from > query.year_to)
    return "请填写 1800 至 2100 年之间的年份，起始年份不能晚于结束年份。";
  const reps = query.max_representative_papers;
  const cites = query.max_citing_papers_per_work;
  if (!Number.isInteger(reps) || reps < 1 || reps > 15 || !Number.isInteger(cites) || cites < 1 || cites > 30)
    return "代表作篇数应为 1 至 15，每篇有效引用目标应为 1 至 30。";
  if (!validModelBudget(query.model_budget ?? 0))
    return "模型请求总上限应为 0 至 500 的整数。";
  const extra = query.followup_limit ?? 0;
  if (!Number.isInteger(extra) || extra < 0 || extra > 30 || (extra && isValidationQuery(query)))
    return "追加核查上限为 0 至 30 篇，独立验证集使用固定样本。";
  if (!query.sources.includes("OpenAlex") && !query.sources.includes("Semantic Scholar"))
    return "请至少选择 OpenAlex 或 Semantic Scholar 中的一项来检索引用关系。";
  if (!query.ecosystem_types.length || query.ecosystem_types.some(type => !Object.hasOwn(RESOURCE_TYPES, type)))
    return "请至少选择一种开源资源。";
  if (!Object.hasOwn(SCOPES, query.ecosystem_scope)) return "请选择开源资源来源。";
  if (!Number.isInteger(query.ecosystem_search_limit) || query.ecosystem_search_limit < 0 || query.ecosystem_search_limit > 30)
    return "每篇代表作的每类平台补查候选数应为 0 至 30。";
  if (query.author_id) {
    const source = query.author_id.startsWith("A") ? "OpenAlex" : "Semantic Scholar";
    if (!query.sources.includes(source)) return "请启用作者编号对应的来源 " + source + "。";
  }
  return "";
}

export function streamParameters(q: InvestigationQuery, useMcp = false): URLSearchParams {
  const budget = q.model_budget ?? 0;
  if (!validModelBudget(budget)) throw new RangeError("模型请求总上限应为 0 至 500 的整数。");
  return new URLSearchParams({
    name: q.name, affiliation: q.affiliation, author_id: q.author_id,
    orcid: q.orcid, homepage_url: q.homepage_url,
    year_from: String(q.year_from), year_to: String(q.year_to),
    max_reps: String(q.max_representative_papers), max_cites: String(q.max_citing_papers_per_work),
    ...(budget > 0 ? {model_budget: String(budget)} : {}),
    ...(q.followup_limit ? {followup_limit: String(q.followup_limit)} : {}),
    sources: q.sources.join(","), rep_rule: q.rep_selection_rule, cite_rule: q.cite_selection_rule,
    focus_topics: q.focus_topics.join(","), title_terms: q.title_terms.join(","),
    later_years_only: String(q.later_years_only), prefer_open_access: String(q.prefer_open_access),
    watch_scholars: q.watch_scholars.join(","), use_mcp: String(useMcp), use_llm: "true",
    ecosystem_types: q.ecosystem_types.join(","),
    ecosystem_scope: q.ecosystem_scope,
    ecosystem_search_limit: String(q.ecosystem_search_limit),
  });
}

export function isValidationQuery(query?: InvestigationQuery) {
  return !!query?.candidate_ids && Object.keys(query.candidate_ids).length > 0;
}

export function matchingPreset(query: InvestigationQuery) {
  if (isValidationQuery(query)) return undefined;
  const signature = (q: InvestigationQuery) =>
    streamParameters({ ...q, sources: [...q.sources].sort(), ecosystem_types: [...q.ecosystem_types].sort() }).toString();
  const params = signature(query);
  return PRESET_SCHOLARS.find(preset => signature(preset) === params);
}

export function createEmptyBundle(scholar: ScholarProfile): InvestigationBundle {
  return {
    scholar,
    representativePapers: [],
    coverage: {
      totalPublications: 0,
      representativePapers: 0,
      candidateCitations: 0,
      candidateAttempts: 0,
      internalCitationsExcluded: 0,
      targetValidCitations:
        scholar.budget.maxRepresentativePapers * scholar.budget.maxCitingPerWork,
      fulltextFetched: 0,
      filteredBackgroundOrBaseline: 0,
      dataReuseOnly: 0,
      fulltextUnavailable: 0,
      positiveImpactVerified: 0,
    },
    workflowEvents: [],
    evidenceItems: [],
    filteredItems: [],
    ecosystemRepos: [],
  };
}
