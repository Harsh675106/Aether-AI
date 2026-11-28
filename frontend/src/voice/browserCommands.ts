import type { BrowserCommand, MediaOp, PageAction, SnapPosition } from "@/types/browser";

/**
 * Natural-language → floating-browser command parser shared by voice and text
 * chat. Everything recognised here runs natively through Tauri (no backend
 * round-trip), so it has to be precise: anything ambiguous returns `null` and
 * goes to the AI chat instead.
 */

const KNOWN_SITES: Record<string, string> = {
  youtube: "https://www.youtube.com",
  yt: "https://www.youtube.com",
  "youtube music": "https://music.youtube.com",
  google: "https://www.google.com",
  gmail: "https://mail.google.com",
  "google mail": "https://mail.google.com",
  "google maps": "https://www.google.com/maps",
  maps: "https://www.google.com/maps",
  "google drive": "https://drive.google.com",
  drive: "https://drive.google.com",
  "google docs": "https://docs.google.com",
  "google sheets": "https://sheets.google.com",
  "google calendar": "https://calendar.google.com",
  calendar: "https://calendar.google.com",
  "google translate": "https://translate.google.com",
  translate: "https://translate.google.com",
  "google news": "https://news.google.com",
  news: "https://news.google.com",
  github: "https://github.com",
  netflix: "https://www.netflix.com",
  reddit: "https://www.reddit.com",
  amazon: "https://www.amazon.com",
  "amazon india": "https://www.amazon.in",
  flipkart: "https://www.flipkart.com",
  wikipedia: "https://www.wikipedia.org",
  wiki: "https://www.wikipedia.org",
  twitter: "https://x.com",
  x: "https://x.com",
  instagram: "https://www.instagram.com",
  insta: "https://www.instagram.com",
  facebook: "https://www.facebook.com",
  fb: "https://www.facebook.com",
  linkedin: "https://www.linkedin.com",
  whatsapp: "https://web.whatsapp.com",
  "whatsapp web": "https://web.whatsapp.com",
  spotify: "https://open.spotify.com",
  "stack overflow": "https://stackoverflow.com",
  stackoverflow: "https://stackoverflow.com",
  chatgpt: "https://chatgpt.com",
  "chat gpt": "https://chatgpt.com",
  claude: "https://claude.ai",
  outlook: "https://outlook.live.com",
  bing: "https://www.bing.com",
  duckduckgo: "https://duckduckgo.com",
  "prime video": "https://www.primevideo.com",
  hotstar: "https://www.hotstar.com",
  "disney plus hotstar": "https://www.hotstar.com",
  twitch: "https://www.twitch.tv",
  pinterest: "https://www.pinterest.com",
  quora: "https://www.quora.com",
  medium: "https://medium.com",
  imdb: "https://www.imdb.com",
  npm: "https://www.npmjs.com",
  pypi: "https://pypi.org",
  "hacker news": "https://news.ycombinator.com",
  leetcode: "https://leetcode.com",
  canva: "https://www.canva.com",
  figma: "https://www.figma.com",
  notion: "https://www.notion.so",
  zomato: "https://www.zomato.com",
  swiggy: "https://www.swiggy.com",
};

/** Browser-ish words that mean "Aether's own browser", never a desktop app. */
const BROWSER_APP_ALIASES = new Set([
  "browser",
  "the browser",
  "web browser",
  "chrome",
  "google chrome",
  "edge",
  "microsoft edge",
  "internet",
  "the internet",
  "floating browser",
]);

/**
 * Desktop apps/folders (handled by the backend's command executor) and Aether's
 * own panels — never opened as websites.
 */
const NON_WEB_TARGETS = new Set([
  "chat",
  "a new chat",
  "new chat",
  "conversation",
  "memory",
  "files",
  "images",
  "image history",
  "videos",
  "plugins",
  "tools",
  "tasks",
  "notifications",
  "monitor",
  "voice",
  "voice mode",
  "mic",
  "microphone",
  "calc",
  "calculator",
  "notepad",
  "paint",
  "downloads",
  "download",
  "documents",
  "document",
  "desktop",
  "pictures",
  "music folder",
  "videos folder",
  "file explorer",
  "explorer",
  "settings",
  "control panel",
  "task manager",
  "terminal",
  "command prompt",
  "my downloads",
  "my documents",
  "my pictures",
]);

type SiteSearch = (query: string) => string;

const SITE_SEARCH: Record<string, SiteSearch> = {
  youtube: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  google: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  bing: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  duckduckgo: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  amazon: (q) => `https://www.amazon.in/s?k=${encodeURIComponent(q)}`,
  flipkart: (q) => `https://www.flipkart.com/search?q=${encodeURIComponent(q)}`,
  wikipedia: (q) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
  github: (q) => `https://github.com/search?q=${encodeURIComponent(q)}&type=repositories`,
  reddit: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  stackoverflow: (q) => `https://stackoverflow.com/search?q=${encodeURIComponent(q)}`,
  maps: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  spotify: (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`,
  x: (q) => `https://x.com/search?q=${encodeURIComponent(q)}`,
  linkedin: (q) => `https://www.linkedin.com/search/results/all/?keywords=${encodeURIComponent(q)}`,
  imdb: (q) => `https://www.imdb.com/find/?q=${encodeURIComponent(q)}`,
  npm: (q) => `https://www.npmjs.com/search?q=${encodeURIComponent(q)}`,
  pypi: (q) => `https://pypi.org/search/?q=${encodeURIComponent(q)}`,
  images: (q) => `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(q)}`,
  news: (q) => `https://news.google.com/search?q=${encodeURIComponent(q)}`,
};

const SITE_ALIASES: Record<string, string> = {
  youtube: "youtube",
  yt: "youtube",
  google: "google",
  "the web": "google",
  web: "google",
  internet: "google",
  "the internet": "google",
  online: "google",
  bing: "bing",
  duckduckgo: "duckduckgo",
  amazon: "amazon",
  flipkart: "flipkart",
  wikipedia: "wikipedia",
  wiki: "wikipedia",
  github: "github",
  reddit: "reddit",
  "stack overflow": "stackoverflow",
  stackoverflow: "stackoverflow",
  maps: "maps",
  "google maps": "maps",
  spotify: "spotify",
  twitter: "x",
  x: "x",
  linkedin: "linkedin",
  imdb: "imdb",
  npm: "npm",
  pypi: "pypi",
  "google images": "images",
  "google news": "news",
};

const SITE_LABELS: Record<string, string> = {
  youtube: "YouTube",
  google: "Google",
  bing: "Bing",
  duckduckgo: "DuckDuckGo",
  amazon: "Amazon",
  flipkart: "Flipkart",
  wikipedia: "Wikipedia",
  github: "GitHub",
  reddit: "Reddit",
  stackoverflow: "Stack Overflow",
  maps: "Google Maps",
  spotify: "Spotify",
  x: "X",
  linkedin: "LinkedIn",
  imdb: "IMDb",
  npm: "npm",
  pypi: "PyPI",
  images: "Google Images",
  news: "Google News",
};

const SITE_ALIAS_PATTERN = Object.keys(SITE_ALIASES)
  .sort((a, b) => b.length - a.length)
  .map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const ORDINALS: Record<string, number> = {
  first: 1,
  "1st": 1,
  top: 1,
  second: 2,
  "2nd": 2,
  third: 3,
  "3rd": 3,
  fourth: 4,
  "4th": 4,
  fifth: 5,
  "5th": 5,
  sixth: 6,
  "6th": 6,
  seventh: 7,
  "7th": 7,
  eighth: 8,
  "8th": 8,
  ninth: 9,
  "9th": 9,
  tenth: 10,
  "10th": 10,
  last: -1,
};

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  sixty: 60,
};

function parseCount(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  return NUMBER_WORDS[value];
}

function parseOrdinal(value: string): number | undefined {
  if (ORDINALS[value] !== undefined) return ORDINALS[value];
  const match = value.match(/^(\d+)(?:st|nd|rd|th)?$/);
  return match ? Number(match[1]) : NUMBER_WORDS[value];
}

export function siteSearchUrl(site: string, query: string): string | null {
  const key = SITE_ALIASES[site.toLowerCase()] ?? site.toLowerCase();
  const builder = SITE_SEARCH[key];
  return builder ? builder(query.trim()) : null;
}

export function normalizeUrl(input: string): string {
  const trimmed = input.trim().replace(/[.,!?]+$/, "");

  // Already a valid URL
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  // Known site shorthand
  const lower = trimmed.toLowerCase().replace(/^the\s+/, "");
  if (KNOWN_SITES[lower]) {
    return KNOWN_SITES[lower];
  }
  if (BROWSER_APP_ALIASES.has(lower)) {
    return "https://www.google.com";
  }

  // Looks like a domain (contains a dot, no spaces)
  if (/^[^\s]+\.[a-z]{2,}(?:[/:?#][^\s]*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }

  // Fall back to Google search
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

/** Resolve "open <target>" to a URL, or null when it is not a website. */
function resolveOpenTarget(
  target: string,
  { allowLookup = true }: { allowLookup?: boolean } = {}
): { url: string; label: string } | null {
  const cleaned = target
    .trim()
    .replace(/^(?:the|my)\s+/, "")
    .replace(/\s+(?:website|web site|site|homepage|home page|page|app|in (?:the )?browser|for me)$/g, "")
    .trim();
  if (
    !cleaned ||
    NON_WEB_TARGETS.has(cleaned) ||
    /^(?:a|an)\s/.test(cleaned) ||
    /\b(?:folder|file|files|app settings|mode|timer|alarm|reminder)\b/.test(cleaned)
  ) {
    return null;
  }
  if (BROWSER_APP_ALIASES.has(cleaned)) {
    return { url: "https://www.google.com", label: "the floating browser" };
  }
  if (KNOWN_SITES[cleaned]) {
    return { url: KNOWN_SITES[cleaned], label: titleCase(cleaned) };
  }
  if (/^https?:\/\//.test(cleaned) || /^[^\s]+\.[a-z]{2,}(?:[/:?#][^\s]*)?$/i.test(cleaned)) {
    return { url: normalizeUrl(cleaned), label: cleaned };
  }
  // A short brand-like name ("open zomato", "open hacker rank"): jump straight
  // to DuckDuckGo's first result, which is almost always the official site.
  const words = cleaned.split(/\s+/);
  if (allowLookup && words.length <= 3 && /^[a-z0-9][a-z0-9 .&'-]*$/.test(cleaned)) {
    return { url: `https://duckduckgo.com/?q=${encodeURIComponent(`\\${cleaned}`)}`, label: cleaned };
  }
  return null;
}

function titleCase(value: string): string {
  return value.replace(/\b\w/g, (char) => char.toUpperCase());
}

function stripPoliteness(message: string): string {
  let msg = message
    .trim()
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ");
  msg = msg.replace(/^(?:(?:hey|hi|ok|okay)\s+)?(?:aether|ether)[,:]?\s+/, "");
  msg = msg.replace(/^(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?/, "");
  msg = msg.replace(/^(?:please|kindly|just)\s+/, "");
  msg = msg.replace(/^(?:i want to|i wanna|i'd like to|let's|lets)\s+/, "");
  msg = msg.replace(/\s+(?:please|for me|right now|now)$/, "");
  return msg.trim();
}

const BROWSER_NOUN = String.raw`(?:the\s+)?(?:floating\s+)?(?:browser|web\s*view|browser\s+window)`;

function windowCommand(msg: string): BrowserCommand | null {
  const re = (pattern: string) => new RegExp(`^${pattern}$`);

  if (re(`(?:float|detach|pop out)\\s+${BROWSER_NOUN}`).test(msg)) return { action: "float" };
  if (re(`(?:minimi[sz]e|hide)\\s+${BROWSER_NOUN}`).test(msg)) return { action: "hide" };
  if (re(`(?:show|restore|bring back|unhide)\\s+${BROWSER_NOUN}`).test(msg)) return { action: "show" };
  if (re(`(?:maximi[sz]e|expand|enlarge|full ?screen)\\s+${BROWSER_NOUN}`).test(msg) ||
      re(`make\\s+${BROWSER_NOUN}\\s+(?:bigger|larger|full ?screen)`).test(msg)) {
    return { action: "maximize" };
  }
  if (re(`(?:shrink|mini)\\s+${BROWSER_NOUN}`).test(msg) ||
      re(`make\\s+${BROWSER_NOUN}\\s+(?:smaller|small|mini)`).test(msg) ||
      msg === "mini browser") {
    return { action: "layout", layout: "mini" };
  }
  if (re(`(?:dock|side by side)\\s+${BROWSER_NOUN}`).test(msg) || msg === "side by side browser") {
    return { action: "layout", layout: "integrated" };
  }
  if (re(`(?:reset|restore)\\s+${BROWSER_NOUN}\\s+size`).test(msg) ||
      re(`make\\s+${BROWSER_NOUN}\\s+normal(?:\\s+size)?`).test(msg)) {
    return { action: "layout", layout: "floating" };
  }
  if (re(`(?:close|exit|quit|shut)\\s+${BROWSER_NOUN}`).test(msg)) return { action: "close" };

  // Snap positions
  const snapMap: Array<[RegExp, SnapPosition]> = [
    [re(`(?:move|snap|put)\\s+${BROWSER_NOUN}\\s+(?:to\\s+)?(?:the\\s+)?top\\s+left`), "top-left"],
    [re(`(?:move|snap|put)\\s+${BROWSER_NOUN}\\s+(?:to\\s+)?(?:the\\s+)?top\\s+right`), "top-right"],
    [re(`(?:move|snap|put)\\s+${BROWSER_NOUN}\\s+(?:to\\s+)?(?:the\\s+)?bottom\\s+left`), "bottom-left"],
    [re(`(?:move|snap|put)\\s+${BROWSER_NOUN}\\s+(?:to\\s+)?(?:the\\s+)?bottom\\s+right`), "bottom-right"],
    [re(`(?:move|snap|put)\\s+${BROWSER_NOUN}\\s+(?:to\\s+)?(?:the\\s+)?(?:right|right side|right half)`), "right-half"],
    [re(`(?:move|snap|put)\\s+${BROWSER_NOUN}\\s+(?:to\\s+)?(?:the\\s+)?(?:left|left side|left half)`), "left-half"],
    [re(`(?:center|centre)\\s+${BROWSER_NOUN}`), "center"],
    [re(`(?:move|snap|put)\\s+${BROWSER_NOUN}\\s+(?:to\\s+)?(?:the\\s+)?(?:center|centre|middle)`), "center"],
  ];
  for (const [pattern, position] of snapMap) {
    if (pattern.test(msg)) return { action: "snap", snapPosition: position };
  }
  const snapShort = msg.match(
    /^snap\s+browser\s+(top-left|top-right|bottom-left|bottom-right|left|right|center)$/
  );
  if (snapShort) {
    const posMap: Record<string, SnapPosition> = {
      "top-left": "top-left",
      "top-right": "top-right",
      "bottom-left": "bottom-left",
      "bottom-right": "bottom-right",
      left: "left-half",
      right: "right-half",
      center: "center",
    };
    return { action: "snap", snapPosition: posMap[snapShort[1]] };
  }

  if (re(`(?:keep\\s+${BROWSER_NOUN}\\s+(?:always\\s+)?on\\s+top|pin\\s+${BROWSER_NOUN})`).test(msg)) {
    return { action: "always-on-top", alwaysOnTop: true };
  }
  if (re(`(?:unpin\\s+${BROWSER_NOUN}|stop\\s+keeping\\s+${BROWSER_NOUN}\\s+on\\s+top)`).test(msg)) {
    return { action: "always-on-top", alwaysOnTop: false };
  }
  return null;
}

const CLOSE_VERB = String.raw`(?:close|shut|kill|remove|get\s+rid\s+of)`;
const TABS_SUFFIX = String.raw`(?:\s+(?:in|of|from)\s+(?:the\s+)?(?:floating\s+)?browser)?`;

/**
 * Tab-closing commands. These never require the browser to be open: with no
 * tabs open, the executor answers "there are no tabs open" instead of the
 * request falling through to the AI chat.
 */
function closeTabCommand(msg: string): BrowserCommand | null {
  const re = (pattern: string) => new RegExp(`^${CLOSE_VERB}\\s+${pattern}${TABS_SUFFIX}$`);

  // "close all tabs", "close all the open tabs", "close every tab", "close the tabs"
  if (
    re(String.raw`(?:all|every|each)(?:\s+of)?(?:\s+(?:the|my|these|those|open|opened|browser))*\s+tabs?`).test(msg) ||
    re(String.raw`(?:the\s+|my\s+)?(?:open\s+|browser\s+)?tabs`).test(msg)
  ) {
    return { action: "close-all-tabs" };
  }
  // "close other tabs", "close all the other tabs", "close every other tab"
  if (re(String.raw`(?:all\s+(?:of\s+)?)?(?:the\s+|my\s+)?(?:other|every\s+other|remaining)\s+tabs?`).test(msg) ||
      re(String.raw`(?:all\s+)?tabs\s+(?:except|but)\s+(?:this|the\s+current|the\s+active)(?:\s+one)?`).test(msg)) {
    return { action: "close-other-tabs" };
  }
  // "close this tab", "close the current tab", "close tab", "close the browser tab"
  if (re(String.raw`(?:this|the|current|that|my|the\s+current|the\s+active|active)?\s*(?:browser\s+)?tab`).test(msg)) {
    return { action: "close-tab" };
  }
  // "close tab 2", "close tab number three"
  const numbered = msg.match(new RegExp(`^${CLOSE_VERB}\\s+tab\\s+(?:number\\s+)?(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)${TABS_SUFFIX}$`));
  if (numbered) {
    const index = parseCount(numbered[1]);
    if (index) return { action: "close-tab", tabTarget: index };
  }
  // "close the second tab", "close the last tab", "close the next tab"
  const ordinal = msg.match(re(String.raw`(?:the\s+)?(\w+)\s+tab`));
  if (ordinal) {
    const word = ordinal[1];
    if (word === "next" || word === "previous" || word === "prev") {
      return { action: "close-tab", tabTarget: word === "next" ? "next" : "previous" };
    }
    const index = parseOrdinal(word);
    if (index) return { action: "close-tab", tabTarget: index };
  }
  // "close the youtube tab", "close the stack overflow tab"
  const named = msg.match(re(String.raw`(?:the\s+|my\s+)?([a-z0-9][a-z0-9 .-]{0,40}?)\s+tab`));
  if (named) return { action: "close-tab", tabQuery: named[1] };
  return null;
}

function tabCommand(msg: string): BrowserCommand | null {
  const newTab = msg.match(
    /^(?:open\s+)?(?:a\s+)?new\s+tab(?:\s+(?:with|for|and\s+(?:open|go\s+to|search(?:\s+for)?))\s+(.+))?$/
  );
  if (newTab) {
    const target = newTab[1];
    if (!target) return { action: "new-tab", url: "https://www.google.com", label: "a new tab" };
    const resolved = resolveOpenTarget(target);
    return {
      action: "new-tab",
      url: resolved?.url ?? normalizeUrl(target),
      label: resolved?.label ?? target,
    };
  }
  const openInNewTab = msg.match(/^open\s+(.+?)\s+in\s+(?:a\s+)?new\s+tab$/);
  if (openInNewTab) {
    const resolved = resolveOpenTarget(openInNewTab[1]);
    return {
      action: "new-tab",
      url: resolved?.url ?? normalizeUrl(openInNewTab[1]),
      label: resolved?.label ?? openInNewTab[1],
    };
  }
  const closeTab = closeTabCommand(msg);
  if (closeTab) return closeTab;
  const relative = msg.match(/^(?:switch\s+to\s+|go\s+to\s+)?(?:the\s+)?(next|previous|prev|last)\s+tab$/);
  if (relative) {
    return {
      action: "switch-tab",
      tabTarget: relative[1] === "next" ? "next" : relative[1] === "last" ? -1 : "previous",
      requiresOpenBrowser: true,
    };
  }
  const numbered = msg.match(
    /^(?:switch|go|change)\s+to\s+(?:the\s+)?(?:tab\s+(\d+|one|two|three|four|five)|(\w+)\s+tab)$/
  );
  if (numbered) {
    const index = numbered[1] ? parseCount(numbered[1]) : parseOrdinal(numbered[2] ?? "");
    if (index) return { action: "switch-tab", tabTarget: index, requiresOpenBrowser: true };
  }
  return null;
}

function page(action: PageAction): BrowserCommand {
  return { action: "page", pageAction: action, requiresOpenBrowser: true };
}

function media(op: MediaOp, value?: number): BrowserCommand {
  return page({ kind: "media", op, value });
}

const MEDIA_OBJECT = String.raw`(?:\s+(?:the\s+)?(?:video|music|song|audio|playback|it|this|youtube|track))?`;

function pageCommand(msg: string): BrowserCommand | null {
  // Scrolling
  const scroll = msg.match(
    /^(?:scroll|go|move)\s+(up|down|to\s+(?:the\s+)?(?:top|bottom))(?:\s+(?:of\s+)?(?:the\s+)?page)?(?:\s+(?:a\s+(?:bit|little)|more))?$/
  );
  if (scroll) {
    const raw = scroll[1];
    const direction = raw.includes("top") ? "top" : raw.includes("bottom") ? "bottom" : (raw as "up" | "down");
    return page({ kind: "scroll", direction });
  }
  if (/^page\s+(down|up)$/.test(msg)) {
    return page({ kind: "scroll", direction: msg.endsWith("down") ? "down" : "up" });
  }

  // Search results: "open the second result", "play the first video"
  const result = msg.match(
    /^(?:open|play|click|select|show|watch|choose)(?:\s+on)?\s+(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|top|last|\d+(?:st|nd|rd|th)?)\s+(?:one|result|video|link|item|option|product|search result)$/
  );
  if (result) {
    const index = parseOrdinal(result[1]);
    if (index && index > 0) return page({ kind: "open-result", index });
  }

  // Media controls (generic HTML5 video/audio — YouTube, Netflix previews, news sites…)
  if (new RegExp(`^pause${MEDIA_OBJECT}$`).test(msg) || /^stop\s+(?:the\s+)?(?:video|music|song|audio|playback|track)$/.test(msg)) {
    return media("pause");
  }
  if (new RegExp(`^(?:play|resume|unpause)${MEDIA_OBJECT}$`).test(msg)) return media("play");
  if (new RegExp(`^(?:mute)${MEDIA_OBJECT}$`).test(msg)) return media("mute");
  if (new RegExp(`^(?:unmute)${MEDIA_OBJECT}$`).test(msg)) return media("unmute");
  if (/^(?:restart|replay)(?:\s+(?:the\s+)?(?:video|song))?$|^start\s+(?:the\s+)?video\s+(?:over|again)$/.test(msg)) {
    return media("restart");
  }
  if (/^(?:next|skip)(?:\s+(?:to\s+(?:the\s+)?next))?\s+(?:video|song|track)$|^play\s+(?:the\s+)?next\s+(?:video|song|one)$/.test(msg)) {
    return media("next");
  }
  const skip = msg.match(
    /^(?:skip|fast\s+forward|forward|go\s+forward|jump\s+ahead)\s+(?:by\s+)?(\d+|\w+)\s*(seconds?|secs?|minutes?|mins?)$/
  );
  if (skip) {
    const amount = parseCount(skip[1]);
    if (amount) return media("forward", amount * (skip[2].startsWith("m") ? 60 : 1));
  }
  const rewind = msg.match(
    /^(?:rewind|go\s+back|skip\s+back|jump\s+back)\s+(?:by\s+)?(\d+|\w+)\s*(seconds?|secs?|minutes?|mins?)$/
  );
  if (rewind) {
    const amount = parseCount(rewind[1]);
    if (amount) return media("rewind", amount * (rewind[2].startsWith("m") ? 60 : 1));
  }
  const speed = msg.match(
    /^(?:set\s+)?(?:the\s+)?(?:playback\s+)?speed\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*x?$|^play\s+at\s+(\d+(?:\.\d+)?)\s*x(?:\s+speed)?$/
  );
  if (speed) {
    const value = Number(speed[1] ?? speed[2]);
    if (Number.isFinite(value)) return media("speed", value);
  }
  if (/^(?:play\s+at\s+)?double\s+speed$/.test(msg)) return media("speed", 2);
  if (/^(?:play\s+at\s+)?(?:normal|regular)\s+speed$/.test(msg)) return media("speed", 1);
  const volume = msg.match(/^(?:set\s+)?(?:the\s+)?volume\s+(?:to\s+)?(\d{1,3})\s*(?:%|percent)?$/);
  if (volume) return media("volume", Number(volume[1]));
  if (/^(?:volume\s+up|turn\s+(?:it|the\s+volume)\s+up|increase\s+(?:the\s+)?volume|louder)$/.test(msg)) {
    return media("volume-up");
  }
  if (/^(?:volume\s+down|turn\s+(?:it|the\s+volume)\s+down|decrease\s+(?:the\s+)?volume|lower\s+(?:the\s+)?volume|quieter)$/.test(msg)) {
    return media("volume-down");
  }

  // Zoom
  if (/^zoom\s+in(?:\s+(?:the\s+)?(?:page|browser))?$/.test(msg)) return { action: "zoom", zoom: "in", requiresOpenBrowser: true };
  if (/^zoom\s+out(?:\s+(?:the\s+)?(?:page|browser))?$/.test(msg)) return { action: "zoom", zoom: "out", requiresOpenBrowser: true };
  if (/^(?:reset\s+(?:the\s+)?zoom|normal\s+zoom|zoom\s+(?:to\s+)?100\s*%?)$/.test(msg)) {
    return { action: "zoom", zoom: "reset", requiresOpenBrowser: true };
  }

  // Find on page
  const find = msg.match(/^(?:find|search(?:\s+for)?|look\s+for|highlight)\s+(.+?)\s+(?:on|in)\s+(?:this|the|current)\s+page$/);
  if (find) return page({ kind: "find", text: find[1] });

  // Search inside the current site
  const searchHere = msg.match(
    /^(?:search(?:\s+for)?|look\s+for|find)\s+(.+?)\s+(?:here|on\s+this\s+(?:site|website)|in\s+(?:this|the)\s+search\s+box)$/
  );
  if (searchHere) return page({ kind: "fill", text: searchHere[1], submit: true });

  // Typing into the page
  const type = msg.match(
    /^type\s+(.+?)(?:\s+(?:in|into)\s+(?:the\s+)?(?:search(?:\s+box|\s+bar)?|box|field|input|text\s+box))?(\s+and\s+(?:search|submit|press\s+enter|hit\s+enter))?$/
  );
  if (type) {
    const text = type[1].replace(/^["']|["']$/g, "");
    if (text) return page({ kind: "fill", text, submit: Boolean(type[2]) });
  }

  // Clicking by visible label: "click sign in", "press the subscribe button"
  const click = msg.match(/^(?:click|tap|press)(?:\s+on)?\s+(?:the\s+)?(.+?)(?:\s+(?:button|link|tab|option|menu))?$/);
  if (click && click[1] && !/^(?:enter|it|that|this)$/.test(click[1])) {
    return page({ kind: "click-text", text: click[1] });
  }

  return null;
}

const PAGE_QUESTION_PATTERN =
  /^(?:summari[sz]e|explain|describe|analy[sz]e|review|read(?:\s+out)?|translate|tl;?dr)\s+(?:this|the\s+current|current|the|this\s+current)\s+(?:web\s*)?(?:page|article|website|site|tab|video|post|blog|thread|document)\b|^(?:what(?:'s| is)|tell me)\s+(?:this|the\s+current)\s+(?:web\s*)?(?:page|article|website|site|tab|video|post)\s+(?:about|saying|says)\b|^(?:give\s+me\s+)?(?:a\s+)?(?:summary|tl;?dr)\s+of\s+(?:this|the\s+current|the)\s+(?:page|article|website|site|tab|video)\b|^what\s+am\s+i\s+(?:looking\s+at|reading|watching)\b|^(?:key\s+points|main\s+points)\s+(?:of|from|in)\s+(?:this|the)\s+(?:page|article|video)\b/;

/** True when the user asks about the page currently open in the floating browser. */
export function isPageQuestion(message: string): boolean {
  return PAGE_QUESTION_PATTERN.test(stripPoliteness(message));
}

export function parseBrowserVoiceCommand(message: string): BrowserCommand | null {
  const msg = stripPoliteness(message);
  if (!msg) return null;

  if (PAGE_QUESTION_PATTERN.test(msg)) {
    return { action: "page-question", requiresOpenBrowser: true };
  }

  const windowCmd = windowCommand(msg);
  if (windowCmd) return windowCmd;

  const tabCmd = tabCommand(msg);
  if (tabCmd) return tabCmd;

  // Back / forward / reload of the current page
  if (/^(?:go\s+back|back|navigate\s+back|previous\s+page|go\s+to\s+(?:the\s+)?previous\s+page|go\s+back\s+a\s+page)$/.test(msg)) {
    return { action: "back" };
  }
  if (/^(?:go\s+forward|forward|navigate\s+forward)$/.test(msg)) return { action: "forward" };
  if (/^(?:next|go\s+to\s+(?:the\s+)?next)\s+(?:page|results)$/.test(msg)) {
    return page({ kind: "click-text", text: "next" });
  }
  if (/^(?:refresh|reload)(?:\s+(?:the|this)?\s*(?:page|tab|browser))?$/.test(msg)) return { action: "reload" };

  // In-page actions (scroll, click, media, type, zoom, results)
  const pageCmd = pageCommand(msg);
  if (pageCmd) return pageCmd;

  // "play lofi beats on youtube", "play shape of you song", "play the song believer"
  const playOnSite = msg.match(/^play\s+(.+?)\s+(?:on|in|from)\s+(youtube|yt|spotify|youtube music)$/);
  const playSong = msg.match(/^play\s+(?:the\s+)?(?:song|video|music|track)\s+(.+)$/) ??
    msg.match(/^play\s+(.+?)\s+(?:song|video|music video|songs|music)$/);
  if (playOnSite || playSong) {
    const query = (playOnSite?.[1] ?? playSong?.[1] ?? "").trim();
    const site = playOnSite?.[2] ?? "youtube";
    const isReference =
      /^(?:it|this|that|the video|video|again|(?:the\s+)?(?:first|second|third|fourth|fifth|next|previous|last|top|\d+(?:st|nd|rd|th)?)(?:\s+one)?)$/.test(query);
    if (query && !isReference) {
      if (site === "spotify") {
        return { action: "open", url: SITE_SEARCH.spotify(query), label: `Spotify results for "${query}"` };
      }
      return {
        action: "open",
        url: SITE_SEARCH.youtube(query),
        followUp: { kind: "open-result", index: 1 },
        label: `"${query}" on YouTube`,
      };
    }
  }

  // Site-specific search: "search lofi on youtube", "find iphone 15 on amazon"
  const siteSearch = msg.match(
    new RegExp(`^(?:search(?:\\s+for)?|look\\s+up|find|show\\s+me|look\\s+for)\\s+(.+?)\\s+(?:on|in|at|from|using)\\s+(${SITE_ALIAS_PATTERN})$`)
  );
  if (siteSearch) {
    const site = SITE_ALIASES[siteSearch[2]];
    return {
      action: "open",
      url: SITE_SEARCH[site](siteSearch[1]),
      label: `${SITE_LABELS[site]} results for "${siteSearch[1]}"`,
    };
  }
  // "open youtube and search for lofi", "go to amazon and find headphones"
  const openAndSearch = msg.match(
    new RegExp(`^(?:open|go\\s+to|launch|visit)\\s+(${SITE_ALIAS_PATTERN})\\s+and\\s+(?:search(?:\\s+for)?|look\\s+(?:up|for)|find|play)\\s+(.+)$`)
  );
  if (openAndSearch) {
    const site = SITE_ALIASES[openAndSearch[1]];
    const wantsPlay = /\band\s+play\s+/.test(msg) && site === "youtube";
    return {
      action: "open",
      url: SITE_SEARCH[site](openAndSearch[2]),
      followUp: wantsPlay ? { kind: "open-result", index: 1 } : undefined,
      label: `${SITE_LABELS[site]} results for "${openAndSearch[2]}"`,
    };
  }
  // "youtube cat videos", "wikipedia albert einstein"
  const sitePrefix = msg.match(/^(youtube|wikipedia|amazon|flipkart)\s+(.{2,})$/);
  if (sitePrefix && !/^(?:is|was|are|has|have|does|did|can|will|vs|versus)\b/.test(sitePrefix[2])) {
    const site = SITE_ALIASES[sitePrefix[1]];
    return {
      action: "open",
      url: SITE_SEARCH[site](sitePrefix[2]),
      label: `${SITE_LABELS[site]} results for "${sitePrefix[2]}"`,
    };
  }

  // Generic web search in the floating browser
  const searchMatch = msg.match(
    /^(?:search(?:\s+the\s+web)?(?:\s+for)?|google|bing)\s+(.+?)(?:\s+on\s+(?:the\s+)?(?:web|google|internet))?$/
  );
  if (searchMatch) {
    const engine = msg.startsWith("bing ") ? "bing" : "google";
    return {
      action: "open",
      url: SITE_SEARCH[engine](searchMatch[1]),
      label: `${SITE_LABELS[engine]} results for "${searchMatch[1]}"`,
    };
  }

  // "open youtube", "launch gmail", "take me to github.com", "show me the reddit website"
  const goTo = msg.match(/^(?:go\s+to|navigate\s+to|take\s+me\s+to|head\s+to|switch\s+to)\s+(.+)$/);
  if (goTo) {
    const resolved = resolveOpenTarget(goTo[1], { allowLookup: /^navigate|^take/.test(msg) });
    if (resolved) return { action: "navigate", url: resolved.url, label: resolved.label };
    return null;
  }
  const open = msg.match(
    /^(open(?:\s+up)?|launch|pull\s+up|bring\s+up|visit|browse(?:\s+to)?|show\s+website|show\s+me\s+the(?=\s.+\s(?:website|site)$))\s+(.+)$/
  );
  if (open) {
    const verb = open[1];
    const resolved = resolveOpenTarget(open[2], {
      allowLookup: /^(?:open|visit|browse|launch|show)/.test(verb),
    });
    if (resolved) return { action: "open", url: resolved.url, label: resolved.label };
    return null;
  }

  // Bare URL / domain typed on its own
  if (/^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#]\S*)?$/i.test(msg) && !/\s/.test(msg)) {
    return { action: "open", url: normalizeUrl(msg), label: msg };
  }

  return null;
}
