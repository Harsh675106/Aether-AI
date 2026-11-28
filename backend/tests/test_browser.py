import pytest

from app.chat.intent import IntentClassifier, IntentCategory
from app.chat.routing import RoutingEngine
from app.agents.planner import PlaceholderPlanner


@pytest.mark.asyncio
async def test_intent_detection_and_routing() -> None:
    classifier = IntentClassifier()
    router = RoutingEngine()
    
    # Validate intent extraction
    intent = classifier.classify("open youtube.com")
    assert intent.category == IntentCategory.BROWSER_ACTION

    intent_bare = classifier.classify("open youtube")
    assert intent_bare.category == IntentCategory.BROWSER_ACTION

    decision = router.decide(intent)
    assert decision.use_planner is True
    assert decision.use_tools is True
    
    # Take screenshot queries
    intent_ss = classifier.classify("take a screenshot of the page")
    assert intent_ss.category == IntentCategory.BROWSER_ACTION
    
    # Pinned navigation
    intent_back = classifier.classify("go back")
    assert intent_back.category == IntentCategory.BROWSER_ACTION


@pytest.mark.asyncio
async def test_browser_planner_actions() -> None:
    planner = PlaceholderPlanner()
    
    # Test simple navigations
    plan1 = await planner.create_plan("open google.com")
    assert list(plan1) == ["open:https://google.com"]
    
    plan2 = await planner.create_plan("take screenshot")
    assert list(plan2) == ["screenshot:viewport"]

    plan3 = await planner.create_plan("refresh page")
    assert list(plan3) == ["reload"]


@pytest.mark.asyncio
async def test_planner_builds_site_search_and_interaction_steps() -> None:
    planner = PlaceholderPlanner()

    assert list(await planner.create_plan("search headphones on amazon")) == [
        "open:https://www.amazon.in/s?k=headphones"
    ]
    assert list(await planner.create_plan("open youtube and search lofi beats")) == [
        "open:https://www.youtube.com/results?search_query=lofi+beats"
    ]
    assert list(await planner.create_plan("Can you search react hooks on stack overflow please")) == [
        "open:https://stackoverflow.com/search?q=react+hooks"
    ]
    assert list(await planner.create_plan("scroll to the bottom")) == ["scroll:bottom"]
    assert list(await planner.create_plan("scroll up")) == ["scroll:up"]
    assert list(await planner.create_plan("click on the Sign in button")) == ["click_text:Sign in"]
    assert list(await planner.create_plan("type wireless mouse in the search box")) == [
        "fill_search:wireless mouse"
    ]
    assert list(await planner.create_plan("open youtube")) == ["open:https://www.youtube.com"]


@pytest.mark.asyncio
async def test_planner_turns_tab_requests_into_native_tab_steps() -> None:
    planner = PlaceholderPlanner()

    for phrase in ("close all tabs", "please close all the open tabs", "close every tab", "close the tabs"):
        assert list(await planner.create_plan(phrase)) == ["close_all_tabs"], phrase
    for phrase in ("close other tabs", "close all other tabs", "close every other tab"):
        assert list(await planner.create_plan(phrase)) == ["close_other_tabs"], phrase
    assert list(await planner.create_plan("close this tab")) == ["close_tab"]
    assert list(await planner.create_plan("close tab 2")) == ["close_tab:2"]
    assert list(await planner.create_plan("close the last tab")) == ["close_tab:-1"]
    assert list(await planner.create_plan("close the youtube tab")) == ["close_tab:youtube"]


def test_tab_close_requests_are_browser_actions() -> None:
    classifier = IntentClassifier()
    for phrase in ("close all tabs", "close the youtube tab", "close other tabs"):
        assert classifier.classify(phrase).category == IntentCategory.BROWSER_ACTION, phrase
