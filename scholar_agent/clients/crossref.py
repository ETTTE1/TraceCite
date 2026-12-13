import re
from urllib.parse import quote

import httpx
from tenacity import retry, stop_after_attempt, wait_exponential

from scholar_agent.clients.cache import LocalCache
from scholar_agent.models import PaperMetadata


CROSSREF_BASE = "https://api.crossref.org"
UNPAYWALL_BASE = "https://api.unpaywall.org/v2"


def _first_text(value: object) -> str:
    if isinstance(value, list):
        return str(value[0]).strip() if value else ""
    return str(value or "").strip()


def _canonical_doi(value: str) -> str:
    normalized = value.strip().lower()
    normalized = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", normalized)
    return normalized.rstrip(" .")


class CrossrefClient:
    def __init__(self, cache: LocalCache, mailto: str = "", timeout: float = 30.0) -> None:
        self.cache = cache
        self.mailto = mailto.strip()
        user_agent = "ScholarCitationAgent/0.1"
        if self.mailto:
            user_agent += f" (mailto:{self.mailto})"
        self.client = httpx.Client(
            timeout=timeout,
            headers={"User-Agent": user_agent},
            follow_redirects=True,
            limits=httpx.Limits(max_keepalive_connections=5, max_connections=10),
        )

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=1, max=8), reraise=True)
    def fetch_work(self, doi: str) -> dict:
        clean_doi = _canonical_doi(doi)
        if not clean_doi:
            raise ValueError("Crossref DOI 查询缺少 DOI。")
        cache_key = f"work:v2:{clean_doi}"
        cached = self.cache.get_json("crossref", cache_key)
        if cached is not None:
            return cached
        params = {"mailto": self.mailto} if self.mailto else {}
        response = self.client.get(f"{CROSSREF_BASE}/works/{quote(clean_doi, safe='')}", params=params)
        if response.status_code == 404:
            self.cache.set_json("crossref", cache_key, {})
            return {}
        response.raise_for_status()
        message = response.json().get("message") or {}
        self.cache.set_json("crossref", cache_key, message)
        return message

    def enrich_paper(self, paper: PaperMetadata) -> PaperMetadata:
        if not paper.doi:
            return paper
        message = self.fetch_work(paper.doi)
        if not paper.venue:
            event = message.get("event") or {}
            paper.venue = (
                _first_text(message.get("container-title"))
                or str(event.get("name") or "").strip()
                or _first_text(message.get("short-container-title"))
            )
        if not paper.landing_url:
            paper.landing_url = str(message.get("URL") or f"https://doi.org/{paper.doi}")
        if not paper.oa_pdf_url:
            for link in message.get("link") or []:
                url = str(link.get("URL") or "")
                content_type = str(link.get("content-type") or "").lower()
                if url and ("pdf" in content_type or url.lower().endswith(".pdf")):
                    paper.oa_pdf_url = url
                    break
        if "Crossref" not in paper.metadata_sources:
            paper.metadata_sources.append("Crossref")
        return paper


class UnpaywallClient:
    def __init__(self, cache: LocalCache, email: str, timeout: float = 30.0) -> None:
        self.cache = cache
        self.email = email.strip()
        if not self.email:
            raise ValueError("启用 Unpaywall 需要配置 UNPAYWALL_EMAIL。")
        self.client = httpx.Client(
            timeout=timeout,
            follow_redirects=True,
            limits=httpx.Limits(max_keepalive_connections=5, max_connections=10),
        )

    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=1, max=8), reraise=True)
    def fetch_work(self, doi: str) -> dict:
        clean_doi = _canonical_doi(doi)
        if not clean_doi:
            raise ValueError("Unpaywall DOI 查询缺少 DOI。")
        cache_key = f"work:v2:{clean_doi}"
        cached = self.cache.get_json("unpaywall", cache_key)
        if cached is not None:
            return cached
        response = self.client.get(
            f"{UNPAYWALL_BASE}/{quote(clean_doi, safe='')}",
            params={"email": self.email},
        )
        if response.status_code == 404:
            self.cache.set_json("unpaywall", cache_key, {})
            return {}
        response.raise_for_status()
        data = response.json()
        self.cache.set_json("unpaywall", cache_key, data)
        return data

    def enrich_paper(self, paper: PaperMetadata) -> PaperMetadata:
        if not paper.doi or paper.oa_pdf_url:
            return paper
        data = self.fetch_work(paper.doi)
        location = data.get("best_oa_location") or {}
        paper.oa_pdf_url = str(location.get("url_for_pdf") or "")
        if not paper.landing_url:
            paper.landing_url = str(location.get("url_for_landing_page") or data.get("doi_url") or "")
        if paper.oa_pdf_url and "Unpaywall" not in paper.metadata_sources:
            paper.metadata_sources.append("Unpaywall")
        return paper
