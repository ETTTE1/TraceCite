import re
import time
from functools import lru_cache
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup

from scholar_agent.models import DecisionTraceEntry, ScholarCredential
from scholar_agent.config import load_settings
from scholar_agent.clients.cache import LocalCache


ACL_URL = "https://www.aclweb.org/aclwiki/ACL_Fellows"


def normalized(text):
    return " ".join(re.findall(r"[^\W_]+", text.casefold()))


@lru_cache(maxsize=2)
def acl_roster(day, cache):
    saved = cache.get_json("acl", ACL_URL)
    if saved is not None:
        return {tuple(item) for item in saved}
    response = httpx.get(ACL_URL, follow_redirects=True, timeout=12)
    response.raise_for_status()
    soup = BeautifulSoup(response.text, "html.parser")
    roster = set()
    for entry in soup.select(".mw-parser-output > p"):
        match = re.fullmatch(r"([^()\n]{3,80}) \(([^()\n]{3,180})\)", entry.get_text(strip=True))
        if match:
            roster.add((normalized(match[1]), normalized(match[2])))
    for entry in soup.select("li:has(> ul)"):
        institutions = entry.select_one(":scope > ul > li")
        heading = " ".join(child.get_text(" ", strip=True) if child.name else str(child)
                           for child in entry.contents if child.name != "ul")
        if institutions:
            roster.add((normalized(heading), normalized(institutions.get_text(" ", strip=True))))
    if roster:
        cache.set_json("acl", ACL_URL, sorted(roster))
    return roster


def search_official_bio(author, key):
    domains = ["ieee.org", "isca-speech.org", "acm.org", "aclweb.org", "nae.edu", "nasonline.org"]
    response = httpx.post("https://api.tavily.com/search", timeout=15, json={
        "api_key": key, "query": f'"{author.name}" "{author.affiliation}" Fellow OR member',
        "include_domains": domains, "include_raw_content": True, "max_results": 4,
    })
    response.raise_for_status()
    for hit in response.json().get("results", []):
        url = hit.get("url", "")
        host = urlparse(url).hostname or ""
        if not url.startswith("https://") or not any(host == d or host.endswith("." + d) for d in domains):
            continue
        for sentence in re.split(r"(?<=[.!?])\s+|\n", hit.get("raw_content") or ""):
            if len(sentence) > 700 or normalized(author.affiliation) not in normalized(sentence):
                continue
            match = re.search(re.escape(author.name) + r"\s*(?:\([^)]{1,150}\)|,[^,]{1,100},)?\s*"
                              r"(?:is|was|has been elected|was elected)\s+(?:an?\s+)?"
                              r"((?:IEEE|ISCA|ACM|ACL) Fellow|Fellow of (?:the )?(?:IEEE|ISCA|ACM|ACL)|"
                              r"member of the National Academy of (?:Engineering|Sciences))\b", sentence, re.I)
            if match:
                org = re.search(r"\b(?:IEEE|ISCA|ACM|ACL)\b", match[1], re.I)
                title = f"{org[0].upper()} Fellow" if org else "院士"
                return title, url, sentence.strip()
    return "", "", ""


def verify_high_impact_scholar(authors, tavily_api_key, cache=None):
    cache = cache or LocalCache(load_settings().cache_dir)
    traces = []
    credentials = []
    for author in authors:
        first = author.position == "first"
        if not (first or author.is_corresponding) or not author.name.strip():
            continue
        role = "第一兼通讯作者" if first and author.is_corresponding else "第一作者" if first else "通讯作者"
        title, url, evidence = "", "", ""
        try:
            roster = acl_roster(int(time.time() // 86400), cache)
            affiliations = [author.affiliation]
            name = normalized(author.name)
            if not author.affiliation and any(n == name for n, _ in roster) and re.fullmatch(r"A\d+", author.author_id):
                profile = httpx.get(f"https://api.openalex.org/authors/{author.author_id}",
                                    params={"api_key": load_settings().openalex_api_key}, timeout=12)
                profile.raise_for_status()
                affiliations = [a["institution"]["display_name"] for a in profile.json().get("affiliations", [])]
            matched = next((aff for aff in affiliations if aff and (name, normalized(aff)) in roster), "")
            if matched:
                author.affiliation = matched
                title, url = "ACL Fellow", ACL_URL
                evidence = f"ACL Fellow 名录中的姓名与机构均匹配：{author.name}（{matched}）"
        except httpx.HTTPError as exc:
            traces.append(DecisionTraceEntry(step="头衔核验", trigger=author.name, action="读取 ACL 名录",
                          reason=type(exc).__name__, outcome="名录暂时不可用"))
        if not title and tavily_api_key and author.affiliation:
            try:
                key = f"bio:{author.name}:{author.affiliation}"
                previous = cache.get_json("official", key)
                if previous is None:
                    previous = search_official_bio(author, tavily_api_key)
                    cache.set_json("official", key, previous)
                title, url, evidence = previous
            except httpx.HTTPError as exc:
                traces.append(DecisionTraceEntry(step="头衔核验", trigger=author.name, action="检索学会网页",
                              reason=type(exc).__name__, outcome="检索暂时不可用"))
        if title:
            summary = f"{role} {author.name}（{author.affiliation}），{title}"
            traces.append(DecisionTraceEntry(step="头衔核验", trigger=author.name, action="核对官方记录中的姓名和机构",
                          reason=summary, outcome=url))
            credentials.append(ScholarCredential(
                name=author.name, affiliation=author.affiliation, credential=title,
                tier="high", source_url=url, evidence=evidence, role=role,
            ))
    return credentials, traces
