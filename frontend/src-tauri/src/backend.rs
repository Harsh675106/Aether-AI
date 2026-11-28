//! Starts and stops the bundled Aether backend (`aether-backend.exe`).
//!
//! The production installer ships the PyInstaller backend folder as a
//! resource (`<install dir>/backend/`). On launch the app starts it hidden,
//! writing its output to `%LOCALAPPDATA%\Aether\logs\backend.log`, and stops
//! it when the app exits. If something already answers on the backend port
//! (a developer's `uvicorn`, or a backend left from a previous run) nothing is
//! started. In `tauri dev` the resource does not exist, so this is a no-op.

use std::fs::{self, File};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};

const BACKEND_PORT: u16 = 8001;

#[derive(Default)]
pub struct BackendProcess(pub Mutex<Option<Child>>);

fn backend_is_listening() -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], BACKEND_PORT));
    TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok()
}

fn bundled_backend(app: &AppHandle) -> Option<PathBuf> {
    let exe = app
        .path()
        .resource_dir()
        .ok()?
        .join("backend")
        .join("aether-backend.exe");
    exe.is_file().then_some(exe)
}

fn log_file() -> Option<File> {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
    let dir = base.join("Aether").join("logs");
    fs::create_dir_all(&dir).ok()?;
    File::create(dir.join("backend.log")).ok()
}

/// Start the bundled backend unless one is already running. Returns the
/// child process so it can be stopped on exit.
pub fn start(app: &AppHandle) -> Option<Child> {
    if backend_is_listening() {
        println!("[backend] already running on port {BACKEND_PORT}; not starting another");
        return None;
    }
    let exe = match bundled_backend(app) {
        Some(exe) => exe,
        None => {
            println!("[backend] no bundled backend (development build); start it with uvicorn");
            return None;
        }
    };

    let mut command = Command::new(&exe);
    command
        .args(["--host", "127.0.0.1", "--port", &BACKEND_PORT.to_string()])
        .stdin(Stdio::null());
    if let Some(dir) = exe.parent() {
        command.current_dir(dir);
    }
    match log_file() {
        Some(file) => {
            let stderr = file.try_clone().map(Stdio::from).unwrap_or_else(|_| Stdio::null());
            command.stdout(Stdio::from(file)).stderr(stderr);
        }
        None => {
            command.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    match command.spawn() {
        Ok(child) => {
            println!("[backend] started {} (pid {})", exe.display(), child.id());
            Some(child)
        }
        Err(error) => {
            eprintln!("[backend] failed to start {}: {error}", exe.display());
            None
        }
    }
}

/// Stop the backend this app started (never one it found already running).
pub fn stop(app: &AppHandle) {
    let Some(state) = app.try_state::<BackendProcess>() else {
        return;
    };
    let Ok(mut guard) = state.0.lock() else {
        return;
    };
    if let Some(mut child) = guard.take() {
        let _ = child.kill();
        let _ = child.wait();
        println!("[backend] stopped");
    }
}
