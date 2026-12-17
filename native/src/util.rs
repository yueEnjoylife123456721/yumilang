// 杂项小工具：数字转文本、颜色解析、路径美化
use eframe::egui::Color32;

/// 与 JS 的 String(number) 保持一致：整数不带小数点
pub fn num_to_string(n: f64) -> String {
    if !n.is_finite() {
        return if n.is_nan() {
            "NaN".to_string()
        } else if n > 0.0 {
            "Infinity".to_string()
        } else {
            "-Infinity".to_string()
        };
    }
    if n == n.trunc() && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        let s = format!("{}", n);
        s
    }
}

/// 支持 #rrggbb / #rgb / 常用颜色名
pub fn parse_color(text: &str, fallback: Option<Color32>) -> Option<Color32> {
    let s = text.trim();
    if s.is_empty() {
        return fallback;
    }
    let lower = s.to_ascii_lowercase();
    match lower.as_str() {
        "红" | "red" => return Some(Color32::from_rgb(220, 60, 60)),
        "绿" | "green" => return Some(Color32::from_rgb(60, 170, 90)),
        "蓝" | "blue" => return Some(Color32::from_rgb(60, 110, 220)),
        "黄" | "yellow" => return Some(Color32::from_rgb(230, 200, 60)),
        "橙" | "orange" => return Some(Color32::from_rgb(235, 150, 60)),
        "紫" | "purple" => return Some(Color32::from_rgb(150, 90, 200)),
        "黑" | "black" => return Some(Color32::from_rgb(20, 20, 20)),
        "白" | "white" => return Some(Color32::from_rgb(250, 250, 250)),
        "灰" | "gray" | "grey" => return Some(Color32::from_rgb(130, 130, 130)),
        _ => {}
    }
    let hex = lower.strip_prefix('#').unwrap_or(&lower);
    let digits: Vec<u8> = hex
        .chars()
        .filter_map(|c| c.to_digit(16).map(|d| d as u8))
        .collect();
    if hex.len() != digits.len() {
        return fallback;
    }
    match digits.len() {
        3 => Some(Color32::from_rgb(digits[0] * 17, digits[1] * 17, digits[2] * 17)),
        6 => Some(Color32::from_rgb(
            digits[0] * 16 + digits[1],
            digits[2] * 16 + digits[3],
            digits[4] * 16 + digits[5],
        )),
        8 => Some(Color32::from_rgba_unmultiplied(
            digits[0] * 16 + digits[1],
            digits[2] * 16 + digits[3],
            digits[4] * 16 + digits[5],
            digits[6] * 16 + digits[7],
        )),
        _ => fallback,
    }
}
