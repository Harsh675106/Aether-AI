import json
import re
from collections.abc import Sequence
from urllib.parse import quote, quote_plus

from app.core.interfaces import LLMProvider, Planner
from app.core.logging import get_logger
from app.core.settings import Settings

logger = get_logger(__name__)

SITE_PATTERN = (
    r"youtube|yt|amazon|flipkart|wikipedia|wiki|github|reddit|stack ?overflow|google maps|maps|"
    r"google|bing|duckduckgo|ddg|spotify|imdb|linkedin|twitter|x"
)


class PlaceholderPlanner(Planner):
    """Planner that turns browser requests into short, executable action steps.

    Supported step strings (executed by the orchestrator via the tool manager):
    ``open:<url>``, ``search:<query>``, ``click_text:<visible text>``,
    ``fill_search:<text>``, ``click:<css>``, ``type:<css>|<text>``, ``press:<key>``,
    ``scroll:<up|down|top|bottom>``, ``screenshot:<viewport|full>``,
    ``back``, ``forward``, ``reload``, ``minimize``, ``restore``, ``maximize``,
    ``close_tab`` / ``close_tab:<position or site>``, ``close_other_tabs``, ``close_all_tabs``.

    The tab-closing steps are handed to the desktop shell (it owns the native
    floating-browser tabs) through the ``browser_command`` stream metadata.
    """

    TAB_ORDINALS = {
        "first": 1, "1st": 1, "second": 2, "2nd": 2, "third": 3, "3rd": 3,
        "fourth": 4, "4th": 4, "fifth": 5, "5th": 5, "sixth": 6, "6th": 6,
        "seventh": 7, "7th": 7, "eighth": 8, "8th": 8, "ninth": 9, "9th": 9,
        "tenth": 10, "10th": 10, "last": -1,
    }
    _CLOSE_VERB = r"(?:close|shut|kill|remove|get rid of)"
    _TABS_SUFFIX = r"(?:\s+(?:in|of|from)\s+(?:the\s+)?(?:floating\s+)?browser)?$"

    COMMON_SITE_REDIRECTS = {
        "youtube": "https://www.youtube.com",
        "yt": "https://www.youtube.com",
        "google": "https://www.google.com",
        "github": "https://github.com",
        "wikipedia": "https://www.wikipedia.org",
        "amazon": "https://www.amazon.in",
        "flipkart": "https://www.flipkart.com",
        "netflix": "https://www.netflix.com",
        "reddit": "https://www.reddit.com",
        "duckduckgo": "https://duckduckgo.com",
        "bing": "https://www.bing.com",
        "gmail": "https://mail.google.com",
        "maps": "https://www.google.com/maps",
        "linkedin": "https://www.linkedin.com",
        "instagram": "https://www.instagram.com",
        "facebook": "https://www.facebook.com",
        "twitter": "https://x.com",
        "x": "https://x.com",
        "chatgpt": "https://chatgpt.com",
        "stackoverflow": "https://stackoverflow.com",
        "spotify": "https://open.spotify.com",
        "whatsapp": "https://web.whatsapp.com",
        "imdb": "https://www.imdb.com",
    }

    # {q} = query-string encoded, {p} = path encoded.
    SITE_SEARCH_URLS = {
        "youtube": "https://www.youtube.com/results?search_query={q}",
        "yt": "https://www.youtube.com/results?search_query={q}",
        "amazon": "https://www.amazon.in/s?k={q}",
        "flipkart": "https://www.flipkart.com/search?q={q}",
        "wikipedia": "https://en.wikipedia.org/w/index.php?search={q}",
        "wiki": "https://en.wikipedia.org/w/index.php?search={q}",
        "github": "https://github.com/search?q={q}&type=repositories",
        "reddit": "https://www.reddit.com/search/?q={q}",
        "stackoverflow": "https://stackoverflow.com/search?q={q}",
        "stack overflow": "https://stackoverflow.com/search?q={q}",
        "google maps": "https://www.google.com/maps/search/{p}",
        "maps": "https://www.google.com/maps/search/{p}",
        "google": "https://www.google.com/search?q={q}",
        "bing": "https://www.bing.com/search?q={q}",
        "duckduckgo": "https://duckduckgo.com/?q={q}",
        "ddg": "https://duckduckgo.com/?q={q}",
        "spotify": "https://open.spotify.com/search/{p}",
        "imdb": "https://www.imdb.com/find/?q={q}",
        "linkedin": "https://www.linkedin.com/search/results/all/?keywords={q}",
        "twitter": "https://x.com/search?q={q}",
        "x": "https://x.com/search?q={q}",
    }

    POLITE_PREFIX = re.compile(
        r"^(?:(?:hey|hi|ok|okay)\s+)?(?:aether[,:]?\s+)?"
        r"(?:(?:can|could|would|will) you\s+(?:please\s+)?|please\s+|kindly\s+)?",
        re.I,
    )

    def __init__(self, settings: Settings | None = None, llm_provider: LLMProvider | None = None) -> None:
        self._settings = settings
        self._llm_provider = llm_provider

    @classmethod
    def site_search_url(cls, site: str, query: str) -> str | None:
        key = re.sub(r"\s+", " ", site.lower()).strip()
        template = cls.SITE_SEARCH_URLS.get(key)
        if not template:
            return None
        return template.format(q=quote_plus(query.strip()), p=quote(query.strip()))

    async def create_plan(self, objective: str) -> Sequence[str]:
        """Creates an ordered plan for a given objective."""
        original = self.POLITE_PREFIX.sub("", objective.strip(), count=1).strip().rstrip(".!?")
        original = re.sub(r"\s+(?:please|for me|now)$", "", original, flags=re.I).strip()
        objective_lower = original.lower()

        deterministic = self._deterministic_plan(original, objective_lower)
        if deterministic is not None:
            return deterministic

        # LLM-based planning for multi-step requests (if a provider is injected)
        if self._llm_provider:
            logger.info("using_llm_for_browser_planning", objective=objective)
            plan = await self._llm_plan(objective)
            if plan:
                return plan

        logger.info("falling_back_to_default_open_query_step", objective=objective)
        return [f"open:{objective.strip()}"]

    @classmethod
    def tab_close_step(cls, lowered: str) -> str | None:
        """Map "close all tabs" / "close the youtube tab" / "close tab 2" to a step."""
        verb, suffix = cls._CLOSE_VERB, cls._TABS_SUFFIX
        if re.match(
            rf"^{verb}\s+(?:all|every|each)(?:\s+of)?(?:\s+(?:the|my|these|those|open|opened|browser))*\s+tabs?{suffix}",
            lowered,
        ) or re.match(rf"^{verb}\s+(?:the\s+|my\s+)?(?:open\s+|browser\s+)?tabs{suffix}", lowered):
            return "close_all_tabs"
        if re.match(
            rf"^{verb}\s+(?:all\s+(?:of\s+)?)?(?:the\s+|my\s+)?(?:other|every\s+other|remaining)\s+tabs?{suffix}",
            lowered,
        ):
            return "close_other_tabs"
        if re.match(
            rf"^{verb}\s+(?:this|the|current|that|my|the\s+current|the\s+active|active)?\s*(?:browser\s+)?tab{suffix}",
            lowered,
        ):
            return "close_tab"
        numbered = re.match(rf"^{verb}\s+tab\s+(?:number\s+)?(\d+){suffix}", lowered)
        if numbered:
            return f"close_tab:{int(numbered.group(1))}"
        ordinal = re.match(rf"^{verb}\s+(?:the\s+)?(\w+)\s+tab{suffix}", lowered)
        if ordinal and ordinal.group(1) in cls.TAB_ORDINALS:
            return f"close_tab:{cls.TAB_ORDINALS[ordinal.group(1)]}"
        named = re.match(rf"^{verb}\s+(?:the\s+|my\s+)?([a-z0-9][a-z0-9 .-]{{0,40}}?)\s+tab{suffix}", lowered)
        if named:
            return f"close_tab:{named.group(1).strip()}"
        return None

    def _deterministic_plan(self, original: str, lowered: str) -> list[str] | None:
        # Tab management runs natively in the desktop shell.
        tab_step = self.tab_close_step(lowered)
        if tab_step is not None:
            return [tab_step]

        # "search lofi beats on youtube" / "find headphones on amazon"
        site_search = re.match(
            rf"^(?:search|look up|find|look for|show me)\s+(?:for\s+)?(?P<q>.+?)\s+(?:on|in|at|using|from)\s+(?P<site>{SITE_PATTERN})$",
            original,
            re.I,
        )
        if site_search:
            url = self.site_search_url(site_search.group("site"), site_search.group("q"))
            if url:
                return [f"open:{url}"]

        # "open amazon and search headphones" / "go to youtube and look for lofi"
        open_then_search = re.match(
            rf"^(?:open|go to|visit|launch|on)\s+(?P<site>{SITE_PATTERN})(?:\.com|\.in|\.org)?\s*(?:,|and|then)?\s*(?:search|look up|find|look for)\s+(?:for\s+)?(?P<q>.+)$",
            original,
            re.I,
        )
        if open_then_search:
            url = self.site_search_url(open_then_search.group("site"), open_then_search.group("q"))
            if url:
                return [f"open:{url}"]

        # "youtube search lofi beats" / "amazon headphones under 2000"? (only explicit 'search')
        site_prefixed = re.match(
            rf"^(?P<site>{SITE_PATTERN})\s+search\s+(?:for\s+)?(?P<q>.+)$", original, re.I
        )
        if site_prefixed:
            url = self.site_search_url(site_prefixed.group("site"), site_prefixed.group("q"))
            if url:
                return [f"open:{url}"]

        # Navigate direct matching ("open github.com/foo")
        open_match = re.match(
            r"^(?:open|goto|go to|navigate to|visit|browse|launch)\s+(https?://)?([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,}\S*)$",
            original,
            re.I,
        )
        if open_match:
            scheme, domain_path = open_match.groups()
            return [f"open:{(scheme or 'https://')}{domain_path}"]

        # Plain domain ("youtube.com")
        domain_match = re.match(r"^(https?://)?([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,}(?:/\S*)?)$", original)
        if domain_match:
            scheme, domain_path = domain_match.groups()
            return [f"open:{(scheme or 'https://')}{domain_path}"]

        # Common site name shortcuts ("open youtube")
        browser_command_match = re.match(
            r"^(?:open|goto|go to|navigate to|visit|launch|browse)\s+(?:the\s+)?(?P<target>[a-z0-9-]+)(?:\s+(?:website|site|app|page))?$",
            lowered,
        )
        if browser_command_match:
            target = browser_command_match.group("target")
            if target in self.COMMON_SITE_REDIRECTS:
                return [f"open:{self.COMMON_SITE_REDIRECTS[target]}"]

        if lowered in self.COMMON_SITE_REDIRECTS:
            return [f"open:{self.COMMON_SITE_REDIRECTS[lowered]}"]

        # Generic web search ("search for python tutorials online")
        web_search = re.match(
            r"^(?:search|google|look up)\s+(?:the web\s+|online\s+)?(?:for\s+)?(?P<q>.+?)(?:\s+(?:on the web|online|on the internet|on google))?$",
            original,
            re.I,
        )
        if web_search and not re.search(r"\bthis page\b", lowered):
            return [f"open:https://www.google.com/search?q={quote_plus(web_search.group('q'))}"]

        # Screenshot command
        if re.search(r"\b(screenshot|screen shot|capture (the )?screen|screen capture)\b", lowered):
            full_page = bool(re.search(r"\b(full|entire|whole)\b", lowered))
            return [f"screenshot:{'full' if full_page else 'viewport'}"]

        # Scrolling
        scroll = re.match(
            r"^scroll(?:\s+(?:the\s+)?(?:page\s+)?)?(?:\s*(?:to\s+the\s+|to\s+)?(?P<dir>up|down|top|bottom))?",
            lowered,
        )
        if scroll and lowered.startswith("scroll"):
            return [f"scroll:{scroll.group('dir') or 'down'}"]
        if re.search(r"\b(page down)\b", lowered):
            return ["scroll:down"]
        if re.search(r"\b(page up)\b", lowered):
            return ["scroll:up"]
        if re.search(r"\b(go to|jump to) (the )?(top|bottom)( of (the )?page)?\b", lowered):
            return [f"scroll:{'top' if 'top' in lowered else 'bottom'}"]

        # "type hello world in the search box" / "type lofi"
        type_match = re.match(
            r"^(?:type|enter|write)\s+(?P<t>.+?)(?:\s+(?:in|into|on)\s+(?:the\s+)?(?:search(?:\s+(?:bar|box|field))?|box|field|input|text ?box))?$",
            original,
            re.I,
        )
        if type_match:
            text = type_match.group("t").strip().strip("\"'“”")
            if text:
                return [f"fill_search:{text}"]

        # "click sign in" / "click on the subscribe button" / "press the first link"
        click_match = re.match(
            r"^(?:click|tap|press|select|hit)\s+(?:on\s+)?(?:the\s+)?(?P<t>.+?)(?:\s+(?:button|link|tab|option|icon))?$",
            original,
            re.I,
        )
        if click_match:
            text = click_match.group("t").strip().strip("\"'“”")
            if text.lower() in {"enter", "return"}:
                return ["press:Enter"]
            if text:
                return [f"click_text:{text}"]

        # Basic window and navigation state commands
        if re.search(r"\b(minimi[sz]e|hide)\b.*\bbrowser\b|^minimi[sz]e$", lowered):
            return ["minimize"]
        if re.search(r"\b(restore|show|bring back)\b.*\bbrowser\b", lowered):
            return ["restore"]
        if re.search(r"\b(maximi[sz]e|expand)\b.*\bbrowser\b", lowered):
            return ["maximize"]
        if re.search(r"\b(go back|navigate back|back page|previous page)\b", lowered) or lowered == "back":
            return ["back"]
        if re.search(r"\b(go forward|navigate forward|forward page|next page)\b", lowered) or lowered == "forward":
            return ["forward"]
        if re.search(r"\b(reload|refresh)\b", lowered):
            return ["reload"]
        if re.search(r"\b(close (the )?(tab|page|browser))\b", lowered):
            return ["close_tab"]
        return None

    async def _llm_plan(self, objective: str) -> list[str] | None:
        if self._llm_provider is None:
            return None
        prompt = (
            "You are the browser automation planner for Aether AI.\n"
            f'User goal: "{objective}"\n\n'
            "Plan the shortest sequence of steps using ONLY these step strings:\n"
            "- open:<url>   (prefer a site's search URL, e.g. open:https://www.youtube.com/results?search_query=lofi)\n"
            "- click_text:<visible text of a button or link>\n"
            "- fill_search:<text to type into the page's search box, then Enter>\n"
            "- press:<key>  (e.g. press:Enter)\n"
            "- scroll:<up|down|top|bottom>\n"
            "- screenshot:<viewport|full>\n"
            "- back | forward | reload\n"
            "- close_tab (current tab) | close_tab:<tab number or site name, e.g. close_tab:2 or close_tab:youtube>\n"
            "- close_other_tabs | close_all_tabs\n"
            "Only use click:<css selector> or type:<css selector>|<text> when no visible text exists.\n\n"
            "Return ONLY a JSON array of strings, no markdown and no explanation.\n"
            'Example: ["open:https://news.ycombinator.com", "click_text:new", "scroll:down"]\n'
        )
        try:
            raw_response = await self._llm_provider.complete(prompt, metadata={"temperature": 0, "max_tokens": 200})
            cleaned = raw_response.strip()
            if cleaned.startswith("```"):
                cleaned = re.sub(r"^```(?:json)?\s*|```$", "", cleaned, flags=re.MULTILINE).strip()
            match = re.search(r"\[.*\]", cleaned, re.S)
            plan = json.loads(match.group(0) if match else cleaned)
            if isinstance(plan, list) and plan and all(isinstance(step, str) for step in plan):
                plan = [step.strip() for step in plan if step.strip()][:8]
                logger.info("llm_browser_plan_created", plan=plan)
                return plan
        except Exception as exc:
            logger.warning("llm_browser_planning_failed_falling_back", error=str(exc))
        return None
