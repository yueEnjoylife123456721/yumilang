// 编辑器语法高亮：用 Rust 自己扫一遍 YumiLang 源码，不依赖浏览器组件
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use eframe::egui::{self, text::LayoutJob, Color32, FontId, TextFormat};

use crate::generated;

/// 浅色主题下代码要换成深色文字，其余配色也跟着换
static LIGHT_MODE: AtomicBool = AtomicBool::new(false);

/// 由编辑器切换主题时调用：true 表示当前是浅色背景
pub fn set_light(on: bool) {
    LIGHT_MODE.store(on, Ordering::Relaxed);
}

fn is_light() -> bool {
    LIGHT_MODE.load(Ordering::Relaxed)
}

/// 一套完整的代码配色
struct Palette {
    keyword: Color32,
    builtin: Color32,
    string: Color32,
    number: Color32,
    comment: Color32,
    op: Color32,
    text: Color32,
}

fn palette() -> Palette {
    if is_light() {
        Palette {
            keyword: Color32::from_rgb(0, 0, 210),
            builtin: Color32::from_rgb(121, 94, 38),
            string: Color32::from_rgb(163, 21, 21),
            number: Color32::from_rgb(9, 134, 88),
            comment: Color32::from_rgb(0, 128, 0),
            op: Color32::from_rgb(60, 60, 60),
            text: Color32::from_rgb(30, 30, 30),
        }
    } else {
        Palette {
            keyword: Color32::from_rgb(197, 134, 192),
            builtin: Color32::from_rgb(220, 220, 170),
            string: Color32::from_rgb(206, 145, 120),
            number: Color32::from_rgb(181, 206, 168),
            comment: Color32::from_rgb(106, 153, 85),
            op: Color32::from_rgb(150, 160, 180),
            text: Color32::from_rgb(212, 212, 212),
        }
    }
}

fn keywords() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| generated::KEYWORDS.iter().copied().collect())
}

fn builtins() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| generated::BUILTINS.iter().copied().collect())
}

fn is_ident_start(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_' || c == '$' || is_cjk(c)
}

fn is_ident_part(c: char) -> bool {
    is_ident_start(c) || c.is_ascii_digit()
}

fn is_cjk(c: char) -> bool {
    let cp = c as u32;
    (0x4e00..=0x9fff).contains(&cp) || (0x3400..=0x4dbf).contains(&cp) || (0xf900..=0xfaff).contains(&cp)
}

const QUOTES: [(char, char); 7] = [
    ('"', '"'),
    ('\'', '\''),
    ('“', '”'),
    ('‘', '’'),
    ('「', '」'),
    ('『', '』'),
    ('`', '`'),
];

fn quote_end(c: char) -> Option<char> {
    QUOTES.iter().find(|(open, _)| *open == c).map(|(_, close)| *close)
}

/// 把一段源码变成带颜色的 LayoutJob
pub fn build_job(text: &str, size: f32) -> LayoutJob {
    let mut job = LayoutJob::default();
    job.wrap.max_width = f32::INFINITY;
    let font = FontId::monospace(size);
    let pal = palette();
    let push = |job: &mut LayoutJob, s: &str, color: Color32| {
        if s.is_empty() {
            return;
        }
        job.append(
            s,
            0.0,
            TextFormat {
                font_id: font.clone(),
                color,
                ..Default::default()
            },
        );
    };

    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        // 注释：到行尾
        if c == '#' {
            let start = i;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            push(&mut job, &chars[start..i].iter().collect::<String>(), pal.comment);
            continue;
        }
        // 文本
        if let Some(close) = quote_end(c) {
            let start = i;
            i += 1;
            while i < chars.len() {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    i += 2;
                    continue;
                }
                if chars[i] == close {
                    i += 1;
                    break;
                }
                if chars[i] == '\n' {
                    break;
                }
                i += 1;
            }
            push(&mut job, &chars[start..i].iter().collect::<String>(), pal.string);
            continue;
        }
        // 数字
        if c.is_ascii_digit() {
            let start = i;
            while i < chars.len()
                && (chars[i].is_ascii_digit() || chars[i] == '.' || chars[i] == '_')
            {
                i += 1;
            }
            push(&mut job, &chars[start..i].iter().collect::<String>(), pal.number);
            continue;
        }
        // 标识符 / 关键字
        if is_ident_start(c) {
            let start = i;
            while i < chars.len() && is_ident_part(chars[i]) {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            // 中文无空格写法：若x>3 —— 把前缀关键字单独染色
            if let Some((kw_len, color)) = match_prefix(&word) {
                if kw_len < word.chars().count() {
                    let kw: String = word.chars().take(kw_len).collect();
                    let rest: String = word.chars().skip(kw_len).collect();
                    push(&mut job, &kw, color);
                    push(&mut job, &rest, pal.text);
                    continue;
                }
            }
            let color = if keywords().contains(word.as_str()) {
                pal.keyword
            } else if builtins().contains(word.as_str()) {
                pal.builtin
            } else {
                pal.text
            };
            push(&mut job, &word, color);
            continue;
        }
        // 其它符号
        if "+-*/%=<>!&|?:,.;()[]{}".contains(c) {
            push(&mut job, &c.to_string(), pal.op);
        } else {
            push(&mut job, &c.to_string(), pal.text);
        }
        i += 1;
    }
    job
}

/// 判断一个词是否以关键字开头（如「若x」里的「若」）
fn match_prefix(word: &str) -> Option<(usize, Color32)> {
    let chars: Vec<char> = word.chars().collect();
    if chars.len() < 2 || !is_cjk(chars[0]) {
        return None;
    }
    let mut best: Option<(usize, Color32)> = None;
    let kw_color = palette().keyword;
    for len in 1..chars.len() {
        let prefix: String = chars[..len].iter().collect();
        if keywords().contains(prefix.as_str()) {
            best = Some((len, kw_color));
        }
    }
    best
}

/// 带缓存的排版回调，交给 TextEdit 使用
#[derive(Default)]
pub struct Highlighter {
    cache_key: u64,
    cache: Option<Arc<egui::Galley>>,
    font_size: f32,
    /// 缓存对应的配色模式，切换主题后强制重排
    cache_light: bool,
}

impl Highlighter {
    pub fn new(font_size: f32) -> Self {
        Highlighter {
            cache_key: 0,
            cache: None,
            font_size,
            cache_light: is_light(),
        }
    }

    pub fn layout(&mut self, ui: &egui::Ui, text: &str, wrap_width: f32) -> Arc<egui::Galley> {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        text.hash(&mut hasher);
        wrap_width.to_bits().hash(&mut hasher);
        is_light().hash(&mut hasher);
        let key = hasher.finish();
        if key != self.cache_key || self.cache.is_none() || self.cache_light != is_light() {
            let mut job = build_job(text, self.font_size);
            job.wrap.max_width = wrap_width;
            self.cache = Some(ui.painter().layout_job(job));
            self.cache_key = key;
            self.cache_light = is_light();
        }
        self.cache.clone().unwrap()
    }
}
