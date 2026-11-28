import pytest

from app.web.search import (
    CitationBuilder,
    EvidenceValidator,
    QueryClassifier,
    RankingService,
    ResponseConfidenceAnalyzer,
    RetrievedDocument,
    SearchDecisionEngine,
    WebSearchPipeline,
)



class NoFetchRetrieval:
    """Keeps tests offline: never fetches pages, so snippets are used."""

    async def retrieve(self, results: object, *, concurrency: int = 4) -> list[object]:
        return []


def test_search_decision_engine_triggers_for_current_topics() -> None:
    engine = SearchDecisionEngine()

    assert engine.should_search("What are the latest pricing changes for OpenAI?") is True
    assert engine.should_search("What does the Python documentation say about async?") is True
    assert engine.should_search("Tell me the next India men’s T20 match details vs England") is True
    assert engine.should_search("Explain recursion in simple terms") is False


def test_citation_builder_formats_markdown_sources() -> None:
    builder = CitationBuilder()
    sources = [
        {"title": "Python Docs", "url": "https://docs.python.org/", "site_name": "Python"},
        {"title": "FastAPI Docs", "url": "https://fastapi.tiangolo.com/", "site_name": "FastAPI"},
    ]

    rendered = builder.build_markdown(sources)

    assert "## Sources" in rendered
    assert "Python Docs" in rendered
    assert "https://docs.python.org/" in rendered
    assert "FastAPI Docs" in rendered


def test_response_confidence_analyzer_flags_uncertain_answers() -> None:
    analyzer = ResponseConfidenceAnalyzer()

    analysis = analyzer.analyze(
        "When was GPT-5.5 released?",
        "I'm not sure, it might have been released recently.",
    )

    assert analysis.confidence < 60
    assert analysis.needs_web_search is True


def test_query_classifier_routes_dynamic_and_static_queries() -> None:
    classifier = QueryClassifier()

    static = classifier.classify("Explain recursion in simple terms")
    dynamic = classifier.classify("Who owns Cursor right now?")
    likely_dynamic = classifier.classify("Tell me about Apple")

    assert static.category == "static"
    assert static.requires_search is False
    assert dynamic.category == "dynamic"
    assert dynamic.requires_search is True
    assert likely_dynamic.category == "likely_dynamic"
    assert likely_dynamic.requires_search is True


@pytest.mark.asyncio
async def test_web_search_pipeline_caches_successful_queries() -> None:
    class CountingSearchClient:
        def __init__(self) -> None:
            self.calls = 0

        async def search(self, query: str, *, limit: int = 5) -> list[dict[str, object]]:
            self.calls += 1
            return [
                {
                    "title": "Example",
                    "url": "https://example.com",
                    "content": "The latest release was announced in 2026.",
                }
            ]

    client = CountingSearchClient()
    pipeline = WebSearchPipeline(
        search_client=client, retrieval_service=NoFetchRetrieval(), cache={}
    )

    first_context, first_citations = await pipeline.run("What is the latest release of Aether?")
    second_context, second_citations = await pipeline.run("What is the latest release of Aether?")

    assert first_context
    assert first_context == second_context
    assert first_citations == second_citations
    assert client.calls == 1


@pytest.mark.asyncio
async def test_web_search_pipeline_uses_search_result_summaries_when_retrieval_fails() -> None:
    class SearchOnlyClient:
        async def search(self, query: str, *, limit: int = 5) -> list[dict[str, object]]:
            return [
                {
                    "title": "OpenAI Pricing Update",
                    "url": "https://example.com/openai-pricing",
                    "content": "OpenAI announced a new pricing tier for API usage in 2026.",
                }
            ]

    class RetrievalThatAlwaysFails:
        async def retrieve(self, results: object, *, concurrency: int = 4) -> list[object]:
            return []

    pipeline = WebSearchPipeline(
        search_client=SearchOnlyClient(),
        retrieval_service=RetrievalThatAlwaysFails(),
    )

    context, citations = await pipeline.run("What are the latest pricing changes for OpenAI?")

    assert "OpenAI announced a new pricing tier" in context
    assert len(citations) == 1
    assert citations[0]["title"] == "OpenAI Pricing Update"


@pytest.mark.asyncio
async def test_web_search_pipeline_returns_verification_fallback_when_evidence_is_missing() -> None:
    class EmptySearchClient:
        async def search(self, query: str, *, limit: int = 5) -> list[dict[str, object]]:
            return []

    pipeline = WebSearchPipeline(search_client=EmptySearchClient())

    context, citations = await pipeline.run("Who owns Cursor right now?")

    assert context.startswith("I couldn't verify")
    assert citations == []

def test_query_classifier_skips_greetings_identity_and_empty_queries() -> None:
    classifier = QueryClassifier()

    assert classifier.classify("").requires_search is False
    assert classifier.classify("Hello").requires_search is False
    assert classifier.classify("What is your name?").requires_search is False


def test_evidence_validator_allows_multiple_years_in_relevant_sources() -> None:
    validator = EvidenceValidator()
    documents = [
        RetrievedDocument(
            title="Official profile",
            url="https://example.gov/profile",
            content="Updated in 2026. The minister was born in 1970 and won elections in 2022.",
        ),
        RetrievedDocument(
            title="News profile",
            url="https://news.example/profile",
            content="The current minister took office in 2022 and the page was reviewed in 2026.",
        ),
    ]

    result = validator.validate(documents, "Who is the current minister?")

    assert result.supported is True
    assert result.conflict_count == 0


@pytest.mark.asyncio
async def test_web_search_pipeline_does_not_cache_failed_queries() -> None:
    class FlakySearchClient:
        def __init__(self) -> None:
            self.calls = 0
            self.available = False

        async def search(self, query: str, *, limit: int = 5) -> list[dict[str, object]]:
            self.calls += 1
            if not self.available:
                return []
            return [
                {
                    "title": "Verified result",
                    "url": "https://example.com/verified",
                    "content": "The latest verified result is available in 2026.",
                }
            ]

    client = FlakySearchClient()
    pipeline = WebSearchPipeline(
        search_client=client, retrieval_service=NoFetchRetrieval(), cache={}
    )

    first_context, first_citations = await pipeline.run("Latest verified result")
    calls_after_failure = client.calls
    client.available = True
    second_context, second_citations = await pipeline.run("Latest verified result")

    assert first_context.startswith("I couldn't verify")
    assert first_citations == []
    assert calls_after_failure >= 1
    assert "latest verified result" in second_context.lower()
    assert len(second_citations) == 1
    assert client.calls == calls_after_failure + 1


def test_search_optimizer_adds_context_for_sensitive_live_queries() -> None:
    engine = SearchDecisionEngine()

    assert "India" in engine.optimize_query("Current CM of Punjab")
    assert "python.org" in engine.optimize_query("Latest Python version")
    assert "BCCI" in engine.optimize_query("Tell me mens t20 India Captain Now")
    assert "24k" in engine.optimize_query("Gold rate today in India")


def test_ranking_penalizes_pakistan_punjab_for_india_cm_query() -> None:
    ranking = RankingService()
    results = [
        {
            "title": "Chief Minister of Punjab Pakistan",
            "url": "https://punjab.gov.pk/cm",
            "content": "Maryam Nawaz is Chief Minister in Lahore Pakistan.",
        },
        {
            "title": "Office of Chief Minister Punjab India",
            "url": "https://cmoffice.punjab.gov.in/",
            "content": "Official Government of Punjab India Chief Minister information.",
        },
    ]

    ranked = ranking.rank_results(results, "Current CM of Punjab")

    assert ranked[0].url == "https://cmoffice.punjab.gov.in/"


def test_searxng_client_determines_dynamic_categories() -> None:
    from app.web.search import SearXNGClient

    client = SearXNGClient()

    assert client._determine_categories("Latest breaking news today") == "general,news"
    assert client._determine_categories("Current Education Minister India 2026") == "general,news"
    assert client._determine_categories("Python FastAPI async docker setup") == "general,it"
    assert client._determine_categories("ArXiv physics quantum theorem paper") == "general,science"


def test_searxng_client_merges_and_deduplicates_multi_engine_results() -> None:
    from app.web.search import SearXNGClient

    client = SearXNGClient()
    existing = [
        {
            "title": "India Education Ministry",
            "url": "https://education.gov.in/",
            "content": "Ministry of Education official portal.",
            "engine": "bing",
            "engines": ["bing"],
            "score": 1.0,
        }
    ]
    incoming = [
        {
            "title": "Ministry of Education - Government of India",
            "url": "https://education.gov.in",
            "content": "Updated official details.",
            "engine": "google news",
            "engines": ["google news"],
            "score": 1.5,
        },
        {
            "title": "Wikipedia Minister Profile",
            "url": "https://en.wikipedia.org/wiki/Ministry_of_Education_(India)",
            "content": "Wikipedia article on education ministry.",
            "engine": "wikipedia",
            "engines": ["wikipedia"],
            "score": 1.2,
        },
    ]

    merged = client._merge_results(existing, incoming)

    assert len(merged) == 2
    gov_result = next(r for r in merged if "education.gov.in" in r["url"])
    assert "bing" in gov_result["engines"]
    assert "google news" in gov_result["engines"]
    assert gov_result["score"] > 1.0








@pytest.mark.asyncio
async def test_pipeline_does_not_regate_router_decisions() -> None:
    """The chat router already decided to search; the pipeline must not refuse."""

    class Client:
        def __init__(self) -> None:
            self.queries: list[str] = []

        async def search(self, query: str, *, limit: int = 5) -> list[dict[str, object]]:
            self.queries.append(query)
            return [
                {
                    "title": "President of the United States",
                    "url": "https://en.wikipedia.org/wiki/President_of_the_United_States",
                    "content": "The president of the United States is the head of state of the USA.",
                }
            ]

    client = Client()
    pipeline = WebSearchPipeline(search_client=client, retrieval_service=NoFetchRetrieval(), cache={})

    context, citations, validation = await pipeline.run_with_evidence("who is the president of USA")

    assert validation.supported is True
    assert client.queries
    assert "head of state" in context
    assert "[1]" in context
    assert citations[0]["url"].startswith("https://en.wikipedia.org/")


def test_query_optimizer_keeps_meaning_words_and_drops_fillers() -> None:
    engine = SearchDecisionEngine()

    optimized = engine.optimize_query("Hey Aether, can you please tell me who is the president of USA?")

    assert optimized.startswith("who is the president of usa")
    assert "please" not in optimized
    assert "aether" not in optimized
    assert "application programming interface" not in engine.optimize_query("OpenAI api docs")


def test_ranking_prefers_relevant_authoritative_and_drops_low_quality() -> None:
    ranking = RankingService()
    results = [
        {
            "title": "Pinterest board about pancakes",
            "url": "https://www.pinterest.com/pin/123",
            "content": "pancake recipe ideas",
        },
        {
            "title": "Python 3.13 release notes",
            "url": "https://docs.python.org/3/whatsnew/3.13.html",
            "content": "What's new in Python 3.13: release highlights.",
        },
        {
            "title": "Python 3.13 release notes",
            "url": "https://mirror.example.com/python-3.13-notes",
            "content": "Duplicate copy of the release notes.",
        },
    ]

    ranked = ranking.rank_results(results, "python 3.13 release notes")

    assert ranked[0].url.startswith("https://docs.python.org/")
    assert all("mirror.example.com" not in result.url for result in ranked)
    # Off-topic pages (pancakes for a Python question) are dropped, not just ranked last.
    assert all("pinterest.com" not in result.url for result in ranked)


def test_context_builder_selects_query_relevant_passages() -> None:
    from app.web.search import ContextBuilder

    filler = " ".join(f"Unrelated sentence number {index} about gardening tips." for index in range(60))
    document = RetrievedDocument(
        title="Gold prices",
        url="https://example.com/gold",
        content=f"{filler} The 24K gold rate in Delhi today is 7,800 rupees per gram. {filler}",
        snippet="Gold rate updates",
    )

    context = ContextBuilder().build_context([document], "gold rate in Delhi today")

    assert "7,800 rupees per gram" in context
    assert len(context) < 2500


def test_searxng_parses_infobox_and_answers() -> None:
    from app.web.search import SearXNGClient

    client = SearXNGClient()
    infobox = client._parse_infoboxes(
        [
            {
                "infobox": "Python",
                "content": "Python is a programming language.",
                "attributes": [{"label": "Stable release", "value": "3.13"}],
                "urls": [{"title": "Website", "url": "https://www.python.org"}],
                "engine": "wikidata",
            }
        ]
    )
    answers = client._parse_answers(["42", {"answer": "1 USD = 84 INR", "url": "https://x.test"}])

    assert infobox[0]["kind"] == "infobox"
    assert "Stable release: 3.13" in infobox[0]["content"]
    assert infobox[0]["url"] == "https://www.python.org"
    assert [answer["content"] for answer in answers] == ["42", "1 USD = 84 INR"]


def test_google_news_rss_is_parsed_into_dated_results() -> None:
    from app.web.providers import GoogleNewsRSS

    xml = """<?xml version="1.0"?><rss><channel>
      <item>
        <title>BJP and Akali Dal revive alliance for 2027 polls - Scroll</title>
        <link>https://news.google.com/rss/articles/abc</link>
        <pubDate>Tue, 24 Nov 2026 10:00:00 GMT</pubDate>
        <description>&lt;a href="x"&gt;BJP and Akali Dal revive alliance for 2027 polls&lt;/a&gt;</description>
        <source url="https://scroll.in">Scroll</source>
      </item>
    </channel></rss>"""
    [item] = GoogleNewsRSS().parse(xml)
    assert item["title"] == "BJP and Akali Dal revive alliance for 2027 polls"
    assert item["site_name"] == "scroll.in"
    assert item["published_date"].startswith("2026-11-24")
    assert item["engines"] == ["google news rss"]


def test_ranking_drops_adult_spam_and_wikimedia_side_projects() -> None:
    results = [
        {"title": "New Gay Boy Videos", "url": "https://www.boy18tube.com/newest", "content": "india cricket team"},
        {"title": "Football/Printable version", "url": "https://en.wikibooks.org/wiki/Football", "content": "india cricket team match"},
        {"title": "India cricket team schedule", "url": "https://www.cricbuzz.com/india", "content": "India cricket team next match fixtures"},
    ]
    ranked = RankingService().rank_results(results, "india cricket team next match")
    assert [result.url for result in ranked] == ["https://www.cricbuzz.com/india"]


def test_relevance_ignores_filler_and_understands_abbreviations() -> None:
    from app.web.search import topic_terms

    assert topic_terms("Who is the chief minister of Punjab right now?") == ["chief", "minister", "punjab"]
    results = [
        {
            "title": "Punjab CM Mann directs arrangements for gurpurab",
            "url": "https://www.tribuneindia.com/news/punjab/cm-mann",
            "content": "Chief Minister Bhagwant Mann said...",
            "engines": ["google news rss"],
        },
        {"title": "Current | Future of Banking", "url": "https://current.com/", "content": "Banking app"},
    ]
    ranked = RankingService().rank_results(results, "Who is the chief minister of Punjab right now?")
    assert [result.site_name for result in ranked] == ["tribuneindia.com"]


def test_evidence_needs_more_than_one_shared_word() -> None:
    validator = EvidenceValidator()
    junk = [RetrievedDocument(title="Managing Groups and Teams", url="https://x.org", content="what a team leader should do")]
    good = [RetrievedDocument(title="India cricket team schedule", url="https://y.com", content="India's next cricket match")]
    assert not validator.validate(junk, "India cricket team next match").supported
    assert validator.validate(good, "India cricket team next match").supported


def test_tavily_request_and_response_handling() -> None:
    from app.web.providers import TavilySearch

    tavily = TavilySearch("tvly-test", region="IN")
    general = tavily.build_body("india next match", limit=8, news=False, days=30)
    assert general["topic"] == "general" and general["country"] == "india" and general["time_range"] == "month"
    assert general["include_answer"] is True and "api_key" not in general  # key only in the auth header
    news = tavily.build_body("breaking news punjab", limit=8, news=True, days=2)
    assert news["topic"] == "news" and news["days"] == 2 and "country" not in news

    parsed = tavily.parse(
        {
            "answer": "India play New Zealand in Christchurch from 26 November.",
            "results": [
                {"title": "India tour of NZ", "url": "https://www.cricbuzz.com/x", "content": "Test at Hagley Oval",
                 "score": 0.91, "published_date": "Sun, 01 Nov 2026 10:00:00 GMT"},
                {"title": "no url", "url": ""},
            ],
        }
    )
    assert parsed[0]["kind"] == "answer" and parsed[0]["url"] == ""
    assert parsed[1]["published_date"].startswith("2026-11-01") and parsed[1]["relevance"] == 0.91
    assert len(parsed) == 2


def test_social_posts_rank_below_reference_pages() -> None:
    ranked = RankingService().rank_results(
        [
            {"title": "Punjab Chief Minister Bhagwant Mann on BJP", "url": "https://x.com/uni/status/1",
             "content": "Punjab Chief Minister Bhagwant Mann said", "engines": ["tavily"], "relevance": 0.8},
            {"title": "Chief Minister of Punjab, India", "url": "https://en.wikipedia.org/wiki/Chief_Minister_of_Punjab,_India",
             "content": "The Chief Minister of Punjab is Bhagwant Mann", "engines": ["wikipedia api"]},
        ],
        "who is the chief minister of punjab right now",
    )
    assert ranked[0].site_name.endswith("wikipedia.org")


def test_rfc822_dates_are_understood() -> None:
    from app.web.search import _parse_published_date

    parsed = _parse_published_date("Sat, 28 Nov 2026 07:00:00 GMT")
    assert parsed is not None and (parsed.year, parsed.month, parsed.day) == (2026, 11, 28)
