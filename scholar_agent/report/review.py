import json
import re

from pydantic import BaseModel, ConfigDict

from scholar_agent.config import Settings
from scholar_agent.agent.llm import LLMClient
from scholar_agent.clients.cache import LocalCache
from scholar_agent.prompts import render_prompt


class Finding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    statement: str
    evidence_ids: list[str]


class Review(BaseModel):
    model_config = ConfigDict(extra="forbid")
    findings: list[Finding]


def generate_review(settings: Settings, records: list[dict], positive: bool) -> str:
    cache = LocalCache(settings.cache_dir)
    payload = json.dumps(records, ensure_ascii=False)
    prompt = render_prompt("review_responses", positive=positive)
    key = json.dumps([settings.openai_base_url, settings.route("report"), prompt, payload, Review.model_json_schema()])
    saved = cache.get_json("review", key)
    if saved is not None:
        return render_review(Review.model_validate(saved), records)
    client = LLMClient(settings)
    for attempt in range(2):
        review = client.complete_json(prompt, payload, Review, stage="report")
        cache.set_json("review_audit", json.dumps([key, attempt, review.model_dump()]), {
            "model": settings.report_model, "reasoning_effort": settings.report_effort,
            "prompt": prompt, "inputs": records, "output": review.model_dump(),
        })
        try:
            rendered = render_review(review, records)
        except ValueError as error:
            if attempt:
                raise
            prompt += f"\n上次未通过内容核查，原因是{error}。每条仅保留一句直接结论，删除所有非必要数字。保留原段落交代的语种。"
            continue
        cache.set_json("review", key, review.model_dump())
        return rendered


def render_review(review: Review, records: list[dict]) -> str:
    by_id = {record["evidence_id"]: record for record in records}
    if [finding.evidence_ids for finding in review.findings] != [[key] for key in by_id]:
        raise ValueError("终审结论需要逐条对应输入证据")
    paragraphs = []
    for finding in review.findings:
        statement = finding.statement.strip()
        if not statement or not re.search(r"[一-鿿]", statement) or re.search(r"E\d+", statement):
            raise ValueError("终审结论格式错误")
        supporting = [by_id[key] for key in finding.evidence_ids]
        if re.search(r"优于|胜过|超过|领先于|排名第|表现最佳|排名最高", statement) and not any(
            re.search(r"\b(?:outperform(?:s|ed|ing)?|better than|superior to|ranks? first|surpass(?:es|ed)?)\b",
                      record["verbatim_quote"], re.I)
            for record in supporting
        ):
            raise ValueError("短引未明确陈述比较关系，保留针对目标工作的评价和指标")
        facts = " ".join(f"{r['target']} {r['citing']} {r['section']} {r['verbatim_quote']}" for r in supporting)
        for value in re.findall(r"(?<![\dA-Za-z])\d+(?:\.\d+)?%?", statement):
            if not re.search(r"(?<![\d.])" + re.escape(value) + r"(?!\d|\.\d)", facts):
                raise ValueError(f"终审出现证据之外的数字 {value}")
        sources = []
        for key in dict.fromkeys(finding.evidence_ids):
            record = by_id[key]
            sources.append(f"[{key}] {record['section']} “{record['verbatim_quote']}”")
        paragraphs.append(statement + "\n" + "\n".join(sources))
    if not paragraphs:
        raise ValueError("终审结果为空")
    return "\n\n".join(paragraphs)
