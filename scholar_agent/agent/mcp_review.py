import asyncio
import re
from pathlib import Path

from agno.tools.mcp import MCPTools
from anyio import BrokenResourceError, ClosedResourceError, EndOfStream
from fastmcp.exceptions import ClientError, FastMCPError
from mcp.shared.exceptions import MCPError

from scholar_agent.clients.arxiv_client import _normalize_title, arxiv_identifier
from scholar_agent.agent.run_control import checkpoint
from scholar_agent.models import DecisionTraceEntry, PaperMetadata


class _ReviewError(Exception):
    pass


async def _call(client: MCPTools, tool: str, timeout: int, **arguments) -> dict:
    await checkpoint()
    if client.session is None:
        raise _ReviewError(f"{tool} 尚未连接")
    try:
        async with asyncio.timeout(timeout):
            response = await client.session.call_tool(tool, arguments)
    except TimeoutError as error:
        raise _ReviewError(f"{tool} 请求超过 {timeout} 秒") from error
    except (MCPError, FastMCPError, ClientError, BrokenResourceError, ClosedResourceError,
            EndOfStream, OSError, RuntimeError, ValueError) as error:
        raise _ReviewError(f"{tool} 调用失败（{type(error).__name__}）") from error
    if response.is_error:
        raise _ReviewError(f"{tool} 返回工具错误")
    if not isinstance(response.structured_content, dict):
        raise _ReviewError(f"{tool} 缺少结构化结果")
    return response.structured_content


def _match_preprint(citing: PaperMetadata, results: list) -> tuple[str, str]:
    title = _normalize_title(citing.title)
    known = arxiv_identifier(citing.arxiv_id, citing.doi, citing.landing_url)
    matches = set()
    for item in results:
        if not isinstance(item, dict) or not all(isinstance(item.get(k), str) for k in ("title", "paper_id", "url")):
            raise _ReviewError("search_arxiv 的候选缺少题名、编号或链接")
        if item.get("source") != "arxiv" or _normalize_title(item["title"]) != title:
            continue
        identifier = arxiv_identifier(item["paper_id"])
        urls = {f"https://arxiv.org/abs/{identifier}", f"http://arxiv.org/abs/{identifier}"}
        if identifier and identifier == item["paper_id"] and item["url"].rstrip("/") in urls:
            matches.add(identifier)
    if not matches:
        return "", f"工具返回 {len(results)} 条记录，未取得题名与编号均可核实的预印本"
    if len({item.partition("v")[0] for item in matches}) > 1:
        return "", "同一题名对应多个 arXiv 编号，停止自动选择"
    identifier = max(matches, key=lambda item: int(item.partition("v")[2] or 0))
    if known and identifier.partition("v")[0] != known.partition("v")[0]:
        return "", "同题名候选与论文已有的 arXiv 编号冲突，停止自动选择"
    return identifier, f"已核对题名和预印本链接，候选编号为 arXiv:{identifier}"


async def find_preprint(
    paper_mcp: MCPTools, citing: PaperMetadata, traces: list[DecisionTraceEntry],
) -> str:
    identifier = ""
    try:
        if not _normalize_title(citing.title):
            raise _ReviewError("缺少可查询的论文题名")
        payload = await _call(paper_mcp, "search_arxiv", 45, query=citing.title, max_results=5)
        if not isinstance(payload.get("result"), list):
            raise _ReviewError("search_arxiv 缺少候选论文列表")
        identifier, outcome = _match_preprint(citing, payload["result"])
    except _ReviewError as error:
        outcome = str(error)
    traces.append(DecisionTraceEntry(
        step="MCP 预印本补查", trigger=f"未取得全文 · {citing.title}",
        action="调用 paper-search-mcp 的 search_arxiv，按完整题名查询最多 5 条记录",
        reason="规范化题名须完全一致，且预印本链接与返回编号须相符", outcome=outcome,
    ))
    return identifier


async def _search_anchors(client: MCPTools, key: str, term: str) -> str:
    result = await _call(client, "search_for_text_in_document_anchors", 15, document_key=key, text=term)
    text = result.get("result")
    if not isinstance(text, str):
        raise _ReviewError("Docling 未返回位置检索结果")
    # Docling 会在整句缺失时同时返回单词命中，只有独占一行的位置才是精确匹配。
    anchors = re.findall(r"^\[anchor:(#/texts/\d+)\]$", text, re.MULTILINE)
    if not anchors:
        if text.startswith("No exact text matches were found."):
            return f"“{term}”仅有关键词匹配"
        if text.startswith("No exact text matches nor individual keyword matches"):
            return f"未检索到“{term}”"
        raise _ReviewError("Docling 未提供可辨认的位置列表")
    checked = []
    for anchor in anchors[:3]:
        block = await _call(client, "get_text_of_document_item_at_anchor", 10,
                            document_key=key, document_anchor=anchor)
        if not isinstance(block.get("text"), str) or term.lower() not in block["text"].lower():
            raise _ReviewError(f"Docling 位置 {anchor} 的文本与检索词不符")
        checked.append(anchor)
    return f"“{term}”有 {len(anchors)} 处文字匹配，已核对位置 {'、'.join(checked)}"


async def inspect_anchors(
    docling_mcp: MCPTools, pdf_path: Path, representative: PaperMetadata, traces: list[DecisionTraceEntry],
) -> None:
    title = representative.title.strip()
    terms = list(dict.fromkeys([title.partition(":")[0].strip(), title]))
    try:
        if not title or not pdf_path.is_file() or pdf_path.suffix.lower() != ".pdf":
            raise _ReviewError("缺少代表作题名或可读取的本地 PDF")
        result = await _call(docling_mcp, "convert_document_into_docling_document", 180,
                             source=str(pdf_path.resolve()))
        key = result.get("document_key")
        if not isinstance(key, str) or not key:
            raise _ReviewError("Docling 缺少解析文档编号")
        findings = [await _search_anchors(docling_mcp, key, term) for term in terms if term]
        outcome = "。".join(findings)
    except _ReviewError as error:
        outcome = str(error)
    traces.append(DecisionTraceEntry(
        step="MCP 引用位置补查", trigger=f"正文未定位引用 · {title}",
        action="通过 Docling MCP 解析本地 PDF，按代表作题名查找文字位置并核对原文",
        reason="题名可能仅见于参考文献，文字匹配只提供复核线索", outcome=outcome,
    ))
