import hashlib
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Passage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    location: str = Field(pattern=r"^.* \(Para [1-9][0-9]*\)$")
    text: str = Field(min_length=1)
    quote_only: bool = Field(default=False, exclude_if=lambda value: not value)


class PaperExcerpts(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    document_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    parsed_sha256: str
    passages: list[Passage] = Field(min_length=1)
    retrieval_input: str = Field(min_length=1)


class ExcerptArchive(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: Literal[1] = 1
    sample_id: str
    packet_id: str
    predictions_sha256: str
    papers: dict[str, PaperExcerpts]

    def payload(self):
        data = self.model_dump()
        data["sha256"] = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
        return data

    @classmethod
    def load(cls, raw, rows, batch_id, predictions_sha256):
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("摘录文件格式无效")
        checksum = data.pop("sha256", None)
        archive = cls.model_validate(data)
        if checksum != archive.payload()["sha256"]:
            raise ValueError("摘录摘要不一致，请重新取得原始摘录。")
        if archive.sample_id != batch_id or archive.predictions_sha256 != predictions_sha256:
            raise ValueError("摘录与原始样本或预测不一致")
        if set(archive.papers) != {r.evidence_id for r in rows}:
            raise ValueError("摘录与抽样论文编号不一致")
        for row in rows:
            key = row.evidence_id
            paper = archive.papers[key]
            if paper.document_sha256 != row.document_sha256 or paper.parsed_sha256 != row.parsed_sha256:
                raise ValueError(f"{key} 摘录与所读 PDF 或解析文件不一致")
            if not any(p.location == row.section_location and p.text == row.context.paragraph
                       and row.verbatim_quote in p.text for p in paper.passages):
                raise ValueError(f"{key} 摘录缺失主引用段落或其位置不一致")
        return archive

    def documents(self):
        return {key: ([p.text for p in paper.passages], None) for key, paper in self.papers.items()}


def cited_passages(row, doc, body, target, quotes=()):
    from scholar_agent.parser.pdf_parser import find_citation_contexts

    contexts = find_citation_contexts(doc, target)
    if row.context not in contexts:
        raise ValueError(f"{row.evidence_id} 原始引用位置未能复现")
    anchors = {(c.section_title, c.paragraph_index, c.paragraph) for c in contexts}
    # 对照实验可能摘录没有目标引用标记的段落。保留首次原文匹配，单独用于语义核验。
    quoted = {next((p for p in body if quote in p), "") for quote in quotes if quote}
    quoted.discard("")
    passages = []
    for section in doc.sections:
        for i, text in enumerate(section.paragraphs):
            key = (section.section_title, i, text)
            if key not in anchors and text not in quoted:
                continue
            if text not in body:
                raise ValueError(f"{row.evidence_id} 引用段落未通过正文核对")
            passages.append(Passage(location=f"{section.section_title} (Para {i + 1})", text=text,
                                    quote_only=key not in anchors))
            anchors.discard(key)
            quoted.discard(text)
    if anchors or not any(p.location == row.section_location and p.text == row.context.paragraph for p in passages):
        raise ValueError(f"{row.evidence_id} 引用位置与所读版本不一致")
    return passages


def with_passages(item, paper, primary):
    return {**item, "paragraph": primary, "additional_passages": [
        p.model_dump() for p in paper.passages
        if (not p.quote_only or p.text == item.get("other")) and (p.text != primary or p.location != item["section"])
    ]}
