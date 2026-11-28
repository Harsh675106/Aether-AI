import type { MediaOp, PageAction } from "@/types/browser";

/**
 * JavaScript snippets evaluated inside the floating browser's WebView2 tab via
 * the `browser_eval` / `browser_queue_script` Tauri commands. They run on
 * arbitrary third-party pages, so each one is a self-contained IIFE that never
 * throws and polls briefly for content that renders after load (YouTube,
 * Google results, single-page apps).
 */

const POLL_MS = 300;
const POLL_TIMEOUT_MS = 12_000;

/** Shared helpers injected at the top of every script. */
const HELPERS = `
  const __visible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  };
  const __poll = (attempt, timeout) => {
    const started = Date.now();
    const tick = () => {
      let done = false;
      try { done = attempt(); } catch (e) { done = false; }
      if (!done && Date.now() - started < timeout) setTimeout(tick, ${POLL_MS});
    };
    tick();
  };
`;

function wrap(body: string): string {
  return `(() => { try { ${HELPERS} ${body} } catch (error) { console.warn('[Aether] page action failed', error); } })();`;
}

function literal(value: string): string {
  return JSON.stringify(value);
}

function scrollScript(direction: "up" | "down" | "top" | "bottom"): string {
  return wrap(`
    const el = document.scrollingElement || document.documentElement;
    const step = Math.round(window.innerHeight * 0.8);
    const dir = ${literal(direction)};
    if (dir === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
    else if (dir === 'bottom') window.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    else window.scrollBy({ top: dir === 'down' ? step : -step, behavior: 'smooth' });
  `);
}

function clickTextScript(text: string): string {
  return wrap(`
    const target = ${literal(text.toLowerCase())};
    const words = target.split(/\\s+/).filter(Boolean);
    const selector = 'a, button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], input[type="submit"], input[type="button"], summary, label, h3, [aria-label]';
    const textOf = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').trim().toLowerCase().replace(/\\s+/g, ' ');
    __poll(() => {
      let best = null, bestScore = 0;
      for (const el of document.querySelectorAll(selector)) {
        if (!__visible(el)) continue;
        const t = textOf(el);
        if (!t || t.length > 300) continue;
        let score = 0;
        if (t === target) score = 100;
        else if (t.startsWith(target)) score = 85;
        else if (t.includes(target)) score = 70 - Math.min(30, t.length / 12);
        else {
          const hits = words.filter((w) => t.includes(w)).length;
          score = hits === words.length ? 45 : (hits / Math.max(1, words.length)) * 25;
        }
        if (score > bestScore) { best = el; bestScore = score; }
      }
      if (!best || bestScore < 25) return false;
      const clickable = best.closest('a, button, [role="button"], [role="link"], [role="tab"], summary, label') || best;
      clickable.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => clickable.click(), 120);
      return true;
    }, 4000);
  `);
}

function fillScript(text: string, submit: boolean): string {
  return wrap(`
    const value = ${literal(text)};
    const selectors = [
      'input[type="search"]', 'input[name="q"]', 'input[name="search_query"]', 'input[name="search"]',
      'input[name="field-keywords"]', 'input[aria-label*="search" i]', 'input[placeholder*="search" i]',
      '[role="searchbox"]', '[role="combobox"] input', 'textarea[name="q"]', 'textarea', 'input[type="text"]', 'input:not([type])'
    ];
    __poll(() => {
      let input = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && __visible(document.activeElement) ? document.activeElement : null;
      if (!input) {
        for (const sel of selectors) {
          input = Array.from(document.querySelectorAll(sel)).find(__visible) || null;
          if (input) break;
        }
      }
      if (!input) return false;
      input.focus();
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, value); else input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (${submit ? "true" : "false"}) {
        const form = input.form || input.closest('form');
        if (form) {
          setTimeout(() => { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }, 80);
        } else {
          for (const type of ['keydown', 'keypress', 'keyup']) {
            input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
          }
        }
      }
      return true;
    }, 5000);
  `);
}

function findScript(text: string): string {
  return wrap(`
    const value = ${literal(text)};
    if (typeof window.find === 'function') {
      window.getSelection()?.removeAllRanges();
      window.find(value, false, false, true, false, true, false);
    }
  `);
}

function openResultScript(index: number): string {
  return wrap(`
    const index = ${Math.max(1, Math.floor(index))};
    const host = location.hostname;
    const pick = () => {
      let nodes = [];
      if (/(^|\\.)youtube\\.com$/.test(host)) {
        nodes = document.querySelectorAll('ytd-video-renderer a#video-title, ytd-rich-item-renderer a#video-title-link, ytd-rich-item-renderer a#video-title, ytd-compact-video-renderer a#thumbnail');
      } else if (/(^|\\.)google\\./.test(host)) {
        nodes = document.querySelectorAll('#search a:has(h3), #rso a:has(h3)');
      } else if (/(^|\\.)bing\\.com$/.test(host)) {
        nodes = document.querySelectorAll('#b_results > li.b_algo h2 a');
      } else if (/(^|\\.)duckduckgo\\.com$/.test(host)) {
        nodes = document.querySelectorAll('a[data-testid="result-title-a"]');
      } else if (/(^|\\.)amazon\\./.test(host)) {
        nodes = document.querySelectorAll('[data-component-type="s-search-result"] h2 a, [data-component-type="s-search-result"] a.a-link-normal.s-no-outline');
      } else if (/(^|\\.)flipkart\\.com$/.test(host)) {
        nodes = document.querySelectorAll('a[href*="/p/"]');
      } else if (/(^|\\.)wikipedia\\.org$/.test(host)) {
        nodes = document.querySelectorAll('.mw-search-result-heading a');
      } else if (/(^|\\.)github\\.com$/.test(host)) {
        nodes = document.querySelectorAll('[data-testid="results-list"] h3 a, .search-title a');
      } else if (/(^|\\.)reddit\\.com$/.test(host)) {
        nodes = document.querySelectorAll('a[data-testid="post-title"], a[slot="full-post-link"]');
      } else {
        nodes = Array.from(document.querySelectorAll('main a[href], article a[href], #content a[href]')).filter((a) => (a.innerText || '').trim().length > 12);
      }
      const seen = new Set();
      const links = Array.from(nodes).filter((a) => {
        const href = a.href || a.closest('a')?.href;
        if (!href || !/^https?:/.test(href) || seen.has(href)) return false;
        seen.add(href);
        return true;
      });
      return links[index - 1] || null;
    };
    __poll(() => {
      const link = pick();
      if (!link) return false;
      const href = link.href || link.closest('a')?.href;
      if (!href) return false;
      location.href = href;
      return true;
    }, ${POLL_TIMEOUT_MS});
  `);
}

function mediaScript(op: MediaOp, value?: number): string {
  return wrap(`
    const op = ${literal(op)};
    const value = ${typeof value === "number" && Number.isFinite(value) ? value : "null"};
    __poll(() => {
      if (op === 'next') {
        const next = document.querySelector('.ytp-next-button, [aria-label^="Next" i], [data-testid="control-button-skip-forward"]');
        if (next) { next.click(); return true; }
        return false;
      }
      const media = Array.from(document.querySelectorAll('video, audio'))
        .sort((a, b) => {
          const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
          return rb.width * rb.height - ra.width * ra.height;
        })[0];
      if (!media) return false;
      switch (op) {
        case 'play': media.play?.().catch(() => {}); break;
        case 'pause': media.pause(); break;
        case 'toggle': if (media.paused) media.play?.().catch(() => {}); else media.pause(); break;
        case 'mute': media.muted = true; break;
        case 'unmute': media.muted = false; if (media.volume === 0) media.volume = 0.6; break;
        case 'forward': media.currentTime = Math.min(media.duration || Infinity, media.currentTime + (value || 10)); break;
        case 'rewind': media.currentTime = Math.max(0, media.currentTime - (value || 10)); break;
        case 'restart': media.currentTime = 0; media.play?.().catch(() => {}); break;
        case 'speed': media.playbackRate = Math.min(4, Math.max(0.25, value || 1)); break;
        case 'volume': media.muted = false; media.volume = Math.min(1, Math.max(0, (value ?? 50) / 100)); break;
        case 'volume-up': media.muted = false; media.volume = Math.min(1, media.volume + 0.15); break;
        case 'volume-down': media.volume = Math.max(0, media.volume - 0.15); break;
      }
      return true;
    }, 6000);
  `);
}

export function buildPageActionScript(action: PageAction): string {
  switch (action.kind) {
    case "scroll":
      return scrollScript(action.direction);
    case "click-text":
      return clickTextScript(action.text);
    case "fill":
      return fillScript(action.text, action.submit);
    case "find":
      return findScript(action.text);
    case "open-result":
      return openResultScript(action.index);
    case "media":
      return mediaScript(action.op, action.value);
  }
}

/**
 * Synchronous page reader for `browser_eval_result`. WebView2 cannot await a
 * promise from ExecuteScript, so this returns a JSON string directly.
 */
export const READ_PAGE_SCRIPT = `(() => {
  try {
    const selection = String(window.getSelection ? window.getSelection() : '').trim();
    const host = location.hostname;
    let text = '';
    if (/(^|\\.)youtube\\.com$/.test(host) && location.pathname === '/watch') {
      const title = document.querySelector('h1 yt-formatted-string, h1')?.innerText || '';
      const channel = document.querySelector('#owner #channel-name a')?.innerText || '';
      const description = document.querySelector('#description-inner, #description')?.innerText || '';
      text = ['Video: ' + title, 'Channel: ' + channel, 'Description: ' + description].join('\\n');
    } else {
      const root = document.querySelector('article, main, [role="main"], #content, #main') || document.body;
      const clone = root.cloneNode(true);
      clone.querySelectorAll('script, style, noscript, svg, nav, footer, header, aside, form, iframe, button, [aria-hidden="true"]').forEach((n) => n.remove());
      text = clone.innerText || clone.textContent || '';
      if (text.trim().length < 200) text = document.body.innerText || '';
    }
    text = text.replace(/[ \\t]{2,}/g, ' ').replace(/\\n\\s*\\n\\s*\\n+/g, '\\n\\n').trim();
    return JSON.stringify({ url: location.href, title: document.title, text: text.slice(0, 12000), selection: selection.slice(0, 4000) });
  } catch (error) {
    return JSON.stringify({ url: location.href, title: document.title, text: '', error: String(error) });
  }
})()`;
