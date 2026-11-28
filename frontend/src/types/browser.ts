export type BrowserLayout = 'integrated' | 'floating' | 'mini' | 'expanded' | 'hidden';
export type SnapPosition =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'left-half'
  | 'right-half'
  | 'center'
  | 'free';

export interface BrowserState {
  isOpen: boolean;
  isVisible: boolean;
  currentUrl: string;
  tabs: BrowserTab[];
  activeTabId: string | null;
  layout: BrowserLayout;
  snapPosition: SnapPosition;
  alwaysOnTop: boolean;
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface BrowserTab {
  id: string;
  url: string;
}

/** 1-based tab position (-1 = last tab), or relative to the active tab. */
export type TabTarget = number | 'next' | 'previous';

export interface NativeBrowserState {
  url: string;
  tabs: BrowserTab[];
  active_tab_id: string | null;
}

export type MediaOp =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'mute'
  | 'unmute'
  | 'forward'
  | 'rewind'
  | 'restart'
  | 'speed'
  | 'volume'
  | 'volume-up'
  | 'volume-down'
  | 'next';

/** Actions executed inside the page shown by the floating browser. */
export type PageAction =
  | { kind: 'scroll'; direction: 'up' | 'down' | 'top' | 'bottom' }
  | { kind: 'click-text'; text: string }
  | { kind: 'fill'; text: string; submit: boolean }
  | { kind: 'find'; text: string }
  | { kind: 'open-result'; index: number }
  | { kind: 'media'; op: MediaOp; value?: number };

export interface BrowserCommand {
  action:
    | 'open'
    | 'navigate'
    | 'back'
    | 'forward'
    | 'reload'
    | 'show'
    | 'hide'
    | 'minimize'
    | 'maximize'
    | 'close'
    | 'float'
    | 'snap'
    | 'always-on-top'
    | 'page'
    | 'new-tab'
    | 'close-tab'
    | 'close-other-tabs'
    | 'close-all-tabs'
    | 'switch-tab'
    | 'layout'
    | 'zoom'
    | 'page-question';
  url?: string;
  snapPosition?: SnapPosition;
  alwaysOnTop?: boolean;
  /** In-page action for `page`, or a follow-up to run after `open`/`navigate` loads. */
  pageAction?: PageAction;
  followUp?: PageAction;
  /** Tab position for `switch-tab` / `close-tab` (1-based, -1 = last). */
  tabTarget?: TabTarget;
  /** Site name for `close-tab`, e.g. "youtube" in "close the youtube tab". */
  tabQuery?: string;
  layout?: BrowserLayout;
  zoom?: 'in' | 'out' | 'reset';
  /** Short human description used in the assistant's confirmation. */
  label?: string;
  /** Only meaningful when the floating browser already shows a page. */
  requiresOpenBrowser?: boolean;
}

/** Text content of the current page, returned by the page reader script. */
export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  selection?: string;
}

export const BROWSER_LAYOUTS = {
  integrated: { width: 720, height: 800 },
  mini: { width: 480, height: 320 },
  floating: { width: 1000, height: 700 },
  expanded: { width: 1400, height: 900 },
} as const;
