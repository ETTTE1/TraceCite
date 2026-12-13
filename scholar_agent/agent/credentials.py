import asyncio
import json
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx
from agno.exceptions import AgnoError
from bs4 import BeautifulSoup
from pydantic import BaseModel, Field, TypeAdapter

from scholar_agent.clients.academic_search import academic_url, search_academic_pages
from scholar_agent.agent.llm import BudgetExhausted, completed_content, reserve_request
from scholar_agent.clients.cache import LocalCache
from scholar_agent.clients.honors import verify_high_impact_scholar
from scholar_agent.models import AuthorInfo, DecisionTraceEntry, EvidenceRecord, ScholarCredential
from scholar_agent.prompts import render_prompt


HIGH = {
    **{f"{org}_FELLOW": f"{org} Fellow" for org in ("IEEE", "ACM", "ACL", "ISCA", "AAAI")},
    "ACADEMICIAN": "院士",
}
INSTRUCTIONS = render_prompt("credentials_instructions").splitlines()


class CredentialLead(BaseModel):
    index: int = Field(ge=0)
    credential: str
    url: str


class CredentialLeads(BaseModel):
    leads: list[CredentialLead]


def norm(value: str) -> str:
    return " ".join(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold()))


def identity(author: AuthorInfo | ScholarCredential) -> tuple[str, str]:
    return norm(author.name), norm(author.affiliation)


def institution_name(affiliation: str) -> str:
    return re.sub(r"\s+\((?:Japan|United States|China|Singapore|United Kingdom)\)$", "", affiliation)


@lru_cache(maxsize=1)
def reviewed_sources() -> dict[tuple[str, str], ScholarCredential]:
    path = Path(__file__).with_name("credential_sources.json")
    entries = TypeAdapter(list[ScholarCredential]).validate_json(path.read_bytes())
    for entry in entries:
        if entry.credential not in HIGH.values() or not entry.evidence or not academic_url(entry.source_url):
            raise ValueError(f"请检查 {entry.name} 的头衔与核验来源")
    return {identity(entry): entry for entry in entries}


def eligible_authors(authors: list[AuthorInfo], excluded_names: set[str], excluded_ids: set[str]) -> list[AuthorInfo]:
    names = {norm(name) for name in excluded_names}
    ids = {value.casefold() for value in excluded_ids if value}
    ranked = sorted(authors, key=lambda a: (not a.is_corresponding, a.position != "last", a.position != "first"))
    return [a for a in ranked if a.name and (a.affiliation or a.author_id.startswith("A")) and "待核验" not in a.affiliation
            and norm(a.name) not in names and a.author_id.casefold() not in ids]


def annotate(record: EvidenceRecord, authors: list[AuthorInfo], sources: dict[tuple[str, str], ScholarCredential]) -> None:
    matches = {}
    for author in authors if record.valid_citation else []:
        key = identity(author)
        if key in sources and key not in matches:
            role = "通讯作者" if author.is_corresponding else {"first": "第一作者", "last": "末位作者"}.get(author.position, "共同作者")
            matches[key] = sources[key].model_copy(update={"role": role})
    record.set_verified_scholars(list(matches.values()))


def credential_excerpt(name: str, credential: str, text: str) -> str:
    if credential not in HIGH or not norm(name):
        return ""
    if credential == "ACADEMICIAN":
        pattern = r"中国(?:科学院|工程院)院士|member of the (?:US |U\.S\. )?National Academy of (?:Sciences|Engineering)"
    else:
        org = credential.split("_")[0]
        pattern = rf"\b(?:{org} Fellow|Fellow of (?:the )?{org}|Fellow, {org})\b"
    person = re.compile(r"(?<![a-zA-Z0-9])" + r"[\s.‐‑-]+".join(map(re.escape, norm(name).split())) + r"(?![a-zA-Z0-9])", re.I)
    for sentence in re.split(r"(?<=[。！？;；])|(?<=[a-z]\.)\s+(?=[A-Z])|\n+", text):
        quote = " ".join(sentence.split())
        if len(quote) > 400:
            continue
        if re.search(r"\b(?:no|not|former|formerly|past|candidate|nominated|was(?! elected)|proposed|evaluation|committee|possibly|unverified)\b|未|曾任|候选|提名|并非|工作站|评审|拟任|可能|原任|前任", quote, re.I):
            continue
        for person_match in person.finditer(quote):
            for title_match in re.finditer(pattern, quote, re.I):
                if person_match.end() <= title_match.start():
                    bridge = quote[person_match.end():title_match.start()]
                    if re.fullmatch(
                        r"[\s,，:(（、：–—-]*(?:(?:is|has been|became|was elected|is currently|is also)\s+(?:an?\s+)?|"
                        r"(?:教授)?[，,]?(?:现任|现为|入选|当选|系|为)?(?:[\u4e00-\u9fff]{1,18}(?:大学|系))?)?[\s,，]*",
                        bridge, re.I,
                    ):
                        return quote
                elif title_match.end() <= person_match.start():
                    bridge = quote[title_match.end():person_match.start()]
                    if re.fullmatch(r"[\s:：,，-]*(?:Prof(?:essor)?\.? |Dr\.? )?", bridge, re.I):
                        return quote
    return ""


def check_lead(author: AuthorInfo, lead: CredentialLead, cache: LocalCache, tavily_key: str) -> ScholarCredential | None:
    if lead.credential not in HIGH:
        return None
    institution = institution_name(author.affiliation)
    if tavily_key:
        query = f'"{author.name}" "{institution}" "{HIGH[lead.credential]}"'
        pages = search_academic_pages(query, tavily_key, cache, 8)
    elif academic_url(lead.url):
        text = cache.get_json("official", lead.url)
        if text is None:
            response = httpx.get(lead.url, timeout=8, follow_redirects=False)
            response.raise_for_status()
            text = BeautifulSoup(response.content, "html.parser").get_text(" ", strip=True)
            cache.set_json("official", lead.url, text)
        pages = [{"text": text, "url": lead.url}]
    else:
        return None
    for page in pages:
        if not re.search(r"(?<![a-z0-9])" + re.escape(norm(institution)) + r"(?![a-z0-9])", norm(page["text"])):
            continue
        excerpt = credential_excerpt(author.name, lead.credential, page["text"])
        if excerpt:
            return ScholarCredential(name=author.name, affiliation=author.affiliation,
                tier="high", credential=HIGH[lead.credential],
                source_url=page["url"], evidence=excerpt)
    return None


async def discover_credentials(agent: Any, candidates: list[AuthorInfo], cache: LocalCache, tavily_key: str, settings,
                               traces: list[DecisionTraceEntry] | None = None) -> list[ScholarCredential]:
    prompt = render_prompt(
        "credentials_candidates",
        instructions="\n".join(INSTRUCTIONS),
        credentials=json.dumps(HIGH, ensure_ascii=False),
        candidates=json.dumps(
            [{"index": i, "name": a.name, "affiliation": a.affiliation} for i, a in enumerate(candidates)],
            ensure_ascii=False,
        ),
    )
    key = json.dumps([settings.openai_base_url, settings.route("credentials"), agent.role, agent.instructions,
                      CredentialLeads.model_json_schema(), prompt], sort_keys=True)
    previous = cache.get_json("credentials", key)
    if previous is None:
        await reserve_request(settings, "credentials")
        response = await agent.arun(prompt, output_schema=CredentialLeads)
        content = completed_content(response)
        result = CredentialLeads.model_validate_json(content) if isinstance(content, str) else CredentialLeads.model_validate(content)
        cache.set_json("credentials", key, result.model_dump(mode="json"))
    else:
        result = CredentialLeads.model_validate(previous)
    leads = {lead.index: lead for lead in result.leads if lead.index < len(candidates)}
    gate = asyncio.Semaphore(3)

    async def verify(index: int, lead: CredentialLead):
        async with gate:
            return await asyncio.to_thread(check_lead, candidates[index], lead, cache, tavily_key)

    verified = await asyncio.gather(*(verify(i, lead) for i, lead in leads.items()), return_exceptions=True)
    for item in verified:
        if isinstance(item, BaseException) and not isinstance(item, httpx.HTTPError):
            raise item
    confirmed = [item for item in verified if isinstance(item, ScholarCredential)]
    if traces is not None:
        unavailable = sum(isinstance(item, httpx.HTTPError) for item in verified)
        traces.append(DecisionTraceEntry(
            step="学者来源核验", trigger=f"补充核对 {len(candidates)} 位署名作者",
            action=f"核对 {len(leads)} 条头衔线索", reason="姓名、机构和头衔须有公开来源支持",
            outcome=f"核实 {len(confirmed)} 人，来源请求失败 {unavailable} 次，其余线索缺少充分证据",
        ))
    return confirmed


async def review_teams(
    agent: Any, records: list[EvidenceRecord], authors_by_id: dict[str, list[AuthorInfo]],
    cache: LocalCache, tavily_key: str, watch: list[str], traces: list[DecisionTraceEntry],
    settings,
) -> None:
    from scholar_agent.agent.byline import apply_byline

    sources = reviewed_sources().copy()
    watched = {norm(n) for n in watch}
    queue: dict[tuple[str, str], tuple[int, AuthorInfo]] = {}
    for authors in authors_by_id.values():
        for index, author in enumerate(authors):
            key = identity(author)
            if key in sources:
                continue
            if norm(author.name) in watched:
                rank = 0
            elif author.is_corresponding or index == 0:
                rank = 1
            elif author.position in {"first", "last"}:
                rank = 2
            else:
                continue
            if key not in queue or rank < queue[key][0]:
                queue[key] = (rank, author)
    ranked = [a for _, a in sorted(queue.values(), key=lambda pair: pair[0])][:96]
    official, verification_traces = await asyncio.to_thread(verify_high_impact_scholar, ranked, tavily_key, cache)
    traces.extend(verification_traces)
    sources.update({identity(c): c for c in official})
    candidates = [a for a in ranked if a.affiliation and identity(a) not in sources]
    if agent and candidates:
        for start in range(0, len(candidates), 16):
            batch = candidates[start:start + 16]
            try:
                extra = await asyncio.wait_for(
                    discover_credentials(agent, batch, cache, tavily_key, settings, traces), timeout=35
                )
            except BudgetExhausted as error:
                traces.append(DecisionTraceEntry(
                    step="学者来源核验", trigger=str(error), action="停止请求新的头衔线索",
                    reason="仅保留有公开来源支持的学者身份", outcome=f"余下 {len(candidates)-start} 位候选人待补查",
                ))
                break
            except (AgnoError, TimeoutError, ValueError, httpx.HTTPError) as error:
                reason = "来源或模型接口请求失败"
                if isinstance(error, (TimeoutError, httpx.TimeoutException)):
                    reason = "补充核验请求超时"
                elif isinstance(error, ValueError):
                    reason = "补充核验返回格式不符合要求"
                remaining = len(batch) if isinstance(error, ValueError) else len(candidates) - start
                traces.append(DecisionTraceEntry(step="学者来源核验", trigger=type(error).__name__,
                    action="保留已核实的来源", reason=reason, outcome=f"{remaining} 位候选人未完成补充核验"))
                if isinstance(error, ValueError):
                    continue
                break
            sources.update({identity(entry): entry for entry in extra})
    for record in records:
        if record.valid_citation:
            annotate(record, authors_by_id[record.evidence_id], sources)
            apply_byline(record)
    distinct = {re.sub(r"\W", "", r.citing_paper_title.casefold()) for r in records if r.verified_scholars}
    traces.append(DecisionTraceEntry(step="学者来源核验", trigger=f"有效引用关系 {len(authors_by_id)} 条",
        action="按署名与机构核对公开头衔，分别记录学者身份和引用性质", reason="署名仅说明参与论文",
        outcome=f"已核实的学者参与 {len(distinct)} 篇独立论文"))
