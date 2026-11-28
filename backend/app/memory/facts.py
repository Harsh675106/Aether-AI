"""Rules for Aether's long-term memory about its user.

Short-term memory is the session's conversation history (one conversation per
app session / "new chat"). Long-term memory holds durable facts about the user
("The user's name is Harsh", "The user studies computer science") extracted
from what the user says about themselves. This module decides when a message
is worth extracting from, validates extracted facts, and keys facts that can
only have one current value (name, age, city...) so a newer statement replaces
the older one instead of contradicting it.
"""
from __future__ import annotations

import re

MAX_FACTS_PER_TURN = 5
MAX_FACT_LENGTH = 200
ASSISTANT_NAMES = {"aether", "ether", "the assistant", "assistant", "aether ai"}

# The user telling Aether something about themselves.
_SELF_DISCLOSURE = re.compile(
    r"\b("
    r"my name(?:'s| is)|call me|i(?:'m| am) called|people call me|myself\s+[a-z]+|"
    # "I am Harsh", "I'm 21", "I am a student", "I'm from Ludhiana"... The
    # extraction model drops passing states ("I am bored", "I'm looking for...").
    r"i(?:'m| am)\s+[a-z0-9]+|"
    r"i was born|my birthday|"
    r"i (?:want|wish|plan|hope|would like|'d like|need) to (?:learn|become|be|build|start|master|study|crack|prepare|get into|work)\b|"
    r"i (?:live|stay|work|study|teach|code|program|build|develop|run|own|speak)\b|"
    r"my (?:job|profession|occupation|major|degree|college|school|university|company|startup|project|hobby|hobbies|"
    r"goal|goals|dream|favou?rite|native language|language|city|hometown|age|birthday|pet|dog|cat|family|wife|husband|"
    r"girlfriend|boyfriend|brother|sister|mother|father|mom|dad|son|daughter)\b|"
    r"i (?:really )?(?:like|love|enjoy|prefer|hate|dislike|don't like|do not like|can't stand)\b|"
    r"remember (?:that|this|my|me)|keep in mind|note that|don't forget|do not forget"
    r")",
    re.I,
)

# A single-clause question about oneself is recall, not disclosure
# ("what is my name?", "do you know my favourite colour?"). A message with a
# second clause ("can you play something, I love punjabi music") still counts.
_SELF_QUESTION = re.compile(
    r"^(?:what|who|where|when|which|how|(?:do|did|does|can|could|would|will|is|are|am)\s+(?:you|i)\b)[^,.;!]*\??$",
    re.I,
)
_STILL_DISCLOSES = re.compile(r"\b(remember|keep in mind|note that|don't forget|do not forget)\b", re.I)

_FACT_KEYS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("name", re.compile(r"\buser'?s? (?:full |first |real )?name is\b|\buser (?:is called|is named|goes by|prefers to be called)\b", re.I)),
    ("age", re.compile(r"\buser is \d{1,3}(?: years?)?(?: old)?\b|\buser'?s? age is\b", re.I)),
    ("birthday", re.compile(r"\buser'?s? (?:birthday|date of birth) is\b|\buser was born on\b", re.I)),
    ("location", re.compile(r"\buser (?:lives|is living|stays|resides|is based) in\b|\buser'?s? (?:city|home ?town) is\b", re.I)),
    ("hometown", re.compile(r"\buser is (?:originally )?from\b", re.I)),
    ("profession", re.compile(r"\buser (?:works|is working) as\b|\buser'?s? (?:job|profession|occupation) is\b", re.I)),
    ("employer", re.compile(r"\buser (?:works|is working) (?:at|for)\b", re.I)),
    ("education", re.compile(r"\buser (?:studies|is studying|is pursuing|is enrolled in)\b|\buser'?s? (?:major|degree) is\b", re.I)),
    ("institution", re.compile(r"\buser (?:studies|is studying) at\b|\buser'?s? (?:college|university|school) is\b", re.I)),
    ("language", re.compile(r"\buser'?s? (?:preferred|native|first) language is\b|\buser prefers (?:to (?:speak|talk|chat) in|answers in)\b", re.I)),
)
# "The user is Harsh Kumar" — a bare capitalised name.
_BARE_NAME = re.compile(r"^[Tt]he user is ([A-Z][a-z]+(?: [A-Z][a-z]+){0,2})$")


def should_extract(message: str) -> bool:
    """True when the user's message tells Aether something about themselves."""
    text = message.strip()
    if not text or not _SELF_DISCLOSURE.search(text):
        return False
    if _SELF_QUESTION.match(text) and not _STILL_DISCLOSES.search(text):
        return False
    return True


def fact_key(fact: str) -> str | None:
    """Single-valued category of a fact (name, age, location...), if any."""
    text = fact.strip().rstrip(".")
    if _BARE_NAME.match(text):
        return "name"
    for key, pattern in _FACT_KEYS:
        if pattern.search(text):
            return key
    return None


def normalize_fact(raw: str) -> str | None:
    """Clean one extracted line into "The user ..." form, or None if unusable."""
    fact = raw.strip().lstrip("-*•0123456789.) ").strip().strip('"“”').strip()
    fact = re.sub(r"\s+", " ", fact).rstrip(" .")
    if not fact or fact.upper().startswith("NONE"):
        return None
    if re.match(r"^user\b", fact, re.I):
        fact = "The user" + fact[4:]
    if not re.match(r"^the user\b", fact, re.I):
        return None
    fact = "The user" + fact[8:]
    if "..." in fact or "…" in fact or "?" in fact:
        return None
    if not 12 <= len(fact) <= MAX_FACT_LENGTH:
        return None
    # The assistant is Aether — never store it as the user's name.
    if fact_key(fact) == "name":
        value = re.split(r"\b(?:is|called|named|by)\b", fact, maxsplit=1)[-1].strip(" .").lower()
        if value in ASSISTANT_NAMES:
            return None
    return fact


def parse_extracted_facts(text: str) -> list[str]:
    """Parse the extraction model's reply into unique, validated facts."""
    facts: list[str] = []
    seen: set[str] = set()
    for line in (text or "").splitlines():
        fact = normalize_fact(line)
        if fact and fact.lower() not in seen:
            seen.add(fact.lower())
            facts.append(fact)
        if len(facts) >= MAX_FACTS_PER_TURN:
            break
    return facts


def extraction_prompt(user_message: str, assistant_reply: str) -> str:
    reply = assistant_reply.strip()
    if len(reply) > 600:
        reply = reply[:600] + " [...]"
    return (
        "You maintain the long-term memory that the AI assistant Aether keeps about its user.\n"
        "Aether is the assistant. Facts about Aether are never facts about the user.\n\n"
        "From the USER MESSAGE, extract durable personal facts about the user that will still be true "
        "and useful in future conversations: name or nickname, age, birthday, where they live, what and "
        "where they study, their job, skills, projects, long-term goals (including what they want to learn "
        "or become — this is a goal to remember, not a request), stable likes and dislikes, and how "
        "they want Aether to answer (length, tone, language). A college or company is where the user studies "
        "or works, not where they are from.\n\n"
        "Do NOT extract:\n"
        "- one-off requests or commands (playing a song, opening a website, searching for something)\n"
        "- questions the user asks\n"
        "- temporary moods or plans for today\n"
        "- anything taken only from the assistant reply\n"
        "- general knowledge\n\n"
        "Write each fact on its own line as one short sentence starting with \"The user\". "
        "Keep names exactly as the user wrote them. If there is nothing durable to remember, reply with exactly: NONE\n\n"
        "Examples:\n"
        "USER MESSAGE: Hey, I'm Priya and I study medicine at AIIMS Delhi.\n"
        "Facts:\nThe user's name is Priya.\nThe user studies medicine at AIIMS Delhi.\n\n"
        "USER MESSAGE: Everyone calls me Sam.\n"
        "Facts:\nThe user prefers to be called Sam.\n\n"
        "USER MESSAGE: I am Arjun, who are you?\n"
        "Facts:\nThe user's name is Arjun.\n\n"
        "USER MESSAGE: I want to learn machine learning\n"
        "Facts:\nThe user wants to learn machine learning.\n\n"
        "USER MESSAGE: I am so tired today\n"
        "Facts:\nNONE\n\n"
        "USER MESSAGE: Please keep your answers brief, I like bullet points.\n"
        "Facts:\nThe user prefers brief answers with bullet points.\n\n"
        "USER MESSAGE: I live in Pune and work as a data analyst.\n"
        "Facts:\nThe user lives in Pune.\nThe user works as a data analyst.\n\n"
        "USER MESSAGE: open youtube and play some lofi music\n"
        "Facts:\nNONE\n\n"
        "USER MESSAGE: what's my name?\n"
        "Facts:\nNONE\n\n"
        "Now the real message.\n"
        f"USER MESSAGE: {user_message.strip()}\n"
        f"ASSISTANT REPLY (context only): {reply}\n"
        "Facts:"
    )
