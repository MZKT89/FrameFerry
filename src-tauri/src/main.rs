#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod analysis;
mod audio;
mod cli;
mod color;
mod decode;
mod desktop;
mod engine;
mod export;
mod frames;
mod mix;
mod projects;
mod proxy;
mod schedule;
mod silence;
mod speech;
mod subtitles;
use tauri::{Emitter, Manager};

fn main() {
    let launch = cli::launch();
    let background = launch.0.as_ref().is_some_and(|r| r.background);
    let mut context = tauri::generate_context!();
    if background {
        // Apply before creating the window, so the first show can't briefly
        // become key or cover the user's foreground application.
        for window in &mut context.config_mut().app.windows {
            window.focus = false;
            window.focusable = false;
            window.always_on_bottom = true;
            window.skip_taskbar = true;
            window.background_throttling =
                Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
        }
    }
    // In particular on macOS, presenting the window before Wry attaches
    // its WebView can race the initial AppKit appearance pass. Queue the
    // first show on the event loop only once the document has loaded.
    let (loaded, ready) = std::sync::mpsc::sync_channel(1);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!background);
    builder
        .manage(launch)
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            if background {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            speech::models::configure(app.handle());
            let window = app
                .get_webview_window("main")
                .ok_or("工作台窗口初始化失败")?;
            if background {
                #[cfg(target_os = "macos")]
                window.set_ignore_cursor_events(true)?;
                window.on_window_event(|event| {
                    if matches!(event, tauri::WindowEvent::Focused(true)) {
                        eprintln!("FrameFerry unexpected background focus");
                    }
                });
            }
            std::thread::Builder::new()
                .name("editor-startup".into())
                .spawn(move || {
                    let slow = ready
                        .recv_timeout(std::time::Duration::from_secs(10))
                        .is_err();
                    if slow {
                        let _ = window.set_title("帧渡 FrameFerry · 加载较慢，请等待或重新打开");
                    }
                    if window.show().is_err() {
                        eprintln!("无法显示工作台窗口");
                        return;
                    }
                    if !background {
                        let _ = window.set_focus();
                    }
                    if slow && ready.recv().is_ok() {
                        let _ = window.set_title("帧渡 FrameFerry");
                    }
                })?;
            Ok(())
        })
        .on_page_load(move |view, payload| {
            if view.label() == "main"
                && payload.url().scheme() != "about"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
            {
                let _ = loaded.try_send(());
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .menu(desktop::menu)
        .on_menu_event(desktop::handle_menu)
        .manage(desktop::Incoming::default())
        .manage(proxy::Proxies::default())
        .manage(silence::Scans::default())
        .manage(speech::Jobs::default())
        .manage(decode::Decoders::default())
        .manage(export::Jobs::default())
        .invoke_handler(tauri::generate_handler![
            proxy::preview_catalog,
            proxy::build_preview,
            proxy::cancel_preview,
            decode::video_chunk,
            decode::decode_frame,
            decode::release_decoder,
            analysis::analyze_media,
            silence::check_audio_source,
            silence::scan_silence,
            silence::cancel_silence,
            speech::models::speech_models,
            speech::models::attach_speech_model,
            speech::models::forget_speech_model,
            speech::cancel_speech,
            speech::timeline::transcribe_speech,
            audio::audio_window,
            engine::capabilities,
            engine::probe_media,
            engine::sample_paths,
            desktop::take_documents,
            cli::export_request,
            cli::finish_export_request,
            subtitles::read_subtitles,
            subtitles::write_subtitles,
            projects::read_project,
            projects::write_project,
            projects::save_recovery,
            projects::load_recovery,
            projects::recovery_list,
            projects::find_assets,
            frames::supply_frame,
            export::render_movie,
            export::inspect_output,
            export::cancel_job,
            export::show_movie
        ])
        .build(context)
        .expect("FrameFerry 无法初始化本机工作台")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => desktop::documents(
                app,
                urls.into_iter().filter_map(|url| url.to_file_path().ok()),
            ),
            #[cfg(not(target_os = "macos"))]
            tauri::RunEvent::Ready if app.state::<cli::Launch>().0.is_none() => desktop::documents(
                app,
                std::env::args_os().skip(1).map(std::path::PathBuf::from),
            ),
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                if let Some(window) = app.get_webview_window("main") {
                    api.prevent_exit();
                    let _ = window.emit("frameferry-quit", ());
                }
            }
            tauri::RunEvent::Exit => {
                app.state::<proxy::Proxies>().cancel(None);
                app.state::<silence::Scans>().cancel(None);
                app.state::<speech::Jobs>().cancel(None);
                app.state::<export::Jobs>().stop_all();
                app.state::<decode::Decoders>().close(None);
            }
            _ => (),
        });
}
