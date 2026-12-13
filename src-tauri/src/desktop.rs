//! The native "Quit" role bypasses the WebView's close handler on macOS.
//! Route the menu and its accelerator through the normal, cancellable close flow.
use std::{path::PathBuf, sync::Mutex};
use tauri::{
    menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    AppHandle, Emitter, Manager, Wry,
};

#[derive(Default)]
pub struct Incoming(Mutex<Vec<PathBuf>>);
#[tauri::command]
pub fn take_documents(incoming: tauri::State<'_, Incoming>) -> Vec<PathBuf> {
    incoming
        .0
        .lock()
        .map(|mut queue| std::mem::take(&mut *queue))
        .unwrap_or_default()
}
pub fn documents(app: &AppHandle, paths: impl Iterator<Item = PathBuf>) {
    if app.state::<crate::cli::Launch>().0.is_some() {
        return;
    }
    let state = app.state::<Incoming>();
    if let Ok(mut queue) = state.0.lock() {
        for path in
            paths.filter(|path| crate::engine::extension(path) == "fferry" && path.is_file())
        {
            if !queue.contains(&path) {
                queue.push(path);
            }
        }
    }
    let _ = app.emit("frameferry-documents", ());
}
pub fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let command = |id: &str, text: &str, key: &str| {
        MenuItemBuilder::with_id(id, text)
            .accelerator(key)
            .build(app)
    };
    let quit = command("quit", "退出帧渡", "CmdOrCtrl+Q")?;
    #[cfg(target_os = "macos")]
    let brand = SubmenuBuilder::new(app, "帧渡")
        .about_with_text("关于帧渡", None)
        .separator()
        .hide_with_text("隐藏帧渡")
        .hide_others_with_text("隐藏其他")
        .show_all_with_text("全部显示")
        .separator()
        .item(&quit)
        .build()?;
    let file = SubmenuBuilder::new(app, "文件")
        .item(&command("new", "新建工程…", "CmdOrCtrl+N")?)
        .item(&command("open", "打开工程…", "CmdOrCtrl+O")?)
        .text("recent", "最近使用…")
        .text("restore", "恢复未保存工程…")
        .separator()
        .item(&command("save", "保存", "CmdOrCtrl+S")?)
        .item(&command("save-as", "另存为…", "CmdOrCtrl+Shift+S")?)
        .separator()
        .item(&command("import", "导入素材…", "CmdOrCtrl+I")?)
        .item(&command("export", "导出视频…", "CmdOrCtrl+E")?)
        .separator()
        .close_window_with_text("关闭窗口");
    #[cfg(not(target_os = "macos"))]
    let file = file.item(&quit);
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo_with_text("撤销")
        .redo_with_text("重做")
        .separator()
        .cut_with_text("剪切")
        .copy_with_text("复制")
        .paste_with_text("粘贴")
        .select_all_with_text("全选")
        .build()?;
    let view = SubmenuBuilder::new(app, "显示")
        .text("cinema", "切换放大监看")
        .text("fit", "适配全片");
    #[cfg(target_os = "macos")]
    let view = view.separator().fullscreen_with_text("进入或退出全屏幕");
    let window = SubmenuBuilder::with_id(app, tauri::menu::WINDOW_SUBMENU_ID, "窗口")
        .minimize_with_text("最小化")
        .maximize_with_text("缩放")
        .build()?;
    let help = SubmenuBuilder::with_id(app, tauri::menu::HELP_SUBMENU_ID, "帮助")
        .text("shortcuts", "键盘快捷键")
        .build()?;
    let builder = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    let builder = builder.item(&brand);
    builder
        .item(&file.build()?)
        .item(&edit)
        .item(&view.build()?)
        .item(&window)
        .item(&help)
        .build()
}
pub fn handle_menu(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let key = event.id().as_ref();
    if key == "quit" {
        let _ = window.close();
    } else {
        let _ = window.emit("frameferry-menu", key);
    }
}
