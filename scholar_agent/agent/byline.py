from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from scholar_agent.agent.credentials import HIGH, identity
from scholar_agent.clients.academic_search import academic_url
from scholar_agent.models import AuthorInfo, DecisionTraceEntry, EvidenceRecord, ScholarCredential


class AuthorReview(BaseModel, extra="forbid"):
    affiliation: str = ""
    published_name: str = ""
    position: Literal["first", "middle", "last", "contributor"] | None = None
    corresponding: bool | None = None
    honor: str = ""


class PaperByline(BaseModel, extra="forbid"):
    paper_id: str
    version_read: str
    document_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    url: str = Field(pattern=r"^https?://")
    location: str
    quotes: list[str] = Field(min_length=1)
    confirmations: list[str] = Field(default_factory=list)
    team: str
    note: str
    authors: dict[str, AuthorReview] = Field(min_length=1)


class BylineSources(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credentials: dict[str, ScholarCredential]
    papers: list[PaperByline]


@lru_cache(maxsize=1)
def _sources() -> dict[tuple[str, str, str, str], tuple[PaperByline, list[ScholarCredential]]]:
    path = Path(__file__).with_name("verified_bylines.json")
    data = BylineSources.model_validate_json(path.read_bytes())
    result = {}
    for paper in data.papers:
        key = (paper.paper_id, paper.version_read, paper.document_sha256, paper.url)
        if key in result or not all(q.strip() for q in paper.quotes):
            raise ValueError(f"请核查 {paper.paper_id} 的署名来源和版本")
        honors = []
        for name, author in paper.authors.items():
            if not author.honor:
                continue
            item = data.credentials[author.honor]
            if (item.name != (author.published_name or name) or item.affiliation != author.affiliation
                    or item.credential not in HIGH.values() or not academic_url(item.source_url)
                    or not item.evidence.strip() or not item.role):
                raise ValueError(f"请核查 {paper.paper_id} 中 {name} 的署名与头衔来源")
            honors.append(item)
        result[key] = paper, honors
    return result


def _reviewed_author(original: AuthorInfo, review: AuthorReview) -> AuthorInfo:
    author = original.model_copy()
    if review.published_name and review.published_name != author.name:
        # 论文可核实署名拼写，不能据此将检索接口中的同名作者编号转给另一人。
        author.name = review.published_name
        author.author_id = ""
    if review.affiliation:
        author.affiliation = review.affiliation
    if review.corresponding is not None:
        author.is_corresponding = review.corresponding
    if review.position:
        author.position = review.position
    return author


def apply_byline(record: EvidenceRecord) -> None:
    if not record.valid_citation or record.check_status != "VERIFIED":
        return
    key = (record.citing_paper_id, record.version_read, record.document_sha256, record.citing_paper_url)
    source = _sources().get(key)
    if source is None:
        return
    paper, honors = source
    authors = record.citing_authors.copy()
    originals = []
    for name, review in paper.authors.items():
        matches = [i for i, a in enumerate(authors) if a.name in {name, review.published_name} and a.name]
        if len(matches) != 1:
            return
        index = matches[0]
        original = authors[index]
        if review.affiliation and original.affiliation and original.affiliation != review.affiliation:
            return
        authors[index] = _reviewed_author(original, review)
        if original != authors[index]:
            originals.append(original.model_dump_json())

    signed = {identity(a) for a in authors}
    scholars = {identity(c): c for c in record.verified_scholars if identity(c) in signed}
    for item in honors:
        scholars.setdefault(identity(item), item.model_copy())
    trigger = f"{paper.paper_id} · {paper.version_read} · SHA-256 {paper.document_sha256}"
    if not any(t.step == "论文署名核验" and t.trigger == trigger for t in record.decision_trace):
        before = "；".join([record.citing_team, *originals])
        quotes = "、".join(f"“{q}”" for q in paper.quotes)
        links = " · ".join([paper.url, *paper.confirmations, *(item.source_url for item in honors)])
        record.decision_trace.append(DecisionTraceEntry(
            step="论文署名核验", trigger=trigger,
            action=f"核对{paper.location}。检索时的团队及调整前的作者信息为 {before}",
            reason=f"{quotes}。来源 {links}",
            outcome=f"{paper.team}。{paper.note}",
        ))
    record.citing_authors = authors
    record.citing_team = paper.team
    record.set_verified_scholars(list(scholars.values()))
