import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import {
  BrowserState,
  BrowserLayout,
  SnapPosition,
  BROWSER_LAYOUTS,
  BrowserTab,
  NativeBrowserState,
  PageAction,
  PageSnapshot,
  TabTarget,
} from '@/types/browser';
import { apiPost } from '@/services/apiClient';
import { normalizeUrl } from '@/voice/browserCommands';
import { buildPageActionScript, READ_PAGE_SCRIPT } from '@/voice/browserPageScripts';

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

interface BrowserStore {
  state: BrowserState;
  lastUrl: string;
  zoom: number;
  isLoading: boolean;
  /**
   * Number of dock sheets (Videos, Files, Memory...) currently open. The
   * browser's page is a native WebView2 child window that always paints above
   * the DOM, so while a sheet covers the browser its page has to be hidden.
   */
  overlayCount: number;
  /**
   * True when the browser was opened/activated *after* the open sheet(s) —
   * e.g. a video clicked in the Videos sheet. The whole browser (frame and
   * page) then floats above the sheet instead of hiding behind it.
   */
  raisedAboveOverlays: boolean;

  openBrowser: (
    url?: string,
    bounds?: { x: number; y: number; width: number; height: number },
    followUp?: PageAction
  ) => Promise<void>;
  navigateBrowser: (url: string, followUp?: PageAction) => Promise<void>;
  /** Run an in-page action (scroll, click, type, media...) in the active tab. */
  runPageAction: (action: PageAction) => Promise<boolean>;
  /** Read the visible text of the active tab (for "summarize this page"). */
  readPage: () => Promise<PageSnapshot | null>;
  newTab: (url?: string) => Promise<void>;
  /** Close one tab (the active tab by default). Closing the last tab closes the browser. */
  closeTab: (tabId?: string) => Promise<boolean>;
  /** Close every tab except `tabId` (the active tab by default); returns how many closed. */
  closeOtherTabs: (tabId?: string) => Promise<number>;
  /** Close every tab (and with them the browser); returns how many closed. */
  closeAllTabs: () => Promise<number>;
  /** Find an open tab by position ("2", last, next) or by site name ("youtube"). */
  findTab: (target: TabTarget | string) => BrowserTab | null;
  switchTabRelative: (target: TabTarget) => Promise<boolean>;
  setZoom: (direction: 'in' | 'out' | 'reset') => Promise<number>;
  _setLoading: (loading: boolean) => void;
  switchBrowserTab: (tabId: string) => Promise<void>;
  updateBounds: (x: number, y: number, width: number, height: number) => Promise<void>;
  showBrowser: () => Promise<void>;
  hideBrowser: () => Promise<void>;
  minimizeBrowser: () => Promise<void>;
  maximizeBrowser: () => Promise<void>;
  closeBrowser: () => Promise<void>;
  setAlwaysOnTop: (value: boolean) => Promise<void>;
  snapTo: (position: SnapPosition) => Promise<void>;
  setLayout: (layout: BrowserLayout) => Promise<void>;
  toggleBrowser: () => Promise<void>;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  reload: () => Promise<void>;
  setWindowDragging: (dragging: boolean) => Promise<void>;
  /** A dock sheet opened above the browser. */
  pushOverlay: () => void;
  /** A dock sheet closed. */
  popOverlay: () => void;

  // Internal state setters used by BrowserProvider
  _setOpen: (isOpen: boolean) => void;
  _setVisible: (isVisible: boolean) => void;
  _setCurrentUrl: (url: string) => void;
  _setTabUrl: (tabId: string, url: string) => void;
}

const DEFAULT_STATE: BrowserState = {
  isOpen: false,
  isVisible: false,
  currentUrl: 'https://www.google.com',
  tabs: [],
  activeTabId: null,
  layout: 'floating',
  snapPosition: 'free',
  alwaysOnTop: false,
  width: BROWSER_LAYOUTS.floating.width,
  height: BROWSER_LAYOUTS.floating.height,
  x: 0,
  y: 0,
};

async function syncActivePage(url: string, tabId: string | null): Promise<void> {
  try {
    await apiPost('/browser/active-page', { url, tab_id: tabId });
  } catch (err) {
    console.warn('[BrowserStore] Failed to sync active browser tab with automation:', err);
  }
}

function withNativeState(nativeState: NativeBrowserState, current: BrowserState, isOpen: boolean): BrowserState {
  return {
    ...current,
    currentUrl: nativeState.url,
    tabs: nativeState.tabs,
    activeTabId: nativeState.active_tab_id,
    isOpen,
    isVisible: isOpen && (current.isVisible || !current.isOpen),
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Resolve a tab by 1-based position (-1 = last), relative to the active tab,
 * or by site name ("youtube", "gmail", "stack overflow", "github.com").
 */
export function resolveTab(
  tabs: BrowserTab[],
  activeTabId: string | null,
  target: TabTarget | string
): BrowserTab | null {
  if (tabs.length === 0) return null;
  if (typeof target === 'number') {
    if (target < 0) return tabs[tabs.length - 1];
    return tabs[target - 1] ?? null;
  }
  if (target === 'next' || target === 'previous') {
    const current = Math.max(0, tabs.findIndex((tab) => tab.id === activeTabId));
    const offset = target === 'next' ? 1 : -1;
    return tabs[(current + offset + tabs.length) % tabs.length];
  }

  const query = target.trim().toLowerCase().replace(/^(?:the|my)\s+/, '');
  if (!query) return null;
  const compact = query.replace(/\s+/g, '');
  // Known shorthands ("gmail" → mail.google.com); a plain word that is not a
  // known site would resolve to a Google search URL, which must not match.
  const known = normalizeUrl(query);
  const knownHost = /^https:\/\/www\.google\.com\/search\?/.test(known) ? '' : hostOf(known);
  const hosts = tabs.map((tab) => hostOf(tab.url));
  const pick = (predicate: (host: string, tab: BrowserTab) => boolean) => {
    const index = tabs.findIndex((tab, i) => predicate(hosts[i], tab));
    return index >= 0 ? tabs[index] : null;
  };
  return (
    (knownHost ? pick((host) => host === knownHost) : null) ??
    pick((host) => host.startsWith(compact)) ??
    pick((host) => host.includes(compact)) ??
    pick((_host, tab) => tab.url.toLowerCase().includes(compact))
  );
}

export const useBrowserStore = create<BrowserStore>((set, get) => {
  /**
   * The user (or the assistant) brought the browser forward: if a dock sheet
   * is open, float the whole browser above it so the page and its frame are
   * never split across layers.
   */
  const raiseAboveOverlays = () => {
    const { overlayCount, raisedAboveOverlays } = get();
    if (overlayCount > 0 && !raisedAboveOverlays) set({ raisedAboveOverlays: true });
  };

  /** Apply the native state returned after tabs were closed. */
  const applyClosedTabs = async (nativeState: NativeBrowserState) => {
    const stillOpen = nativeState.tabs.length > 0;
    set((s) => ({
      lastUrl: nativeState.url,
      raisedAboveOverlays: stillOpen && s.raisedAboveOverlays,
      state: withNativeState(nativeState, s.state, stillOpen),
    }));
    if (stillOpen) {
      await syncActivePage(nativeState.url, nativeState.active_tab_id);
    }
  };

  return {
  state: { ...DEFAULT_STATE },
  lastUrl: 'https://www.google.com',
  zoom: 1,
  isLoading: false,
  overlayCount: 0,
  raisedAboveOverlays: false,

  openBrowser: async (
    url?: string,
    bounds?: { x: number; y: number; width: number; height: number },
    followUp?: PageAction
  ) => {
    const targetUrl = normalizeUrl(url?.trim() || get().state.currentUrl || 'https://www.google.com');
    let nativeState: NativeBrowserState | undefined;
    // Raise before BrowserWindow mounts: it only attaches the native WebView
    // when it is not hidden behind a sheet.
    raiseAboveOverlays();

    // Record the native open intent before mounting BrowserWindow. The mounted
    // component measures its real content area in a layout effect and is the
    // only code path that attaches the child WebView when no explicit bounds
    // were supplied.
    try {
      nativeState = await invoke<NativeBrowserState>('browser_open', {
        url: targetUrl,
        x: bounds?.x,
        y: bounds?.y,
        width: bounds?.width,
        height: bounds?.height,
        alwaysOnTop: get().state.alwaysOnTop,
        script: followUp ? buildPageActionScript(followUp) : undefined,
      });
    } catch (err) {
      console.warn('[BrowserStore] Native window invoke note:', err);
    }

    set((s) => ({
      lastUrl: nativeState?.url ?? targetUrl,
      state: {
        ...s.state,
        isOpen: true,
        isVisible: true,
        currentUrl: nativeState?.url ?? targetUrl,
        tabs: nativeState?.tabs ?? s.state.tabs,
        activeTabId: nativeState?.active_tab_id ?? s.state.activeTabId,
      },
    }));
    await syncActivePage(nativeState?.url ?? targetUrl, nativeState?.active_tab_id ?? null);
  },

  navigateBrowser: async (url: string, followUp?: PageAction) => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) return;
    const targetUrl = normalizeUrl(trimmedUrl);
    raiseAboveOverlays();

    set((s) => ({
      lastUrl: targetUrl,
      state: { ...s.state, currentUrl: targetUrl, isVisible: true, isOpen: true },
    }));

    try {
      await invoke('browser_navigate', {
        url: targetUrl,
        script: followUp ? buildPageActionScript(followUp) : undefined,
      });
    } catch (err) {
      console.warn('[BrowserStore] browser_navigate invoke note:', err);
    }
    set((s) => ({
      state: {
        ...s.state,
        tabs: s.state.tabs.map((tab) =>
          tab.id === s.state.activeTabId ? { ...tab, url: targetUrl } : tab
        ),
      },
    }));
    await syncActivePage(targetUrl, get().state.activeTabId);
  },

  runPageAction: async (action: PageAction) => {
    try {
      await invoke('browser_eval', { script: buildPageActionScript(action) });
      return true;
    } catch (err) {
      console.warn('[BrowserStore] Page action failed:', err);
      return false;
    }
  },

  readPage: async () => {
    try {
      const raw = await invoke<string>('browser_eval_result', { script: READ_PAGE_SCRIPT });
      // eval_with_callback JSON-encodes the expression result; the script
      // itself returns a JSON string, so it is usually encoded twice.
      let parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'string') parsed = JSON.parse(parsed);
      const snapshot = parsed as Partial<PageSnapshot> | null;
      if (!snapshot || typeof snapshot !== 'object') return null;
      return {
        url: String(snapshot.url ?? get().state.currentUrl),
        title: String(snapshot.title ?? ''),
        text: String(snapshot.text ?? ''),
        selection: snapshot.selection ? String(snapshot.selection) : undefined,
      };
    } catch (err) {
      console.warn('[BrowserStore] Unable to read the current page:', err);
      return null;
    }
  },

  newTab: async (url?: string) => {
    const targetUrl = normalizeUrl(url?.trim() || 'https://www.google.com');
    raiseAboveOverlays();
    try {
      const nativeState = await invoke<NativeBrowserState>('browser_new_tab', { url: targetUrl });
      set((s) => ({
        lastUrl: nativeState.url,
        state: { ...withNativeState(nativeState, s.state, true), isVisible: true },
      }));
      await syncActivePage(nativeState.url, nativeState.active_tab_id);
    } catch (err) {
      console.warn('[BrowserStore] browser_new_tab failed, opening instead:', err);
      await get().openBrowser(targetUrl);
    }
  },

  closeTab: async (tabId?: string) => {
    const closingId = tabId ?? get().state.activeTabId ?? undefined;
    if (!closingId) return false;
    try {
      const nativeState = await invoke<NativeBrowserState>('browser_close_tab', { tabId: closingId });
      await applyClosedTabs(nativeState);
      return true;
    } catch (err) {
      console.warn('[BrowserStore] browser_close_tab failed:', err);
      return false;
    }
  },

  closeOtherTabs: async (tabId?: string) => {
    const { tabs, activeTabId } = get().state;
    const keepId = tabId ?? activeTabId ?? undefined;
    if (!keepId || tabs.length <= 1) return 0;
    try {
      const nativeState = await invoke<NativeBrowserState>('browser_close_other_tabs', { tabId: keepId });
      await applyClosedTabs(nativeState);
      return tabs.length - nativeState.tabs.length;
    } catch (err) {
      console.warn('[BrowserStore] browser_close_other_tabs failed:', err);
      return 0;
    }
  },

  closeAllTabs: async () => {
    const count = get().state.tabs.length;
    try {
      const nativeState = await invoke<NativeBrowserState>('browser_close_all_tabs');
      await applyClosedTabs(nativeState);
    } catch (err) {
      // Outside Tauri there is no native state; still reset the UI.
      console.warn('[BrowserStore] browser_close_all_tabs failed:', err);
      set((s) => ({
        raisedAboveOverlays: false,
        state: { ...s.state, tabs: [], activeTabId: null, isOpen: false, isVisible: false },
      }));
    }
    return count;
  },

  findTab: (target) => {
    const { tabs, activeTabId } = get().state;
    return resolveTab(tabs, activeTabId, target);
  },

  switchTabRelative: async (target) => {
    const tab = get().findTab(target);
    if (!tab) return false;
    await get().switchBrowserTab(tab.id);
    return true;
  },

  setZoom: async (direction) => {
    const current = get().zoom;
    let next = 1;
    if (direction === 'in') {
      next = ZOOM_STEPS.find((step) => step > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    } else if (direction === 'out') {
      next = [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001) ?? ZOOM_STEPS[0];
    }
    set({ zoom: next });
    try {
      await invoke('browser_set_zoom', { factor: next });
    } catch (err) {
      console.warn('[BrowserStore] browser_set_zoom failed:', err);
    }
    return next;
  },

  _setLoading: (loading: boolean) => {
    if (get().isLoading !== loading) set({ isLoading: loading });
  },

  switchBrowserTab: async (tabId: string) => {
    raiseAboveOverlays();
    try {
      const nativeState = await invoke<NativeBrowserState>('browser_switch_tab', { tabId });
      set((s) => ({
        lastUrl: nativeState.url,
        state: {
          ...s.state,
          isOpen: true,
          isVisible: true,
          currentUrl: nativeState.url,
          tabs: nativeState.tabs,
          activeTabId: nativeState.active_tab_id,
        },
      }));
      await syncActivePage(nativeState.url, nativeState.active_tab_id);
    } catch (err) {
      console.error('[BrowserStore] Failed to switch browser tab:', err);
    }
  },

  updateBounds: async (x: number, y: number, width: number, height: number) => {
    try {
      await invoke('browser_update_bounds', { x, y, width, height });
    } catch (err) {
      // outside tauri
    }
  },

  setWindowDragging: async (dragging: boolean) => {
    try {
      await invoke('browser_set_dragging', { dragging });
    } catch (err) {
      console.warn('[BrowserStore] Failed to update browser drag state:', err);
    }
  },

  pushOverlay: () => {
    // A sheet opened after the browser goes on top of it (even one opened
    // while the browser floats above another sheet).
    set((s) => ({ overlayCount: s.overlayCount + 1, raisedAboveOverlays: false }));
    const { state } = get();
    if (state.isOpen && state.isVisible && !state.alwaysOnTop) {
      void get().setWindowDragging(true);
    }
  },

  popOverlay: () => {
    const remaining = Math.max(0, get().overlayCount - 1);
    set((s) => ({
      overlayCount: remaining,
      raisedAboveOverlays: remaining > 0 && s.raisedAboveOverlays,
    }));
    const { state } = get();
    if (remaining === 0 && state.isOpen && state.isVisible) {
      void get().setWindowDragging(false);
    }
  },

  goBack: async () => {
    try {
      await invoke('browser_back');
    } catch (err) {
      // outside tauri
    }
  },

  goForward: async () => {
    try {
      await invoke('browser_forward');
    } catch (err) {
      // outside tauri
    }
  },

  reload: async () => {
    try {
      await invoke('browser_reload');
    } catch (err) {
      // outside tauri
    }
  },

  showBrowser: async () => {
    raiseAboveOverlays();
    set((s) => ({
      state: { ...s.state, isVisible: true, isOpen: true },
    }));

    try {
      await invoke('browser_show');
    } catch (err) {
      console.warn('[BrowserStore] browser_show invoke note:', err);
    }
  },

  hideBrowser: async () => {
    set((s) => ({
      raisedAboveOverlays: false,
      state: { ...s.state, isVisible: false },
    }));

    try {
      await invoke('browser_hide');
    } catch (err) {
      console.warn('[BrowserStore] browser_hide invoke note:', err);
    }
  },

  minimizeBrowser: async () => {
    set((s) => ({
      raisedAboveOverlays: false,
      state: { ...s.state, isVisible: false },
    }));

    try {
      await invoke('browser_minimize');
    } catch (err) {
      console.warn('[BrowserStore] browser_minimize invoke note:', err);
    }
  },

  maximizeBrowser: async () => {
    raiseAboveOverlays();
    set((s) => ({
      state: {
        ...s.state,
        layout: 'expanded',
        width: BROWSER_LAYOUTS.expanded.width,
        height: BROWSER_LAYOUTS.expanded.height,
        isVisible: true,
      },
    }));

    try {
      await invoke('browser_maximize');
    } catch (err) {
      console.warn('[BrowserStore] browser_maximize invoke note:', err);
    }
  },

  closeBrowser: async () => {
    // Like a desktop browser, closing the window closes its tabs (and stops
    // their audio). Hide/minimize keeps tabs alive in the background.
    set((s) => ({
      raisedAboveOverlays: false,
      state: {
        ...s.state,
        isOpen: false,
        isVisible: false,
        tabs: [],
        activeTabId: null,
        layout: 'floating',
      },
    }));

    try {
      await invoke('browser_close');
    } catch (err) {
      console.warn('[BrowserStore] browser_close invoke note:', err);
    }
  },

  setAlwaysOnTop: async (value: boolean) => {
    set((s) => ({
      state: { ...s.state, alwaysOnTop: value },
    }));

    try {
      await invoke('browser_set_always_on_top', { alwaysOnTop: value });
    } catch (err) {
      console.warn('[BrowserStore] browser_set_always_on_top invoke note:', err);
    }

    // A pinned browser stays above open sheets; unpinning tucks it back.
    const current = get();
    if (current.overlayCount > 0 && current.state.isOpen && current.state.isVisible) {
      await current.setWindowDragging(isBrowserCoveredByOverlay(current));
    }
  },

  snapTo: async (position: SnapPosition) => {
    raiseAboveOverlays();
    set((s) => ({
      state: { ...s.state, snapPosition: position, isVisible: true },
    }));

    try {
      await invoke('browser_snap', { position });
    } catch (err) {
      console.warn('[BrowserStore] browser_snap invoke note:', err);
    }
  },

  setLayout: async (layout: BrowserLayout) => {
    if (layout === 'hidden') {
      await get().hideBrowser();
      return;
    }

    const dimensions = BROWSER_LAYOUTS[layout as keyof typeof BROWSER_LAYOUTS] || BROWSER_LAYOUTS.floating;
    raiseAboveOverlays();
    set((s) => ({
      state: {
        ...s.state,
        layout,
        width: dimensions.width,
        height: dimensions.height,
        isVisible: true,
      },
    }));

    try {
      await invoke('browser_resize', {
        width: dimensions.width,
        height: dimensions.height,
      });
    } catch (err) {
      console.warn('[BrowserStore] browser_resize invoke note:', err);
    }
  },

  toggleBrowser: async () => {
    const { state, lastUrl, openBrowser, showBrowser, hideBrowser } = get();
    if (!state.isOpen) {
      await openBrowser(lastUrl);
    } else if (state.isVisible) {
      await hideBrowser();
    } else {
      await showBrowser();
    }
  },

  _setOpen: (isOpen: boolean) => {
    set((s) => ({ state: { ...s.state, isOpen } }));
  },

  _setVisible: (isVisible: boolean) => {
    set((s) => ({ state: { ...s.state, isVisible } }));
  },

  _setCurrentUrl: (url: string) => {
    set((s) => ({
      state: {
        ...s.state,
        currentUrl: url,
        tabs: s.state.tabs.map((tab) =>
          tab.id === s.state.activeTabId ? { ...tab, url } : tab
        ),
      },
      lastUrl: url,
    }));
  },

  _setTabUrl: (tabId: string, url: string) => {
    set((s) => {
      const tabs: BrowserTab[] = s.state.tabs.map((tab) =>
        tab.id === tabId ? { ...tab, url } : tab
      );
      const isActive = s.state.activeTabId === tabId;
      return {
        state: {
          ...s.state,
          tabs,
          currentUrl: isActive ? url : s.state.currentUrl,
        },
        lastUrl: isActive ? url : s.lastUrl,
      };
    });
  },
  };
});

/**
 * True while a dock sheet covers the browser: its native page must stay hidden
 * and its bounds must not be re-applied (that would show it over the sheet).
 */
export function isBrowserCoveredByOverlay(store: Pick<BrowserStore, 'overlayCount' | 'raisedAboveOverlays' | 'state'>): boolean {
  return store.overlayCount > 0 && !store.raisedAboveOverlays && !store.state.alwaysOnTop;
}
