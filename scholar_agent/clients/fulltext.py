import re
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from xml.etree.ElementTree import ParseError

import httpx
from bs4 import BeautifulSoup

from scholar_agent.clients.academic_search import search_academic_pages
from scholar_agent.agent.run_control import thread_checkpoint
from scholar_agent.clients.arxiv_client import ArxivClient, _normalize_title, arxiv_identifier
from scholar_agent.clients.cache import LocalCache
from scholar_agent.models import DecisionTraceEntry, PaperMetadata
from scholar_agent.parser.pdf_parser import download_pdf


def publisher_pdf(paper: PaperMetadata, timeout: float) -> str:
    doi = paper.doi.removeprefix("https://doi.org/").strip()
    if not re.fullmatch(r"10\.\d{4,9}/[^\s?#]+", doi):
        return ""
    if doi.lower().startswith("10.18653/v1/"):
        return f"https://aclanthology.org/{doi.split('/', 2)[2]}.pdf"
    response = httpx.get(f"https://doi.org/{doi}", timeout=timeout, follow_redirects=True)
    response.raise_for_status()
    if "application/pdf" in response.headers.get("content-type", ""):
        return str(response.url)
    soup = BeautifulSoup(response.content, "html.parser")

    def meta(name: str) -> str:
        tag = soup.find("meta", attrs={"name": name})
        return str(tag.get("content", "")).strip() if tag else ""

    declared = meta("citation_doi").removeprefix("https://doi.org/")
    if declared and declared.casefold() != doi.casefold():
        return ""
    if not declared and _normalize_title(meta("citation_title")) != _normalize_title(paper.title):
        return ""
    url = meta("citation_pdf_url")
    if not url:
        return ""
    pdf = urljoin(str(response.url), url)
    parsed = urlsplit(pdf)
    return pdf if parsed.scheme == "https" and parsed.hostname == response.url.host else ""


def acquire_fulltext_with_fallback(
    citing_paper: PaperMetadata,
    cache: LocalCache,
    arxiv_client: ArxivClient,
    timeout: float = 30.0,
    *,
    use_arxiv: bool = True,
    tavily_api_key: str = "",
) -> tuple[Path | None, str, list[DecisionTraceEntry]]:
    paper = citing_paper
    traces: list[DecisionTraceEntry] = []
    attempted: set[str] = set()
    short_timeout = min(timeout, 10.0)
    key = f"{paper.paper_id}:{_normalize_title(paper.title)}"

    def trace(channel: str, outcome: str) -> None:
        traces.append(DecisionTraceEntry(
            step="全文获取", trigger=paper.title, action=channel,
            reason="按论文标识符或题名核查公开全文", outcome=outcome,
        ))

    def fetch(url: str, version: str) -> Path | None:
        if not url or url in attempted:
            return None
        if not use_arxiv and arxiv_identifier(url):
            return None
        thread_checkpoint()
        attempted.add(url)
        dest = cache.get_pdf_path(f"{paper.paper_id}:{url}")
        ok, status = download_pdf(url, dest, timeout=timeout)
        trace(f"{version} · {url.split('?')[0]}", status)
        if not ok:
            return None
        paper.oa_pdf_url = url
        if "?" not in url:
            cache.set_json("fulltext", key, {"url": url, "version": version})
        return dest

    previous = cache.get_json("fulltext", key)
    links = [(previous["url"], previous["version"])] if previous else []
    links.extend((url, "ARXIV_PREPRINT" if arxiv_identifier(url) else "OA_PDF")
                 for url in [paper.oa_pdf_url, *paper.alternate_pdf_urls] if url)
    known_id = arxiv_identifier(paper.arxiv_id, paper.doi, paper.landing_url, paper.oa_pdf_url)
    if use_arxiv and known_id:
        links.append((f"https://arxiv.org/pdf/{known_id}", "ARXIV_PREPRINT"))
    for url, version in links:
        if path := fetch(url, version):
            return path, version, traces

    if paper.doi and not arxiv_identifier(paper.doi):
        try:
            thread_checkpoint()
            url = publisher_pdf(paper, short_timeout)
            if path := fetch(url, "PUBLISHER_PDF"):
                return path, "PUBLISHER_PDF", traces
            if not url:
                trace("DOI 出版页面", "未找到身份一致的公开 PDF")
        except httpx.HTTPError as error:
            trace("DOI 出版页面", type(error).__name__)

    if use_arxiv:
        try:
            thread_checkpoint()
            match = arxiv_client.search_preprint_by_title(paper.title)
            if match:
                paper.arxiv_id, url = match
                if path := fetch(url, "ARXIV_PREPRINT"):
                    return path, "ARXIV_PREPRINT", traces
            else:
                trace("arXiv 标题检索", "未找到题名一致的预印本")
        except (httpx.HTTPError, ParseError) as error:
            trace("arXiv 标题检索", type(error).__name__)

    if tavily_api_key and paper.authors:
        try:
            pages = search_academic_pages(f'"{paper.title}" filetype:pdf', tavily_api_key, cache, short_timeout, papers=True)
        except httpx.HTTPError as error:
            trace("公开学术站点检索", type(error).__name__)
            return None, "UNAVAILABLE", traces
        for page in pages:
            heading = _normalize_title(page["text"][:1600])
            if _normalize_title(paper.title) not in heading or not any(
                author.name and _normalize_title(author.name) in heading for author in paper.authors
            ):
                continue
            if path := fetch(page["url"], "PUBLIC_PDF"):
                return path, "PUBLIC_PDF", traces
        trace("公开学术站点检索", "未检得题名、作者及内容格式均匹配的 PDF")
    return None, "UNAVAILABLE", traces
