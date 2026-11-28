import base64
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from app.browser.browser_automation import BrowserAutomation
from app.browser.browser_session import BrowserSessionManager
from app.core.settings import Settings


class ActivePage:
    def __init__(self, url: str, context: object) -> None:
        self.url = url
        self.context = context

    def is_closed(self) -> bool:
        return False


@pytest.mark.asyncio
async def test_get_page_follows_selected_floating_tab() -> None:
    settings = Settings(aether_env="testing")
    session = BrowserSessionManager(settings)
    first_page = ActivePage("https://www.youtube.com/", object())
    second_page = ActivePage("https://github.com/", object())
    session._browser = SimpleNamespace(
        contexts=[SimpleNamespace(pages=[first_page, second_page])]
    )
    session._is_cdp_connected = True
    session._page = first_page
    session._active_url = first_page.url

    session.set_active_page("https://github.com/", "browser-tab-1")

    assert await session.get_page() is second_page
    assert session.current_url == "https://github.com/"


@pytest.mark.asyncio
async def test_missing_active_tab_does_not_fall_back_to_another_tab(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = Settings(aether_env="testing")
    session = BrowserSessionManager(settings)
    youtube_page = ActivePage("https://www.youtube.com/", object())
    session._browser = SimpleNamespace(
        contexts=[SimpleNamespace(pages=[youtube_page])]
    )
    session._is_cdp_connected = True
    session._page = youtube_page
    session._active_url = "https://github.com/"
    monkeypatch.setattr("app.browser.browser_session.asyncio.sleep", AsyncMock())

    assert await session.get_page() is None


class VisiblePage(ActivePage):
    def __init__(self, url: str, visibility: str) -> None:
        super().__init__(url, object())
        self.visibility = visibility

    async def evaluate(self, script: str) -> str:
        assert script == "document.visibilityState"
        return self.visibility


@pytest.mark.asyncio
async def test_stale_spa_url_uses_the_visible_tab_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """YouTube changes its URL without a navigation event; the tab on screen is still the target."""
    session = BrowserSessionManager(Settings(aether_env="testing"))
    app_window = VisiblePage("http://localhost:5173/", "visible")
    hidden_tab = VisiblePage("https://github.com/", "hidden")
    shown_tab = VisiblePage("https://www.youtube.com/watch?v=abc", "visible")
    session._browser = SimpleNamespace(contexts=[SimpleNamespace(pages=[app_window, hidden_tab, shown_tab])])
    session._is_cdp_connected = True
    session._active_url = "https://www.youtube.com/results?search_query=lofi"
    monkeypatch.setattr("app.browser.browser_session.asyncio.sleep", AsyncMock())

    assert await session.get_page() is shown_tab

    # Nothing verifiably on screen (e.g. the browser is hidden) -> refuse.
    shown_tab.visibility = "hidden"
    session._active_url = "https://www.youtube.com/results?search_query=lofi"
    assert await session.get_page() is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("full_page", "dimensions"),
    [
        (False, None),
        (True, {"width": 1366, "height": 2400}),
    ],
)
async def test_screenshot_uses_cdp_without_waiting_for_page_fonts(
    full_page: bool,
    dimensions: dict[str, int] | None,
) -> None:
    screenshot_bytes = b"captured-active-tab"
    cdp_session = Mock()
    cdp_session.send = AsyncMock(
        return_value={"data": base64.b64encode(screenshot_bytes).decode("ascii")}
    )
    cdp_session.detach = AsyncMock()
    context = Mock()
    context.new_cdp_session = AsyncMock(return_value=cdp_session)
    page = Mock()
    page.url = "https://github.com/"
    page.context = context
    page.is_closed = Mock(return_value=False)
    page.title = AsyncMock(return_value="GitHub")
    page.screenshot = AsyncMock(side_effect=AssertionError("Playwright screenshot waits for fonts"))
    page.evaluate = AsyncMock(return_value=dimensions)

    store = Mock()
    store.record = AsyncMock(return_value="screenshot-id")
    session = Mock()
    session.get_page = AsyncMock(return_value=page)
    session.page_title = "GitHub"
    session.current_url = page.url

    service = BrowserAutomation(session, Settings(aether_env="testing"), store)

    await service.capture_screenshot(full_page=full_page)

    page.screenshot.assert_not_awaited()
    cdp_session.send.assert_awaited_once()
    method, params = cdp_session.send.await_args.args
    assert method == "Page.captureScreenshot"
    assert params["captureBeyondViewport"] is full_page
    if full_page:
        assert params["clip"] == {
            "x": 0,
            "y": 0,
            "width": 1366,
            "height": 2400,
            "scale": 1,
        }
    record = store.record.await_args.args[0]
    assert record["url"] == page.url
    assert base64.b64decode(record["image_data"].split(",", 1)[1]) == screenshot_bytes
    cdp_session.detach.assert_awaited_once()
