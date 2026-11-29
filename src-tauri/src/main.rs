#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::http::{Method, Response, StatusCode};
use tauri::{Manager, State};

struct AppState {
    saved_output_paths: Mutex<HashSet<PathBuf>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenPortraitResult {
    cancelled: bool,
    name: Option<String>,
    mime_type: Option<String>,
    data_base64: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavePrintResult {
    cancelled: bool,
    file_path: Option<String>,
}

fn guess_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("wasm") => "application/wasm",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("task") | Some("onnx") | Some("bin") => "application/octet-stream",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("css") => "text/css; charset=utf-8",
        Some("html") => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn resolve_models_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join("offline-models");
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            let candidate = parent.join("offline-models");
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
    }
    let dev_candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("offline-models");
    if dev_candidate.is_dir() {
        return Some(dev_candidate);
    }
    None
}

fn safe_resolve_within(base: &Path, request_path: &str) -> Option<PathBuf> {
    let trimmed = request_path.trim_start_matches('/');
    let mut joined = base.to_path_buf();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => joined.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    let canonical_base = fs::canonicalize(base).ok()?;
    let canonical_target = fs::canonicalize(&joined).ok()?;
    if canonical_target.starts_with(&canonical_base) && canonical_target.is_file() {
        Some(canonical_target)
    } else {
        None
    }
}

fn build_cors_response(status: StatusCode, content_type: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Content-Length", body.len().to_string())
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        .header("Access-Control-Allow-Headers", "*")
        .header("Cross-Origin-Opener-Policy", "same-origin")
        .header("Cross-Origin-Embedder-Policy", "require-corp")
        .header("Cross-Origin-Resource-Policy", "cross-origin")
        .header("Cache-Control", "public, max-age=86400, immutable")
        .body(body)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

#[tauri::command]
async fn open_portrait_dialog() -> Result<OpenPortraitResult, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("Select Portrait Photo")
        .add_filter("Portrait Images", &["jpg", "jpeg", "png", "webp"])
        .pick_file()
        .await;

    let Some(handle) = picked else {
        return Ok(OpenPortraitResult {
            cancelled: true,
            name: None,
            mime_type: None,
            data_base64: None,
        });
    };

    let path = handle.path().to_path_buf();
    let bytes = fs::read(&path).map_err(|e| format!("Failed to read portrait file: {e}"))?;
    let name = handle.file_name();
    let mime = match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => "image/jpeg",
    };

    Ok(OpenPortraitResult {
        cancelled: false,
        name: Some(name),
        mime_type: Some(mime.to_string()),
        data_base64: Some(BASE64.encode(&bytes)),
    })
}

#[tauri::command]
async fn save_print_dialog(
    state: State<'_, AppState>,
    suggested_name: String,
    data_base64: String,
) -> Result<SavePrintResult, String> {
    let safe_name = Path::new(&suggested_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("VisaReady.jpg")
        .to_string();

    let picked = rfd::AsyncFileDialog::new()
        .set_title("Save U.S. Visa Photo Print Sheet (600 DPI)")
        .set_file_name(&safe_name)
        .add_filter("JPEG Image (600 DPI)", &["jpg", "jpeg"])
        .save_file()
        .await;

    let Some(handle) = picked else {
        return Ok(SavePrintResult {
            cancelled: true,
            file_path: None,
        });
    };

    let bytes = BASE64
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("Invalid image buffer: {e}"))?;
    let path = handle.path().to_path_buf();
    fs::write(&path, &bytes).map_err(|e| format!("Failed to save 600 DPI print: {e}"))?;

    if let Ok(canonical) = fs::canonicalize(&path) {
        if let Ok(mut guard) = state.saved_output_paths.lock() {
            guard.insert(canonical);
        }
    }

    Ok(SavePrintResult {
        cancelled: false,
        file_path: Some(path.to_string_lossy().to_string()),
    })
}

#[tauri::command]
fn open_in_explorer(state: State<'_, AppState>, file_path: String) -> bool {
    let Ok(canonical) = fs::canonicalize(&file_path) else {
        return false;
    };
    let is_allowed = state
        .saved_output_paths
        .lock()
        .map(|guard| guard.contains(&canonical))
        .unwrap_or(false);
    if !is_allowed || !canonical.is_file() {
        return false;
    }

    #[cfg(target_os = "windows")]
    {
        let select_arg = format!("/select,{}", canonical.to_string_lossy());
        return std::process::Command::new("explorer.exe")
            .arg(select_arg)
            .spawn()
            .is_ok();
    }

    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

fn main() {
    tauri::Builder::default()
        .manage(AppState {
            saved_output_paths: Mutex::new(HashSet::new()),
        })
        .register_uri_scheme_protocol("models", |ctx, request| {
            if *request.method() == Method::OPTIONS {
                return build_cors_response(StatusCode::NO_CONTENT, "text/plain", Vec::new());
            }

            let Some(models_dir) = resolve_models_dir(ctx.app_handle()) else {
                return build_cors_response(
                    StatusCode::NOT_FOUND,
                    "text/plain; charset=utf-8",
                    b"Offline models directory not found".to_vec(),
                );
            };

            let req_path = request.uri().path();
            let Some(target) = safe_resolve_within(&models_dir, req_path) else {
                return build_cors_response(
                    StatusCode::NOT_FOUND,
                    "text/plain; charset=utf-8",
                    b"Model asset not found".to_vec(),
                );
            };

            match fs::read(&target) {
                Ok(bytes) => {
                    let mime = guess_mime(&target);
                    let body = if *request.method() == Method::HEAD {
                        Vec::new()
                    } else {
                        bytes
                    };
                    build_cors_response(StatusCode::OK, mime, body)
                }
                Err(_) => build_cors_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "text/plain; charset=utf-8",
                    b"Failed to read offline model asset".to_vec(),
                ),
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_portrait_dialog,
            save_print_dialog,
            open_in_explorer
        ])
        .run(tauri::generate_context!())
        .expect("error while running US Visa Photo Automator");
}
