import re
from collections import Counter
from dataclasses import dataclass

from scholar_agent.agent.credentials import identity, reviewed_sources
from scholar_agent.clients.arxiv_client import _normalize_title
from scholar_agent.models import DecisionTraceEntry, EvidenceRecord, PaperMetadata


@dataclass(frozen=True)
class Lead:
    target: PaperMetadata
    paper: PaperMetadata
    source: EvidenceRecord
    signals: tuple[str, ...]
    priority: tuple


def phrases(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9]+", text.casefold())
    return {" ".join(pair) for pair in zip(words, words[1:])
            if all(len(w) >= 4 and w.isalpha() and w not in {
                "with", "from", "than", "that", "this", "these", "which", "have", "their",
                "using", "based", "model", "models", "method", "methods", "training", "results",
            } for w in pair)}


def next_lead(targets, candidates, records, visits, prefer_open):
    seen = {r.citing_paper_id for r in records}
    titles = {_normalize_title(r.citing_paper_title) for r in records}
    sources = reviewed_sources()
    leads = []
    for target in targets:
        seeds = [r for r in records if r.target_paper_id == target.paper_id and r.valid_citation
                 and (r.include_in_positive_summary or r.verified_scholars)]
        if not seeds:
            continue
        pool = candidates[target.paper_id]
        vocabulary = {p.paper_id: phrases(p.title + " " + p.abstract) for p in pool}
        frequency = Counter(term for terms in vocabulary.values() for term in terms)
        name = target.title.partition(":")[0].strip()
        for p in pool:
            if p.paper_id in seen or _normalize_title(p.title) in titles:
                continue
            text = p.title + " " + p.abstract
            explicit = len(name) >= 5 and name.casefold() in text.casefold()
            matches = [a.name for a in p.authors if identity(a) in sources]
            for seed in seeds:
                shared = sorted({a.name for a in p.authors for b in seed.citing_authors
                                 if a.author_id and a.author_id == b.author_id})
                terms = sorted((t for t in phrases(seed.verbatim_quote) & vocabulary[p.paper_id]
                                if frequency[t] <= max(2, len(pool) // 5)), key=lambda t: (frequency[t], t))
                signals = []
                if explicit:
                    signals.append(f"题名或摘要提到 {name}")
                if shared:
                    signals.append("与已读论文有共同作者 " + "、".join(shared[:2]))
                if terms:
                    signals.append("与已读短引共享技术用语 " + "、".join(terms[:2]))
                if matches:
                    signals.append("署名与已核验学者匹配 " + "、".join(matches[:2]))
                if p.is_influential:
                    signals.append("数据库标记为重要引用")
                if signals:
                    priority = (prefer_open and bool(p.oa_pdf_url or p.arxiv_id or p.alternate_pdf_urls),
                                explicit, bool(matches), p.is_influential, bool(terms), -visits[target.paper_id],
                                len(terms), len(shared), seed.include_in_positive_summary, p.selection_score)
                    leads.append(Lead(target, p, seed, tuple(signals), priority))
    return max(leads, key=lambda item: item.priority, default=None)


def investigation_batches(targets, candidates, records, query, usage, traces):
    for target in targets:
        yield target, candidates[target.paper_id], None
    if not query.followup_limit:
        return
    visits = Counter()
    stale = 0
    start = len(records)
    reason = "达到追加核查篇数上限"
    for _ in range(query.followup_limit):
        if usage.model_budget and usage.model_calls + 2 >= usage.model_budget:
            reason = "剩余请求不足以同时安排初审、独立复核和终审"
            break
        if stale >= 2:
            reason = "最近两篇已完成分类的论文均未新增正向证据"
            break
        lead = next_lead(targets, candidates, records, visits, query.prefer_open_access)
        if not lead:
            reason = "剩余候选中未发现有明确追踪线索的新论文"
            break
        before = len(records)
        yield lead.target, [lead.paper], lead
        if len(records) != before + 1 or records[-1].citing_paper_id != lead.paper.paper_id:
            raise ValueError("追加核查记录与所选候选不一致")
        row = records[-1]
        visits[lead.target.paper_id] += 1
        if row.valid_citation:
            stale = 0 if row.include_in_positive_summary else stale + 1
    added = records[start:]
    traces.append(DecisionTraceEntry(
        step="结束追加核查", trigger=f"追加上限 {query.followup_limit} 篇", action="停止选取候选，汇总正文证据",
        reason=reason, outcome=f"追加核查 {len(added)} 篇，完成分类 {sum(r.valid_citation for r in added)} 篇，"
        f"新增正向证据 {sum(r.include_in_positive_summary for r in added)} 条",
    ))
