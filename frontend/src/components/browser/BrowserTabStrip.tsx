import { Globe, Loader2, Plus, X } from "lucide-react";

import type { BrowserTab } from "@/types/browser";

function tabLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

interface BrowserTabStripProps {
  tabs: BrowserTab[];
  activeTabId: string | null;
  /** Shows a spinner on the active tab while its page loads. */
  isLoading?: boolean;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onNewTab: () => void;
}

/**
 * Desktop-browser style tab strip: click to switch, × or middle-click to
 * close, Delete closes the focused tab, and + opens a new tab. Closing the
 * last tab closes the browser (handled by the store/native side).
 */
export function BrowserTabStrip({
  tabs,
  activeTabId,
  isLoading = false,
  onSelect,
  onClose,
  onNewTab,
}: BrowserTabStripProps) {
  return (
    <div
      role="tablist"
      aria-label="Browser tabs"
      className="flex h-10 shrink-0 items-end gap-0.5 overflow-x-auto border-b border-white/10 bg-slate-950/80 px-3 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        const label = tabLabel(tab.url);
        return (
          <div
            key={tab.id}
            role="tab"
            tabIndex={active ? 0 : -1}
            aria-selected={active}
            title={tab.url}
            onClick={() => onSelect(tab.id)}
            // Middle-click closes a tab, like every desktop browser.
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              onClose(tab.id);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(tab.id);
              } else if (event.key === "Delete") {
                event.preventDefault();
                onClose(tab.id);
              }
            }}
            className={`group relative flex h-8 min-w-[92px] max-w-[200px] flex-1 cursor-pointer select-none items-center gap-1.5 rounded-t-xl border border-b-0 pl-3 pr-1 text-[11px] outline-none transition focus-visible:ring-1 focus-visible:ring-sky-400/70 ${
              active
                ? "border-sky-400/40 bg-sky-500/15 text-sky-50"
                : "border-transparent text-slate-400 hover:bg-white/5 hover:text-white"
            }`}
          >
            {active && isLoading ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-300" aria-hidden="true" />
            ) : (
              <Globe className={`h-3 w-3 shrink-0 ${active ? "text-sky-300" : "text-slate-500"}`} aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Close ${label} tab`}
              title="Close tab"
              onClick={(event) => {
                event.stopPropagation();
                onClose(tab.id);
              }}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-white/15 hover:text-white ${
                active ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
              }`}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={onNewTab}
        aria-label="New tab"
        title="New tab"
        className="mb-1 ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
