import logging
import time
import httpx
from tenacity import retry, stop_after_attempt, wait_exponential

from scholar_agent.clients.cache import LocalCache
from scholar_agent.agent.run_control import thread_checkpoint
from scholar_agent.models import AuthorCandidate, AuthorInfo, PaperMetadata


S2_BASE = "https://api.semanticscholar.org/graph/v1"

_TOPIC_ALIASES = {
    "对话系统": "dialogue systems",
    "语音识别": "speech recognition",
    "语音合成": "speech synthesis",
    "多模态大模型": "multimodal large language models",
    "大语言模型": "large language models",
    "智能体系统": "agent systems",
    "科学智能": "ai for science",
    "机器翻译": "machine translation",
    "大语言模型推理": "large language model reasoning",
    "自然语言处理": "natural language processing",
}
def _normalize_s2_paper(item: dict) -> PaperMetadata:
    ext = item.get("externalIds") or {}
    oa_pdf = (item.get("openAccessPdf") or {}).get("url") or ""
    arxiv_id = ext.get("ArXiv") or ""
    doi = ext.get("DOI") or ""
    paper_id = item.get("paperId") or doi or arxiv_id or (item.get("title") or "")
    authors = [
        AuthorInfo(
            author_id=str(a.get("authorId") or ""),
            position="first" if index == 0 else "",
            name=a.get("name") or "",
            affiliation=(a.get("affiliations") or [""])[0],
        )
        for index, a in enumerate(item.get("authors") or [])
        if a.get("name")
    ]
    return PaperMetadata(
        paper_id=paper_id,
        doi=doi,
        arxiv_id=arxiv_id,
        s2_id=item.get("paperId") or "",
        title=(item.get("title") or "").strip(),
        year=item.get("year"),
        venue=item.get("venue") or "",
        cited_by_count=int(item.get("citationCount") or 0),
        oa_pdf_url=oa_pdf,
        landing_url=item.get("url") or (f"https://doi.org/{doi}" if doi else ""),
        authors=authors,
        abstract=item.get("abstract") or "",
        metadata_sources=["Semantic Scholar"],
    )


def _normalize_s2_author(item: dict) -> AuthorCandidate:
    external_ids = item.get("externalIds") or {}
    return AuthorCandidate(
        author_id=str(item.get("authorId") or ""),
        source="SemanticScholar",
        name=item.get("name") or "",
        affiliations=item.get("affiliations") or [],
        works_count=int(item.get("paperCount") or 0),
        cited_by_count=int(item.get("citationCount") or 0),
        orcid=external_ids.get("ORCID") or "",
        homepage_url=item.get("homepage") or "",
        representative_titles=[
            title for title in (item.get("representativeTitles") or []) if title
        ],
    )


class SemanticScholarClient:
    def __init__(self, cache: LocalCache, api_key: str = "", timeout: float = 30.0) -> None:
        self.cache = cache
        self.has_key = bool(api_key)
        headers = {"User-Agent": "ScholarCitationAgent/0.1"}
        if api_key:
            headers["x-api-key"] = api_key
        self.client = httpx.Client(
            timeout=timeout,
            headers=headers,
            follow_redirects=True,
            limits=httpx.Limits(max_keepalive_connections=5, max_connections=10),
        )
        self._last_req_ts = 0.0

    def _throttle(self) -> None:
        min_interval = 1.05 if self.has_key else 3.0
        elapsed = time.monotonic() - self._last_req_ts
        if elapsed < min_interval:
            time.sleep(min_interval - elapsed)
        self._last_req_ts = time.monotonic()

    @retry(stop=stop_after_attempt(2), wait=wait_exponential(multiplier=2, min=2, max=4), reraise=True)
    def _get(self, path: str, params: dict) -> dict | None:
        self._throttle()
        thread_checkpoint()
        resp = self.client.get(f"{S2_BASE}{path}", params=params)
        if resp.status_code == 404:
            return None
        if resp.status_code == 429:
            retry_after = int(resp.headers.get("Retry-After", "2"))
            time.sleep(min(max(retry_after, 2), 60))
            raise RuntimeError(
                "Semantic Scholar 返回 429 限流；客户端已按密钥限额控制为每秒一次，"
                "请检查密钥是否已生效或等待服务端配额恢复。"
            )
        resp.raise_for_status()
        return resp.json()

    def search_authors(
        self,
        name: str,
        affiliation_hint: str = "",
        focus_topics: list[str] | None = None,
        limit: int = 20,
    ) -> list[AuthorCandidate]:
        topics: list[str] = []
        for topic in focus_topics or []:
            clean_topic = topic.strip()
            if not clean_topic:
                continue
            aliases = [
                english_name
                for chinese_name, english_name in _TOPIC_ALIASES.items()
                if chinese_name in clean_topic
            ]
            topics.extend(aliases or [clean_topic])
        topics = list(dict.fromkeys(topics))
        cache_key = f"s2_authors:v3:{name}:{affiliation_hint}:{','.join(topics)}:{limit}"
        cached = self.cache.get_json("s2", cache_key)
        if cached is None:
            data = self._get(
                "/author/search",
                {
                    "query": name,
                    "limit": limit,
                    "fields": "name,affiliations,paperCount,citationCount,homepage,externalIds",
                },
            )
            results = (data or {}).get("data") or []
            for result in results[:5]:
                author_id = str(result.get("authorId") or "")
                if not author_id:
                    continue
                try:
                    paper_data = self._get(
                        f"/author/{author_id}/papers",
                        {
                            "limit": 10,
                            "fields": "title",
                        },
                    )
                except RuntimeError as exc:
                    logging.getLogger(__name__).warning("辅助检索中断，保留已有候选：%s", exc)
                    return [_normalize_s2_author(item) for item in results]
                representative_titles = result.setdefault("representativeTitles", [])
                for p in (paper_data or {}).get("data") or []:
                    title = str(p.get("title") or "").strip()
                    if title and title not in representative_titles:
                        representative_titles.append(title)
            cached = results
            self.cache.set_json("s2", cache_key, cached)

        return [_normalize_s2_author(item) for item in cached]

    def fetch_author(self, author_id: str) -> AuthorCandidate:
        clean_author_id = author_id.strip()
        if not clean_author_id:
            raise ValueError("Semantic Scholar 作者查询缺少作者编号。")
        cache_key = f"s2_author:v1:{clean_author_id}"
        cached = self.cache.get_json("s2", cache_key)
        if cached is None:
            cached = self._get(
                f"/author/{clean_author_id}",
                {
                    "fields": (
                        "name,affiliations,paperCount,citationCount,homepage,externalIds"
                    )
                },
            )
            if cached is None:
                raise ValueError(f"Semantic Scholar 未找到作者编号 {clean_author_id}。")
            self.cache.set_json("s2", cache_key, cached)
        return _normalize_s2_author(cached)

    def fetch_author_works(self, author_id: str, year_from: int, year_to: int, max_works: int = 100) -> list[PaperMetadata]:
        cache_key = f"s2_works:{author_id}:{year_from}:{year_to}:{max_works}"
        cached = self.cache.get_json("s2", cache_key)
        if cached is None:
            data = self._get(
                f"/author/{author_id}/papers",
                {
                    "limit": min(max_works, 100),
                    "fields": (
                        "title,year,venue,citationCount,openAccessPdf,externalIds,url,"
                        "authors,abstract"
                    ),
                },
            )
            cached = (data or {}).get("data") or []
            self.cache.set_json("s2", cache_key, cached)

        works = [_normalize_s2_paper(item) for item in cached if item.get("title")]
        return [w for w in works if w.year is not None and year_from <= w.year <= year_to]

    def fetch_citing_papers(self, s2_paper_id: str, limit: int = 30) -> list[PaperMetadata]:
        cache_key = f"s2_citing_full:{s2_paper_id}:{limit}"
        cached = self.cache.get_json("s2", cache_key)
        if cached is None:
            data = self._get(
                f"/paper/{s2_paper_id}/citations",
                {
                    "limit": limit,
                    "fields": (
                        "isInfluential,citingPaper.paperId,citingPaper.title,citingPaper.year,"
                        "citingPaper.venue,citingPaper.citationCount,citingPaper.openAccessPdf,"
                        "citingPaper.externalIds,citingPaper.url,citingPaper.authors,"
                        "citingPaper.abstract"
                    ),
                },
            )
            cached = (data or {}).get("data") or []
            self.cache.set_json("s2", cache_key, cached)

        papers: list[PaperMetadata] = []
        for item in cached:
            cp = item.get("citingPaper") or {}
            if not cp.get("title"):
                continue
            paper = _normalize_s2_paper(cp)
            paper.is_influential = bool(item.get("isInfluential"))
            papers.append(paper)
        return papers

    def fetch_influential_citations(self, doi: str = "", arxiv_id: str = "", limit: int = 50) -> dict[str, dict]:
        lookup_id = ""
        if doi:
            lookup_id = f"DOI:{doi}"
        elif arxiv_id:
            clean_id = arxiv_id.split("v")[0]
            lookup_id = f"ARXIV:{clean_id}"
        if not lookup_id:
            return {}

        cache_key = f"s2_cites:{lookup_id}:{limit}"
        cached = self.cache.get_json("s2", cache_key)
        if cached is not None:
            return cached

        data = self._get(
            f"/paper/{lookup_id}/citations",
            {
                "fields": "isInfluential,intents,contexts,citingPaper.title,citingPaper.year,citingPaper.openAccessPdf,citingPaper.externalIds",
                "limit": limit,
            },
        )
        mapping: dict[str, dict] = {}
        if data and data.get("data"):
            for item in data["data"]:
                cp = item.get("citingPaper") or {}
                title_norm = (cp.get("title") or "").strip().lower()
                if not title_norm:
                    continue
                oa_pdf = (cp.get("openAccessPdf") or {}).get("url") or ""
                ext_ids = cp.get("externalIds") or {}
                mapping[title_norm] = {
                    "is_influential": bool(item.get("isInfluential")),
                    "intents": item.get("intents") or [],
                    "oa_pdf_url": oa_pdf,
                    "arxiv_id": ext_ids.get("ArXiv") or "",
                    "doi": ext_ids.get("DOI") or "",
                }
        self.cache.set_json("s2", cache_key, mapping)
        return mapping
