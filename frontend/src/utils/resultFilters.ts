import type { EcosystemRepo, EvidenceItem, FilteredItem, InvestigationBundle } from "../types/audit";

type Evidence = EvidenceItem | FilteredItem;
export const groups = {
  all: "全部核查",
  classified: "完成分类",
  parsed: "正文解析成功",
  positive: "正向证据",
  filtered: "已核查并过滤",
  pending: "未完成核查",
};
export const statuses = {
  VERIFIED: "已核实",
  UNAVAILABLE: "无全文",
  ANCHOR_MISSING: "未定位引用",
  PARSE_FAILED: "解析失败",
  ANALYSIS_FAILED: "分析未完成",
};
export type EvidenceFilters = {
  group: keyof typeof groups;
  paper: string;
  term: string;
  intent: string;
  status: string;
  credential: string;
};
export const allEvidence: EvidenceFilters = {
  group: "all", paper: "", term: "", intent: "", status: "", credential: "",
};

function statusOf(row: Evidence) {
  return "check_status" in row ? row.check_status : "VERIFIED";
}

function matchesGroup(row: Evidence, group: EvidenceFilters["group"]) {
  switch (group) {
    case "classified": return row.valid_citation;
    case "parsed": return ["VERIFIED", "ANCHOR_MISSING", "ANALYSIS_FAILED"].includes(statusOf(row));
    case "positive": return "include_in_positive_summary" in row && row.include_in_positive_summary;
    case "filtered": return "filter_reason" in row && row.valid_citation;
    case "pending": return !row.valid_citation;
    case "all": return true;
  }
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase().trim();

export function filterEvidence(bundle: InvestigationBundle, filters: EvidenceFilters) {
  const term = normalize(filters.term);
  const matches = (row: Evidence) => {
    if (filters.paper && filters.paper !== row.target_paper_id) return false;
    if (filters.intent && filters.intent !== row.citation_intent) return false;
    if (filters.status && filters.status !== statusOf(row)) return false;
    if (filters.credential && !row.verified_scholars.some(a =>
      filters.credential === "any" || filters.credential === a.name)) return false;
    if (!term) return true;
    const content = [row.evidence_id, row.target_paper_title, row.citing_paper_title, row.citing_team,
      row.citing_paper_year, row.citing_venue, row.section_location, row.verbatim_quote,
      ...row.citing_authors.flatMap(a => [a.name, a.affiliation]),
      ...row.verified_scholars.flatMap(a => [a.name, a.affiliation, a.credential])];
    return normalize(content.join(" ")).includes(term);
  };
  const positive = bundle.evidenceItems.filter(matches);
  const remaining = bundle.filteredItems.filter(matches);
  const rows = [...positive, ...remaining];
  const counts = (Object.keys(groups) as EvidenceFilters["group"][]).map(value => ({
    value, label: groups[value], count: rows.filter(r => matchesGroup(r, value)).length,
  }));
  const evidenceItems = positive.filter(r => matchesGroup(r, filters.group));
  const filteredItems = remaining.filter(r => matchesGroup(r, filters.group));
  const visible = [...evidenceItems,...filteredItems];
  const limited = Boolean(term || filters.intent || filters.credential || filters.status || filters.group !== "all");
  const scoped = limited || Boolean(filters.paper);
  const targets = new Set(visible.map(r => r.target_paper_id));
  const view: InvestigationBundle = scoped ? {
    ...bundle, evidenceItems, filteredItems,
    representativePapers: bundle.representativePapers.filter(p => targets.has(p.paper_id)),
    coverage: {
      ...bundle.coverage,
      candidateAttempts: visible.length,
      candidateCitations: visible.filter(r => r.valid_citation).length,
      positiveImpactVerified: evidenceItems.length,
      fulltextFetched: visible.filter(r => matchesGroup(r, "parsed")).length,
      fulltextUnavailable: filteredItems.filter(r => r.check_status === "UNAVAILABLE").length,
      dataReuseOnly: filteredItems.filter(r => r.citation_intent === "DATA_RESOURCE_REUSE").length,
      filteredBackgroundOrBaseline: filteredItems.filter(r =>
        r.citation_intent === "BASELINE_COMPARISON" || r.citation_intent === "BACKGROUND_MENTION").length,
    },
  } : bundle;
  return {view, counts, scoped, limited, visible};
}

export const metrics = {
  stars: "Star", forks: "Fork", downloads: "下载量", likes: "点赞数", derivatives: "已查得衍生模型数",
};
export type ResourceFilters = {
  attribution: string;
  platform: string;
  type: string;
  source: string;
  name: string;
  metric: keyof typeof metrics | "";
  minimum: string;
};
export const allResources: ResourceFilters = {
  platform: "", type: "", source: "", name: "", metric: "", minimum: "", attribution: "",
};

export function metricValue(repo: EcosystemRepo, metric: ResourceFilters["metric"]) {
  const github = repo.platform === "github";
  switch (metric) {
    case "stars": return github ? repo.starsOrLikes : null;
    case "forks": return github ? repo.forksOrDownloads : null;
    case "downloads": return !github ? repo.forksOrDownloads : null;
    case "likes": return !github ? repo.starsOrLikes : null;
    case "derivatives": return repo.resourceType === "model" && repo.derivativesChecked ? repo.derivatives?.length ?? 0 : null;
    default: return 0;
  }
}

export function filterResources(bundle: InvestigationBundle, scope: ReturnType<typeof filterEvidence>,
                                paper: string, filters: ResourceFilters) {
  const visible = new Set(scope.visible.map(row => row.evidence_id));
  const positive = new Set(scope.view.evidenceItems.map(row => row.evidence_id));
  const paperIds = new Set(bundle.representativePapers.map(p => p.paper_id));
  const term = normalize(filters.name);
  const matches = [];
  for (const repo of bundle.ecosystemRepos) {
    if (filters.attribution && filters.attribution !== repo.attribution) continue;
    if (filters.platform && filters.platform !== repo.platform) continue;
    if (filters.type && filters.type !== repo.resourceType) continue;
    if (term && !normalize(repo.name).includes(term)) continue;
    const value = metricValue(repo, filters.metric);
    if (value === null || (filters.metric && value < Number(filters.minimum))) continue;
    const search = repo.discovery === "search";
    const sources = search ? [] : repo.sourcePapers || [];
    const direct = sources.filter(id => paperIds.has(id) && (!paper || paper === id));
    const evidence = sources.filter(id => visible.has(id));
    const related = (repo.relatedPaperIds || []).filter(id => paperIds.has(id) && (!paper || paper === id));
    if (scope.limited && !evidence.length) continue;
    if (paper && !related.length) continue;
    if (filters.source === "search" && !search) continue;
    if (filters.source === "papers" && !sources.length) continue;
    if (filters.source === "representatives" && !direct.length) continue;
    if (filters.source === "citations" && !evidence.length) continue;
    if (filters.source === "positive" && !evidence.some(id => positive.has(id))) continue;
    matches.push({repo, direct, evidence, related, value});
  }
  return filters.metric ? matches.sort((a,b) => b.value - a.value) : matches;
}
