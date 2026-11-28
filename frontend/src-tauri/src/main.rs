#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod browser;
use backend::BackendProcess;
use browser::{commands::*, window::BrowserWindowManager};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

fn main() {
    // This is an attachment point for the backend to control the existing WebView2
    // child webview. It must never be used to launch Chrome or create another context.
    //
    // "--auto-accept-camera-and-microphone-capture" tells WebView2 to silently
    // grant all getUserMedia / SpeechRecognition audio requests without showing
    // the system permission bar. This is safe inside a trusted desktop app.
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--remote-debugging-port=9222 --use-fake-ui-for-media-stream",
    );

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(BrowserWindowManager::new())
        .setup(|app| {
            // Production builds start their bundled backend; dev builds use the
            // developer's uvicorn (see backend.rs).
            let child = backend::start(app.handle());
            app.manage(BackendProcess(Mutex::new(child)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            browser_open,
            browser_navigate,
            browser_update_bounds,
            browser_set_dragging,
            browser_show,
            browser_hide,
            browser_minimize,
            browser_maximize,
            browser_close,
            browser_back,
            browser_forward,
            browser_reload,
            browser_set_always_on_top,
            browser_set_position,
            browser_set_size,
            browser_resize,
            browser_get_state,
            browser_switch_tab,
            browser_snap,
            browser_eval,
            browser_eval_result,
            browser_queue_script,
            browser_new_tab,
            browser_close_tab,
            browser_close_other_tabs,
            browser_close_all_tabs,
            browser_set_zoom,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Aether AI desktop shell");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            backend::stop(app_handle);
        }
    });
}
