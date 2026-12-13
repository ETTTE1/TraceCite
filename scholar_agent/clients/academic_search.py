from urllib.parse import urlsplit

import httpx
from scholar_agent.agent.run_control import thread_checkpoint

from scholar_agent.clients.cache import LocalCache


def academic_url(url: str, *, papers: bool = False) -> bool:
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or parsed.netloc.lower() != host:
        return False
    domains = (
        "edu", "edu.cn", "edu.hk", "edu.sg", "ac.cn", "ac.uk", "ac.jp", "ac.kr",
        "cas.cn", "ieee.org", "acm.org", "isca-speech.org", "aclweb.org", "aaai.org",
        "microsoft.com", "ntt-review.jp", "nsfc.gov.cn", "cae.cn", "nae.edu", "nasonline.org",
    )
    if papers:
        domains += ("arxiv.org", "isca-archive.org", "aclanthology.org", "openreview.net",
                    "proceedings.mlr.press", "hal.science", "thecvf.com", "neurips.cc")
    return any(host == domain or host.endswith("." + domain) for domain in domains)


def search_academic_pages(query: str, key: str, cache: LocalCache, timeout: float, *, papers: bool = False) -> list[dict]:
    if not key:
        return []
    cache_key = f"academic:v1:{papers}:{query}"
    saved = cache.get_json("tavily", cache_key)
    if saved is not None:
        return saved
    thread_checkpoint()
    response = httpx.post(
        "https://api.tavily.com/search",
        headers={"Authorization": f"Bearer {key}"},
        json={"query": query[:390], "max_results": 5, "include_raw_content": "text"},
        timeout=timeout,
    )
    response.raise_for_status()
    results = [
        {"url": row["url"].split("#")[0], "text": row["raw_content"][:30000]}
        for row in response.json()["results"]
        if row.get("raw_content") and academic_url(row.get("url", ""), papers=papers)
    ]
    if results:
        cache.set_json("tavily", cache_key, results)
    return results
