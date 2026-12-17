// 中文字体加载：从系统里找一款中文字体喂给 egui（不打包字体，保持可执行文件小巧）
use std::sync::Arc;

use eframe::egui::{self, FontData, FontDefinitions, FontFamily};

const CANDIDATES: &[&str] = &[
    // Linux
    "/usr/share/fonts/opentype/noto-cjk-otf/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/opentype/noto-cjk-otf/NotoSansCJKsc-Medium.otf",
    "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/truetype/arphic/uming.ttc",
    // macOS
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
    // Windows
    "C:\\Windows\\Fonts\\msyh.ttc",
    "C:\\Windows\\Fonts\\msyh.ttf",
    "C:\\Windows\\Fonts\\simhei.ttf",
    "C:\\Windows\\Fonts\\simsun.ttc",
    "C:\\Windows\\Fonts\\Deng.ttf",
];

fn read_font() -> Option<(String, Vec<u8>)> {
    if let Ok(path) = std::env::var("YUMI_FONT") {
        if let Ok(bytes) = std::fs::read(&path) {
            return Some((path, bytes));
        }
    }
    for path in CANDIDATES {
        if let Ok(bytes) = std::fs::read(path) {
            return Some((path.to_string(), bytes));
        }
    }
    load_via_fontconfig()
}

/// Linux 上兜底：问一下 fontconfig 当前中文默认字体是哪个
fn load_via_fontconfig() -> Option<(String, Vec<u8>)> {
    let out = std::process::Command::new("fc-match")
        .args(["-f", "%{file}", ":lang=zh"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if path.is_empty() {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    Some((path, bytes))
}

/// 安装中文字体；返回实际使用的字体路径
pub fn install(ctx: &egui::Context) -> Option<String> {
    if std::env::var_os("YUMI_NO_FONT").is_some() {
        return None;
    }
    let (path, bytes) = read_font()?;
    let mut fonts = FontDefinitions::default();
    fonts
        .font_data
        .insert("yumi-cjk".to_string(), Arc::new(FontData::from_owned(bytes)));

    for family in [FontFamily::Proportional, FontFamily::Monospace] {
        let list = fonts.families.entry(family).or_default();
        if !list.iter().any(|n| n == "yumi-cjk") {
            list.push("yumi-cjk".to_string());
        }
    }
    ctx.set_fonts(fonts);
    Some(path)
}
