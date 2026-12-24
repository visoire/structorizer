// SPDX-License-Identifier: GPL-3.0-or-later
// Desktop window around the web build (main/web/dist). The page works as in a browser; this file
// only adds what a browser would do itself: saving downloads, opening web links, and files passed
// by a double click. The page cannot call any of these functions.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Diagram files to hand to the page once it is loaded.
#[derive(Default)]
struct Pending(Mutex<PendingFiles>);

#[derive(Default)]
struct PendingFiles {
    loaded: bool,
    files: Vec<PathBuf>,
}

fn is_diagram(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| ["nsd", "arr", "arrz"].contains(&e.to_ascii_lowercase().as_str()))
}

/// The pages of the program itself: tauri://localhost, on Windows http(s)://tauri.localhost.
fn is_own_page(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        // blob: and data: carry downloads, about:blank the print preview
        "blob" | "data" | "about" => true,
        _ => false,
    }
}

/// "sort.nsd", "sort (1).nsd" ...: a download never replaces an existing file.
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let name = Path::new(name).file_name().unwrap_or_default();
    let name = Path::new(if name.is_empty() { "diagram".as_ref() } else { name });
    let stem = name.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = name.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut path = dir.join(name);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    path
}

/// Queues the files in the page, where main/web/src/ui/nativeBridge.ts picks them up.
fn send_files(window: &WebviewWindow, files: Vec<PathBuf>) {
    let list: Vec<_> = files
        .iter()
        .filter_map(|p| match std::fs::read(p) {
            Ok(bytes) => Some(serde_json::json!({
                "name": p.file_name().unwrap_or_default().to_string_lossy(),
                "base64": STANDARD.encode(bytes),
            })),
            Err(e) => {
                eprintln!("{}: {e}", p.display());
                None
            }
        })
        .collect();
    if list.is_empty() {
        return;
    }
    let json = serde_json::Value::Array(list);
    let _ = window.eval(format!(
        "(window.__structorizerOpen ??= []).push(...{json}); window.dispatchEvent(new Event('structorizer:open'));"
    ));
}

fn open_files(app: &tauri::AppHandle, files: Vec<PathBuf>) {
    let files: Vec<_> = files.into_iter().filter(|p| is_diagram(p)).collect();
    let state = app.state::<Pending>();
    let mut pending = state.0.lock().unwrap();
    match app.get_webview_window("main") {
        Some(window) if pending.loaded => send_files(&window, files),
        _ => pending.files.extend(files),
    }
}

fn main() {
    let app = tauri::Builder::default()
        .manage(Pending::default())
        .setup(|app| {
            let downloads = app.path().download_dir().or_else(|_| app.path().home_dir())?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Structorizer")
                .inner_size(1280.0, 860.0)
                .min_inner_size(480.0, 400.0)
                // the page handles dropped .nsd files itself
                .disable_drag_drop_handler()
                .enable_clipboard_access()
                .on_navigation(is_own_page)
                .on_new_window(|url, _| {
                    if is_own_page(&url) {
                        return NewWindowResponse::Allow; // documentation page
                    }
                    if url.scheme() == "https" {
                        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .on_download(move |_, event| {
                    if let DownloadEvent::Requested { destination, .. } = event {
                        let name = destination.file_name().unwrap_or_default().to_string_lossy().into_owned();
                        *destination = free_path(&downloads, &name);
                    }
                    true
                })
                .on_page_load(|window, payload| {
                    if payload.event() == PageLoadEvent::Finished {
                        let files = {
                            let state = window.state::<Pending>();
                            let mut pending = state.0.lock().unwrap();
                            pending.loaded = true;
                            std::mem::take(&mut pending.files)
                        };
                        send_files(&window, files);
                    }
                })
                .build()?;
            // Windows and Linux pass double-clicked files as arguments
            open_files(app.handle(), std::env::args_os().skip(1).map(PathBuf::from).collect());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Structorizer could not start");

    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            open_files(_app, urls.iter().filter_map(|u| u.to_file_path().ok()).collect());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_own_pages_open_in_the_window() {
        let own = |s: &str| is_own_page(&Url::parse(s).unwrap());
        assert!(own("tauri://localhost/index.html"));
        assert!(own("http://tauri.localhost/docs/"));
        assert!(!own("https://example.org/"));
        assert!(!own("file:///etc/passwd"));
    }

    #[test]
    fn downloads_stay_in_the_folder_and_replace_nothing() {
        let dir = std::env::temp_dir().join(format!("structorizer-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(free_path(&dir, "../../sort.nsd"), dir.join("sort.nsd"));
        std::fs::write(dir.join("sort.nsd"), "x").unwrap();
        assert_eq!(free_path(&dir, "sort.nsd"), dir.join("sort (1).nsd"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn diagram_files_are_recognised() {
        assert!(is_diagram(Path::new("a/B.NSD")));
        assert!(!is_diagram(Path::new("notes.txt")));
    }
}
