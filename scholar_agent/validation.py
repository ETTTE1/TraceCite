import argparse
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from scholar_agent.agent.decisions import _canonical_doi
from scholar_agent.clients.arxiv_client import _normalize_title, arxiv_identifier
from scholar_agent.config import load_settings
from scholar_agent.models import InvestigationResult, PaperMetadata, ScholarQuery
from scholar_agent.storage.library import digest
from scholar_agent.verify import verify_export


def keys(paper: PaperMetadata) -> set[str]:
    doi = _canonical_doi(paper.doi)
    preprint = arxiv_identifier(paper.arxiv_id, doi, paper.oa_pdf_url, paper.landing_url).partition("v")[0]
    values = [("id", value) for value in (paper.paper_id, paper.openalex_id, paper.s2_id)]
    values.extend([("title", _normalize_title(paper.title)), ("doi", doi), ("arxiv", preprint)])
    return {kind + ":" + value.casefold() for kind, value in values if value}


def row_keys(row: dict) -> set[str]:
    return keys(PaperMetadata(paper_id=row.get("citing_paper_id", ""), title=row["citing_paper_title"],
                              oa_pdf_url=row.get("citing_paper_url", "")))


def freeze(source: Path, directory: Path):
    settings = load_settings()
    original = verify_export(source)
    params = original.query.model_dump(mode="json")
    params["sources"] = sorted(params["sources"])
    if original.query.candidate_ids:
        raise ValueError("请选择原始调研作为抽样来源")
    database = (settings.cache_dir / "scholar_audit.db").resolve()
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        record = db.execute(
            "SELECT run_key FROM library_runs WHERE query_key=? ORDER BY prepared_at DESC,rowid DESC LIMIT 1",
            (digest(params),),
        ).fetchone()
        if not record:
            raise ValueError("缺少本次调研的候选目录，请先准备本地资料")
        candidates = [(target, PaperMetadata.model_validate_json(raw)) for target, raw in db.execute(
            "SELECT target_id,metadata_json FROM library_candidates WHERE run_key=? ORDER BY ordinal,target_id",
            (record[0],),
        )]
        previous = [json.loads(raw) for raw, in db.execute(
            "SELECT record_json FROM citation_evidence UNION SELECT evidence_json FROM library_records"
        )]
        catalog = [PaperMetadata.model_validate_json(raw) for raw, in db.execute(
            "SELECT DISTINCT metadata_json FROM library_candidates"
        )]
    for path in settings.output_dir.rglob("investigation_result.json"):
        previous.extend(json.loads(path.read_bytes())["evidence_records"])
    excluded = set().union(*(row_keys(row) for row in previous))
    for path in (settings.cache_dir / "json").glob("audit_*.json"):
        identifier = json.loads(path.read_bytes()).get("citing")
        if isinstance(identifier, str) and identifier:
            excluded.add("id:" + identifier.casefold())
    documents = {row["document_sha256"] for row in previous if row.get("document_sha256")}
    # 同一工作可能由多个数据库以不同题名收录，用所有已知别名排除相关版本。
    aliases = [keys(p) for p in catalog]
    while True:
        size = len(excluded)
        for identities in aliases:
            if excluded.intersection(identities):
                excluded.update(identities)
        if size == len(excluded):
            break
    selected = {p.paper_id: [] for p in original.representative_papers}
    seen = set(excluded)
    for target, paper in candidates:
        identities = keys(paper)
        if identities.isdisjoint(seen):
            selected[target].append(paper.paper_id)
        seen.update(identities)
    query = original.query.model_copy(update={
        "candidate_ids": selected, "followup_limit": 0, "ecosystem_scope": "representatives", "ecosystem_search_limit": 0,
    })
    body = dict(query=query.model_dump(mode="json"), excluded=sorted(excluded), prior_documents=sorted(documents))
    if sum(map(len, selected.values())) < 30:
        raise ValueError("未读论文不足 30 篇，扩大调研范围后再抽样")
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "split.json").open("x", encoding="utf-8") as output:
        json.dump(dict(**body, sha256=digest(body)), output, ensure_ascii=False, indent=2)
    print("未读候选", {key: len(items) for key, items in selected.items()})


def read_split(directory: Path):
    data = json.loads((directory / "split.json").read_bytes())
    checksum = data.pop("sha256")
    if checksum != digest(data):
        raise ValueError("验证样本的候选清单已变化")
    return ScholarQuery.model_validate(data["query"]), set(data["excluded"]), set(data["prior_documents"])


def check(directory: Path) -> InvestigationResult:
    query, excluded, documents = read_split(directory)
    result = verify_export(directory)
    if result.query != query:
        raise ValueError("实际运行条件和抽样清单不符")
    seen, hashes = set(excluded), set(documents)
    for row in result.evidence_records:
        identities = row_keys(row.model_dump())
        if (row.citing_paper_id not in query.candidate_ids[row.target_paper_id] or identities & seen
                or row.document_sha256 and row.document_sha256 in hashes):
            raise ValueError(f"{row.evidence_id} 存在重复文献或不在登记范围内")
        seen.update(identities)
        if row.document_sha256:
            hashes.add(row.document_sha256)
    if result.distinct_citing_papers < 30:
        raise ValueError("独立有效论文不足 30 篇")
    print("核验通过", result.distinct_citing_papers, "篇独立有效论文，未与已审读论文重叠")
    return result


def main():
    parser = argparse.ArgumentParser(description="登记并核查与开发样本分离的验证论文")
    parser.add_argument("action", choices=["freeze", "run", "check"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--source", type=Path, default=Path("outputs/kai_yu"))
    args = parser.parse_args()
    if args.action == "freeze":
        freeze(args.source, args.directory)
        return
    if args.action == "run":
        from scholar_agent.agent.agno_team import run_agno_investigation

        query, _, _ = read_split(args.directory)
        if args.directory.name != query.name.lower().replace(" ", "_"):
            raise ValueError("输出目录末级须为学者英文名，空格替换为下划线")
        settings = load_settings().model_copy(update={"output_dir": args.directory.parent})
        run_agno_investigation(query, settings, use_mcp=False)
    check(args.directory)


if __name__ == "__main__":
    main()
