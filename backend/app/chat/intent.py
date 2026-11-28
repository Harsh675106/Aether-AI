from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from enum import Enum


class IntentCategory(str, Enum):
    GREETING = "Greeting"
    CASUAL_CONVERSATION = "Casual Conversation"
    IDENTITY_QUESTION = "Identity Question"
    PERSONAL_MEMORY = "Personal Memory"
    CODING = "Coding"
    PROGRAMMING = "Programming"
    MATHEMATICS = "Mathematics"
    GENERAL_KNOWLEDGE = "General Knowledge"
    SCIENTIFIC_QUESTION = "Scientific Question"
    TIME_SENSITIVE_QUESTION = "Time-sensitive Question"
    NEWS = "News"
    POLITICS = "Politics"
    SPORTS = "Sports"
    FINANCE = "Finance"
    WEATHER = "Weather"
    SHOPPING = "Shopping"
    LOCAL_SEARCH = "Local Search"
    CURRENT_EVENTS = "Current Events"
    FOLLOW_UP_QUESTION = "Follow-up Question"
    FILE_ANALYSIS = "File Analysis"
    IMAGE_ANALYSIS = "Image Analysis"
    IMAGE_SEARCH = "Image Search"
    LONG_CONVERSATION = "Long Conversation"
    RESEARCH = "Research"
    BROWSER_ACTION = "Browser Action"


@dataclass(frozen=True)
class IntentClassification:
    category: IntentCategory
    confidence: int
    requires_memory: bool
    requires_search: bool
    reason: str
    optimized_query: str | None = None
    # True when deterministic rules cannot tell whether live data is needed
    # (e.g. "who is X", "what happened to X"). The orchestrator may then ask the
    # local model for a quick SEARCH/LOCAL verdict before answering.
    needs_llm_check: bool = False


def _rx(*patterns: str) -> tuple[re.Pattern[str], ...]:
    return tuple(re.compile(pattern) for pattern in patterns)


def _words(*terms: str) -> re.Pattern[str]:
    """Compile a whole-word alternation (avoids 'now' matching 'know', etc.)."""
    escaped = sorted((re.escape(term) for term in terms), key=len, reverse=True)
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(escaped) + r")(?![a-z0-9])")


class IntentClassifier:
    """Fast deterministic router that runs before model, search, or memory calls.

    All keyword checks are whole-word/phrase regexes. Substring checks caused
    false positives such as "know" -> "now", "generate" -> "rate",
    "conversion" -> "version" and "capital" -> "api".
    """

    GREETINGS = {
        "hi",
        "hello",
        "hey",
        "hii",
        "yo",
        "good morning",
        "good afternoon",
        "good evening",
        "good night",
        "namaste",
        "sat sri akal",
    }
    IDENTITY_PATTERNS = _rx(
        r"\b(who are you|what are you|what is your name|what's your name|whats your name)\b",
        r"^(your name|tell me your name)\??$",
        r"\b(are you aether|who is aether|who made you|who created you|who built you)\b",
    )
    # Personal recall only: requires first/second-person context so that
    # "what happened yesterday in Delhi" is not treated as a memory lookup.
    MEMORY_PATTERNS = _rx(
        r"\bmy (name|age|birthday|job|college|university|school|hobby|hobbies|favou?rite)\b",
        r"\bwhat (do|did) i (like|love|prefer|study|do|work|tell|say|mention)\b",
        r"\b(language|food|color|colour|movie|game|sport) do i (like|love|prefer)\b",
        r"\b(did i (tell|say|mention)|i told you|i mentioned|as i said)\b",
        r"\b(do you remember|remember (that|me|my|when|what)|recall (what|my|our|when))\b",
        r"\bwhat do you know about me\b",
        r"\b(where did we leave|continue (our|the|my) (previous|last|earlier)|our (last|previous|earlier) (chat|conversation|discussion))\b",
        r"\b(previous|earlier|last) (chat|conversation|discussion|session)\b",
        r"\bcontinue (the )?(previous|earlier) code\b",
    )
    FOLLOW_UP_PATTERNS = _rx(
        r"^(he|she|they|it|that|those|this|there|then|his|her|their|its)\b",
        r"\b(how old is (he|she|they)|what about (him|her|them|it)|and (his|her|their|its))\b",
        r"^(and|what about|how about)\b",
    )

    QUESTION_START = re.compile(
        r"^(what|what's|whats|who|who's|why|how|when|where|which|whose|explain|define|describe|"
        r"tell me about|is|are|was|were|does|do|did|should|would|could it|can it|meaning of)\b"
    )
    POLITE_PREFIX = re.compile(
        r"^(?:(?:hey|hi|ok|okay)\s+)?(?:aether[,:]?\s+)?"
        r"(?:(?:can|could|would|will) you\s+(?:please\s+)?|please\s+|kindly\s+|i want you to\s+)?"
    )

    # ------------------------------------------------------------------ browser
    BROWSER_SITE_KEYWORDS = (
        "youtube",
        "google",
        "github",
        "wikipedia",
        "amazon",
        "flipkart",
        "netflix",
        "reddit",
        "duckduckgo",
        "bing",
        "twitter",
        "instagram",
        "facebook",
        "linkedin",
        "stackoverflow",
        "stack overflow",
        "gmail",
        "maps",
        "google maps",
        "spotify",
        "chatgpt",
        "whatsapp",
    )
    # Window control patterns are handled client-side via Tauri; classify as
    # BROWSER_ACTION so the orchestrator never sends them to the LLM.
    BROWSER_WINDOW_CONTROL_PATTERNS = _rx(
        r"\b(minimize|minimise|hide|show|restore|float|detach|maximize|maximise|expand|close|pin|unpin)\b.*\bbrowser\b",
        r"\bbrowser\b.*\b(minimize|minimise|hide|show|restore|float|detach|maximize|maximise|expand|close)\b",
        r"\b(move|snap|center|position)\b.*\bbrowser\b",
        r"\bbrowser\b.*\b(always on top|on top)\b",
        r"\bkeep browser\b",
        r"^open (the )?browser$",
    )
    BROWSER_PATTERNS = _rx(
        r"^(open|goto|go to|navigate to|visit|browse|launch)\s+(https?://)?([a-z0-9-]+\.)+[a-z]{2,}(/\S*)?$",
        r"^(open|goto|go to|navigate to|visit|browse|launch)\b.*\b(https?://)?([a-z0-9-]+\.)+[a-z]{2,}\b",
        r"^(launch|start|open|close|restart)\b.*\b(browser|chromium|chrome|new tab|tab|page)\b",
        r"^(close|shut|kill|get rid of)\s+(.+\s+)?tabs?$",
        r"^(take|capture|grab)\b.*\b(screenshot|screen shot|screen capture)\b",
        r"^screenshot\b",
        r"^(click|tap|press)\s+(on\s+)?\S",
        r"^(type|enter)\s+\S.*\b(in|into)\b.*\b(search|box|field|bar|input)\b",
        r"^type\s+\S",
        r"^(go back|navigate back|go forward|navigate forward|reload( the)? page|refresh( the)? page|reload|refresh)$",
        r"^(open|go to|visit|navigate to|browse)\s+.+\s+(and|then)\s+(click|tap|search|scroll|type|play|find|look for|sign in|log in)\b",
        r"^(open|go to|visit|navigate to)\s+(the\s+)?[a-z0-9][\w\s.-]{0,40}\s+(website|site|homepage|home page|web page)$",
        r"^scroll\b",
        r"^(https?://)?([a-z0-9-]+\.)+[a-z]{2,}(/\S*)?$",
        r"\b(search|look up|find)\b.*\b(on the web|online|on the internet)\b",
        r"^(search|look up|find|look for)\s+.+\s+(on|in)\s+(youtube|amazon|flipkart|wikipedia|github|reddit|stack ?overflow|google maps|maps|google|bing|duckduckgo|spotify)$",
        r"^(open|go to|visit|launch)\s+(youtube|amazon|flipkart|wikipedia|github|reddit|stack ?overflow|google maps|maps|google|bing|duckduckgo|spotify)\s+(and\s+)?(search|look up|find)\b",
    )
    BROWSER_DOMAIN_TOKENS = _rx(
        r"\b(youtube\.com|google\.com|github\.com|wikipedia\.org|yahoo\.com|reddit\.com|netflix\.com|twitter\.com|x\.com|amazon\.(com|in)|flipkart\.com)\b"
    )

    # ------------------------------------------------------------------ images
    IMAGE_SEARCH_PATTERNS = _rx(
        r"^(show|find|search|display|pull up|get|give)( me)?( some| a few| the)? (pictures?|images?|photos?|pics?|logos?|wallpapers?|portraits?|posters?|icons?|screenshots?)\b",
        r"\b(pictures?|images?|photos?|pics?|wallpapers?|logos?|posters?|portraits?)\s+(of|for|about)\b",
        r"^(show|find|search|display|open)\b.*\b(pictures?|images?|photos?|pics?|logos?|wallpapers?|portraits?|posters?|icons?)\b",
        r"^(show|display|pull up)\s+me\s+(?!(the |a |an )?(weather|news|score|scores|price|prices|time|date|way|how|what|where|why|when|latest|current|result|results|steps|code|example|difference|list)\b)",
    )
    IMAGE_NOUN_PATTERN = _rx(
        r"^(?!(what|who|why|how|when|where|which|is|are|does|do|explain|define|describe)\b).*\b(logo|logos|wallpaper|wallpapers|poster|posters)\b"
    )

    # ------------------------------------------------------------------ freshness signals
    WEATHER_PATTERN = _rx(
        r"\b(weather|forecast|temperature (in|at|of|today|tomorrow)|humidity|aqi|air quality index|air quality in|will it rain|is it raining|rain (today|tomorrow))\b"
    )
    FINANCE_PATTERN = _rx(
        r"\b(stock|stocks|share price|shares of|market cap|crypto|cryptocurrency|bitcoin|btc|ethereum|dogecoin|exchange rate|forex|sensex|nifty|nasdaq|dow jones|s&p 500|gold (price|rate)s?|silver (price|rate)s?|petrol (price|rate)|diesel (price|rate)|repo rate|interest rates? (today|now|in))\b",
        r"\b(usd|inr|eur|gbp|jpy|dollar|rupee|euro|pound)s? (to|in) (usd|inr|eur|gbp|jpy|dollars?|rupees?|euros?|pounds?)\b",
        r"\b\d+(\.\d+)? (usd|inr|eur|gbp|dollars?|rupees?|euros?) (to|in)\b",
    )
    SPORTS_PATTERN = _rx(
        r"\b(ipl|nba|nfl|fifa|uefa|epl|premier league|la liga|champions league|world cup|t20i?|odi|test match|grand prix|formula 1|f1 race|wimbledon|olympics|cricket|football|soccer|tennis|kabaddi|hockey)\b",
        r"\b(live score|scorecard|score of|points table|standings|fixtures?|who won|final score|match result|playing xi|playing 11|man of the match|player of the match)\b",
    )
    NEWS_PATTERN = _rx(r"\b(news|headlines|breaking)\b")
    OFFICE_ROLES = (
        r"(pm|prime minister|cm|chief minister|president|vice president|governor|minister|"
        r"ceo|cto|cfo|chairman|chairperson|chair|coach|head coach|captain|mayor|speaker|"
        r"chief justice|secretary general|owner|leader of the opposition)"
    )
    POLITICAL_CURRENT_PATTERNS = _rx(
        rf"\b(current|present|now|latest|new|incumbent|sitting)\b.*\b{OFFICE_ROLES}\b",
        rf"\b{OFFICE_ROLES}\b.*\b(current|present|now|latest|right now|currently)\b",
    )
    OFFICE_HOLDER_PATTERNS = _rx(
        rf"\b(who is|who's|whos|name of|tell me|who are)\b.*\b{OFFICE_ROLES}\b",
        rf"\b{OFFICE_ROLES}\s+(of|for|in)\b",
        r"\b(pm|prime minister|cm|chief minister)\b\??$",
    )
    HISTORICAL_MARKERS = re.compile(
        r"\b(first|1st|founding|former|previous|ex|last|who was|who were|in (1[0-9]{3}|20[01][0-9])|history of)\b"
    )
    FRESHNESS_PATTERN = _rx(
        r"\b(latest|newest|recent|recently|breaking|upcoming|trending|today|today's|todays|tonight|tomorrow|tomorrow's|yesterday|yesterday's)\b",
        r"\b(right now|as of now|so far|this (week|month|year|season|weekend)|last (week|night|weekend)|next (week|month|match|game|election|event))\b",
        r"\b(currently|nowadays|these days)\b",
        r"\bnow\b(?!\s+(explain|write|tell|give|show|make|create|do)\b)",
        r"\b(live (score|scores|updates?|stream|match|news|coverage|results?|blog)|is live|going live|live now)\b",
    )
    CURRENT_PATTERN = re.compile(
        r"(?<!electric )(?<!alternating )(?<!direct )(?<!eddy )(?<!ocean )\bcurrent\b(?!\s+(in|through|flow|flowing|density|source|divider|limiting|carrying|transformer|loop|law|electricity|amplifier)\b)"
    )
    RELEASE_PATTERN = _rx(
        r"\b(latest|newest|current|stable|upcoming|next|new) (version|versions|release|releases|update|model|models|iphone|phone|feature|features|season|episode)\b",
        r"\b(release date|launch date|release notes|changelog|roadmap)\b",
        r"\bwhat(?:'s|s| is| are)? new in\b",
        r"\bnew features (in|of)\b",
        r"\bwhen (is|will|does|do)\b.*\b(release|launch|come out|start|begin|happen|be held)\b",
        r"\b(when is the next|who won|winner of|election results?|exit polls?|box office|results? of the)\b",
        r"\b(net worth|how old is|age of|is .+ still alive|did .+ die)\b",
    )
    DOCS_PATTERN = _rx(
        r"\b(documentation|docs|api docs|api reference|api pricing|pricing|deprecated|deprecation)\b"
    )
    POLICY_PATTERN = _rx(
        r"\b(new|latest|recent|upcoming) (law|laws|rule|rules|regulation|regulations|policy|policies|guidelines?|bill|scheme)\b",
        r"\bgovernment notification\b",
    )
    LOCAL_PATTERN = _rx(r"\b(near me|nearby|in my area|around me|closest|open now)\b")
    SHOPPING_PATTERN = _rx(
        r"\b(best price|lowest price|cheapest|discount|discounts|deal|deals|offers? on|coupon|price of|cost of|buy online|in stock)\b",
        r"\bhow much (does|do|is|are|will)\b.*\b(cost|price|charge|sell)\b",
        r"\bprice\b(?!\s+(elasticity|discrimination|ceiling|floor|theory|mechanism|index))",
    )
    RESEARCH_PATTERN = _rx(
        r"\b(research|compare sources|deep dive|literature review|citations?|cite sources)\b"
    )

    # ------------------------------------------------------------------ local signals
    MATH_PATTERN = _rx(
        r"\b(calculate|compute|solve|equation|integral|integrate|derivative|differentiate|simplify|factori[sz]e|probability of|percentage of)\b",
        r"^[\d\s\.\+\-\*/\^\(\)%x=]+\??$",
        r"\bwhat is \d+(\.\d+)?\s*[\+\-\*/x\^%]\s*\d",
    )
    CODING_PATTERN = _words(
        "code",
        "coding",
        "program",
        "programming",
        "function",
        "class",
        "bug",
        "debug",
        "error",
        "exception",
        "stack trace",
        "typescript",
        "javascript",
        "python",
        "java",
        "c++",
        "c#",
        "rust",
        "golang",
        "fastapi",
        "django",
        "flask",
        "react",
        "node",
        "nodejs",
        "sql",
        "regex",
        "algorithm",
        "compile",
        "api",
        "json",
        "html",
        "css",
        "git",
        "docker",
        "kubernetes",
    )
    STATIC_KNOWLEDGE_PATTERNS = _rx(
        r"^(what is|what are|what's) (a |an |the )?(recursion|python|java|oop|binary tree|binary search|tcp|udp|api|database|photosynthesis|gravity|an algorithm|machine learning|ai|blockchain|dns|http|https)\b",
        r"^(explain|define|describe)\b",
        r"\b(difference between|how does .+ work|how do .+ work|why (is|are|does|do)|what does .+ mean|meaning of|example of|examples of|pros and cons)\b",
    )
    CREATIVE_PATTERN = _rx(
        r"^(write|draft|compose|create|generate|make|summari[sz]e|translate|rewrite|paraphrase|proofread|brainstorm|give me (an? )?(idea|ideas|example|examples|poem|story|joke))\b",
        r"\b(poem|story|essay|joke|riddle|email|letter|caption|tweet|bio|cover letter|resume)\b",
    )
    SCIENCE_PATTERN = _words("physics", "chemistry", "biology", "scientific", "science", "astronomy")

    # ------------------------------------------------------------------ ambiguity
    AMBIGUOUS_PATTERNS = _rx(
        r"^(who is|who's|whos|who are)\b",
        r"\bwhat happened\b",
        r"^tell me about\b",
        r"\b(released|launched|announced|acquired|merged|resigned|elected|appointed|arrested|banned|died|passed away|retired)\b",
        r"\bhow many\b",
        r"\b(is|are) .+ (still|alive|dead|married|divorced|available|free)\b",
        r"\bbuy\b",
    )

    def classify(self, message: str, *, has_history: bool = False) -> IntentClassification:
        normalized = self._normalize(message)
        if not normalized:
            return IntentClassification(
                category=IntentCategory.CASUAL_CONVERSATION,
                confidence=55,
                requires_memory=False,
                requires_search=False,
                reason="empty or whitespace-only message",
            )

        if normalized in self.GREETINGS or self._is_short_greeting(normalized):
            return IntentClassification(IntentCategory.GREETING, 99, False, False, "simple greeting")

        if self._matches_any(normalized, self.IDENTITY_PATTERNS):
            return IntentClassification(
                IntentCategory.IDENTITY_QUESTION, 98, False, False, "assistant identity question"
            )

        imperative = self._strip_polite_prefix(normalized)
        is_question = bool(self.QUESTION_START.match(imperative))

        # Browser window management commands (minimize, float, snap, always-on-top, etc.)
        if not is_question and self._matches_any(imperative, self.BROWSER_WINDOW_CONTROL_PATTERNS):
            return IntentClassification(
                IntentCategory.BROWSER_ACTION,
                99,
                False,
                False,
                "browser window management command (handled client-side)",
            )

        if not is_question and self._is_browser_command(imperative):
            return IntentClassification(
                IntentCategory.BROWSER_ACTION,
                97,
                False,
                False,
                "browser command or website navigation request",
            )

        if self._is_image_search(imperative, is_question=is_question):
            return IntentClassification(
                IntentCategory.IMAGE_SEARCH, 96, False, False, "image search request"
            )

        if self._matches_any(normalized, self.MEMORY_PATTERNS):
            return IntentClassification(
                IntentCategory.PERSONAL_MEMORY, 94, True, False, "personal or prior-context recall"
            )

        if has_history and self._matches_any(normalized, self.FOLLOW_UP_PATTERNS):
            requires_search = self._has_freshness_signal(normalized) or bool(
                re.search(r"\b(how old|when was|where is|who is|net worth|age)\b", normalized)
            )
            return IntentClassification(
                IntentCategory.FOLLOW_UP_QUESTION,
                86,
                True,
                requires_search,
                "pronoun or elliptical follow-up",
                needs_llm_check=not requires_search,
            )

        live_data = self._classify_live_data(normalized)
        if live_data is not None:
            return live_data

        if self._matches_any(normalized, self.LOCAL_PATTERN):
            return IntentClassification(
                IntentCategory.LOCAL_SEARCH, 90, False, True, "local search requires external data"
            )

        if self._matches_any(normalized, self.SHOPPING_PATTERN):
            return IntentClassification(
                IntentCategory.SHOPPING, 88, False, True, "shopping data changes frequently"
            )

        if re.search(r"\b(attached file|this file|analy[sz]e (the |this )?file|pdf|csv)\b", normalized):
            return IntentClassification(
                IntentCategory.FILE_ANALYSIS, 85, True, False, "file analysis request"
            )

        if re.search(r"\b(image|photo|screenshot|picture)\b", normalized) and re.search(
            r"\b(analy[sz]e|describe|read|look at)\b", normalized
        ):
            return IntentClassification(
                IntentCategory.IMAGE_ANALYSIS, 85, True, False, "image analysis request"
            )

        if self._matches_any(normalized, self.RESEARCH_PATTERN):
            return IntentClassification(
                IntentCategory.RESEARCH, 86, False, True, "research request benefits from sources"
            )

        if self._matches_any(normalized, self.MATH_PATTERN):
            return IntentClassification(
                IntentCategory.MATHEMATICS, 90, False, False, "mathematics can be solved locally"
            )

        if self.CODING_PATTERN.search(normalized):
            category = (
                IntentCategory.CODING
                if re.search(r"\b(write|fix|debug|code|implement|refactor|error)\b", normalized)
                else IntentCategory.PROGRAMMING
            )
            requires_search = self._matches_any(normalized, self.DOCS_PATTERN) or bool(
                re.search(r"\b(latest|current|newest) (version|release|docs|api)\b", normalized)
            )
            return IntentClassification(
                category,
                88,
                bool(re.search(r"\b(previous|continue)\b", normalized)),
                requires_search,
                "programming request",
            )

        if self._matches_any(normalized, self.CREATIVE_PATTERN):
            return IntentClassification(
                IntentCategory.CASUAL_CONVERSATION,
                88,
                False,
                False,
                "creative or writing task handled locally",
            )

        if self._matches_any(normalized, self.STATIC_KNOWLEDGE_PATTERNS):
            return IntentClassification(
                IntentCategory.GENERAL_KNOWLEDGE, 92, False, False, "stable conceptual knowledge"
            )

        if self.SCIENCE_PATTERN.search(normalized):
            return IntentClassification(
                IntentCategory.SCIENTIFIC_QUESTION,
                82,
                False,
                False,
                "science question without freshness marker",
            )

        if len(normalized.split()) > 80:
            return IntentClassification(
                IntentCategory.LONG_CONVERSATION,
                78,
                True,
                False,
                "long prompt may need conversation context",
            )

        if self._is_ambiguous_entity_question(normalized, message):
            return IntentClassification(
                IntentCategory.GENERAL_KNOWLEDGE,
                70,
                False,
                False,
                "entity question; freshness unclear",
                needs_llm_check=True,
            )

        return IntentClassification(
            IntentCategory.CASUAL_CONVERSATION,
            76,
            False,
            False,
            "no external or memory trigger detected",
        )

    # ------------------------------------------------------------------ helpers
    def _classify_live_data(self, normalized: str) -> IntentClassification | None:
        if self._matches_any(normalized, self.WEATHER_PATTERN):
            return IntentClassification(
                IntentCategory.WEATHER, 96, False, True, "weather changes over time"
            )

        if self._matches_any(normalized, self.FINANCE_PATTERN):
            return IntentClassification(
                IntentCategory.FINANCE, 95, False, True, "market data changes frequently"
            )

        if self._matches_any(normalized, self.SPORTS_PATTERN):
            return IntentClassification(
                IntentCategory.SPORTS, 94, False, True, "sports information changes frequently"
            )

        if self._matches_any(normalized, self.NEWS_PATTERN):
            return IntentClassification(
                IntentCategory.NEWS, 96, False, True, "news requires current sources"
            )

        historical = bool(self.HISTORICAL_MARKERS.search(normalized))
        if not historical and self._matches_any(normalized, self.POLITICAL_CURRENT_PATTERNS):
            return IntentClassification(
                IntentCategory.POLITICS, 96, False, True, "current office holder may have changed"
            )

        if not historical and self._matches_any(normalized, self.OFFICE_HOLDER_PATTERNS):
            return IntentClassification(
                IntentCategory.POLITICS, 92, False, True, "office holder facts may be outdated"
            )

        if self._matches_any(normalized, self.RELEASE_PATTERN) or self._matches_any(
            normalized, self.POLICY_PATTERN
        ):
            return IntentClassification(
                IntentCategory.CURRENT_EVENTS,
                90,
                False,
                True,
                "release, event or fast-changing fact",
            )

        if self._has_freshness_signal(normalized):
            return IntentClassification(
                IntentCategory.TIME_SENSITIVE_QUESTION, 90, False, True, "time-sensitive term detected"
            )

        if self._mentions_recent_year(normalized):
            return IntentClassification(
                IntentCategory.TIME_SENSITIVE_QUESTION,
                90,
                False,
                True,
                "mentions a recent year beyond the model's knowledge",
            )
        return None

    def _has_freshness_signal(self, normalized: str) -> bool:
        cleaned = re.sub(r"^(and |ok |okay |so )?now[, ]+", "", normalized)
        return self._matches_any(cleaned, self.FRESHNESS_PATTERN) or bool(
            self.CURRENT_PATTERN.search(cleaned)
        )

    def _mentions_recent_year(self, normalized: str) -> bool:
        current_year = datetime.now().year
        for match in re.finditer(r"\b(20\d{2})\b", normalized):
            if int(match.group(1)) >= current_year - 1:
                return True
        return False

    def _is_browser_command(self, imperative: str) -> bool:
        if self._matches_any(imperative, self.BROWSER_PATTERNS):
            return True
        if self._matches_any(imperative, self.BROWSER_DOMAIN_TOKENS) and re.match(
            r"^(open|goto|go to|navigate to|visit|browse|launch|search|play|show)\b", imperative
        ):
            return True
        return bool(
            re.match(r"^(open|goto|go to|navigate to|visit|browse|launch)\s+", imperative)
            and any(
                re.search(rf"\b{re.escape(keyword)}\b", imperative)
                for keyword in self.BROWSER_SITE_KEYWORDS
            )
        )

    def _is_image_search(self, imperative: str, *, is_question: bool) -> bool:
        if is_question:
            return False
        if self._matches_any(imperative, self.IMAGE_SEARCH_PATTERNS):
            return True
        return self._matches_any(imperative, self.IMAGE_NOUN_PATTERN) and not re.search(
            r"\b(design|create|make|draw|generate)\b", imperative
        )

    def _is_ambiguous_entity_question(self, normalized: str, original: str) -> bool:
        if self._matches_any(normalized, self.AMBIGUOUS_PATTERNS):
            return True
        # "What is Cursor?" / "What is GPT-5?" — a capitalised or alphanumeric
        # name after "what is" suggests a product/company rather than a concept.
        match = re.match(r"^\s*(what is|what's|whats|what are)\s+(.+)$", original.strip(), re.I)
        if not match:
            return False
        tail = re.sub(r"^(a|an|the)\s+", "", match.group(2).strip(), flags=re.I)
        return bool(re.search(r"\b[A-Z][a-zA-Z]*[A-Z0-9]|\b[A-Z][a-z]+\b|\b[a-zA-Z]+-?\d", tail))

    def _strip_polite_prefix(self, normalized: str) -> str:
        stripped = self.POLITE_PREFIX.sub("", normalized, count=1).strip()
        return stripped.rstrip("?!. ") or normalized

    def _is_short_greeting(self, normalized: str) -> bool:
        cleaned = normalized.strip("!. ")
        return cleaned in self.GREETINGS or bool(
            re.fullmatch(r"(hi|hello|hey|hii|yo)[!. ,]*(there|aether)?[!. ]*", cleaned)
        )

    def _matches_any(self, text: str, patterns: tuple[re.Pattern[str], ...]) -> bool:
        return any(pattern.search(text) for pattern in patterns)

    def _normalize(self, text: str) -> str:
        return re.sub(r"\s+", " ", text.lower()).strip()
