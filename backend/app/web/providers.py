"""Search sources used alongside SearXNG.

Self-hosted SearXNG scrapes Google/Bing/DuckDuckGo/Brave from one IP address,
and those sites quickly answer with CAPTCHAs or rate limits — leaving only
low-quality results. These sources use stable public endpoints instead:

* ``GoogleNewsRSS`` — fresh news from Google News' RSS feed (no key).
* ``WikipediaSearch`` — article intros for people, offices, places (no key).
* ``TavilySearch`` / ``BraveSearchAPI`` — optional search APIs with the best
  quality; enabled by setting ``TAVILY_API_KEY`` / ``BRAVE_SEARCH_API_KEY``.

Every source returns results in the same dict shape as ``SearXNGClient``.
"""
from __future__ import annotations

import html
import re
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urlparse

import httpx

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AetherAI/2.2 (local desktop assistant)"
# Wikimedia rejects generic/browser-like agents from scripts (403); it wants a
# descriptive client name with a URL (https://w.wiki/4wJS).
WIKIMEDIA_USER_AGENT = "AetherAI-Desktop/2.2 (+https://www.mediawiki.org/wiki/API:Etiquette)"
_TAG = re.compile(r"<[^>]+>")


def to_iso_date(value: Any) -> str | None:
    """ISO-8601 for dates given as ISO or RFC-822 ("Sun, 01 Nov 2026 10:00:00 GMT")."""
    if not value:
        return None
    text = str(value).strip()
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).isoformat()
    except ValueError:
        pass
    try:
        return parsedate_to_datetime(text).astimezone(UTC).isoformat()
    except (TypeError, ValueError, IndexError):
        return None


def _site(url: str) -> str:
    host = urlparse(url).netloc.lower()
    return host[4:] if host.startswith("www.") else host


def _result(
    *, title: str, url: str, content: str, engine: str, site_name: str | None = None,
    published_date: str | None = None, score: float = 1.0,
) -> dict[str, Any]:
    return {
        "title": title.strip(),
        "url": url.strip(),
        "content": content.strip(),
        "site_name": site_name or _site(url),
        "engine": engine,
        "engines": [engine],
        "published_date": published_date,
        "score": score,
        "kind": "web",
    }


class GoogleNewsRSS:
    """Recent news articles for a query (region-aware, newest coverage)."""

    engine = "google news rss"

    def __init__(self, region: str = "IN", language: str = "en", timeout: float = 8.0) -> None:
        self.region = region.upper()
        self.language = language.lower()
        self.timeout = timeout

    def _params(self, query: str, days: int | None) -> dict[str, str]:
        q = f"{query} when:{days}d" if days else query
        return {
            "q": q,
            "hl": f"{self.language}-{self.region}",
            "gl": self.region,
            "ceid": f"{self.region}:{self.language}",
        }

    async def search(self, client: httpx.AsyncClient, query: str, *, limit: int = 8, days: int | None = 14) -> list[dict[str, Any]]:
        response = await client.get(
            "https://news.google.com/rss/search",
            params=self._params(query, days),
            headers={"User-Agent": USER_AGENT},
            timeout=self.timeout,
        )
        if response.status_code != 200:
            return []
        return self.parse(response.text, limit=limit)

    def parse(self, xml_text: str, *, limit: int = 8) -> list[dict[str, Any]]:
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError:
            return []
        results: list[dict[str, Any]] = []
        for item in root.findall("./channel/item"):
            title = html.unescape(item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            if not title or not link:
                continue
            source = item.find("source")
            publisher = (source.text or "").strip() if source is not None and source.text else ""
            publisher_url = source.get("url", "") if source is not None else ""
            headline = title[: -len(f" - {publisher}")] if publisher and title.endswith(f" - {publisher}") else title
            published = None
            pub_date = item.findtext("pubDate")
            if pub_date:
                try:
                    published = parsedate_to_datetime(pub_date).astimezone(UTC).isoformat()
                except (TypeError, ValueError):
                    published = None
            description = html.unescape(_TAG.sub(" ", html.unescape(item.findtext("description") or "")))
            description = re.sub(r"\s+", " ", description).strip()
            content = headline if not description or description.startswith(headline[:40]) else description
            stamp = f", {published[:10]}" if published else ""
            results.append(
                _result(
                    title=headline,
                    url=link,
                    content=f"{content} ({publisher or 'news'}{stamp})",
                    engine=self.engine,
                    site_name=_site(publisher_url) if publisher_url else (publisher or "news.google.com"),
                    published_date=published,
                    score=1.4,
                )
            )
            if len(results) >= limit:
                break
        return results


class WikipediaSearch:
    """Top Wikipedia articles with their introduction (good for current office holders)."""

    engine = "wikipedia api"
    API = "https://en.wikipedia.org/w/api.php"

    def __init__(self, timeout: float = 8.0) -> None:
        self.timeout = timeout

    async def search(self, client: httpx.AsyncClient, query: str, *, limit: int = 3) -> list[dict[str, Any]]:
        headers = {"User-Agent": WIKIMEDIA_USER_AGENT}
        found = await client.get(
            self.API,
            params={"action": "query", "list": "search", "srsearch": query, "srlimit": str(limit), "format": "json"},
            headers=headers,
            timeout=self.timeout,
        )
        if found.status_code != 200:
            return []
        hits = (found.json().get("query") or {}).get("search") or []
        page_ids = [str(hit["pageid"]) for hit in hits if hit.get("pageid")]
        if not page_ids:
            return []
        details = await client.get(
            self.API,
            params={
                "action": "query",
                "prop": "extracts|info",
                "exintro": "1",
                "explaintext": "1",
                "exchars": "1500",
                "inprop": "url",
                "pageids": "|".join(page_ids),
                "format": "json",
            },
            headers=headers,
            timeout=self.timeout,
        )
        if details.status_code != 200:
            return []
        pages = (details.json().get("query") or {}).get("pages") or {}
        results: list[dict[str, Any]] = []
        for rank, page_id in enumerate(page_ids):
            page = pages.get(page_id) or {}
            extract = (page.get("extract") or "").strip()
            url = page.get("fullurl") or f"https://en.wikipedia.org/?curid={page_id}"
            if not extract:
                continue
            results.append(
                _result(
                    title=page.get("title") or "Wikipedia",
                    url=url,
                    content=extract,
                    engine=self.engine,
                    site_name="wikipedia.org",
                    # "touched" is a cache timestamp, not when the facts were written.
                    published_date=None,
                    score=1.6 - 0.2 * rank,
                )
            )
        return results


class TavilySearch:
    """Tavily search API (https://tavily.com) — a web index built for AI answers.

    Returns cleaned page extracts plus a short answer Tavily writes from those
    pages (added as an "answer" result alongside the real sources).
    """

    engine = "tavily"
    # Tavily boosts results from a country by its English name (general topic).
    COUNTRIES = {
        "IN": "india", "US": "united states", "GB": "united kingdom", "CA": "canada",
        "AU": "australia", "AE": "united arab emirates", "SG": "singapore", "DE": "germany",
    }

    def __init__(self, api_key: str, region: str = "IN", timeout: float = 15.0) -> None:
        self.api_key = api_key
        self.country = self.COUNTRIES.get(region.upper())
        self.timeout = timeout

    @staticmethod
    def _time_range(days: int | None) -> str | None:
        if days is None:
            return None
        if days <= 1:
            return "day"
        if days <= 7:
            return "week"
        if days <= 31:
            return "month"
        return "year"

    def build_body(self, query: str, *, limit: int, news: bool, days: int | None) -> dict[str, Any]:
        body: dict[str, Any] = {
            "query": query,
            "search_depth": "advanced",  # best extracts (2 credits per search)
            "max_results": max(1, min(limit, 10)),
            "include_answer": True,
            "topic": "news" if news else "general",
        }
        if news:
            if days:
                body["days"] = days
        else:
            if self.country:
                body["country"] = self.country
            time_range = self._time_range(days)
            if time_range:
                body["time_range"] = time_range
        return body

    async def search(
        self, client: httpx.AsyncClient, query: str, *, limit: int = 6, news: bool = False, days: int | None = None
    ) -> list[dict[str, Any]]:
        response = await client.post(
            "https://api.tavily.com/search",
            json=self.build_body(query, limit=limit, news=news, days=days),
            headers={"Authorization": f"Bearer {self.api_key}", "User-Agent": USER_AGENT},
            timeout=self.timeout,
        )
        if response.status_code != 200:
            return []
        return self.parse(response.json())

    def parse(self, payload: dict[str, Any]) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        answer = str(payload.get("answer") or "").strip()
        if answer:
            results.append(
                {
                    **_result(
                        title="Web summary (Tavily)",
                        url="",
                        content=answer,
                        engine=self.engine,
                        site_name="Tavily summary of the sources below",
                        score=3.0,
                    ),
                    "kind": "answer",
                }
            )
        for item in payload.get("results") or []:
            url = str(item.get("url") or "").strip()
            if not url:
                continue
            results.append(
                {
                    **_result(
                        title=item.get("title") or url,
                        url=url,
                        content=item.get("content") or "",
                        engine=self.engine,
                        published_date=to_iso_date(item.get("published_date")),
                        score=2.0,
                    ),
                    # Tavily's own 0..1 relevance, used by the ranking.
                    "relevance": float(item.get("score") or 0.0),
                }
            )
        return results


class BraveSearchAPI:
    """Brave Search API (https://brave.com/search/api) — independent web index."""

    engine = "brave api"
    FRESHNESS = {1: "pd", 7: "pw", 31: "pm", 365: "py"}

    def __init__(self, api_key: str, region: str = "IN", timeout: float = 10.0) -> None:
        self.api_key = api_key
        self.region = region.upper()
        self.timeout = timeout

    async def search(
        self, client: httpx.AsyncClient, query: str, *, limit: int = 8, days: int | None = None
    ) -> list[dict[str, Any]]:
        params: dict[str, str] = {"q": query, "count": str(max(1, min(limit, 20))), "country": self.region}
        if days:
            params["freshness"] = next((code for span, code in sorted(self.FRESHNESS.items()) if days <= span), "py")
        response = await client.get(
            "https://api.search.brave.com/res/v1/web/search",
            params=params,
            headers={"Accept": "application/json", "X-Subscription-Token": self.api_key, "User-Agent": USER_AGENT},
            timeout=self.timeout,
        )
        if response.status_code != 200:
            return []
        payload = response.json()
        items = list((payload.get("news") or {}).get("results") or []) + list((payload.get("web") or {}).get("results") or [])
        return [
            _result(
                title=item.get("title") or item.get("url", ""),
                url=item.get("url", ""),
                content=_TAG.sub("", html.unescape(item.get("description") or "")),
                engine=self.engine,
                site_name=((item.get("profile") or {}).get("name") or None),
                published_date=to_iso_date(item.get("page_age")),
                score=2.0,
            )
            for item in items
            if item.get("url")
        ]
