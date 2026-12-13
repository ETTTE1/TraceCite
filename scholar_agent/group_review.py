import argparse
import hashlib
import json
import unicodedata
from collections import Counter
from pathlib import Path

from jinja2 import Environment, FileSystemLoader
from pydantic import BaseModel, ConfigDict, Field

from scholar_agent.evaluate import (
    METHODS, PROMPT, RETRIEVAL, ReviewSet, SemanticReviewSet, baseline_input, digest,
    load_predictions, load_reviews, prepare_sample, sample, score_semantics, semantic_packet, write,
)
from scholar_agent.evaluation_excerpts import ExcerptArchive, with_passages
from scholar_agent.models import CitationIntent, InvestigationResult
from scholar_agent.report.exporter import INTENT_LABELS


class Submission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assignment_id: str = Field(pattern=r"^[a-f0-9]{64}$")
    classification_sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    review: ReviewSet | SemanticReviewSet


def _people(names):
    if names is None:
        return ["", "", ""]
    names = [name.strip() for name in names]
    identities = {unicodedata.normalize("NFKC", "".join(name.split())).casefold() for name in names}
    if len(names) != 3 or "" in identities or len(identities) != 3:
        raise ValueError("请填写三位不同的复核人姓名。")
    return names


class ReviewBatch:
    def __init__(self, directory: Path):
        result = InvestigationResult.model_validate_json((directory.parent / "investigation_result.json").read_bytes())
        rows = sample(result)
        manifest = prepare_sample(rows, directory, offline=True)
        self.sample_id = manifest["sample_id"]
        protocol = json.loads((directory / "protocol.json").read_bytes())
        if protocol != {"version": 2, "sample_id": self.sample_id, "prompt": PROMPT, "retrieval": RETRIEVAL}:
            raise ValueError("请核对抽样编号、提示词和检索协议。")
        predictions = directory / "predictions.json"
        self.archive = ExcerptArchive.load((directory / "excerpts.json").read_bytes(), rows, self.sample_id,
                                           hashlib.sha256(predictions.read_bytes()).hexdigest())
        self.docs = self.archive.documents()
        self.papers = {
            paper["id"]: with_passages(paper, self.archive.papers[paper["id"]], row.context.paragraph)
            for paper, row in zip(manifest["papers"], rows, strict=True)
        }
        saved = load_predictions(predictions, rows)
        self.results = []
        for row in rows:
            key = row.evidence_id
            for method in METHODS:
                item = saved[key, method]
                query = (self.archive.papers[key].retrieval_input if method == "retrieval"
                         else baseline_input(row, (), method))
                if item.fingerprint != digest([self.sample_id, method, item.model, PROMPT, query, key, row.document_sha256]):
                    raise ValueError(f"{key} 预测记录与本轮调研不一致。")
                self.results.append({
                    **item.model_dump(mode="json"),
                    "abstained": item.prediction.citation_intent == CitationIntent.FULLTEXT_UNAVAILABLE,
                })
        self.packet = semantic_packet(self.results, rows, self.docs, self.sample_id)
        if self.packet["packet_id"] != self.archive.packet_id:
            raise ValueError("语义核验包与本轮匿名主张不一致。")
        self.owners = {r["claim_id"]: r["evidence_id"] for r in self.results if not r["abstained"]}

    def assignments(self, reviewers=None):
        names = _people(reviewers)
        counts = Counter(self.owners.values())
        seats = [[], [], []]
        loads = [0, 0, 0]
        for key in sorted(self.papers, key=lambda k: -counts[k]):
            seat = min(range(3), key=lambda i: (len(seats[i]), loads[i], i))
            seats[seat].append(key)
            loads[seat] += counts[key]
        header = {"version": 1, "sample_id": self.sample_id, "packet_id": self.archive.packet_id,
                  "excerpts_sha256": self.archive.payload()["sha256"], "reviewers": names}
        assignments = []
        for i, papers in enumerate(seats, start=1):
            claims = [c["claim_id"] for c in self.packet["claims"] if self.owners[c["claim_id"]] in papers]
            part = {"number": i, "reviewer": names[i-1], "papers": papers, "claims": claims}
            assignments.append({**part, "assignment_id": digest([header, part])})
        return {**header, "assignments": assignments}

    def split(self, out: Path, reviewers=None):
        manifest = self.assignments(reviewers)
        env = Environment(loader=FileSystemLoader(Path(__file__).parent), autoescape=True)
        intents = {k.value: v for k, v in INTENT_LABELS.items() if k != CitationIntent.FULLTEXT_UNAVAILABLE}
        out.mkdir(parents=True, exist_ok=False)
        (out / "returns").mkdir()
        write(out / "assignments.json", manifest)
        for part in manifest["assignments"]:
            folder = out / f"reviewer_{part['number']}"
            folder.mkdir()
            public = {k: part[k] for k in ("number", "reviewer", "assignment_id")}
            public["papers"] = [key for key in self.papers if key in part["papers"]]
            classification = env.get_template("annotation.html").render(
                sample_id=self.sample_id, papers=[self.papers[k] for k in public["papers"]],
                group=public, intents=intents,
            )
            claims = [with_passages(c, self.archive.papers[self.owners[c["claim_id"]]], c["paragraph"])
                      for c in self.packet["claims"] if c["claim_id"] in part["claims"]]
            support = env.get_template("semantic_annotation.html").render(
                sample_id=self.sample_id, packet_id=self.archive.packet_id, claims=claims, group=public,
            )
            (folder / "01_引用用途.html").write_text(classification, encoding="utf-8")
            (folder / "02_语义核验.html").write_text(support, encoding="utf-8")
            print(f"{folder}　{len(part['papers'])} 篇论文，{len(claims)} 条主张")
        print(f"每人只领取自己的目录。完成两份页面后，将导出的 JSON 文件汇集到 {out / 'returns'}。")

    def collect(self, group: Path, *, merge: bool):
        manifest = json.loads((group / "assignments.json").read_bytes())
        declared = manifest["reviewers"]
        expected = self.assignments(declared if any(declared) else None)
        if manifest != expected:
            raise ValueError("分工清单与本轮样本、版本或匿名主张不一致。")
        parts = {part["assignment_id"]: part for part in expected["assignments"]}
        received = {}
        for path in sorted((group / "returns").glob("*.json")):
            data = path.read_bytes()
            raw = json.loads(data)
            if isinstance(raw, dict) and raw.get("source") == "ai_review":
                raise ValueError(f"{path.name} 属于 AI 复核，请提交分工页面导出的人工结果。")
            form = Submission.model_validate(raw)
            review = form.review
            if review.source != "human" or review.sample_id != self.sample_id or form.assignment_id not in parts:
                raise ValueError(f"{path.name} 的来源、样本或分工编号不一致。")
            part = parts[form.assignment_id]
            semantic = isinstance(review, SemanticReviewSet)
            task = "claims" if semantic else "papers"
            if semantic:
                if review.packet_id != self.archive.packet_id:
                    raise ValueError(f"{path.name} 的语义核验版本不一致。")
                ids = [entry.claim_id for entry in review.annotations]
            else:
                if form.classification_sha256 is not None:
                    raise ValueError(f"{path.name} 分类文件格式不符。")
                ids = [entry.evidence_id for entry in review.annotations]
            if not ids or len(set(ids)) != len(ids) or set(ids) != set(part[task]):
                raise ValueError(f"{path.name} 中存在重复、遗漏或其他人的任务。")
            key = (part["number"], task)
            if key in received:
                raise ValueError(f"{path.name} 重复提交了同一项分工。")
            received[key] = (form, hashlib.sha256(data).hexdigest())

        names, labels, claims, audit = [], [], [], []
        for part in expected["assignments"]:
            number = part["number"]
            if (number, "papers") not in received:
                raise ValueError(f"尚未收到第 {number} 人的引用用途标注。")
            classification, label_hash = received[number, "papers"]
            authors = {a.reviewer for a in classification.review.annotations}
            if len(authors) != 1 or (part["reviewer"] and part["reviewer"] not in authors):
                raise ValueError(f"第 {number} 人的分类复核姓名与分工不一致。")
            name = authors.pop()
            names.append(name)
            labels.extend(classification.review.annotations)
            claim_hash = None
            if part["claims"]:
                if (number, "claims") not in received:
                    raise ValueError(f"尚未收到第 {number} 人的语义核验。")
                support, claim_hash = received[number, "claims"]
                if support.review.reviewer != name or support.classification_sha256 != label_hash:
                    raise ValueError(f"第 {number} 人的语义核验与分类复核人或分类文件版本不一致。")
                claims.extend(support.review.annotations)
            audit.append({**part, "reviewer": name, "labels_sha256": label_hash, "semantic_sha256": claim_hash})
        people = _people(names)
        classification = ReviewSet(source="human", sample_id=self.sample_id, annotations=labels)
        load_reviews(classification, self.sample_id, self.docs, excerpts=True)
        support = None
        if self.owners:
            support = SemanticReviewSet(task="semantic_support", source="human", sample_id=self.sample_id,
                                        packet_id=self.archive.packet_id, reviewer="、".join(people), annotations=claims)
            score_semantics(support, self.packet, self.results, self.docs, self.archive)
        print(f"已核对 {len(people)} 位复核人、{len(labels)} 篇引用论文、{len(claims)} 条匿名主张。")
        if merge:
            out = group / "merged"
            out.mkdir(exist_ok=False)
            write(out / "human.json", classification.model_dump(mode="json"))
            if support:
                write(out / "semantic.json", support.model_dump(mode="json"))
            write(out / "origin.json", {"source": "human", **expected, "reviewers": people,
                                         "assignments": audit, "manifest_sha256": digest(manifest)})
            print(f"合并文件已写入 {out}。")


def main():
    parser = argparse.ArgumentParser(description="将引用论文分给三人独立核查，校验并合并人工标注。")
    commands = parser.add_subparsers(dest="action", required=True)
    for action, help_text in (("split", "生成三份离线盲审材料"), ("check", "校验所有提交"), ("merge", "校验后合并")):
        command = commands.add_parser(action, help=help_text)
        command.add_argument("evaluation", type=Path, help="包含样本、预测和摘录的 evaluation 目录")
        if action == "split":
            command.add_argument("--out", type=Path, required=True, help="新建分工目录")
            command.add_argument("--reviewers", nargs=3, help="按顺序指定三名复核人，省略时由本人填写姓名")
        else:
            command.add_argument("--group", type=Path, required=True, help="保存清单与 returns 目录的分工目录")
    args = parser.parse_args()
    batch = ReviewBatch(args.evaluation)
    if args.action == "split":
        batch.split(args.out, args.reviewers)
    else:
        batch.collect(args.group, merge=args.action == "merge")


if __name__ == "__main__":
    main()
