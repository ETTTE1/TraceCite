import hashlib
import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Any, Literal

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import Field

from scholar_agent.models import CitationIntent, InvestigationResult, ScholarQuery
from scholar_agent.verify import verify_result


server = MCPServer(
    name="TraceCite",
    instructions="只读查询已保存的后续引用调研。先列出学者和结果，再检索证据，按编号回查段落。"
                 "引用用途与核查状态分别记录，报告正向结论只采用 include_in_positive_summary 为真的证据。",
)
READ_ONLY = ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=False, idempotent_hint=True)
PRESETS = json.loads(Path(__file__).with_name("presets.json").read_bytes())
ROOT = Path(os.environ.get("OUTPUT_DIR", "outputs")).resolve()
DATABASE = Path(os.environ.get("CACHE_DIR", ".cache")).resolve() / "scholar_audit.db"
Scope = Literal["result", "offline", "library", "validation"]
Status = Literal["VERIFIED", "UNAVAILABLE", "PARSE_FAILED", "ANCHOR_MISSING", "ANALYSIS_FAILED"]
Limit = Annotated[int, Field(ge=1, le=20)]
Offset = Annotated[int, Field(ge=0)]


def _preset(name: str):
    for entry in PRESETS:
        if name.strip().casefold() in {entry[k].casefold() for k in ("id", "name", "zhName")}:
            return entry
    raise ToolError("请从 list_scholars 中选择已登记的学者。")


def _path(entry, scope):
    directory = ROOT / scope if scope in {"offline", "validation"} else ROOT
    path = directory / entry["name"].lower().replace(" ", "_") / "investigation_result.json"
    if path.resolve() != path or not path.is_relative_to(ROOT):
        raise ToolError("结果路径未通过校验。")
    return path


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _query_key(query):
    values = query.model_dump(mode="json")
    values["sources"] = sorted(values["sources"])
    return _digest(values)


def _library(entry):
    state = {"name": entry["name"], "scope": "library", "available": False}
    if not DATABASE.is_file() or DATABASE.is_symlink():
        return None, {**state, "reason": "本机未提供 SQLite 资料库。"}
    query_key = _query_key(ScholarQuery.model_validate(entry))
    with closing(sqlite3.connect(DATABASE.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        if not {"library_runs", "library_records"}.issubset(tables):
            return None, {**state, "reason": "数据库中尚未保存调研资料。"}
        run = db.execute(
            "SELECT * FROM library_runs WHERE query_key=? ORDER BY prepared_at DESC, rowid DESC LIMIT 1",
            (query_key,),
        ).fetchone()
        if run is None:
            return None, {**state, "reason": "没有符合当前学者预设条件的资料。"}
        prepared = datetime.fromisoformat(run["prepared_at"])
        expires = datetime.fromisoformat(run["expires_at"])
        if not prepared.tzinfo or expires != prepared + timedelta(days=7):
            return None, {**state, "reason": "资料时间校验失败。"}
        if not prepared <= datetime.now(timezone.utc) < expires:
            return None, {**state, "reason": "资料不在七天有效期内。"}
        header = json.loads(run["header_json"])
        rows = [json.loads(record[0]) for record in db.execute(
            "SELECT evidence_json FROM library_records WHERE run_key=? ORDER BY ordinal", (run["run_key"],)
        )]
    if _digest([run["run_key"], header, rows]) != run["content_sha256"]:
        return None, {**state, "reason": "资料内容摘要校验失败。"}
    result = InvestigationResult.model_validate({**header, "evidence_records": rows})
    if (_query_key(result.query) != query_key or not result.reuse
            or datetime.fromisoformat(result.reuse.prepared_at) != prepared):
        return None, {**state, "reason": "记录中的调研条件或生成时间与登记信息不一致。"}
    verify_result(result)
    return result, {**state, "available": True, "result_sha256": run["content_sha256"],
                    "expires_at": run["expires_at"], "prepared_at": run["prepared_at"]}


def _read(entry, scope):
    if scope == "library":
        return _library(entry)
    path = _path(entry, scope)
    if not path.is_file():
        return None, {"name": entry["name"], "scope": scope, "available": False,
                      "reason": "当前来源没有这位学者的调研记录，请用 list_results 检查可用来源。"}
    raw = path.read_bytes()
    result = InvestigationResult.model_validate_json(raw)
    q = result.query
    if scope == "validation":
        split = path.with_name("split.json")
        if not q.candidate_ids or not split.is_file() or split.resolve() != split:
            raise ToolError("未找到独立验证集的候选清单。")
        manifest = json.loads(split.read_bytes())
        checksum = manifest.pop("sha256", None)
        if _digest(manifest) != checksum or manifest["query"] != q.model_dump(mode="json"):
            raise ToolError("验证集的来源清单与调研记录不符。")
    if q.name != entry["name"] or q.affiliation != entry["affiliation"] or (
            entry.get("orcid") and q.orcid and q.orcid != entry["orcid"]):
        raise ToolError("调研记录中的学者身份与预设不一致。")
    verify_result(result)
    identity = {"name": q.name, "scope": scope, "result_sha256": hashlib.sha256(raw).hexdigest()}
    return result, identity


def _load(name, scope):
    result, identity = _read(_preset(name), scope)
    if result is None:
        raise ToolError(identity["reason"])
    return result, identity


def _summary(entry, scope):
    result, identity = _read(entry, scope)
    if result is None:
        return identity
    return {
        **identity, "available": True, "prepared_at": result.reuse.prepared_at if result.reuse else None,
        "coverage": result.coverage.model_dump(), "distinct_citing_papers": result.distinct_citing_papers,
        "ecosystem_projects": len(result.verified_projects),
        "representative_papers": [{"id": p.paper_id, "title": p.title, "year": p.year}
                                  for p in result.representative_papers],
    }


def _page(identity, items, offset, limit):
    end = offset + limit
    return {**identity, "total": len(items), "items": items[offset:end],
            "next_offset": end if end < len(items) else None}


@server.tool(annotations=READ_ONLY)
def list_scholars() -> dict[str, Any]:
    """列出预设学者、机构及筛选条件。后续调用可用中文名、英文名或预设编号。"""
    return {"scholars": PRESETS}


@server.tool(annotations=READ_ONLY)
def list_results(scope: Scope = "result") -> dict[str, Any]:
    """列出各学者的结果摘要。result 为主调研，validation 为独立验证集，offline 为离线复核，library 为有效的 SQLite 资料。"""
    return {"results": [_summary(entry, scope) for entry in PRESETS]}


@server.tool(annotations=READ_ONLY)
def get_library_status(name: str) -> dict[str, Any]:
    """查询匹配当前预设的 SQLite 记录、有效期、代表作和全文核查统计。"""
    return _summary(_preset(name), "library")


@server.tool(annotations=READ_ONLY)
def search_evidence(name: str, keyword: str = "", target_paper_id: str = "",
                    citation_intent: CitationIntent | None = None, check_status: Status | None = None,
                    positive_only: bool = False, year_from: int | None = None, year_to: int | None = None,
                    scope: Scope = "result", offset: Offset = 0, limit: Limit = 8) -> dict[str, Any]:
    """筛选后续引用。关键词匹配标题、团队、作者、正文短引或章节。使用 get_evidence 回查原文。"""
    if year_from is not None and year_to is not None and year_from > year_to:
        raise ToolError("起始年份不能晚于结束年份。")
    result, identity = _load(name, scope)
    term = keyword.strip().casefold()
    matches = []
    for row in result.evidence_records:
        year = row.citing_paper_year
        if ((target_paper_id and row.target_paper_id != target_paper_id)
                or (citation_intent and row.citation_intent != citation_intent)
                or (check_status and row.check_status != check_status)
                or (positive_only and not row.include_in_positive_summary)
                or (year_from is not None and (year is None or year < year_from))
                or (year_to is not None and (year is None or year > year_to))):
            continue
        fields = [row.target_paper_title, row.citing_paper_title, row.citing_team, row.verbatim_quote,
                  row.section_location, row.evidence_id, *(a.name for a in row.citing_authors)]
        if term and not any(term in value.casefold() for value in fields):
            continue
        matches.append(row.model_dump(mode="json", include={
            "evidence_id", "target_paper_id", "target_paper_title", "citing_paper_title", "citing_paper_year",
            "section_location", "citation_intent", "check_status", "include_in_positive_summary",
        }))
    return _page(identity, matches, offset, limit)


@server.tool(annotations=READ_ONLY)
def get_evidence(name: str, evidence_id: str, scope: Scope = "result", result_sha256: str = "") -> dict[str, Any]:
    """按证据编号回查单条原文、位置、来源与作者核验。传入检索返回的 result_sha256 可锁定本次调研。"""
    result, identity = _load(name, scope)
    if result_sha256 and identity["result_sha256"] != result_sha256:
        raise ToolError("调研结果已变化，请重新检索证据。")
    for row in result.evidence_records:
        if row.evidence_id == evidence_id.strip().upper():
            detail = row.model_dump(mode="json", include={
                "evidence_id", "target_paper_id", "target_paper_title", "citing_paper_title", "citing_paper_url",
                "citing_paper_year", "version_read", "document_sha256", "section_location", "verbatim_quote",
                "check_status", "citation_intent", "include_in_positive_summary", "personal_evaluation",
                "verified_scholars", "rationale", "valid_citation",
            })
            return {**identity, **detail, "paragraph": row.context.paragraph if row.context else None,
                    "reference_entry": row.context.reference_entry if row.context else None}
    raise ToolError("本次调研未收录该证据编号。")


@server.tool(annotations=READ_ONLY)
def search_ecosystem(name: str, keyword: str = "", platform: Literal["github", "huggingface"] | None = None,
                     resource_type: Literal["repository", "model", "dataset"] | None = None,
                     discovery: Literal["paper", "search"] | None = None, paper_id: str = "",
                     related_paper_ids: list[str] | None = None, min_stars: Offset = 0, min_downloads: Offset = 0,
                     scope: Scope = "result", offset: Offset = 0, limit: Limit = 8) -> dict[str, Any]:
    """按平台、资源类型、来源、最低星数与下载量筛选项目。related_paper_ids 匹配任一关联论文编号。"""
    result, identity = _load(name, scope)
    items = []
    related = set(related_paper_ids or [])
    for project in result.verified_projects:
        if ((platform and project.platform != platform) or (resource_type and project.resource_type != resource_type)
                or (discovery and project.discovery != discovery) or (paper_id and paper_id not in project.related_paper_ids)
                or (related and related.isdisjoint(project.related_paper_ids))
                or project.stars < min_stars or project.downloads < min_downloads
                or keyword.strip().casefold() not in (project.name + " " + project.url).casefold()):
            continue
        items.append({**project.model_dump(mode="json", exclude={"derivatives", "description"}),
                      "observed_derivatives": len(project.derivatives) if project.derivatives_checked else None})
    return _page(identity, items, offset, limit)


def main():
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
