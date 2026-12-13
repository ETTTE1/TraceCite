import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict

from scholar_agent.agent.llm import BudgetExhausted, LLMClient
from scholar_agent.clients.ecosystem import compact, decision


PROMPT = Path(__file__).parents[1] / "prompts" / "attribution.txt"
ORDER = ("团队成果", "衍生项目", "外部采用")
ACTION = re.compile(
    r"implement|\bport(?:ed|ing)?\b|fine.?tun|based on|built (?:on|with)|powered by|\buses?\b|"
    r"using|inference|convert|adapted|微调|移植|采用|基于|实现|ด้วยโมเดล", re.I
)
DERIVATION = re.compile(
    r"\b(?:implementation|reimplementation|port)\s+of\b|fine[ -]?tun|(?:convert|port)ed (?:to|from)|移植|微调|重新实现", re.I
)


class Finding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: int
    category: Literal["团队成果", "衍生项目", "外部采用", "上游依赖", "待核实"]
    excerpt: int
    reason: str


class Review(BaseModel):
    model_config = ConfigDict(extra="forbid")
    findings: list[Finding]


def review_batch(client, settings, tasks, traces):
    prompt = PROMPT.read_text(encoding="utf-8")
    payload = json.dumps(tasks, ensure_ascii=False)
    key = json.dumps([settings.openai_base_url, settings.route("audit"), prompt, payload, Review.model_json_schema()])
    saved = client.cache.get_json("resource_review", key)
    if saved:
        return Review.model_validate(saved["review"]).findings
    llm = LLMClient(settings)
    try:
        review = llm.complete_json(prompt, payload, Review)
    except BudgetExhausted as error:
        traces.append(decision("开源项目归属", "停止模型核查", str(error), "保留未核实线索"))
        return []
    finally:
        llm.client.close()
    if [row.id for row in review.findings] != [task["id"] for task in tasks]:
        raise ValueError("开源项目核查结果编号与输入不一致")
    client.cache.set_json("resource_review", key, {
        "model": settings.route_label("audit"), "prompt": prompt, "tasks": tasks,
        "review": review.model_dump(),
    })
    return review.findings


def paper_excerpts(document, slug):
    if not document:
        return []
    terms = {compact(slug), compact(slug.split("/")[-1])}
    lines = []
    for section in document.sections:
        for paragraph in section.paragraphs:
            for sentence in re.split(r"(?<=[.!?。])\s+", paragraph):
                if "https://" in sentence or len(sentence) < 24:
                    continue
                if any(len(t) >= 4 and t in compact(sentence) for t in terms):
                    lines.append(f"{section.section_title} · {sentence[:350]}")
    return lines[:3]


def project_mentions(paper, text):
    title, sep, _ = paper.title.partition(":")
    short = compact(title)
    return (compact(paper.title) in compact(text)
            or bool(paper.arxiv_id and paper.arxiv_id.split("v")[0] in text)
            or bool(sep and len(short) >= 4 and short in compact(text)))


def official(paper, metric, readme):
    description = metric.description
    if not re.search(r"\bofficial\b", description, re.I) or compact(paper.title) not in compact(description):
        return False
    if re.search(r"\b(?:not|non|unofficial|fork)\b", description.partition('"')[0], re.I):
        return False
    identifier = paper.arxiv_id.split("v")[0] or paper.doi
    text = compact(readme)
    return bool(identifier and identifier in readme and any(
        compact(author.name) in text or compact(" ".join(reversed(author.name.split()))) in text
        for author in paper.authors if len(author.name.split()) >= 2
    ))


def audit_projects(client, metrics, papers, records, documents, settings, traces):
    targets = {p.paper_id: p for p in papers}
    positive = {r.evidence_id: r for r in records if r.include_in_positive_summary}
    candidates = []
    for m in metrics:
        if m.platform != "github":
            continue
        if any(project_mentions(p, m.name + " " + m.description) for p in papers) or any(
            ref in positive and compact(positive[ref].citing_paper_title) in compact(m.description)
            for ref in m.source_papers
        ):
            candidates.append(m)
    with ThreadPoolExecutor(max_workers=4) as pool:
        readmes = dict(zip([m.url for m in candidates], pool.map(lambda m: client.readme(m, traces), candidates), strict=True))

    def assign(m, paper, role, source, quote, why):
        m.attribution = role
        m.related_paper_ids = [paper.paper_id]
        m.attribution_source = source
        m.attribution_quote = quote
        m.match_basis = why

    for m in candidates:
        for paper in papers:
            if official(paper, m, readmes[m.url]):
                assign(m, paper, "团队成果", m.url, m.description,
                       "仓库声明为该论文官方实现，README 中的论文编号和作者署名相符")
                break
    repos = [m for m in candidates if m.attribution == "团队成果"]
    for m in metrics:
        if m.platform != "huggingface":
            continue
        for repo in repos:
            paper = targets[repo.related_paper_ids[0]]
            if m.name.casefold() != repo.name.casefold() or paper.paper_id not in m.related_paper_ids:
                continue
            line = next((line for line in readmes[repo.url].splitlines()
                         if re.search(re.escape(m.url) + r"(?=[)/#?\s]|$)", line)), "")
            if line and paper.arxiv_id and f"arXiv:{paper.arxiv_id.split('v')[0]}" in m.match_basis:
                assign(m, paper, "团队成果", repo.url + "#readme", line[:360],
                       "官方仓库链接至同名发布页，模型卡的论文编号与代表作相符")
                break

    parents = [m for m in metrics if m.attribution == "团队成果" and m.resource_type == "model"]
    tasks = []
    for i, m in enumerate(metrics):
        if m.attribution == "团队成果":
            continue
        parent = next((p for p in parents if m.resource_type == "model" and m.name in p.derivatives), None)
        if parent:
            assign(m, targets[parent.related_paper_ids[0]], "衍生项目", m.url,
                   f"base_model: {parent.name}", "Hugging Face 的基础模型字段指向团队发布的模型")
            continue
        # 项目中提到代表作与代表作中提到项目，证据方向相反。
        for p in papers:
            text = readmes.get(m.url, "")
            excerpts = [line.strip() for line in text.splitlines()
                        if len(line) <= 1000 and ACTION.search(line) and project_mentions(p, line)][:5]
            if excerpts:
                choices = ["外部采用"]
                if any(DERIVATION.search(line) for line in excerpts):
                    choices.insert(0, "衍生项目")
                source = m.url + "#readme"
            elif p.paper_id in m.source_papers:
                excerpts = paper_excerpts(documents.get(p.paper_id), m.name)
                choices = ["上游依赖"]
                source = p.oa_pdf_url or p.landing_url
            if not excerpts:
                continue
            tasks.append(dict(id=len(tasks), paper=p.title, project=m.name, source=source,
                              choices=choices + ["待核实"], excerpts=excerpts, index=i, target=p.paper_id))
    if settings:
        for start in range(0, len(tasks), 12):
            batch = tasks[start:start + 12]
            findings = review_batch(client, settings, batch, traces)
            if not findings:
                break
            for row in findings:
                task = tasks[row.id]
                m = metrics[task["index"]]
                if row.category == "待核实":
                    if m.attribution == "待核实":
                        m.match_basis = row.reason
                    continue
                if row.category not in task["choices"]:
                    continue
                if not 0 <= row.excerpt < len(task["excerpts"]):
                    continue
                quote = task["excerpts"][row.excerpt]
                if row.category == "衍生项目" and not DERIVATION.search(quote):
                    continue
                if m.attribution == "待核实":
                    assign(m, targets[task["target"]], row.category, task["source"], quote, row.reason)
    selected = sorted((m for m in metrics if m.attribution in ORDER), key=lambda m: ORDER.index(m.attribution))
    excluded = [m for m in metrics if m.attribution not in ORDER]
    for m in metrics:
        if m.attribution != "待核实":
            traces.append(decision(m.name, "核验成果归属与使用方向", m.match_basis, m.attribution))
    traces.append(decision(f"核查 {len(metrics)} 项开源候选", "按代表作归属筛选",
                           "项目热度、论文链接和同名匹配仅用于发现线索",
                           f"团队成果 {sum(m.attribution == '团队成果' for m in selected)} 项，"
                           f"衍生与外部采用 {sum(m.attribution != '团队成果' for m in selected)} 项，"
                           f"排除或待核实 {len(excluded)} 项"))
    return selected, excluded
