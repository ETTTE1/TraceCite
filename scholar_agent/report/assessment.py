import hashlib
import json
from pathlib import Path

from scholar_agent.models import InvestigationResult


def evidence_signature(result: InvestigationResult) -> str:
    query = result.query.model_dump(mode="json")
    query["sources"] = sorted(query["sources"])
    records = [r.model_dump(mode="json", include={
        "evidence_id", "valid_citation", "target_paper_id", "target_paper_title", "citing_paper_id",
        "citing_paper_title", "citing_paper_url", "version_read", "document_sha256", "check_status",
        "context", "citation_intent", "verbatim_quote", "rationale", "section_location", "analysis_method",
    }) for r in result.evidence_records]
    return hashlib.sha256(json.dumps([query, records], sort_keys=True).encode()).hexdigest()


def assessment(directory: Path, result: InvestigationResult | None = None) -> dict | None:
    root = directory / "evaluation"
    if not (root / "predictions.json").is_file():
        return None
    original = InvestigationResult.model_validate_json((directory / "investigation_result.json").read_bytes())
    if result is not None and evidence_signature(original) != evidence_signature(result):
        return None
    sample = json.loads((root / "sample.json").read_bytes())
    predictions = (root / "predictions.json").read_bytes()
    checksum = hashlib.sha256(predictions).hexdigest()
    by_id = {r.evidence_id: r for r in original.evidence_records}
    full = [p for p in json.loads(predictions) if p["method"] == "full"]
    if {p["evidence_id"] for p in full} != {p["id"] for p in sample["papers"]}:
        raise ValueError("评测样本与已保存的预测编号不一致")
    for item in full:
        row = by_id.get(item["evidence_id"])
        if (not row or not row.valid_citation or item["prediction"]["citation_intent"] != row.citation_intent
                or item["prediction"]["verbatim_quote"] != row.verbatim_quote):
            raise ValueError("评测预测与当前系统证据不一致")
    choices = []
    for path in (root / "scores").rglob("comparison.json"):
        data = json.loads(path.read_bytes())
        if data["sample_id"] != sample["sample_id"] or data["predictions_sha256"] != checksum:
            continue
        priority = (data["label_source"] == "human", (data["semantic_review"] or {}).get("source") == "human",
                    data["label_source"] == "ai_review", bool(data["semantic_review"]), path.stat().st_mtime_ns)
        choices.append((priority, path, data))
    if not choices:
        return None
    _, path, comparison = max(choices, key=lambda item: item[0])
    if comparison.get("score_scope") == "excerpts":
        archive = root / "excerpts.json"
        if not archive.is_file() or hashlib.sha256(archive.read_bytes()).hexdigest() != comparison["excerpts_sha256"]:
            raise ValueError("评测摘录与计分依据不一致。")
    for key, expected in comparison.get("files_sha256", {}).items():
        if key not in {"labels.json", "semantic_labels.json", "metrics.json", "disagreements.json"}:
            raise ValueError("评分记录包含未知文件名")
        file = path.parent / key
        if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            raise ValueError("评测文件与登记的内容不一致，请离线复算。")
    disagreements = path.parent / "disagreements.json"
    development = root / "development.json"
    if development.is_file() and json.loads(development.read_bytes())["sample_id"] != sample["sample_id"]:
        raise ValueError("开发样本登记与当前评测样本不一致")
    return {
        "development": development.is_file(),
        "source": comparison["label_source"] or "unlabeled",
        "score_scope": comparison.get("score_scope", "fulltext"),
        "semantic_source": (comparison["semantic_review"] or {}).get("source"),
        "semantic_flags": {
            row["evidence_id"]: review
            for row in comparison["rows"]
            if row["method"] == "full" and (review := row.get("semantic_review")) and review["verdict"] != "supported"
        },
        "sample_id": sample["sample_id"],
        "metrics": json.loads((path.parent / "metrics.json").read_bytes()),
        "disagreements": json.loads(disagreements.read_bytes())["records"] if disagreements.is_file() else [],
    }


def evaluation_dir(output_root: Path, name: str) -> Path:
    slug = name.strip().lower().replace(" ", "_")
    if not slug or slug in {".", ".."} or "/" in slug or "\\" in slug or "\x00" in slug:
        raise ValueError("请填写有效的学者姓名")
    directory = (output_root / slug).resolve()
    if directory.parent != output_root.resolve():
        raise ValueError("结果路径无效")
    return directory
