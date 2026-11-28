use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl,
};

/// Scripts queued for "after the next page load" expire after this long so a
/// stale automation step never runs on an unrelated page.
const PENDING_SCRIPT_TTL: Duration = Duration::from_secs(30);

static NEXT_TAB_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserTab {
    pub id: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserWindowState {
    pub url: String,
    pub visible: bool,
    pub always_on_top: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub is_open: bool,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub tabs: Vec<BrowserTab>,
    pub active_tab_id: Option<String>,
}

impl Default for BrowserWindowState {
    fn default() -> Self {
        Self {
            url: "https://www.google.com".to_string(),
            visible: false,
            always_on_top: false,
            minimized: false,
            maximized: false,
            is_open: false,
            x: 100.0,
            y: 100.0,
            width: 800.0,
            height: 600.0,
            tabs: Vec::new(),
            active_tab_id: None,
        }
    }
}

pub struct BrowserWindowManager {
    pub state: Arc<Mutex<BrowserWindowState>>,
    pending_scripts: Arc<Mutex<HashMap<String, (String, Instant)>>>,
}

impl BrowserWindowManager {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(BrowserWindowState::default())),
            pending_scripts: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Queue a script to run in `tab_id` once its next page load finishes.
    pub fn queue_script(&self, tab_id: &str, script: String) {
        if let Ok(mut scripts) = self.pending_scripts.lock() {
            scripts.insert(tab_id.to_string(), (script, Instant::now()));
        }
    }

    /// Take the queued script for `tab_id`, if it is still fresh.
    pub fn take_script(&self, tab_id: &str) -> Option<String> {
        let mut scripts = self.pending_scripts.lock().ok()?;
        let (script, queued_at) = scripts.remove(tab_id)?;
        if queued_at.elapsed() <= PENDING_SCRIPT_TTL {
            Some(script)
        } else {
            None
        }
    }

    pub fn clear_script(&self, tab_id: &str) {
        if let Ok(mut scripts) = self.pending_scripts.lock() {
            scripts.remove(tab_id);
        }
    }

    pub fn get_state(&self) -> BrowserWindowState {
        self.state.lock().map(|st| st.clone()).unwrap_or_default()
    }

    pub fn update_state<F>(&self, f: F)
    where
        F: FnOnce(&mut BrowserWindowState),
    {
        if let Ok(mut st) = self.state.lock() {
            f(&mut st);
        }
    }
}

pub fn ensure_webview(
    app: &AppHandle,
    tab_id: &str,
    url_str: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    active_tab_id: &str,
) -> Result<(), String> {
    if let Some(webview) = app.get_webview(tab_id) {
        webview
            .set_position(LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        webview
            .set_size(LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
        if tab_id == active_tab_id {
            webview.show().map_err(|e| e.to_string())?;
        } else {
            webview.hide().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }

    // Otherwise, attach child webview to the main window
    let window = app
        .get_window("main")
        .or_else(|| app.windows().values().next().cloned())
        .ok_or_else(|| "No main window found to attach browser webview".to_string())?;

    let parsed_url = url_str
        .parse::<tauri::Url>()
        .map_err(|error| format!("Invalid browser tab URL: {error}"))?;

    let app_handle = app.clone();
    let event_tab_id = tab_id.to_string();
    let load_app_handle = app.clone();
    let load_tab_id = tab_id.to_string();
    let builder = WebviewBuilder::new(tab_id, WebviewUrl::External(parsed_url))
        .on_page_load(move |webview, payload| {
            let finished = matches!(payload.event(), PageLoadEvent::Finished);
            let url = payload.url().as_str().to_string();
            let _ = load_app_handle.emit(
                "browser-page-load",
                serde_json::json!({
                    "tab_id": load_tab_id,
                    "url": url,
                    "status": if finished { "finished" } else { "started" },
                }),
            );
            if finished {
                if let Some(state) = load_app_handle.try_state::<BrowserWindowManager>() {
                    if let Some(script) = state.take_script(&load_tab_id) {
                        let _ = webview.eval(script);
                    }
                }
            }
        })
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .on_navigation(move |nav_url| {
            let url = nav_url.as_str().to_string();
            if let Some(state) = app_handle.try_state::<BrowserWindowManager>() {
                state.update_state(|browser_state| {
                    if let Some(tab) = browser_state
                        .tabs
                        .iter_mut()
                        .find(|tab| tab.id == event_tab_id)
                    {
                        tab.url = url.clone();
                    }
                    if browser_state.active_tab_id.as_deref() == Some(&event_tab_id) {
                        browser_state.url = url.clone();
                    }
                });
            }
            let _ = app_handle.emit("browser-url-changed", serde_json::json!({
                "tab_id": event_tab_id,
                "url": url
            }));
            true
        });

    let pos = LogicalPosition::new(x, y);
    let sz = LogicalSize::new(width, height);
    let webview = window
        .add_child(builder, pos, sz)
        .map_err(|e| e.to_string())?;
    if tab_id == active_tab_id {
        webview.show().map_err(|e| e.to_string())?;
    } else {
        webview.hide().map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Every tab gets a label that is never reused during the app's lifetime.
/// `Webview::close()` destroys the native view asynchronously, so reusing a
/// just-closed label could attach a new tab to a view that is about to vanish.
pub fn new_tab_id(existing_tabs: &[BrowserTab]) -> String {
    loop {
        let id = format!(
            "browser-tab-{}",
            NEXT_TAB_ID.fetch_add(1, Ordering::Relaxed)
        );
        if !existing_tabs.iter().any(|tab| tab.id == id) {
            return id;
        }
    }
}

/// Always opens `url` in a brand-new tab and makes it active.
pub fn create_tab(browser_state: &mut BrowserWindowState, url: &str) -> String {
    let id = new_tab_id(&browser_state.tabs);
    browser_state.tabs.push(BrowserTab {
        id: id.clone(),
        url: url.to_string(),
    });
    browser_state.active_tab_id = Some(id.clone());
    browser_state.url = url.to_string();
    id
}

/// Remove one tab. When it was the active tab, activate the tab that slides
/// into its place (the right-hand neighbour), else the new last tab — the same
/// rule Chrome and Edge use. Closing the last tab closes the browser.
pub fn remove_tab(browser_state: &mut BrowserWindowState, tab_id: &str) -> Result<(), String> {
    let index = browser_state
        .tabs
        .iter()
        .position(|tab| tab.id == tab_id)
        .ok_or_else(|| format!("Browser tab '{tab_id}' was not found"))?;
    browser_state.tabs.remove(index);
    if browser_state.active_tab_id.as_deref() == Some(tab_id) {
        let next = browser_state
            .tabs
            .get(index)
            .or_else(|| browser_state.tabs.last())
            .cloned();
        browser_state.active_tab_id = next.as_ref().map(|tab| tab.id.clone());
        if let Some(tab) = next {
            browser_state.url = tab.url;
        }
    }
    if browser_state.tabs.is_empty() {
        browser_state.active_tab_id = None;
        browser_state.is_open = false;
        browser_state.visible = false;
    }
    Ok(())
}

/// Keep only `keep_id` and return the ids of every tab that was removed.
pub fn retain_only_tab(
    browser_state: &mut BrowserWindowState,
    keep_id: &str,
) -> Result<Vec<String>, String> {
    let kept = browser_state
        .tabs
        .iter()
        .find(|tab| tab.id == keep_id)
        .cloned()
        .ok_or_else(|| format!("Browser tab '{keep_id}' was not found"))?;
    let removed = browser_state
        .tabs
        .iter()
        .filter(|tab| tab.id != keep_id)
        .map(|tab| tab.id.clone())
        .collect();
    browser_state.url = kept.url.clone();
    browser_state.active_tab_id = Some(kept.id.clone());
    browser_state.tabs = vec![kept];
    Ok(removed)
}

/// Remove every tab, close the browser and return the removed ids.
pub fn clear_tabs(browser_state: &mut BrowserWindowState) -> Vec<String> {
    let removed = browser_state.tabs.drain(..).map(|tab| tab.id).collect();
    browser_state.active_tab_id = None;
    browser_state.is_open = false;
    browser_state.visible = false;
    browser_state.minimized = false;
    removed
}

pub fn select_or_create_tab(browser_state: &mut BrowserWindowState, url: &str) -> String {
    let target_key = url_key(url);
    let tab_id = browser_state
        .tabs
        .iter()
        .find(|tab| url_key(&tab.url) == target_key)
        .map(|tab| tab.id.clone())
        .unwrap_or_else(|| {
            let id = new_tab_id(&browser_state.tabs);
            browser_state.tabs.push(BrowserTab {
                id: id.clone(),
                url: url.to_string(),
            });
            id
        });
    if let Some(tab) = browser_state.tabs.iter_mut().find(|tab| tab.id == tab_id) {
        tab.url = url.to_string();
    }
    browser_state.active_tab_id = Some(tab_id.clone());
    browser_state.url = url.to_string();
    tab_id
}

pub fn url_key(url: &str) -> String {
    let Ok(mut parsed) = url.parse::<tauri::Url>() else {
        return url.trim_end_matches('/').to_ascii_lowercase();
    };
    let path = parsed.path().trim_end_matches('/').to_string();
    parsed.set_path(if path.is_empty() { "/" } else { &path });
    parsed.to_string()
}

#[cfg(test)]
mod tests {
    use super::{
        clear_tabs, create_tab, remove_tab, retain_only_tab, select_or_create_tab,
        BrowserWindowState,
    };

    fn three_tabs() -> (BrowserWindowState, String, String, String) {
        let mut state = BrowserWindowState::default();
        state.is_open = true;
        state.visible = true;
        let a = create_tab(&mut state, "https://a.example");
        let b = create_tab(&mut state, "https://b.example");
        let c = create_tab(&mut state, "https://c.example");
        (state, a, b, c)
    }

    #[test]
    fn closing_the_active_tab_activates_its_right_neighbour() {
        let (mut state, a, b, c) = three_tabs();
        state.active_tab_id = Some(b.clone());
        remove_tab(&mut state, &b).unwrap();
        assert_eq!(state.active_tab_id.as_deref(), Some(c.as_str()));
        assert_eq!(state.url, "https://c.example");
        remove_tab(&mut state, &c).unwrap();
        assert_eq!(state.active_tab_id.as_deref(), Some(a.as_str()));
        assert!(state.is_open);
    }

    #[test]
    fn closing_a_background_tab_keeps_the_active_tab() {
        let (mut state, a, _b, c) = three_tabs();
        remove_tab(&mut state, &a).unwrap();
        assert_eq!(state.active_tab_id.as_deref(), Some(c.as_str()));
        assert_eq!(state.tabs.len(), 2);
    }

    #[test]
    fn closing_the_last_tab_closes_the_browser() {
        let mut state = BrowserWindowState::default();
        state.is_open = true;
        state.visible = true;
        let only = create_tab(&mut state, "https://a.example");
        remove_tab(&mut state, &only).unwrap();
        assert!(state.tabs.is_empty());
        assert!(state.active_tab_id.is_none());
        assert!(!state.is_open);
        assert!(!state.visible);
        assert!(remove_tab(&mut state, &only).is_err());
    }

    #[test]
    fn close_other_tabs_and_close_all_tabs() {
        let (mut state, a, b, c) = three_tabs();
        let removed = retain_only_tab(&mut state, &a).unwrap();
        assert_eq!(removed, vec![b, c]);
        assert_eq!(state.active_tab_id.as_deref(), Some(a.as_str()));
        assert_eq!(state.url, "https://a.example");

        let removed = clear_tabs(&mut state);
        assert_eq!(removed, vec![a]);
        assert!(state.tabs.is_empty());
        assert!(!state.is_open);
    }

    #[test]
    fn create_tab_always_adds_a_new_active_tab() {
        let mut state = BrowserWindowState::default();
        let first = create_tab(&mut state, "https://www.google.com");
        let second = create_tab(&mut state, "https://www.google.com");
        assert_ne!(first, second);
        assert!(first.starts_with("browser-tab-"));
        assert_eq!(state.tabs.len(), 2);
        assert_eq!(state.active_tab_id.as_deref(), Some(second.as_str()));
    }

    #[test]
    fn reuses_matching_url_and_creates_tabs_for_new_urls() {
        let mut state = BrowserWindowState::default();
        let youtube_tab = select_or_create_tab(&mut state, "https://www.youtube.com");
        let github_tab = select_or_create_tab(&mut state, "https://github.com/");
        let youtube_again = select_or_create_tab(&mut state, "https://www.youtube.com/");
        let youtube_fragment = select_or_create_tab(&mut state, "https://www.youtube.com/#feed");

        assert_eq!(youtube_again, youtube_tab);
        assert_ne!(youtube_fragment, youtube_tab);
        assert_ne!(github_tab, youtube_tab);
        assert_eq!(state.tabs.len(), 3);
        assert_eq!(
            state.active_tab_id.as_deref(),
            Some(youtube_fragment.as_str())
        );
    }
}
