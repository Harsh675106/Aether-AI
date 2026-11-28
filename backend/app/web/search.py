from __future__ import annotations

import asyncio
import math
import re
import time
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup

from app.monitoring.service import MonitoringService
from app.web.providers import (
    WIKIMEDIA_USER_AGENT,
    BraveSearchAPI,
    GoogleNewsRSS,
    TavilySearch,
    WikipediaSearch,
)

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

STOPWORDS = frozenset(
    """
    a an the is are was were be been being am do does did doing have has had having
    i me my we our you your he she it its they them their this that these those
    what whats what's which who whom whose why how when where there here
    of in on at to for from by with about into over under between as than then so
    and or but if not no nor too very can could should would will shall may might must
    tell show give find search look please kindly hey aether some any all each
    """.split()
)

TIME_SENSITIVE_PATTERN = re.compile(
    r"\b(today|todays|today's|tonight|tomorrow|yesterday|now|right now|current|currently|"
    r"latest|newest|recent|recently|breaking|live|upcoming|this (week|month|year|season)|"
    r"news|headlines|score|scores|price|prices|rate|rates|stock|weather|forecast|"
    r"elections?|polls?|results?|who won|release|released|launch|version|minister|president|ceo|captain|"
    r"next|schedule|fixtures?|match|matches|tournament|series|standings|points table)\b"
)


def is_time_sensitive(query: str) -> bool:
    normalized = query.lower()
    if TIME_SENSITIVE_PATTERN.search(normalized):
        return True
    current_year = datetime.now().year
    return any(int(year) >= current_year - 1 for year in re.findall(r"\b(20\d{2})\b", normalized))


def tokenize(text: str, *, drop_stopwords: bool = True) -> list[str]:
    tokens = re.findall(r"[a-z0-9]+(?:[.+#][a-z0-9]+)*", text.lower())
    if not drop_stopwords:
        return tokens
    return [token for token in tokens if token not in STOPWORDS and len(token) > 1]


# Words that set the time frame or are conversational filler: they decide
# freshness, not relevance, so sources need not contain them.
NON_TOPIC_TERMS = frozenset({
    "now", "right", "current", "currently", "latest", "newest", "recent", "recently",
    "today", "todays", "tonight", "present", "presently", "official", "next", "upcoming",
    "tell", "show", "give", "please", "know", "update", "updates", "info", "information",
    "another", "other", "which", "whom",
})
# Common abbreviations that pages use instead of the full words (and back).
TERM_ALIASES = {
    "cm": ("chief", "minister"),
    "pm": ("prime", "minister"),
    "ipl": ("indian", "premier", "league"),
    "odi": ("one", "day"),
}


def _stem(token: str) -> str:
    """Very light plural folding: matches -> match, versions -> version."""
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 4 and token.endswith(("ches", "shes", "sses", "xes")):
        return token[:-2]
    if len(token) > 3 and token.endswith("s") and not token.endswith(("ss", "us", "is")):
        return token[:-1]
    return token


def topic_terms(query: str) -> list[str]:
    """The words a relevant source should contain (stemmed, no filler)."""
    terms = [_stem(t) for t in tokenize(query) if t not in NON_TOPIC_TERMS]
    return list(dict.fromkeys(terms)) or [_stem(t) for t in tokenize(query)]


def text_terms(text: str) -> set[str]:
    """Stemmed words of a page/snippet, with abbreviations expanded."""
    tokens = {_stem(t) for t in tokenize(text, drop_stopwords=False)}
    for alias, expansion in TERM_ALIASES.items():
        if alias in tokens:
            tokens.update(expansion)
    return tokens


def _site_name(url: str) -> str:
    parsed = urlparse(url)
    return parsed.netloc.replace("www.", "") or "web"


def _parse_published_date(value: Any) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()
    if not text:
        return None
    candidates = (text, text.replace("Z", "+00:00"), text[:19], text[:10])
    for candidate in candidates:
        try:
            parsed = datetime.fromisoformat(candidate)
        except ValueError:
            continue
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=UTC)
        return parsed
    try:  # RFC-822, as used by RSS feeds and some search APIs
        return parsedate_to_datetime(text).astimezone(UTC)
    except (TypeError, ValueError, IndexError):
        return None


@dataclass(frozen=True)
class SearchResult:
    title: str
    url: str
    content: str = ""
    site_name: str = ""
    published_date: str | None = None
    score: float = 0.0
    engines: tuple[str, ...] = ()
    kind: str = "web"  # web | infobox | answer


@dataclass(frozen=True)
class RetrievedDocument:
    title: str
    url: str
    content: str
    site_name: str = ""
    published_date: str | None = None
    snippet: str = ""
    kind: str = "web"


@dataclass(frozen=True)
class ConfidenceAnalysis:
    confidence: int
    needs_web_search: bool
    reason: str
    semantic_score: int = 0
    freshness_score: int = 0
    entity_coverage: int = 0
    completeness_score: int = 0
    uncertainty_score: int = 0
    self_evaluation: int | None = None


@dataclass(frozen=True)
class QueryClassification:
    category: str
    requires_search: bool
    reason: str


@dataclass(frozen=True)
class EvidenceValidationResult:
    supported: bool
    reason: str
    conflict_count: int = 0
    source_count: int = 0


def _contains_any_word(text: str, terms: Sequence[str]) -> bool:
    return any(re.search(rf"(?<![a-z0-9]){re.escape(term)}(?![a-z0-9])", text) for term in terms)


class QueryClassifier:
    """Classify a user query into a retrieval policy (legacy helper, whole-word matching)."""

    STATIC_PATTERNS = (
        "what is recursion",
        "what is oauth",
        "what is tcp",
        "how does gravity work",
        "explain python decorators",
        "explain recursion",
        "what is a decorator",
        "what is a database",
        "what is an api",
    )
    DYNAMIC_TERMS = (
        "today",
        "current",
        "latest",
        "new",
        "recent",
        "now",
        "this week",
        "this month",
        "2026",
        "2027",
        "price",
        "gold rate",
        "captain",
        "chief minister",
        "prime minister",
        "t20",
        "version",
        "release",
        "schedule",
        "owner",
        "ceo",
        "match",
        "score",
        "standing",
        "news",
        "weather",
        "sports",
        "stock",
        "stocks",
        "crypto",
        "bitcoin",
        "exchange rate",
        "election",
        "valuation",
        "ranking",
        "trending",
        "breaking",
        "upcoming",
        "live",
        "policy",
        "government",
        "company",
    )
    LIKELY_DYNAMIC_PATTERNS = (
        "who owns",
        "who is the current owner",
        "current owner",
        "ceo of",
        "owner of",
        "tell me about",
        "explain openai",
        "explain apple",
        "explain tesla",
        "explain cursor",
    )

    def classify(self, query: str) -> QueryClassification:
        normalized = self._normalize(query)
        if not normalized:
            return QueryClassification(category="casual", requires_search=False, reason="empty query")

        if normalized.strip("!.? ") in {
            "hi",
            "hello",
            "hey",
            "good morning",
            "good afternoon",
            "good evening",
            "namaste",
        }:
            return QueryClassification(category="greeting", requires_search=False, reason="simple greeting")

        if any(
            phrase in normalized
            for phrase in ("what is your name", "what's your name", "who are you", "your name")
        ):
            return QueryClassification(
                category="identity", requires_search=False, reason="assistant identity question"
            )

        if _contains_any_word(normalized, self.DYNAMIC_TERMS):
            return QueryClassification(
                category="dynamic", requires_search=True, reason="time-sensitive terms detected"
            )

        if any(pattern in normalized for pattern in self.LIKELY_DYNAMIC_PATTERNS):
            return QueryClassification(
                category="likely_dynamic",
                requires_search=True,
                reason="entity may have changed recently",
            )

        if any(pattern in normalized for pattern in self.STATIC_PATTERNS):
            return QueryClassification(
                category="static", requires_search=False, reason="timeless conceptual question"
            )

        if normalized.startswith("explain "):
            entity = normalized[len("explain ") :].strip()
            if entity and entity not in {"recursion", "python decorators", "oauth", "tcp", "gravity"}:
                return QueryClassification(
                    category="likely_dynamic",
                    requires_search=True,
                    reason="entity explanation may need current facts",
                )
            return QueryClassification(
                category="static", requires_search=False, reason="explanation of a timeless concept"
            )

        return QueryClassification(
            category="general", requires_search=False, reason="no freshness trigger detected"
        )

    def _normalize(self, text: str) -> str:
        return re.sub(r"\s+", " ", text.lower()).strip()


class EvidenceValidator:
    """Validate that retrieved evidence is sufficient and relevant to the query."""

    MIN_COVERAGE = 0.4

    def validate(self, documents: Sequence[RetrievedDocument], query: str) -> EvidenceValidationResult:
        if not documents:
            return EvidenceValidationResult(supported=False, reason="no retrieved evidence", source_count=0)

        if not any(document.content for document in documents):
            return EvidenceValidationResult(
                supported=False, reason="retrieved content was empty", source_count=len(documents)
            )
        texts = [
            text_terms(f"{document.title} {document.snippet} {document.content}")
            for document in documents
        ]

        query_terms = set(topic_terms(query))
        if query_terms:
            # One stray shared word (e.g. "team") is not evidence: at least one
            # source has to cover a real share of what was asked.
            best = max(
                sum(1 for term in query_terms if term in text) / len(query_terms) for text in texts
            )
            if best < self.MIN_COVERAGE:
                return EvidenceValidationResult(
                    supported=False,
                    reason="retrieved evidence does not match the question",
                    source_count=len(documents),
                )

        if len(documents) >= 2:
            return EvidenceValidationResult(
                supported=True, reason="multiple relevant sources", source_count=len(documents)
            )
        return EvidenceValidationResult(
            supported=True, reason="retrieved evidence is available", source_count=len(documents)
        )

    def _extract_years(self, texts: Sequence[str]) -> set[str]:
        years: set[str] = set()
        for text in texts:
            years.update(re.findall(r"\b(?:19|20)\d{2}\b", text))
        return years

    def _normalize(self, text: str) -> str:
        return re.sub(r"\s+", " ", text.lower()).strip()


class SearchQualityChecker:
    """Produce alternative query phrasings when the first pass yields nothing."""

    def should_refine(self, query: str, documents: Sequence[RetrievedDocument], *, attempt: int) -> bool:
        if attempt >= 2:
            return False
        return not documents

    def refine_queries(self, query: str, *, attempt: int) -> list[str]:
        normalized = re.sub(r"\s+", " ", query.lower()).strip()
        if not normalized:
            return []
        if attempt == 0:
            return [normalized]
        keywords = " ".join(tokenize(normalized))
        return [keywords or normalized]


class ResponseConfidenceAnalyzer:
    """Score whether an LLM answer is reliable and should trigger web fallback."""

    UNCERTAINTY_PHRASES = (
        "i don't know",
        "i'm not sure",
        "i am not sure",
        "cannot determine",
        "probably",
        "maybe",
        "possibly",
        "likely",
        "uncertain",
        "i think",
        "might be",
        "appears to",
        "not sure",
        "unknown",
    )
    REFUSAL_PHRASES = ("cannot answer", "can't answer", "cannot provide", "can't provide")
    KNOWLEDGE_CUTOFF_INDICATORS = (
        "my training data",
        "my knowledge cutoff",
        "as an ai model",
        "i do not have current information",
        "i don't have current information",
    )
    FRESHNESS_TERMS = (
        "today",
        "latest",
        "current",
        "this week",
        "this month",
        "breaking",
        "recent",
        "live",
        "news",
        "version",
        "release",
        "price",
        "weather",
        "sports",
        "stock",
        "crypto",
        "bitcoin",
        "trade",
        "market",
        "forecast",
        "2024",
        "2025",
        "2026",
    )
    VAGUE_TERMS = ("generally", "usually", "often", "may", "typically", "might")

    def analyze(
        self,
        query: str,
        answer: str,
        *,
        self_evaluation: Mapping[str, Any] | None = None,
    ) -> ConfidenceAnalysis:
        normalized_query = self._normalize(query)
        normalized_answer = self._normalize(answer)

        if not normalized_answer:
            return ConfidenceAnalysis(confidence=0, needs_web_search=True, reason="empty response")

        semantic_score = self._semantic_similarity(normalized_query, normalized_answer)
        freshness_score = self._freshness_score(normalized_query)
        entity_coverage = self._entity_coverage(normalized_query, normalized_answer)
        completeness_score = self._completeness_score(normalized_query, normalized_answer)
        uncertainty_score = self._uncertainty_score(normalized_answer)
        hallucination_score = self._hallucination_score(normalized_query, normalized_answer)
        self_confidence = self._coerce_self_evaluation(self_evaluation)

        weighted_confidence = (
            (self_confidence * 0.4)
            + (semantic_score * 0.2)
            + (uncertainty_score * 0.1)
            + (completeness_score * 0.1)
            + (entity_coverage * 0.1)
            + (freshness_score * 0.1)
        )
        confidence = round(max(0, min(100, weighted_confidence)))

        needs_web_search = False
        reason_parts: list[str] = []
        if self_evaluation is not None and bool(self_evaluation.get("needs_web_search")):
            needs_web_search = True
            reason_parts.append("self-evaluation requested web search")
        if confidence < 40:
            needs_web_search = True
            reason_parts.append("confidence below threshold")
        if confidence < 60 and freshness_score >= 70:
            needs_web_search = True
            reason_parts.append("time-sensitive query")
        if uncertainty_score < 60:
            needs_web_search = True
            reason_parts.append("uncertain wording")
        if self._is_factual_query(normalized_query) and hallucination_score < 60:
            needs_web_search = True
            reason_parts.append("vague factual answer")
        if not reason_parts:
            reason_parts.append("answer appears sufficiently grounded")

        return ConfidenceAnalysis(
            confidence=confidence,
            needs_web_search=needs_web_search,
            reason="; ".join(reason_parts),
            semantic_score=int(semantic_score),
            freshness_score=int(freshness_score),
            entity_coverage=int(entity_coverage),
            completeness_score=int(completeness_score),
            uncertainty_score=int(uncertainty_score),
            self_evaluation=self_confidence,
        )

    def _uncertainty_score(self, answer: str) -> int:
        lowered = answer.lower()
        uncertainty_hits = sum(1 for phrase in self.UNCERTAINTY_PHRASES if phrase in lowered)
        refusal_hits = sum(1 for phrase in self.REFUSAL_PHRASES if phrase in lowered)
        cutoff_hits = sum(1 for phrase in self.KNOWLEDGE_CUTOFF_INDICATORS if phrase in lowered)
        penalty = uncertainty_hits * 12 + refusal_hits * 20 + cutoff_hits * 20
        if len(answer.split()) <= 2:
            penalty += 20
        return min(100, max(0, 100 - penalty))

    def _freshness_score(self, query: str) -> int:
        return 100 if _contains_any_word(query.lower(), self.FRESHNESS_TERMS) else 0

    def _entity_coverage(self, query: str, answer: str) -> int:
        entities = self._extract_entities(query)
        if not entities:
            return 100
        lowered_answer = answer.lower()
        matches = [entity for entity in entities if entity.lower() in lowered_answer]
        return 100 if matches else 25

    def _completeness_score(self, query: str, answer: str) -> int:
        lowered_query = query.lower()
        lowered_answer = answer.lower()
        if any(
            term in lowered_query
            for term in ("when", "what year", "released", "release", "latest", "today", "current")
        ):
            if re.search(r"\b(19|20)\d{2}\b", answer) or re.search(
                r"\b(january|february|march|april|may|june|july|august|september|october|november|december)\b",
                lowered_answer,
            ):
                return 100
            return 35
        if len(answer.split()) >= 8:
            return 80
        return 60

    def _hallucination_score(self, query: str, answer: str) -> int:
        if not self._is_factual_query(query):
            return 100
        lowered_answer = answer.lower()
        if _contains_any_word(lowered_answer, self.VAGUE_TERMS):
            return 45
        return 100

    def _semantic_similarity(self, query: str, answer: str) -> int:
        query_tokens = tokenize(query, drop_stopwords=False)
        answer_tokens = tokenize(answer, drop_stopwords=False)
        if not query_tokens or not answer_tokens:
            return 0
        query_counter = Counter(query_tokens)
        answer_counter = Counter(answer_tokens)
        overlap = sum(
            min(query_counter[token], answer_counter[token])
            for token in set(query_counter) & set(answer_counter)
        )
        denominator = math.sqrt(sum(count * count for count in query_counter.values())) * math.sqrt(
            sum(count * count for count in answer_counter.values())
        )
        if denominator == 0:
            return 0
        return round((overlap / denominator) * 100)

    def _coerce_self_evaluation(self, self_evaluation: Mapping[str, Any] | None) -> int:
        if not self_evaluation:
            return 70
        raw_confidence = self_evaluation.get("confidence")
        if isinstance(raw_confidence, (int, float)):
            return int(round(float(raw_confidence)))
        return 70

    def _extract_entities(self, query: str) -> list[str]:
        tokens = re.findall(r"[A-Za-z0-9.]+", query)
        return [
            token
            for token in tokens
            if token.isupper() or token[0].isupper() or any(char.isdigit() for char in token)
        ]

    def _is_factual_query(self, query: str) -> bool:
        return _contains_any_word(
            query.lower(),
            ("when", "what year", "who", "where", "release", "price", "latest", "current", "today"),
        )

    def _normalize(self, text: str) -> str:
        return re.sub(r"\s+", " ", text.strip()).lower()


class SearchDecisionEngine:
    """Decide when a query should trigger a web search and clean it up for search engines."""

    TRIGGER_KEYWORDS = (
        "latest", "recent", "current", "today", "now", "breaking", "news", "weather",
        "sports", "stock", "stocks", "crypto", "bitcoin", "price", "pricing", "exchange rate",
        "release", "version", "update", "documentation", "docs", "api",
        "framework", "library", "company", "product", "government", "technology",
        "roadmap", "changelog", "conference", "event", "policy", "regulation",
        "next", "upcoming", "match", "fixture", "schedule", "series", "result", "score",
        "t20", "captain", "chief minister", "prime minister", "cm", "pm", "ipl", "world cup",
        "premier league", "nba", "epl",
    )
    NEGATIVE_KEYWORDS = (
        "explain", "why", "how", "describe", "summarize", "write", "brainstorm",
        "conversation", "chat", "general", "concept", "theory", "algorithm",
        "math", "mathematics", "reasoning", "proof", "philosophy",
    )
    # Conversational fillers that add nothing for a search engine. Meaningful
    # question words (who/when/where/how/of/in) are intentionally kept.
    FILLER_PATTERNS = (
        r"^(?:hey|hi|hello|ok|okay)\b[\s,]*",
        r"^aether\b[\s,:]*",
        r"^(?:can|could|would|will) you\s+(?:please\s+)?",
        r"^(?:please|kindly)\s+",
        r"^(?:i want to know|i would like to know|i'd like to know|i wanna know|do you know)\s+",
        r"^(?:tell me|let me know|show me|find out|look up|search the web for|search for|search|google|find me|find)\s+",
        r"^(?:about)\s+",
        r"\s+(?:please|for me|thanks|thank you)$",
        r"\s+(?:on the (?:web|internet)|online)$",
    )

    def classify(self, query: str) -> QueryClassification:
        return QueryClassifier().classify(query)

    def should_search(self, query: str) -> bool:
        normalized = self._normalize(query)
        if not normalized:
            return False

        classification = self.classify(query)
        if classification.requires_search:
            return True
        if _contains_any_word(normalized, self.NEGATIVE_KEYWORDS):
            return False
        return _contains_any_word(normalized, self.TRIGGER_KEYWORDS)

    def optimize_query(self, query: str) -> str:
        normalized = self._normalize(query)
        if not normalized:
            return ""

        text = normalized.rstrip("?!. ")
        for _ in range(3):
            previous = text
            for pattern in self.FILLER_PATTERNS:
                text = re.sub(pattern, "", text).strip()
            if text == previous:
                break
        text = re.sub(r"\s+", " ", text).strip(" ,") or normalized
        text = self._add_domain_context(text, normalized)
        if len(text) > 200:
            return text[:200].rsplit(" ", 1)[0].strip()
        return text

    def keyword_query(self, query: str) -> str:
        """Stopword-free variant used when the natural-language query finds nothing."""
        return " ".join(tokenize(self.optimize_query(query)))

    def _add_domain_context(self, text: str, original_query: str) -> str:
        additions: list[str] = []
        if (
            "punjab" in original_query
            and _contains_any_word(original_query, ("cm", "chief minister"))
            and "pakistan" not in original_query
        ):
            additions.extend(["India", "official", "chief minister"])
        if "india" in original_query and _contains_any_word(original_query, ("pm", "prime minister")):
            additions.extend(["official", "prime minister"])
        if "python" in original_query and _contains_any_word(
            original_query, ("latest", "current", "version", "release")
        ):
            additions.extend(["python.org", "downloads"])
        if "gold" in original_query and _contains_any_word(
            original_query, ("price", "rate", "today", "current")
        ):
            additions.extend(["India", "today", "22k", "24k"])
        if "india" in original_query and "t20" in original_query and "captain" in original_query:
            additions.extend(["BCCI", "official", "T20I"])

        enriched = text
        for addition in additions:
            if addition.lower() not in enriched.lower():
                enriched = f"{enriched} {addition}".strip()
        return enriched

    def _normalize(self, text: str) -> str:
        return re.sub(r"\s+", " ", text.lower()).strip()


class WebContentExtractor:
    """Fetch and clean web content from a URL or HTML body."""

    NOISE_TAGS = (
        "script",
        "style",
        "noscript",
        "svg",
        "iframe",
        "form",
        "button",
        "input",
        "select",
        "textarea",
        "header",
        "footer",
        "nav",
        "aside",
        "figure",
        "template",
    )
    # Matched against whole class/id tokens (split on - _ and spaces) so that
    # "article-heading" or "shadow" are not mistaken for "ad".
    NOISE_TOKENS = frozenset(
        {
            "ad",
            "ads",
            "advert",
            "advertisement",
            "adsbygoogle",
            "banner",
            "cookie",
            "cookies",
            "consent",
            "sidebar",
            "menu",
            "nav",
            "navbar",
            "footer",
            "comment",
            "comments",
            "related",
            "share",
            "social",
            "newsletter",
            "popup",
            "modal",
            "promo",
            "subscribe",
            "breadcrumb",
            "breadcrumbs",
        }
    )

    def extract_from_html(self, html: str, *, url: str | None = None) -> str:
        if not html:
            return ""

        try:
            import trafilatura  # type: ignore
        except ImportError:
            trafilatura = None

        if trafilatura is not None:
            extracted = trafilatura.extract(html, include_comments=False, include_tables=True)
            if extracted and extracted.strip():
                heading = self._first_heading(html)
                cleaned = self._clean_text(extracted)
                if heading and not cleaned.lower().startswith(heading.lower()):
                    return self._clean_text(f"{heading}\n{cleaned}")
                return cleaned

        soup = BeautifulSoup(html, "html.parser")
        for tag in soup.find_all(list(self.NOISE_TAGS)):
            tag.decompose()

        for tag in soup.find_all(True):
            if tag.attrs is None:
                continue
            tokens: set[str] = set()
            for value in (tag.get("class") or []):
                tokens.update(re.split(r"[-_\s]+", str(value).lower()))
            identifier = tag.get("id")
            if identifier:
                tokens.update(re.split(r"[-_\s]+", str(identifier).lower()))
            role = str(tag.get("role") or "").lower()
            if tokens & self.NOISE_TOKENS or role in {"navigation", "banner", "contentinfo", "dialog"}:
                tag.decompose()

        article = soup.find(["article", "main"]) or soup.find(attrs={"role": "main"})
        root = article if article is not None else soup

        text_parts: list[str] = []
        for element in root.find_all(["p", "li", "h1", "h2", "h3", "h4", "td", "dd", "blockquote"]):
            text = element.get_text(" ", strip=True)
            if not text:
                continue
            if element.name and element.name.startswith("h"):
                text_parts.append(text)
            elif len(text) > 20:
                text_parts.append(text)
        return self._clean_text("\n".join(text_parts))

    def _first_heading(self, html: str) -> str:
        match = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.I | re.S)
        if not match:
            return ""
        return re.sub(r"<[^>]+>", "", match.group(1)).strip()

    def _clean_text(self, text: str) -> str:
        lines = [re.sub(r"[ \t\r\f\v]+", " ", line).strip() for line in text.splitlines()]
        return "\n".join(line for line in lines if line)


class _SharedHttp:
    """One pooled AsyncClient per event loop (tests create fresh loops)."""

    def __init__(self, timeout: httpx.Timeout, headers: Mapping[str, str]) -> None:
        self._timeout = timeout
        self._headers = dict(headers)
        self._client: httpx.AsyncClient | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    def get(self) -> httpx.AsyncClient:
        loop = asyncio.get_running_loop()
        if self._client is None or self._client.is_closed or self._loop is not loop:
            self._client = httpx.AsyncClient(
                timeout=self._timeout,
                headers=self._headers,
                follow_redirects=True,
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            )
            self._loop = loop
        return self._client


class SearXNGClient:
    """Query a local SearXNG instance with category/time routing, infoboxes and fallbacks."""

    FALLBACK_ENGINES = "bing,duckduckgo,brave,wikipedia,mojeek"
    _http = _SharedHttp(
        httpx.Timeout(8.0, connect=3.0),
        {
            "User-Agent": f"{BROWSER_USER_AGENT} AetherAI/2.1",
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )

    def __init__(self, base_url: str = "http://localhost:8080") -> None:
        self.base_url = base_url.rstrip("/")

    def _determine_categories(self, query: str) -> str:
        q = query.lower()
        if _contains_any_word(
            q,
            (
                "news", "today", "latest", "current", "breaking", "minister", "election",
                "score", "match", "price", "2026", "2025",
            ),
        ):
            return "general,news"
        if _contains_any_word(
            q,
            (
                "python", "javascript", "typescript", "code", "github", "docker", "npm", "pip",
                "rust", "react", "fastapi", "api", "error", "exception", "library",
            ),
        ):
            return "general,it"
        if _contains_any_word(
            q, ("paper", "arxiv", "theorem", "physics", "biology", "chemistry", "study", "research")
        ):
            return "general,science"
        return "general"

    def _time_range(self, query: str) -> str | None:
        q = query.lower()
        if re.search(r"\b(today|tonight|now|right now|live|breaking|score|scores|this morning)\b", q):
            return "day"
        if re.search(r"\b(this week|latest news|yesterday|past week|last week)\b", q):
            return "week"
        if re.search(r"\b(recent|recently|latest|this month|new|newest|current)\b", q):
            return "month"
        return None

    def _language(self, query: str) -> str:
        # Non-Latin scripts (Hindi, Punjabi...) get engine-side language detection.
        return "auto" if re.search(r"[^\x00-ɏ\s\d\W]", query) else "en"

    async def search(self, query: str, *, limit: int = 5) -> list[dict[str, Any]]:
        query = query.strip()
        if not query:
            return []
        categories = self._determine_categories(query)
        language = self._language(query)
        base_params = {"language": language, "safesearch": "1"}
        time_range = self._time_range(query)

        requests: list[dict[str, str]] = [{"categories": categories.replace(",news", ""), **base_params}]
        if "news" in categories or time_range:
            news_params = {"categories": "news", **base_params}
            if time_range:
                news_params["time_range"] = time_range
            requests.append(news_params)

        payloads = await asyncio.gather(
            *(self._query_searxng(query, params=params) for params in requests)
        )
        results: list[dict[str, Any]] = []
        corrections: list[str] = []
        for parsed, extra_corrections in payloads:
            results = self._merge_results(results, parsed)
            corrections.extend(extra_corrections)

        web_results = [item for item in results if item.get("kind", "web") == "web"]
        if len(web_results) < 2 and corrections:
            corrected = corrections[0]
            if corrected.lower() != query.lower():
                corrected_results, _ = await self._query_searxng(
                    corrected, params={"categories": "general", **base_params}
                )
                results = self._merge_results(results, corrected_results)
                web_results = [item for item in results if item.get("kind", "web") == "web"]

        if len(web_results) < 2:
            fallback_results, _ = await self._query_searxng(
                query, params={"engines": self.FALLBACK_ENGINES, **base_params}
            )
            results = self._merge_results(results, fallback_results)

        if not results:
            results = self._merge_results(results, await self._direct_fallback_search(query, limit=limit))

        return results[: max(limit * 3, 12)]

    async def _query_searxng(
        self, query: str, *, params: Mapping[str, str], headers: Mapping[str, str] | None = None
    ) -> tuple[list[dict[str, Any]], list[str]]:
        try:
            client = self._http.get()
            response = await client.get(
                f"{self.base_url}/search",
                params={"q": query, "format": "json", **params},
                headers=dict(headers) if headers else None,
            )
            if response.status_code != 200:
                return [], []
            payload = response.json()
        except Exception:
            return [], []
        if not isinstance(payload, dict):
            return [], []
        parsed = self._parse_searxng_results(payload.get("results") or [])
        parsed = self._parse_answers(payload.get("answers") or []) + self._parse_infoboxes(
            payload.get("infoboxes") or []
        ) + parsed
        corrections = [str(item) for item in (payload.get("corrections") or []) if str(item).strip()]
        return parsed, corrections

    def _parse_searxng_results(self, raw_results: list[dict[str, Any]]) -> list[dict[str, Any]]:
        parsed_results: list[dict[str, Any]] = []
        for item in raw_results:
            if not isinstance(item, Mapping):
                continue
            url = str(item.get("url") or "").strip()
            if not url or not url.startswith("http"):
                continue
            title = str(item.get("title") or "").strip()
            content = str(item.get("content") or "").strip()
            if not title and not content:
                continue
            engines = [str(engine) for engine in (item.get("engines") or []) if engine]
            engine = str(item.get("engine") or (engines[0] if engines else _site_name(url)))
            parsed_results.append(
                {
                    "title": title,
                    "url": url,
                    "content": content,
                    "site_name": _site_name(url),
                    "engine": engine,
                    "engines": engines or [engine],
                    "published_date": item.get("publishedDate") or item.get("pubdate") or None,
                    "score": float(item.get("score") or 1.0),
                    "kind": "web",
                }
            )
        return parsed_results

    def _parse_answers(self, raw_answers: list[Any]) -> list[dict[str, Any]]:
        parsed: list[dict[str, Any]] = []
        for item in raw_answers:
            if isinstance(item, Mapping):
                text = str(item.get("answer") or item.get("content") or "").strip()
                url = str(item.get("url") or "").strip()
                engine = str(item.get("engine") or "answer")
            else:
                text, url, engine = str(item).strip(), "", "answer"
            if not text:
                continue
            parsed.append(
                {
                    "title": "Direct answer",
                    "url": url,
                    "content": text,
                    "site_name": _site_name(url) if url else engine,
                    "engine": engine,
                    "engines": [engine],
                    "published_date": None,
                    "score": 5.0,
                    "kind": "answer",
                }
            )
        return parsed

    def _parse_infoboxes(self, raw_infoboxes: list[Any]) -> list[dict[str, Any]]:
        parsed: list[dict[str, Any]] = []
        for item in raw_infoboxes:
            if not isinstance(item, Mapping):
                continue
            title = str(item.get("infobox") or "").strip()
            content = str(item.get("content") or "").strip()
            attributes = []
            for attribute in item.get("attributes") or []:
                if isinstance(attribute, Mapping):
                    label = str(attribute.get("label") or "").strip()
                    value = str(attribute.get("value") or "").strip()
                    if label and value:
                        attributes.append(f"{label}: {value}")
            url = str(item.get("id") or "").strip()
            if not url.startswith("http"):
                url = next(
                    (
                        str(link.get("url"))
                        for link in item.get("urls") or []
                        if isinstance(link, Mapping) and str(link.get("url") or "").startswith("http")
                    ),
                    "",
                )
            body = " ".join(part for part in [content, "; ".join(attributes[:12])] if part)
            if not body:
                continue
            engine = str(item.get("engine") or "infobox")
            parsed.append(
                {
                    "title": title or "Quick facts",
                    "url": url,
                    "content": body,
                    "site_name": _site_name(url) if url else engine,
                    "engine": engine,
                    "engines": [engine],
                    "published_date": None,
                    "score": 4.0,
                    "kind": "infobox",
                }
            )
        return parsed

    async def _direct_fallback_search(self, query: str, *, limit: int = 5) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        try:
            client = self._http.get()
            response = await client.get(
                "https://en.wikipedia.org/w/api.php",
                params={
                    "action": "opensearch",
                    "search": query,
                    "limit": str(limit),
                    "namespace": "0",
                    "format": "json",
                },
                headers={"User-Agent": WIKIMEDIA_USER_AGENT},
                timeout=6.0,
            )
            if response.status_code == 200:
                data = response.json()
                if len(data) >= 4:
                    titles, descriptions, urls = data[1], data[2], data[3]
                    for title, desc, url in zip(titles, descriptions, urls, strict=False):
                        if url:
                            results.append(
                                {
                                    "title": title,
                                    "url": url,
                                    "content": desc or title,
                                    "site_name": "wikipedia.org",
                                    "engine": "wikipedia-direct",
                                    "engines": ["wikipedia"],
                                    "published_date": None,
                                    "score": 1.5,
                                    "kind": "web",
                                }
                            )
        except Exception:
            pass
        return results

    def _merge_results(
        self, existing: list[dict[str, Any]], incoming: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        seen: dict[str, dict[str, Any]] = {}
        for result in existing:
            seen[self._merge_key(result)] = dict(result)

        for result in incoming:
            key = self._merge_key(result)
            if key in seen:
                current = seen[key]
                current_engines = set(current.get("engines", []))
                for engine in result.get("engines", [result.get("engine", "")]):
                    if engine:
                        current_engines.add(engine)
                current["engines"] = sorted(current_engines)
                current["score"] = float(current.get("score", 1.0)) + 1.0
                if not current.get("content") and result.get("content"):
                    current["content"] = result["content"]
                if not current.get("published_date") and result.get("published_date"):
                    current["published_date"] = result["published_date"]
            else:
                seen[key] = dict(result)

        return list(seen.values())

    def _merge_key(self, result: Mapping[str, Any]) -> str:
        url = str(result.get("url") or "")
        if url:
            return self._canonical_url(url)
        return f"{result.get('kind', 'web')}:{str(result.get('content', ''))[:80].lower()}"

    def _canonical_url(self, url: str) -> str:
        parsed = urlparse(url)
        path = parsed.path.rstrip("/") or "/"
        return f"{parsed.netloc.lower().removeprefix('www.')}{path}"

    def _site_name(self, url: str) -> str:
        return _site_name(url)


class MultiSourceSearchClient(SearXNGClient):
    """SearXNG plus dependable sources, queried in parallel and merged.

    Scraped engines inside SearXNG are often blocked (CAPTCHA / rate limits),
    so every search also asks Wikipedia, and current-events questions ask the
    Google News feed. Optional search APIs (Tavily, Brave) are used first when
    their keys are configured. Ranking then filters and orders the merged set.
    """

    PROVIDER_TIMEOUT = 10.0
    TAVILY_TIMEOUT = 16.0  # advanced search extracts pages; give it a little longer

    def __init__(
        self,
        base_url: str = "http://localhost:8080",
        *,
        region: str = "IN",
        language: str = "en",
        tavily_api_key: str | None = None,
        brave_api_key: str | None = None,
    ) -> None:
        super().__init__(base_url)
        self.news = GoogleNewsRSS(region=region, language=language)
        self.wikipedia = WikipediaSearch()
        self.tavily = TavilySearch(tavily_api_key, region=region) if tavily_api_key else None
        self.brave = BraveSearchAPI(brave_api_key, region=region) if brave_api_key else None

    def _news_window_days(self, query: str) -> int | None:
        window = self._time_range(query)
        if window == "day":
            return 2
        if window == "week":
            return 7
        if window == "month" or is_time_sensitive(query):
            return 30
        return None

    async def search(self, query: str, *, limit: int = 5) -> list[dict[str, Any]]:
        query = query.strip()
        if not query:
            return []
        days = self._news_window_days(query)
        wants_news = days is not None or "news" in self._determine_categories(query)
        client = self._http.get()

        sources: dict[str, Any] = {}
        if self.tavily:
            # News mode only for "today / this week" questions; otherwise the
            # general web (schedules, official pages) with a recency window.
            breaking = self._time_range(query) in {"day", "week"}
            sources["tavily"] = self.tavily.search(client, query, limit=8, news=breaking, days=days)
        if self.brave:
            sources["brave"] = self.brave.search(client, query, limit=8, days=days)
        if wants_news:
            sources["news"] = self.news.search(client, query, limit=8, days=days or 30)
        key_terms = " ".join(topic_terms(query)) or query
        sources["wikipedia"] = self.wikipedia.search(client, key_terms, limit=3)
        if days is not None:
            # Season/tour/election pages are titled by year ("... in 2026–27").
            sources["wikipedia-current"] = self.wikipedia.search(
                client, f"{key_terms} {datetime.now().year}", limit=3
            )
        sources["searxng"] = super().search(query, limit=limit)

        outcomes = await asyncio.gather(
            *(
                asyncio.wait_for(task, self.TAVILY_TIMEOUT if name == "tavily" else self.PROVIDER_TIMEOUT)
                for name, task in sources.items()
            ),
            return_exceptions=True,
        )
        merged: list[dict[str, Any]] = []
        for outcome in outcomes:  # insertion order = preference order
            if isinstance(outcome, list):
                merged = self._merge_results(merged, outcome)
        return merged[: max(limit * 4, 20)]


def build_search_client(settings: Any) -> MultiSourceSearchClient:
    """The search client the app uses, configured from settings."""

    def secret(value: Any) -> str | None:
        raw = value.get_secret_value() if hasattr(value, "get_secret_value") else value
        return str(raw).strip() or None if raw else None

    return MultiSourceSearchClient(
        settings.searxng_base_url,
        region=getattr(settings, "search_region", "IN"),
        language=getattr(settings, "search_language", "en"),
        tavily_api_key=secret(getattr(settings, "tavily_api_key", None)),
        brave_api_key=secret(getattr(settings, "brave_search_api_key", None)),
    )


class RankingService:
    """Rank web results by relevance, authority, freshness, agreement and quality."""

    OFFICIAL_DOMAINS = (
        "docs.python.org",
        "developer.mozilla.org",
        "learn.microsoft.com",
        "fastapi.tiangolo.com",
        "react.dev",
        "nodejs.org",
        "pytorch.org",
        "tensorflow.org",
        "kubernetes.io",
        "docker.com",
        "github.com",
        "githubusercontent.com",
        "w3.org",
        "openai.com",
        "python.org",
        "india.gov.in",
        "punjab.gov.in",
        "cmoffice.punjab.gov.in",
        "eci.gov.in",
        "pib.gov.in",
        "bcci.tv",
        "icc-cricket.com",
        "rbi.org.in",
        "anthropic.com",
        "cloud.google.com",
        "aws.amazon.com",
        "azure.microsoft.com",
        "huggingface.co",
        "wikipedia.org",
        "britannica.com",
        "reuters.com",
        "apnews.com",
        "bbc.com",
        "bbc.co.uk",
        "theverge.com",
        "techcrunch.com",
        "timesofindia.indiatimes.com",
        "thehindu.com",
        "ndtv.com",
        "indianexpress.com",
        "hindustantimes.com",
        "espncricinfo.com",
        "cricbuzz.com",
        "espn.com",
        "stackoverflow.com",
        "readthedocs.io",
        "imd.gov.in",
        "weather.com",
        "accuweather.com",
        "moneycontrol.com",
        "economictimes.indiatimes.com",
        "bloomberg.com",
        "cnbc.com",
        "nasa.gov",
        "who.int",
    )
    LOW_QUALITY_DOMAINS = (
        "pinterest.",
        "quora.com",
        "facebook.com",
        "instagram.com",
        "tiktok.com",
        "blogspot.",
        "answers.",
        "brainly.",
        "scribd.com",
        "slideshare.net",
        "coursehero.com",
    )

    # Never shown as sources (SearXNG's scraped Bing sometimes returns them).
    BLOCKED_PATTERN = re.compile(
        r"porn|xxx|xvideos|xnxx|hentai|nsfw|onlyfans|escort|\bsex\b|nude|18tube|boytube|gayboys|"
        r"casino|betting|1xbet|bet365",
        re.I,
    )
    # Wikimedia side projects match many words but rarely answer questions.
    REFERENCE_JUNK_DOMAINS = (
        "wikibooks.org", "wikinews.org", "wikiversity.org", "wikisource.org",
        "wikiquote.org", "wikivoyage.org", "wiktionary.org",
    )
    # Sources that already rank by relevance (APIs, news feed) vs. scraped results.
    CURATED_ENGINES = frozenset({"google news rss", "wikipedia api", "tavily", "brave api"})
    # How much each source's ranking is trusted (SearXNG's scraped engines: 0).
    SOURCE_TRUST = {"tavily": 2.0, "brave api": 1.5, "wikipedia api": 1.0, "google news rss": 0.5}
    MIN_COVERAGE_SCRAPED = 0.5
    MIN_COVERAGE_CURATED = 0.34

    def _is_blocked(self, url: str, title: str, query: str) -> bool:
        host = urlparse(url).netloc.lower() if url else ""
        if self.BLOCKED_PATTERN.search(host) or self.BLOCKED_PATTERN.search(title):
            return not self.BLOCKED_PATTERN.search(query)
        if any(host == domain or host.endswith(f".{domain}") for domain in self.REFERENCE_JUNK_DOMAINS):
            return not any(domain.split(".")[0] in query.lower() for domain in self.REFERENCE_JUNK_DOMAINS)
        return False

    def rank_results(self, results: Sequence[dict[str, Any]], query: str) -> list[SearchResult]:
        unique_terms = topic_terms(query) or list(dict.fromkeys(tokenize(query, drop_stopwords=False)))
        bigrams = [f"{a} {b}" for a, b in zip(unique_terms, unique_terms[1:], strict=False)]
        time_sensitive = is_time_sensitive(query)
        now = datetime.now(UTC)

        seen_urls: set[str] = set()
        seen_titles: set[str] = set()
        ranked: list[SearchResult] = []

        for item in results:
            url = str(item.get("url", "") or "").strip()
            kind = str(item.get("kind") or "web")
            title = str(item.get("title", "") or "").strip()
            content = str(item.get("content", "") or "").strip()
            if not title and not content:
                continue
            if kind == "web" and not url:
                continue
            if self._is_blocked(url, title, query):
                continue

            if url:
                normalized_url = self._normalize_url(url)
                if normalized_url in seen_urls:
                    continue
                seen_urls.add(normalized_url)
            title_key = re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()[:60]
            if kind == "web" and title_key and title_key in seen_titles:
                continue
            if title_key:
                seen_titles.add(title_key)

            title_tokens = text_terms(title)
            content_tokens = text_terms(content)
            url_text = url.lower()
            title_hits = sum(1 for term in unique_terms if term in title_tokens)
            content_hits = sum(1 for term in unique_terms if term in content_tokens)
            url_hits = sum(1 for term in unique_terms if term in url_text)
            covered = sum(
                1
                for term in unique_terms
                if term in title_tokens or term in content_tokens or term in url_text
            )
            coverage = covered / max(len(unique_terms), 1)
            engines_used = {str(engine) for engine in (item.get("engines") or []) if engine}
            minimum = (
                self.MIN_COVERAGE_CURATED if engines_used & self.CURATED_ENGINES else self.MIN_COVERAGE_SCRAPED
            )
            if kind == "web" and len(unique_terms) >= 2 and coverage < minimum:
                continue  # off-topic: shares a word or two with the question at most
            haystack = f"{title} {content}".lower()
            phrase_bonus = min(4.0, 1.5 * sum(1 for bigram in bigrams if bigram in haystack))

            relevance = 3.0 * title_hits + 1.5 * content_hits + 0.5 * url_hits + 4.0 * coverage
            authority = self._authority_score(url, title, str(item.get("site_name", "")))
            if self._is_social_or_video(url) and not re.search(r"\b(video|videos|watch|youtube|tweet|post)\b", query.lower()):
                authority -= 2.5  # posts and videos are weak sources for a written answer
            engines = [str(engine) for engine in (item.get("engines") or []) if engine]
            agreement = min(2.0, max(0.0, (len(engines) - 1) * 0.75))
            freshness = self._freshness_score(
                title, content, item.get("published_date"), time_sensitive=time_sensitive, now=now
            )
            quality = self._quality_score(title, content)
            kind_bonus = {"answer": 8.0, "infobox": 6.0}.get(kind, 0.0) if coverage > 0 else 0.0
            trust = max((self.SOURCE_TRUST.get(engine, 0.0) for engine in engines_used), default=0.0)
            trust += 2.0 * min(1.0, max(0.0, float(item.get("relevance") or 0.0)))
            score = (
                relevance
                + trust
                + phrase_bonus
                + authority
                + agreement
                + freshness
                + quality
                + kind_bonus
                - self._disambiguation_penalty(url, title, content, query)
            )
            ranked.append(
                SearchResult(
                    title=title,
                    url=url,
                    content=content,
                    site_name=str(item.get("site_name") or (_site_name(url) if url else kind)),
                    published_date=item.get("published_date"),
                    score=round(score, 3),
                    engines=tuple(engines),
                    kind=kind,
                )
            )

        ranked.sort(key=lambda result: result.score, reverse=True)
        return ranked

    def _disambiguation_penalty(self, url: str, title: str, content: str, query: str) -> float:
        normalized_query = query.lower()
        if "punjab" not in normalized_query or "pakistan" in normalized_query:
            return 0.0
        if not _contains_any_word(normalized_query, ("cm", "chief minister")):
            return 0.0

        text = f"{url} {title} {content}".lower()
        if any(term in text for term in ("pakistan", "lahore", "maryam", "punjab.gov.pk")):
            return 8.0
        return 0.0

    def _tokenize(self, text: str) -> set[str]:
        return set(tokenize(text, drop_stopwords=False))

    def _normalize_url(self, url: str) -> str:
        parsed = urlparse(url)
        path = parsed.path.rstrip("/") or "/"
        return f"{parsed.netloc.lower().removeprefix('www.')}{path}".strip().lower()

    def _site_name(self, url: str) -> str:
        return _site_name(url)

    SOCIAL_VIDEO_DOMAINS = ("x.com", "twitter.com", "youtube.com", "youtu.be", "reddit.com", "threads.net")

    def _is_social_or_video(self, url: str) -> bool:
        host = urlparse(url).netloc.lower() if url else ""
        return any(host == domain or host.endswith(f".{domain}") for domain in self.SOCIAL_VIDEO_DOMAINS)

    def _authority_score(self, url: str, title: str, site_name: str) -> float:
        host = urlparse(url).netloc.lower() if url else site_name.lower()
        if any(domain in host for domain in self.LOW_QUALITY_DOMAINS):
            return -3.0
        if any(host == domain or host.endswith(f".{domain}") or domain in host for domain in self.OFFICIAL_DOMAINS):
            return 2.5
        if re.search(r"\.(gov|edu|mil)(\.[a-z]{2})?$|\.(gov|nic|ac)\.in$|\.gc\.ca$", host):
            return 2.0
        if host.startswith(("docs.", "developer.", "developers.", "learn.")) or "/docs" in url.lower():
            return 1.5
        return 0.5

    def _freshness_score(
        self,
        title: str,
        content: str,
        published_date: str | None = None,
        *,
        time_sensitive: bool = True,
        now: datetime | None = None,
    ) -> float:
        if not time_sensitive:
            return 0.0
        now = now or datetime.now(UTC)
        score = 0.0
        published = _parse_published_date(published_date)
        if published is not None:
            age_days = (now - published).total_seconds() / 86400
            if age_days <= 2:
                score += 3.0
            elif age_days <= 7:
                score += 2.0
            elif age_days <= 30:
                score += 1.0
            elif age_days > 365:
                score -= 2.5
            elif age_days > 120:
                score -= 1.0
        else:
            score -= 0.5
        # A title naming only past years ("... tour of England in 2025") is about
        # an old event; one naming this or next season is likely current.
        title_years = [int(year) for year in re.findall(r"\b(20\d{2})\b", title)]
        if title_years:
            if max(title_years) < now.year:
                score -= 2.5
            elif max(title_years) >= now.year:
                score += 1.0
        text = f"{title} {content}".lower()
        if str(now.year) in text:
            score += 0.6
        elif str(now.year - 1) in text:
            score += 0.2
        return score

    def _quality_score(self, title: str, content: str) -> float:
        if not content:
            return -1.0
        if len(f"{title} {content}") > 120:
            return 0.3
        return 0.0


class RetrievalService:
    """Fetch and extract readable text from the top ranked web results."""

    SKIP_HOST_PATTERNS = (
        "news.google.com",
        "youtube.com",
        "youtu.be",
        "vimeo.com",
        "dailymotion.com",
        "tiktok.com",
        "instagram.com",
        "facebook.com",
        "twitter.com",
        "x.com",
        "spotify.com",
    )
    SKIP_EXTENSIONS = (
        ".pdf", ".zip", ".mp4", ".mp3", ".jpg", ".jpeg", ".png", ".gif", ".webp", ".doc", ".docx",
        ".ppt", ".pptx", ".xls", ".xlsx",
    )
    MAX_HTML_BYTES = 1_500_000
    _http = _SharedHttp(
        httpx.Timeout(5.0, connect=3.0),
        {
            "User-Agent": BROWSER_USER_AGENT,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )

    def __init__(self, extractor: WebContentExtractor | None = None) -> None:
        self._extractor = extractor or WebContentExtractor()

    def is_fetchable(self, url: str) -> bool:
        if not url.startswith("http"):
            return False
        parsed = urlparse(url)
        host = parsed.netloc.lower()
        if any(host == pattern or host.endswith(f".{pattern}") for pattern in self.SKIP_HOST_PATTERNS):
            return False
        return not parsed.path.lower().endswith(self.SKIP_EXTENSIONS)

    async def retrieve(
        self,
        results: Sequence[SearchResult],
        *,
        concurrency: int = 4,
        deadline: float = 7.0,
    ) -> list[RetrievedDocument]:
        candidates = [
            result
            for result in results
            if getattr(result, "kind", "web") == "web" and self.is_fetchable(result.url)
        ][:concurrency]
        if not candidates:
            return []

        tasks = [asyncio.create_task(self._fetch_one(result)) for result in candidates]
        done, pending = await asyncio.wait(tasks, timeout=deadline)
        for task in pending:
            task.cancel()
        documents: list[RetrievedDocument] = []
        for task in tasks:
            if task in done and not task.cancelled() and task.exception() is None:
                document = task.result()
                if document is not None:
                    documents.append(document)
        return documents

    async def _fetch_one(self, result: SearchResult) -> RetrievedDocument | None:
        try:
            client = self._http.get()
            async with client.stream("GET", result.url) as response:
                if response.status_code >= 400:
                    return None
                content_type = response.headers.get("content-type", "").lower()
                if content_type and "html" not in content_type and "xml" not in content_type:
                    return None
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) >= self.MAX_HTML_BYTES:
                        break
                encoding = response.encoding or "utf-8"
            html = bytes(body).decode(encoding, errors="replace")
            extracted = await asyncio.to_thread(self._extractor.extract_from_html, html, url=result.url)
            if not extracted.strip():
                return None
            return RetrievedDocument(
                title=result.title,
                url=result.url,
                content=extracted,
                site_name=result.site_name,
                published_date=result.published_date,
                snippet=result.content,
                kind=result.kind,
            )
        except Exception:
            return None


class ContextBuilder:
    """Convert retrieved documents into a compact, query-focused, citable context."""

    PER_SOURCE_CHARS = 850
    MAX_CONTEXT_CHARS = 6000

    def build_context(self, documents: Sequence[RetrievedDocument], query: str) -> str:
        if not documents:
            return ""

        terms = list(dict.fromkeys(tokenize(query))) or tokenize(query, drop_stopwords=False)
        wants_numbers = is_time_sensitive(query) or bool(
            re.search(r"\b(how much|how many|when|price|cost|age|old|score|rate|date|year)\b", query.lower())
        )

        quick_facts: list[str] = []
        sections: list[str] = []
        for index, document in enumerate(documents[:6], start=1):
            if document.kind in {"answer", "infobox"}:
                fact = self._truncate(document.content, 500)
                label = document.title if document.kind == "infobox" else "Answer"
                quick_facts.append(f"- [{index}] {label}: {fact}")
                continue

            passages = self.select_passages(
                document.content,
                terms,
                budget=self.PER_SOURCE_CHARS,
                wants_numbers=wants_numbers,
            )
            lines = [f"[{index}] {document.title or document.site_name or _site_name(document.url)}"]
            meta = document.site_name or _site_name(document.url)
            if document.published_date:
                meta = f"{meta} · published {document.published_date}"
            lines.append(f"Source: {meta}")
            lines.append(f"URL: {document.url}")
            snippet = (document.snippet or "").strip()
            if snippet and snippet.lower()[:80] not in passages.lower():
                lines.append(f"Snippet: {self._truncate(snippet, 300)}")
            if passages:
                lines.append(f"Extract: {passages}")
            sections.append("\n".join(lines))

        header = (
            f"Live web results retrieved on {datetime.now().strftime('%d %B %Y')} for the user's "
            "question. Cite them inline as [n] using the numbers below. If sources disagree, "
            "prefer the most recent authoritative source."
        )
        parts = [header]
        if quick_facts:
            parts.append("Quick facts:\n" + "\n".join(quick_facts))
        parts.extend(sections)

        context = ""
        for part in parts:
            candidate = f"{context}\n\n{part}" if context else part
            if len(candidate) > self.MAX_CONTEXT_CHARS:
                remaining = self.MAX_CONTEXT_CHARS - len(context) - 2
                if remaining > 200:
                    context = f"{context}\n\n{self._truncate(part, remaining)}"
                break
            context = candidate
        return context

    def select_passages(
        self,
        text: str,
        terms: Sequence[str],
        *,
        budget: int = 850,
        wants_numbers: bool = False,
    ) -> str:
        cleaned = re.sub(r"[ \t]+", " ", text or "").strip()
        if not cleaned:
            return ""
        flat = re.sub(r"\s*\n\s*", " ", cleaned)
        if len(flat) <= budget:
            return flat

        sentences = [
            sentence.strip()
            for block in cleaned.split("\n")
            for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])", block)
            if len(sentence.strip()) > 25
        ]
        if not sentences:
            return self._truncate(flat, budget)

        # BM25-flavoured scoring: rarer query terms weigh more, repeated hits saturate.
        sentence_tokens = [tokenize(sentence, drop_stopwords=False) for sentence in sentences]
        document_count = len(sentences)
        idf = {
            term: math.log(
                1 + (document_count - sum(1 for tokens in sentence_tokens if term in tokens) + 0.5)
                / (sum(1 for tokens in sentence_tokens if term in tokens) + 0.5)
            )
            for term in terms
        }
        scored: list[tuple[float, int]] = []
        for position, tokens in enumerate(sentence_tokens):
            counts = Counter(tokens)
            score = 0.0
            for term in terms:
                frequency = counts.get(term, 0)
                if frequency:
                    score += idf[term] * (frequency * 2.2) / (frequency + 1.2)
            if wants_numbers and re.search(r"\d", sentences[position]):
                score += 0.4
            score += max(0.0, 0.3 - position * 0.02)  # slight lead bias
            scored.append((score, position))

        chosen: list[int] = []
        used = 0
        for score, position in sorted(scored, key=lambda item: item[0], reverse=True):
            if score <= 0.3 and chosen:
                break
            length = len(sentences[position]) + 1
            if used + length > budget:
                continue
            chosen.append(position)
            used += length
            if used >= budget * 0.9:
                break
        if not chosen:
            return self._truncate(flat, budget)
        chosen.sort()

        pieces: list[str] = []
        previous = -2
        for position in chosen:
            if pieces and position != previous + 1:
                pieces.append("…")
            pieces.append(sentences[position])
            previous = position
        return " ".join(pieces)

    def _summarize(self, text: str) -> str:
        return self._truncate(re.sub(r"\s+", " ", text).strip(), 450)

    @staticmethod
    def _truncate(text: str, limit: int) -> str:
        text = re.sub(r"\s+", " ", text).strip()
        if len(text) <= limit:
            return text
        cut = text[:limit].rsplit(" ", 1)[0]
        return f"{cut}…"

    def _site_name(self, url: str) -> str:
        return _site_name(url)


class CitationBuilder:
    """Render a compact Markdown source section for the frontend."""

    def build_markdown(self, sources: Sequence[dict[str, Any]]) -> str:
        if not sources:
            return ""
        lines = ["\n\n### Sources"]
        for index, source in enumerate(sources, start=1):
            title = str(source.get("title") or "Untitled source").strip().replace("[", "(").replace("]", ")")
            url = str(source.get("url") or "").strip()
            site_name = str(source.get("site_name") or (_site_name(url) if url else "")).strip()
            published = self._format_date(source.get("published_date"))
            details = " · ".join(part for part in (site_name, published) if part)
            entry = f"[{title}]({url})" if url else title
            lines.append(f"{index}. {entry}" + (f" — {details}" if details else ""))
        return "\n".join(lines)

    @staticmethod
    def _format_date(value: Any) -> str:
        parsed = _parse_published_date(value)
        if parsed is None:
            return str(value).strip() if value else ""
        return parsed.strftime("%d %b %Y")

    def _site_name(self, url: str) -> str:
        return _site_name(url)


@dataclass
class _CacheEntry:
    stored_at: float
    context: str
    citations: list[dict[str, Any]] = field(default_factory=list)


class WebSearchPipeline:
    """Coordinate the search, ranking, retrieval, extraction, and citation lifecycle."""

    CACHE_TTL_SECONDS = 10 * 60
    MAX_CACHE_ENTRIES = 256
    # Shared across pipeline instances: ChatService is rebuilt per request.
    _shared_cache: dict[str, _CacheEntry] = {}

    def __init__(
        self,
        search_client: SearXNGClient | None = None,
        ranking_service: RankingService | None = None,
        retrieval_service: RetrievalService | None = None,
        context_builder: ContextBuilder | None = None,
        citation_builder: CitationBuilder | None = None,
        decision_engine: SearchDecisionEngine | None = None,
        monitoring_service: MonitoringService | None = None,
        cache: dict[str, _CacheEntry] | None = None,
    ) -> None:
        self._decision_engine = decision_engine or SearchDecisionEngine()
        self._search_client = search_client
        self._monitoring_service = monitoring_service
        self._ranking_service = ranking_service or RankingService()
        self._retrieval_service = retrieval_service or RetrievalService()
        self._context_builder = context_builder or ContextBuilder()
        self._citation_builder = citation_builder or CitationBuilder()
        self._evidence_validator = EvidenceValidator()
        self._quality_checker = SearchQualityChecker()
        self._cache = cache if cache is not None else self._shared_cache
        self._audit_log: list[dict[str, Any]] = []

    async def run(
        self, query: str, *, limit: int = 5, force: bool = True
    ) -> tuple[str, list[dict[str, Any]]]:
        context, citations, _ = await self.run_with_evidence(query, limit=limit, force=force)
        return context, citations

    async def run_with_evidence(
        self, query: str, *, limit: int = 5, force: bool = True
    ) -> tuple[str, list[dict[str, Any]], EvidenceValidationResult]:
        """Search the web and build grounded context.

        ``force=True`` (default) always searches: the chat router has already
        decided that live data is needed, so the pipeline must not second-guess it.
        ``force=False`` keeps the legacy self-gating behaviour for other callers.
        """
        started = time.perf_counter()
        normalized_query = self._normalize_query(query)
        await self._publish_event(
            "web.search_started",
            "Web search started",
            f"Searching the web for: {query}",
            details={"query": query, "limit": limit},
        )
        cached = self._cache.get(normalized_query) if normalized_query else None
        if cached is not None and time.monotonic() - cached.stored_at <= self.CACHE_TTL_SECONDS:
            return (
                cached.context,
                list(cached.citations),
                EvidenceValidationResult(
                    supported=True, reason="cached evidence", source_count=len(cached.citations)
                ),
            )

        if not force:
            classification = self._decision_engine.classify(query)
            if not classification.requires_search and not self._decision_engine.should_search(query):
                return "", [], EvidenceValidationResult(
                    supported=False, reason="static question; no search required"
                )

        if self._search_client is None:
            self._audit_log.append({"event": "search_failed", "query": query, "reason": "search client unavailable"})
            return "I couldn't verify this from reliable sources.", [], EvidenceValidationResult(
                supported=False, reason="search client unavailable"
            )

        variants: list[str] = []
        for candidate in (
            self._decision_engine.optimize_query(query),
            self._decision_engine.keyword_query(query),
        ):
            if candidate and candidate not in variants:
                variants.append(candidate)
        if not variants:
            variants = [query]

        raw_results: list[dict[str, Any]] = []
        for attempt, search_query in enumerate(variants):
            try:
                await self._publish_event(
                    "web.search_request",
                    "Search provider requested",
                    f"Querying the web for: {search_query}",
                    details={"query": search_query, "attempt": attempt + 1, "limit": limit},
                )
                raw_results = await self._search_client.search(search_query, limit=limit)
                await self._publish_event(
                    "web.search_results",
                    "Search results received",
                    f"Received {len(raw_results)} results from the web provider.",
                    status="complete",
                    severity="success",
                    details={"query": search_query, "result_count": len(raw_results)},
                )
            except Exception:
                self._audit_log.append({"event": "search_failed", "query": search_query, "reason": "search request failed"})
                raw_results = []
            if raw_results:
                break
            self._audit_log.append({"event": "search_refined", "query": search_query, "reason": "no results"})

        ranked_results = self._ranking_service.rank_results(raw_results, query)
        top_results = ranked_results[:limit]
        if not top_results:
            self._audit_log.append({"event": "search_failed", "query": query, "reason": "no evidence after retries"})
            return "I couldn't verify this from reliable sources.", [], EvidenceValidationResult(
                supported=False, reason="no evidence after retries"
            )

        fetched = await self._retrieval_service.retrieve(top_results, concurrency=4)
        fetched_by_url = {document.url: document for document in fetched if document.content}
        documents: list[RetrievedDocument] = []
        for result in top_results:
            document = fetched_by_url.get(result.url)
            if document is not None:
                documents.append(replace(document, snippet=document.snippet or result.content, kind=result.kind))
            else:
                documents.append(
                    RetrievedDocument(
                        title=result.title,
                        url=result.url,
                        content=result.content or result.title,
                        site_name=result.site_name,
                        published_date=result.published_date,
                        snippet=result.content,
                        kind=result.kind,
                    )
                )

        validation = self._evidence_validator.validate(documents, query)
        if not validation.supported:
            self._audit_log.append({"event": "evidence_rejected", "query": query, "reason": validation.reason})
            return "I couldn't verify this from reliable sources.", [], validation

        context = self._context_builder.build_context(documents, query)
        citations = [
            {
                "title": document.title,
                "url": document.url,
                "site_name": document.site_name,
                "published_date": document.published_date,
            }
            for document in documents[:6]
        ]
        self._store_cache(normalized_query, context, citations)
        await self._publish_event(
            "web.search_completed",
            "Web evidence ready",
            f"Built context from {len(documents)} sources.",
            status="complete",
            severity="success",
            details={
                "query": query,
                "source_count": len(documents),
                "fetched_pages": len(fetched_by_url),
                "latency_ms": int((time.perf_counter() - started) * 1000),
            },
        )
        return context, citations, validation

    def _store_cache(self, key: str, context: str, citations: list[dict[str, Any]]) -> None:
        if not key:
            return
        self._cache[key] = _CacheEntry(time.monotonic(), context, list(citations))
        if len(self._cache) > self.MAX_CACHE_ENTRIES:
            oldest = min(self._cache, key=lambda item: self._cache[item].stored_at)
            self._cache.pop(oldest, None)

    async def _publish_event(
        self,
        event_type: str,
        title: str,
        description: str,
        *,
        severity: str = "info",
        status: str = "running",
        correlation_id: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        if self._monitoring_service is None:
            return
        await self._monitoring_service.publish_event(
            event_type=event_type,
            subsystem="web",
            severity=severity,
            category="search",
            title=title,
            description=description,
            status=status,
            correlation_id=correlation_id,
            details=details,
        )

    def _normalize_query(self, query: str) -> str:
        return re.sub(r"\s+", " ", query.strip().lower())
