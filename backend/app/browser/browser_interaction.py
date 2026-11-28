"""
Centralized Browser Interaction module.
Direct element clicking, typing, form input, and selection on the Aether Floating Browser.
"""
from __future__ import annotations

from typing import Any

from app.core.logging import get_logger

logger = get_logger(__name__)


class BrowserInteraction:
    """Handles DOM interactions, clicks, and text inputs for the floating browser."""

    def __init__(self, session_manager: Any) -> None:
        self.session = session_manager

    async def click_element(self, selector: str) -> bool:
        """Clicks an element matching the given CSS/XPath selector."""
        logger.info("browser_interaction_clicking", selector=selector)
        page = await self.session.get_page()
        if page and not page.is_closed():
            try:
                await page.click(selector, timeout=5000)
                return True
            except Exception as exc:
                logger.warning("click_element_failed", selector=selector, error=str(exc))
                # Attempt JavaScript fallback click
                try:
                    await page.evaluate(f"document.querySelector('{selector}')?.click()")
                    return True
                except Exception:
                    raise exc
        logger.warning("no_active_page_for_click", selector=selector)
        return False

    async def type_text(self, selector: str, text: str, *, clear_first: bool = False) -> bool:
        """Types text into an input or textarea matching the selector."""
        logger.info("browser_interaction_typing", selector=selector, text_len=len(text))
        page = await self.session.get_page()
        if page and not page.is_closed():
            try:
                if clear_first:
                    await page.fill(selector, "")
                await page.type(selector, text, timeout=5000)
                return True
            except Exception as exc:
                logger.warning("type_text_failed", selector=selector, error=str(exc))
                # Attempt JavaScript fallback fill
                try:
                    sanitized = text.replace("'", "\\'").replace("\n", "\\n")
                    await page.evaluate(
                        f"""(() => {{
                            const el = document.querySelector('{selector}');
                            if (el) {{
                                el.value = '{sanitized}';
                                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                                el.dispatchEvent(new Event('change', {{ bubbles: true }}));
                            }}
                        }})()"""
                    )
                    return True
                except Exception:
                    raise exc
        logger.warning("no_active_page_for_type", selector=selector)
        return False

    async def click_text(self, text: str) -> bool:
        """Clicks the first visible button, link or element whose text matches ``text``.

        Tries accessible roles first (button, link, tab, menuitem), then any text
        match, then a JavaScript scan as a last resort.
        """
        target = text.strip()
        if not target:
            return False
        page = await self.session.get_page()
        if not page or page.is_closed():
            raise RuntimeError("Aether Floating Browser is unavailable for clicking.")

        candidates = []
        for role in ("button", "link", "tab", "menuitem", "option", "checkbox"):
            candidates.append(page.get_by_role(role, name=target, exact=False))  # type: ignore[arg-type]
        candidates.append(page.get_by_text(target, exact=False))
        candidates.append(page.get_by_label(target, exact=False))
        candidates.append(page.get_by_placeholder(target, exact=False))

        for locator in candidates:
            try:
                count = await locator.count()
                for index in range(min(count, 5)):
                    element = locator.nth(index)
                    if await element.is_visible():
                        await element.scroll_into_view_if_needed(timeout=2000)
                        await element.click(timeout=5000)
                        return True
            except Exception as exc:  # try the next strategy
                logger.debug("click_text_strategy_failed", text=target, error=str(exc))

        try:
            return bool(
                await page.evaluate(
                    """(needle) => {
                        const want = needle.toLowerCase();
                        const nodes = Array.from(document.querySelectorAll(
                          'button, a, [role=button], [role=link], [role=tab], input[type=submit], summary, label, span, div'
                        ));
                        const visible = (el) => {
                          const r = el.getBoundingClientRect();
                          const s = getComputedStyle(el);
                          return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
                        };
                        const label = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').trim().toLowerCase();
                        const match = nodes.filter((el) => visible(el) && label(el) && label(el).includes(want))
                          .sort((a, b) => label(a).length - label(b).length)[0];
                        if (!match) return false;
                        match.scrollIntoView({block: 'center'});
                        match.click();
                        return true;
                    }""",
                    target,
                )
            )
        except Exception as exc:
            logger.warning("click_text_failed", text=target, error=str(exc))
            return False

    async def fill_search(self, text: str, *, submit: bool = True) -> bool:
        """Types ``text`` into the focused field or the page's main search box."""
        page = await self.session.get_page()
        if not page or page.is_closed():
            raise RuntimeError("Aether Floating Browser is unavailable for typing.")

        selectors = (
            "input[type=search]:visible",
            "input[name=search_query]:visible",
            "input[name=q]:visible",
            "input[name=k]:visible",
            "input[name=search]:visible",
            "[role=searchbox]:visible",
            "[role=combobox] input:visible",
            "input[aria-label*='search' i]:visible",
            "input[placeholder*='search' i]:visible",
            "textarea[name=q]:visible",
            "input[type=text]:visible",
            "textarea:visible",
            "[contenteditable=true]:visible",
        )
        try:
            focused_is_editable = await page.evaluate(
                """() => {
                    const el = document.activeElement;
                    if (!el) return false;
                    const tag = el.tagName.toLowerCase();
                    return el.isContentEditable || tag === 'textarea' ||
                      (tag === 'input' && !['button','submit','checkbox','radio','hidden'].includes((el.type || '').toLowerCase()));
                }"""
            )
        except Exception:
            focused_is_editable = False

        try:
            if focused_is_editable:
                await page.keyboard.press("Control+A")
                await page.keyboard.type(text, delay=15)
            else:
                for selector in selectors:
                    locator = page.locator(selector).first
                    try:
                        if await locator.count() == 0:
                            continue
                        await locator.click(timeout=3000)
                        await locator.fill(text, timeout=5000)
                        break
                    except Exception:
                        continue
                else:
                    return False
            if submit:
                await page.keyboard.press("Enter")
            return True
        except Exception as exc:
            logger.warning("fill_search_failed", error=str(exc))
            return False

    async def hover(self, selector: str) -> bool:
        """Hovers over the element matching the selector."""
        page = await self.session.get_page()
        if page and not page.is_closed():
            try:
                await page.hover(selector, timeout=5000)
                return True
            except Exception as exc:
                logger.warning("hover_failed", selector=selector, error=str(exc))
        return False

    async def press_key(self, key: str) -> bool:
        """Presses a keyboard key (e.g. 'Enter', 'Escape', 'Tab', 'Space')."""
        page = await self.session.get_page()
        if page and not page.is_closed():
            try:
                await page.keyboard.press(key)
                return True
            except Exception as exc:
                logger.warning("press_key_failed", key=key, error=str(exc))
        return False

