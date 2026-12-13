import argparse
import hashlib
import json
import random
import re
import sqlite3
from uuid import uuid4
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from jinja2 import Environment, FileSystemLoader
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator

from scholar_agent.agent.decisions import CitationClassificationOutput
from scholar_agent.agent.llm import LLMClient
from scholar_agent.clients.cache import LocalCache
from scholar_agent.config import Settings
from scholar_agent.evaluation_excerpts import ExcerptArchive, PaperExcerpts, cited_passages, with_passages
from scholar_agent.models import CitationIntent, InvestigationResult
from scholar_agent.prompts import render_prompt
from scholar_agent.verify import verified_document
from scholar_agent.report.exporter import INTENT_LABELS


SEED = 3339
METHODS = ("single", "retrieval", "full")
RETRIEVAL = "SQLite FTS5 BM25 top 5, 1800 chars each"
PROMPT = render_prompt("evaluation", intent_labels=json.dumps(INTENT_LABELS, ensure_ascii=False))


class Annotation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    evidence_id: str
    citation_intent: CitationIntent
    reviewer: str = Field(min_length=1)
    quote: str = Field(min_length=1)
    reason: str = Field(min_length=1)

    @field_validator("citation_intent")
    @classmethod
    def check_intent(cls, intent):
        if intent == CitationIntent.FULLTEXT_UNAVAILABLE:
            raise ValueError("本批次只抽取已定位正文的论文，请核查其引用用途")
        return intent


class ReviewSet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: Literal["human", "ai_review"]
    sample_id: str = Field(pattern=r"^[a-f0-9]{64}$")
    annotations: list[Annotation]


class SemanticAnnotation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    claim_id: str = Field(pattern=r"^[a-f0-9]{64}$")
    verdict: Literal["supported", "unsupported", "undetermined"]
    source_url: str
    location: str = Field(min_length=1)
    quote: str
    reason: str = Field(min_length=1)


class SemanticReviewSet(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    task: Literal["semantic_support"]
    source: Literal["human", "ai_review"]
    reviewer: str = Field(min_length=1)
    sample_id: str = Field(pattern=r"^[a-f0-9]{64}$")
    packet_id: str = Field(pattern=r"^[a-f0-9]{64}$")
    annotations: list[SemanticAnnotation]


class Prediction(BaseModel):
    evidence_id: str
    method: Literal["single", "retrieval", "full"]
    model: str = Field(min_length=1)
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    prediction: CitationClassificationOutput


def write(path, obj):
    save_bytes(path, json.dumps(obj, ensure_ascii=False, indent=2).encode())


def save_bytes(path, data):
    pending = path.with_suffix(f".{uuid4().hex}.pending")
    pending.write_bytes(data)
    pending.replace(path)


def review_bytes(value):
    if isinstance(value, Path):
        return value.read_bytes()
    return value.model_dump_json(indent=2).encode()


def retrieve(paragraphs, title):
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE VIRTUAL TABLE documents USING fts5(body)")
        db.executemany("INSERT INTO documents(body) VALUES (?)", [(p,) for p in paragraphs])
        terms = re.findall(r"\w+", title)
        query = " OR ".join(f'"{t}"' for t in terms if len(t) > 2)
        if not query:
            raise ValueError(f"标题缺少有效检索词：{title}")
        rows = db.execute("SELECT body FROM documents WHERE documents MATCH ? ORDER BY rank, rowid LIMIT 5", (query,))
        return [p[:1800] for p, in rows]


def sample(result):
    eligible = {}
    rng = random.Random(SEED)
    records = list(result.evidence_records)
    rng.shuffle(records)
    for r in records:
        if r.valid_citation and r.check_status == "VERIFIED" and r.context and r.document_sha256:
            key = re.sub(r"\W", "", r.citing_paper_title.casefold())
            eligible.setdefault(key, r)
    if len(eligible) < 30:
        raise ValueError(f"仅有 {len(eligible)} 篇独立引用论文可供抽样")
    return rng.sample(list(eligible.values()), 30)


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()


def prepare_sample(rows, out, offline):
    path = out / "sample.json"
    if offline and not path.exists():
        raise FileNotFoundError(f"离线复算缺少原始抽样记录 {path}")
    existing = json.loads(path.read_bytes()) if path.exists() else None
    version = existing.get("version", 1) if existing else 2
    if version not in (1, 2):
        raise ValueError(f"未知抽样协议版本 {version}")
    blind = [
        {"id": r.evidence_id, "target": r.target_paper_title, "citing": r.citing_paper_title,
         "url": r.citing_paper_url, "version": r.version_read, "section": r.section_location,
         "paragraph": r.context.expanded_context or r.context.paragraph, "reference": r.context.reference_entry}
        for r in rows
    ]
    if version == 2:
        for paper, row in zip(blind, rows, strict=True):
            paper["document_sha256"] = row.document_sha256
    for paper in blind:
        url = urlsplit(paper["url"])
        if url.scheme not in ("http", "https") or not url.hostname:
            raise ValueError(f"{paper['id']} 缺少核查论文的有效来源链接")
    manifest = {"sample_id": digest(blind), "seed": SEED, "papers": blind}
    if version == 2:
        manifest["version"] = version
    if existing is not None and manifest != existing:
        raise ValueError("调研记录与已有抽样文件不一致，请使用本轮调研对应的评测目录")
    if existing is None:
        write(path, manifest)
    return manifest


def render_annotation(out, manifest, rows=None, excerpts=None):
    env = Environment(loader=FileSystemLoader(Path(__file__).parent), autoescape=True)
    papers = manifest["papers"]
    if excerpts:
        papers = [with_passages(p, excerpts[p["id"]], r.context.paragraph)
                  for p, r in zip(papers, rows, strict=True)]
    page = env.get_template("annotation.html").render(
        papers=papers, sample_id=manifest["sample_id"],
        intents={i.value: name for i, name in INTENT_LABELS.items() if i != CitationIntent.FULLTEXT_UNAVAILABLE},
    )
    (out / "标注.html").write_text(page, encoding="utf-8")


def load_documents(rows, cache, *, works=None, excerpts=None, predictions=None):
    from scholar_agent.parser.pdf_parser import body_paragraphs

    docs = {}
    for r in rows:
        doc = verified_document(r, cache)
        body = body_paragraphs(doc)
        if r.context.paragraph not in body or r.verbatim_quote not in r.context.paragraph:
            raise ValueError(f"{r.evidence_id} 调研引文与正文段落不一致")
        docs[r.evidence_id] = (body, [p for s in doc.sections for p in s.paragraphs])
        if excerpts is not None:
            excerpts[r.evidence_id] = PaperExcerpts(
                document_sha256=r.document_sha256, parsed_sha256=r.parsed_sha256,
                passages=cited_passages(r, doc, body, works[r.target_paper_id],
                                        [predictions[r.evidence_id, m].prediction.verbatim_quote.strip()
                                         for m in METHODS] if predictions else ()),
                retrieval_input=baseline_input(r, docs[r.evidence_id][1], "retrieval"),
            )
    return docs


def load_reviews(path, sample_id, docs, *, excerpts=False):
    data = review_bytes(path)
    reviews = ReviewSet.model_validate_json(data)
    if reviews.sample_id != sample_id:
        raise ValueError("标注文件与本轮抽样不一致")
    gold = {item.evidence_id: item for item in reviews.annotations}
    if len(reviews.annotations) != len(docs) or set(gold) != set(docs):
        raise ValueError("标注有重复或遗漏")
    for key, item in gold.items():
        if not any(item.quote in p for p in docs[key][0]):
            if excerpts:
                raise ValueError(f"{key} 分类标注短引未在存档引用段落中找到，请在持有原始 PDF 的电脑上复算。")
            raise ValueError(f"{key} 标注短引无法在正文中逐字回查")
    return reviews.source, gold, hashlib.sha256(data).hexdigest()


def load_predictions(path, rows):
    items = TypeAdapter(list[Prediction]).validate_json(path.read_bytes())
    predictions = {(p.evidence_id, p.method): p for p in items}
    keys = {(r.evidence_id, m) for r in rows for m in METHODS}
    if len(items) != len(keys) or set(predictions) != keys:
        raise ValueError("三种评测方法必须对同一批论文各提供一次预测")
    if len({p.model for p in items if p.method != "full"}) != 1:
        raise ValueError("两组对照实验的模型配置不一致")
    return predictions


def baseline_input(record, paragraphs, method):
    snippets = retrieve(paragraphs, record.target_paper_title) if method == "retrieval" else []
    return json.dumps({"target": record.target_paper_title, "citing": record.citing_paper_title,
                       "passages": snippets}, ensure_ascii=False)


def baseline_key(settings, method, query, row):
    return digest([settings.openai_base_url, settings.route("audit"), method, PROMPT, query,
                   row.document_sha256, CitationClassificationOutput.model_json_schema()])


def index_baselines(path, settings, cache):
    rows = sample(InvestigationResult.model_validate_json(path.read_bytes()))
    directory = path.parent / "evaluation"
    manifest = prepare_sample(rows, directory, True)
    previous = manifest["sample_id"]
    protocol = json.loads((directory / "protocol.json").read_bytes())
    if protocol != {"version": 2, "prompt": PROMPT, "sample_id": previous, "retrieval": RETRIEVAL}:
        raise ValueError("原始评测的抽样协议、检索设置或提示词不一致")
    docs = load_documents(rows, cache)
    inputs = load_predictions(directory / "predictions.json", rows)
    entries = {}
    for row in rows:
        for method in ("single", "retrieval"):
            item = inputs[row.evidence_id, method]
            query = baseline_input(row, docs[row.evidence_id][1], method)
            expected = digest([previous, method, item.model, PROMPT, query, row.evidence_id, row.document_sha256])
            checkpoint = directory / f"{row.evidence_id}_{method}.json"
            if (item.model != settings.route_label("audit") or item.fingerprint != expected or
                    Prediction.model_validate_json(checkpoint.read_bytes()) != item):
                raise ValueError(f"{row.evidence_id} 的原始对照实验与本地记录不一致")
            entries[baseline_key(settings, method, query, row)] = {
                "sample_id": previous, "fingerprint": expected, "prediction": item.prediction.model_dump(mode="json")
            }
    for key, value in entries.items():
        cache.set_json("baseline", key, value)


def semantic_packet(results, rows, docs, sample_id):
    by_id = {r.evidence_id: r for r in rows}
    claims = []
    for prediction in results:
        if prediction["abstained"]:
            continue
        row = by_id[prediction["evidence_id"]]
        body, _ = docs[row.evidence_id]
        claim = prediction["prediction"]
        quote = claim["verbatim_quote"].strip()
        key = digest([sample_id, row.document_sha256, prediction["method"],
                      prediction["fingerprint"], row.evidence_id, claim])
        prediction["claim_id"] = key
        paragraph = row.context.paragraph
        other = next((p for p in body if quote and quote in p), "")
        claims.append({
            "claim_id": key, "target": row.target_paper_title, "citing": row.citing_paper_title,
            "url": row.citing_paper_url, "version": row.version_read,
            "section": row.section_location, "paragraph": paragraph,
            "other": other if other != paragraph else "",
            "intent": INTENT_LABELS[CitationIntent(claim["citation_intent"])],
            "quote": quote, "rationale": claim["rationale"],
        })
    random.Random(sample_id).shuffle(claims)
    return {"sample_id": sample_id, "packet_id": digest([sample_id, claims]), "claims": claims}


def score_semantics(path, packet, results, docs, archive=None):
    data = review_bytes(path)
    reviews = SemanticReviewSet.model_validate_json(data)
    if reviews.sample_id != packet["sample_id"] or reviews.packet_id != packet["packet_id"]:
        raise ValueError("语义核验记录与本轮样本或预测不一致")
    by_id = {a.claim_id: a for a in reviews.annotations}
    if len(by_id) != len(reviews.annotations) or set(by_id) != {c["claim_id"] for c in packet["claims"]}:
        raise ValueError("所有提供判断的预测均须核验一次，拒答不参与语义核验")
    sources = {c["claim_id"]: c["url"] for c in packet["claims"]}
    for row in results:
        if row["abstained"]:
            continue
        item = by_id[row["claim_id"]]
        if item.source_url != sources[item.claim_id]:
            raise ValueError(f"{row['evidence_id']} 语义核验来源与所读论文不一致")
        if not item.quote and item.verdict != "undetermined":
            raise ValueError(f"{row['evidence_id']} 语义核验缺少原文依据")
        if archive and not any(p.location == item.location and item.quote in p.text
                               for p in archive.papers[row["evidence_id"]].passages):
            raise ValueError(f"{row['evidence_id']} 请使用存档中与短引对应的章节位置")
        if item.quote and not any(item.quote in p for p in docs[row["evidence_id"]][0]):
            raise ValueError(f"{row['evidence_id']} 语义核验短引无法在论文正文中逐字回查")
        row["semantic_review"] = item.model_dump()
    return {"source": reviews.source, "reviewer": reviews.reviewer, "packet_id": reviews.packet_id,
            "sha256": hashlib.sha256(data).hexdigest()}


def evaluate(path: Path, labels: Path | ReviewSet | None = None, *, prepare_only=False, offline=False,
             prepare_semantic=False, semantic_labels: Path | SemanticReviewSet | None = None,
             reuse_from: Path | None = None, use_excerpts: bool = False):
    offline = offline or prepare_semantic or semantic_labels is not None or use_excerpts
    if use_excerpts and (prepare_semantic or reuse_from):
        raise ValueError("摘录复算只读取已有预测和摘录。生成摘录请使用本机原文。")
    if prepare_semantic and (semantic_labels or labels):
        raise ValueError("生成语义核验页面时无需指定标注文件")
    if prepare_only and (offline or labels):
        raise ValueError("生成盲审页面时无需指定复算选项或标注文件")
    result = InvestigationResult.model_validate_json(path.read_bytes())
    rows = sample(result)
    out = path.parent / "evaluation"
    out.mkdir(exist_ok=True)
    manifest = prepare_sample(rows, out, offline)
    batch_id = manifest["sample_id"]
    prepare_archive = prepare_semantic and result.section_version == 2
    if use_excerpts and result.section_version != 2:
        raise ValueError("旧版调研未保存完整章节校验信息，请使用原始全文复算。")
    predictions_path = out / "predictions.json"
    archive_path = out / "excerpts.json"
    settings = Settings()
    if not offline:
        existing_archive = None
        if archive_path.exists():
            existing_archive = ExcerptArchive.load(archive_path.read_bytes(), rows, batch_id,
                                                   hashlib.sha256(predictions_path.read_bytes()).hexdigest())
        initial = existing_archive.papers if existing_archive else {}
        if not existing_archive and result.section_version == 2:
            load_documents(rows, LocalCache(settings.cache_dir),
                           works={p.paper_id: p for p in result.representative_papers}, excerpts=initial)
        render_annotation(out, manifest, rows, initial)
    if prepare_only:
        print(out / "标注.html")
        return

    archive = None
    archive_sha256 = None
    excerpts = {}
    if use_excerpts:
        raw_predictions = predictions_path.read_bytes()
        raw_archive = archive_path.read_bytes()
        archive_sha256 = hashlib.sha256(raw_archive).hexdigest()
        archive = ExcerptArchive.load(raw_archive, rows, batch_id, hashlib.sha256(raw_predictions).hexdigest())
        docs = archive.documents()
    else:
        cache = LocalCache(settings.cache_dir)
        docs = load_documents(rows, cache, works={p.paper_id: p for p in result.representative_papers},
                              excerpts=excerpts if prepare_archive else None,
                              predictions=load_predictions(predictions_path, rows) if prepare_archive else None)
    source, gold, label_hash = load_reviews(labels, batch_id, docs, excerpts=use_excerpts) if labels else (None, {}, None)
    protocol_path = out / "protocol.json"
    replay = offline or predictions_path.exists()
    if reuse_from:
        if replay:
            raise ValueError("已有预测时请使用离线复算")
        index_baselines(reuse_from, settings, cache)
    protocol = {"prompt": PROMPT, "sample_id": batch_id, "retrieval": RETRIEVAL}
    if manifest.get("version") == 2:
        protocol["version"] = 2
    if replay:
        if json.loads(protocol_path.read_bytes()) != protocol:
            raise ValueError("评测协议与抽样、提示词或检索设置不一致")
        saved = load_predictions(predictions_path, rows)
    else:
        saved = {}

    def predict(r):
        body, paragraphs = docs[r.evidence_id]
        predictions = []
        for method in METHODS:
            query = (archive.papers[r.evidence_id].retrieval_input if archive and method == "retrieval"
                     else baseline_input(r, paragraphs, method))
            origin = None
            dest = out / f"{r.evidence_id}_{method}.json"
            prior = saved[r.evidence_id, method] if replay else None
            model = prior.model if prior else settings.route_label("audit")
            if method == "full":
                model = r.analysis_method
            if manifest.get("version") == 2:
                fingerprint = digest([batch_id, method, model, PROMPT, query, r.evidence_id, r.document_sha256])
            else:
                baseline = saved[(r.evidence_id, "single")].model if saved else settings.route_label("audit")
                fingerprint = hashlib.sha256((batch_id + baseline + PROMPT + query).encode()).hexdigest()
            if dest.exists():
                checkpoint = Prediction.model_validate_json(dest.read_bytes())
                if replay and prior != checkpoint:
                    raise ValueError(f"{r.evidence_id} {method} 汇总预测与单篇记录不一致")
                prior = checkpoint
            if prior and (prior.evidence_id, prior.method, prior.model, prior.fingerprint) != (
                r.evidence_id, method, model, fingerprint
            ):
                raise ValueError(f"{r.evidence_id} {method} 预测与评测输入不一致")
            if method == "full":
                prediction = CitationClassificationOutput.model_validate(r, from_attributes=True)
                if prior and prior.prediction != prediction:
                    raise ValueError(f"{r.evidence_id} 完整系统预测与原始调研不一致")
            elif prior:
                prediction = prior.prediction
            else:
                cache_key = baseline_key(settings, method, query, r)
                cached = cache.get_json("baseline", cache_key)
                if cached is not None:
                    prediction = CitationClassificationOutput.model_validate(cached["prediction"])
                    origin = {"sample_id": cached["sample_id"], "fingerprint": cached["fingerprint"]}
                elif reuse_from:
                    raise ValueError(f"{r.evidence_id} 对照实验输入有变化，无法从原记录复用")
                else:
                    prediction = LLMClient(settings).complete_json(PROMPT, query, CitationClassificationOutput)
                    cache.set_json("baseline", cache_key, {"sample_id": batch_id, "fingerprint": fingerprint,
                                                           "prediction": prediction.model_dump(mode="json")})
            quote = prediction.verbatim_quote.strip()
            matched = bool(quote and any(quote in p for p in body))
            row = {
                "evidence_id": r.evidence_id, "method": method, "model": model,
                "fingerprint": fingerprint, "prediction": prediction.model_dump(mode="json"),
                "exact": matched, "unsupported": bool(quote and not matched),
                "abstained": prediction.citation_intent == CitationIntent.FULLTEXT_UNAVAILABLE,
            }
            if origin:
                row["reused_from"] = origin
            if not replay and not prior:
                write(dest, row)
            predictions.append(row)
        if not replay:
            print(r.evidence_id, flush=True)
        return predictions

    with ThreadPoolExecutor(max_workers=settings.analysis_subagents) as pool:
        results = [row for group in pool.map(predict, rows) for row in group]
    if not replay:
        write(protocol_path, protocol)
        write(predictions_path, results)
    semantic = None
    if prepare_semantic or semantic_labels or archive:
        packet = semantic_packet(results, rows, docs, batch_id)
        if archive:
            if archive.packet_id != packet["packet_id"]:
                raise ValueError("摘录无法复现原始语义核验编号")
            recorded = {(p["evidence_id"], p["method"]): p for p in json.loads(raw_predictions)}
            for row in results:
                previous = recorded[row["evidence_id"], row["method"]]
                if any(previous.get(key) != row[key] for key in ("exact", "unsupported", "abstained")):
                    raise ValueError(f"{row['evidence_id']} 摘录无法复现原文核查统计")
        if prepare_archive:
            archive = ExcerptArchive(
                sample_id=batch_id, packet_id=packet["packet_id"], papers=excerpts,
                predictions_sha256=hashlib.sha256(predictions_path.read_bytes()).hexdigest(),
            )
            by_claim = {r["claim_id"]: r["evidence_id"] for r in results if "claim_id" in r}
            if semantic_packet(results, rows, archive.documents(), batch_id)["packet_id"] != packet["packet_id"]:
                raise ValueError("存档引用段落不足以复现语义核验，请检查原文定位。")
            packet["claims"] = [with_passages(c, excerpts[by_claim[c["claim_id"]]], c["paragraph"])
                                for c in packet["claims"]]
            write(archive_path, archive.payload())
        if prepare_semantic:
            env = Environment(loader=FileSystemLoader(Path(__file__).parent), autoescape=True)
            page = env.get_template("semantic_annotation.html").render(**packet)
            render_annotation(out, manifest, rows, archive.papers if archive else None)
            page_path = out / "语义核验.html"
            page_path.write_text(page, encoding="utf-8")
            print(f"{page_path}，待核验 {len(packet['claims'])} 条，拒答 {sum(r['abstained'] for r in results)} 条")
            return
        if semantic_labels:
            semantic = score_semantics(semantic_labels, packet, results, docs, archive)
    scores = out / "scores"
    if archive:
        scores /= "excerpts"
    scores /= source or "unlabeled"
    if label_hash:
        scores /= label_hash
    if semantic:
        scores = scores / "semantic" / semantic["sha256"]
    scores.mkdir(parents=True, exist_ok=True)
    if labels:
        raw = review_bytes(labels)
        if hashlib.sha256(raw).hexdigest() != label_hash:
            raise ValueError("分类标注文件在评分期间发生变化")
        save_bytes(scores / "labels.json", raw)
    if semantic:
        raw = review_bytes(semantic_labels)
        if hashlib.sha256(raw).hexdigest() != semantic["sha256"]:
            raise ValueError("语义核验文件在评分期间发生变化")
        save_bytes(scores / "semantic_labels.json", raw)
    semantic_source = semantic["source"] if semantic else None
    metrics = {}
    for method in METHODS:
        subset = [r for r in results if r["method"] == method]
        n = len(subset)
        exact = sum(r["exact"] for r in subset)
        unmatched = sum(r["unsupported"] for r in subset)
        quoted = exact + unmatched
        abstentions = sum(r["abstained"] for r in subset)
        verdicts = [r["semantic_review"]["verdict"] for r in subset if "semantic_review" in r]
        unsupported = verdicts.count("unsupported")
        decidable = unsupported + verdicts.count("supported")
        for row in subset:
            if gold:
                expected = gold[row["evidence_id"]].citation_intent.value
                row["reference_intent"] = expected
                row["correct"] = row["prediction"]["citation_intent"] == expected
        correct = sum(r["correct"] for r in subset) if gold else None
        metrics[method] = {
            "n": n, "quoted": quoted, "unquoted": n - quoted, "exact": exact, "unsupported": unmatched,
            "unmatched_quote_rate": unmatched / quoted if quoted else None,
            "semantic_reviewed": len(verdicts), "semantic_decidable": decidable,
            "semantic_unsupported": unsupported if semantic else None,
            "semantic_supported": verdicts.count("supported") if semantic else None,
            "semantic_undetermined": verdicts.count("undetermined") if semantic else None,
            "semantic_source": semantic_source,
            "semantic_hallucination_rate": unsupported / decidable if decidable and semantic_source == "human" else None,
            "ai_unsupported_rate": unsupported / decidable if decidable and semantic_source == "ai_review" else None,
            "abstentions": abstentions, "answered": n - abstentions,
            "label_source": source, "correct": correct,
            "accuracy": correct / n if source == "human" else None,
            "ai_agreement": correct / n if source == "ai_review" else None,
        }
    write(scores / "metrics.json", metrics)
    if gold:
        disagreements = []
        for row in results:
            if row["method"] == "full" and not row["correct"]:
                key = row["evidence_id"]
                record = next(r for r in rows if r.evidence_id == key)
                disagreements.append({
                    "evidence_id": key, "title": record.citing_paper_title, "url": record.citing_paper_url,
                    "section": record.section_location, "system": row["prediction"],
                    source: gold[key].model_dump(mode="json"),
                })
        write(scores / "disagreements.json", {"sample_id": batch_id, "source": source, "records": disagreements})
    files = ["metrics.json"]
    if gold:
        files.extend(["labels.json", "disagreements.json"])
    if semantic:
        files.append("semantic_labels.json")
    write(scores / "comparison.json", {
        "sample_id": batch_id, "label_source": source,
        "score_scope": "excerpts" if archive else "fulltext",
        "excerpts_sha256": archive_sha256,
        "predictions_sha256": hashlib.sha256(predictions_path.read_bytes()).hexdigest(),
        "labels_sha256": label_hash, "semantic_review": semantic,
        "files_sha256": {key: hashlib.sha256((scores / key).read_bytes()).hexdigest() for key in files},
        "definition": "分类按全部样本计分，拒答计入分母。原文未匹配率仅在提供短引的回答中计算。"
                      "逐字匹配只核对文本。语义幻觉率为人工判定无据的数量除以人工可判定的数量，"
                      "AI 核验中的无据比例单列。拒答与无法判定单列，缺少人工判断时人工指标留空。",
        "rows": results,
    })
    print(scores / "metrics.json")
    print(metrics)
    return metrics


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("result", type=Path)
    parser.add_argument("--labels", type=Path, help="带有 sample_id 及 human 或 ai_review 来源的标注文件")
    parser.add_argument("--reuse-from", type=Path, help="同模型调研结果路径，仅复用原文和模型输入完全相同的对照预测")
    parser.add_argument("--prepare-semantic", action="store_true", help="离线生成匿名预测语义核验页面")
    parser.add_argument("--excerpts", action="store_true", help="使用存档引用段落与原始检索输入离线复算")
    parser.add_argument("--semantic-labels", type=Path, help="离线核验语义判断，按人工与 AI 来源分别计分")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--prepare-only", action="store_true", help="仅生成固定抽样与盲审页面，无需模型和本地 PDF")
    mode.add_argument("--offline", action="store_true", help="根据现有预测、原始调研及本地 PDF 复算，禁止请求模型")
    args = parser.parse_args()
    evaluate(args.result, args.labels, prepare_only=args.prepare_only, offline=args.offline, reuse_from=args.reuse_from,
             prepare_semantic=args.prepare_semantic, semantic_labels=args.semantic_labels, use_excerpts=args.excerpts)
