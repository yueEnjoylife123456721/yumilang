// 程序窗口里控件的存储与绘制（全部用 egui 原生绘制，不依赖任何浏览器/HTML）
use std::collections::HashMap;

use eframe::egui::{self, Color32, RichText, Ui};
use serde_json::Value;

use crate::bridge::{Kind, Props, Val};
use crate::util::{num_to_string, parse_color};

pub enum CanvasOp {
    Line(f32, f32, f32, f32, Option<Color32>, f32),
    Rect(f32, f32, f32, f32, Option<Color32>, Option<Color32>),
    Circle(f32, f32, f32, Option<Color32>, Option<Color32>),
    Text(f32, f32, String, f32, Option<Color32>),
}

pub struct Widget {
    pub id: u64,
    pub kind: Kind,
    pub parent: u64,
    pub props: Props,
    pub children: Vec<u64>,
    pub events: HashMap<String, String>,
    pub canvas: Vec<CanvasOp>,
    pub focus: bool,
}

pub struct Win {
    pub id: u64,
    pub title: String,
    pub width: f32,
    pub height: f32,
    /// 用户点了窗口关闭按钮
    pub close_requested: bool,
}

#[derive(Default)]
pub struct Store {
    pub widgets: HashMap<u64, Widget>,
    pub windows: Vec<Win>,
}

impl Store {
    pub fn add_window(&mut self, id: u64, props: &Props) -> u64 {
        let win = Win {
            id,
            title: if props.title.is_empty() {
                "YumiLang".to_string()
            } else {
                props.title.clone()
            },
            width: props.width.unwrap_or(640.0),
            height: props.height.unwrap_or(460.0),
            close_requested: false,
        };
        self.widgets.insert(
            id,
            Widget {
                id,
                kind: Kind::Window,
                parent: 0,
                props: props.clone(),
                children: Vec::new(),
                events: HashMap::new(),
                canvas: Vec::new(),
                focus: false,
            },
        );
        let id = win.id;
        self.windows.push(win);
        id
    }

    /// 默认可用的父容器：最近创建的那个窗口
    pub fn default_parent(&self) -> u64 {
        self.windows.last().map(|w| w.id).unwrap_or(0)
    }

    pub fn remove_window(&mut self, id: u64) {
        self.windows.retain(|w| w.id != id);
        let ids: Vec<u64> = self
            .widgets
            .values()
            .filter(|w| self.belongs_to(w.id, id))
            .map(|w| w.id)
            .collect();
        for i in ids {
            self.widgets.remove(&i);
        }
    }

    fn belongs_to(&self, widget: u64, window: u64) -> bool {
        let mut cur = widget;
        for _ in 0..256 {
            if cur == window {
                return true;
            }
            match self.widgets.get(&cur) {
                Some(w) if w.parent != 0 => cur = w.parent,
                _ => return false,
            }
        }
        false
    }
}

/// 收集将要发回 JS 的事件（token, 值）
pub type Events = Vec<(String, Val)>;

fn emit(events: &mut Events, widget: &Widget, name: &str, value: Val) {
    if let Some(token) = widget.events.get(name) {
        events.push((token.clone(), value));
    }
}

fn font_size(base: f32, props: &Props) -> f32 {
    if props.fontsize > 0.0 {
        props.fontsize
    } else {
        base
    }
}

/// 画一个控件（会临时从表里取出，画完放回，避免借用冲突）
pub fn draw(ui: &mut Ui, store: &mut Store, id: u64, events: &mut Events) {
    let Some(mut w) = store.widgets.remove(&id) else {
        return;
    };
    if !w.props.visible {
        store.widgets.insert(id, w);
        return;
    }

    let enabled = w.props.enabled;
    let children = w.children.clone();
    let fg = w.props.color.clone().as_deref().and_then(|c| parse_color(c, None));

    match w.kind {
        Kind::Window => {
            for child in &children {
                draw(ui, store, *child, events);
            }
        }
        Kind::Label => {
            let mut text = RichText::new(&w.props.text).size(font_size(15.0, &w.props));
            if let Some(c) = fg {
                text = text.color(c);
            }
            let resp = ui.add(egui::Label::new(text).wrap().sense(egui::Sense::click()));
            if resp.clicked() {
                emit(events, &w, "click", Val::Null);
            }
            if resp.double_clicked() {
                emit(events, &w, "double", Val::Null);
            }
        }
        Kind::Button => {
            let text = RichText::new(&w.props.text).size(font_size(15.0, &w.props));
            let button = ui.add_enabled(enabled, egui::Button::new(text).min_size(egui::vec2(72.0, 28.0)));
            if button.clicked() {
                emit(events, &w, "click", Val::Null);
            }
            if button.double_clicked() {
                emit(events, &w, "double", Val::Null);
            }
        }
        Kind::Entry => {
            let text_color = fg.unwrap_or_else(|| ui.visuals().text_color());
            let size = font_size(15.0, &w.props);
            let edit = egui::TextEdit::singleline(&mut w.props.text)
                .text_color(text_color)
                .desired_width(f32::INFINITY)
                .font(egui::FontId::proportional(size));
            let resp = ui.add_enabled(enabled, edit);
            if w.focus {
                resp.request_focus();
                w.focus = false;
            }
            if resp.changed() {
                emit(events, &w, "input", Val::Str(w.props.text.clone()));
            }
        }
        Kind::Textarea => {
            let text_color = fg.unwrap_or_else(|| ui.visuals().text_color());
            let rows = ((w.props.height.unwrap_or(120.0) / 18.0) as usize).clamp(2, 40);
            let size = font_size(15.0, &w.props);
            let edit = egui::TextEdit::multiline(&mut w.props.text)
                .text_color(text_color)
                .desired_width(f32::INFINITY)
                .desired_rows(rows)
                .font(egui::FontId::proportional(size));
            let resp = ui.add_enabled(enabled, edit);
            if w.focus {
                resp.request_focus();
                w.focus = false;
            }
            if resp.changed() {
                emit(events, &w, "input", Val::Str(w.props.text.clone()));
            }
        }
        Kind::Select => {
            let idx = (w.props.value as usize).min(w.props.values.len().saturating_sub(1));
            let current = w.props.values.get(idx).cloned().unwrap_or_default();
            let mut chosen = None;
            egui::ComboBox::from_id_salt(("yumi-select", id))
                .selected_text(RichText::new(current).size(font_size(15.0, &w.props)))
                .show_ui(ui, |ui| {
                    for (i, item) in w.props.values.iter().enumerate() {
                        let picked = idx == i;
                        if ui.selectable_label(picked, item).clicked() {
                            chosen = Some(i);
                        }
                    }
                });
            if let Some(i) = chosen {
                w.props.value = i as f64;
                let value = w.props.values.get(i).cloned().unwrap_or_default();
                emit(events, &w, "select", Val::Str(value));
            }
        }
        Kind::Checkbox => {
            let text = RichText::new(&w.props.text).size(font_size(15.0, &w.props));
            let resp = ui.add_enabled(enabled, egui::Checkbox::new(&mut w.props.checked, text));
            if resp.changed() {
                emit(events, &w, "change", Val::Bool(w.props.checked));
            }
        }
        Kind::Slider => {
            let resp = ui.add_enabled(
                enabled,
                egui::Slider::new(&mut w.props.value, w.props.min..=w.props.max)
                    .show_value(true)
                    .trailing_fill(true),
            );
            if resp.changed() {
                emit(events, &w, "change", Val::Num(w.props.value));
            }
        }
        Kind::Progress => {
            let span = if w.props.max > w.props.min {
                w.props.max - w.props.min
            } else {
                100.0
            };
            let ratio = ((w.props.value - w.props.min) / span).clamp(0.0, 1.0) as f32;
            ui.add(egui::ProgressBar::new(ratio).desired_width(w.props.width.unwrap_or(220.0)).show_percentage());
        }
        Kind::Row => {
            ui.horizontal_wrapped(|ui| {
                for child in &children {
                    draw(ui, store, *child, events);
                }
            });
        }
        Kind::Column => {
            ui.vertical(|ui| {
                for child in &children {
                    draw(ui, store, *child, events);
                }
            });
        }
        Kind::Separator => {
            ui.separator();
        }
        Kind::Canvas => {
            let width = w.props.width.unwrap_or(380.0);
            let height = w.props.height.unwrap_or(260.0);
            let (rect, resp) =
                ui.allocate_exact_size(egui::vec2(width, height), egui::Sense::click());
            let bg = w
                .props
                .background
                .as_deref()
                .and_then(|c| parse_color(c, None))
                .unwrap_or(Color32::WHITE);
            let painter = ui.painter_at(rect);
            painter.rect_filled(rect, 4.0, bg);
            painter.rect_stroke(
                rect,
                4.0,
                egui::Stroke::new(1.0, Color32::from_rgb(200, 205, 215)),
                egui::StrokeKind::Inside,
            );
            let origin = rect.min.to_vec2();
            for op in &w.canvas {
                match op {
                    CanvasOp::Line(x1, y1, x2, y2, color, width) => {
                        painter.line_segment(
                            [
                                egui::pos2(origin.x + x1, origin.y + y1),
                                egui::pos2(origin.x + x2, origin.y + y2),
                            ],
                            egui::Stroke::new(*width, color.unwrap_or(Color32::from_rgb(29, 36, 54))),
                        );
                    }
                    CanvasOp::Rect(x, y, rw, rh, outline, fill) => {
                        let r = egui::Rect::from_min_size(
                            egui::pos2(origin.x + x, origin.y + y),
                            egui::vec2(*rw, *rh),
                        );
                        if let Some(fill) = fill {
                            painter.rect_filled(r, 0.0, *fill);
                        }
                        painter.rect_stroke(
                            r,
                            0.0,
                            egui::Stroke::new(2.0, outline.unwrap_or(Color32::from_rgb(29, 36, 54))),
                            egui::StrokeKind::Inside,
                        );
                    }
                    CanvasOp::Circle(x, y, radius, outline, fill) => {
                        let center = egui::pos2(origin.x + x, origin.y + y);
                        if let Some(fill) = fill {
                            painter.circle_filled(center, *radius, *fill);
                        }
                        painter.circle_stroke(
                            center,
                            *radius,
                            egui::Stroke::new(2.0, outline.unwrap_or(Color32::from_rgb(29, 36, 54))),
                        );
                    }
                    CanvasOp::Text(x, y, text, size, color) => {
                        painter.text(
                            egui::pos2(origin.x + x, origin.y + y),
                            egui::Align2::LEFT_TOP,
                            text,
                            egui::FontId::proportional(*size),
                            color.unwrap_or(Color32::from_rgb(29, 36, 54)),
                        );
                    }
                }
            }
            if resp.clicked() {
                let pos = resp.interact_pointer_pos().unwrap_or(rect.min);
                let mut map = serde_json::Map::new();
                map.insert("x".into(), Value::from((pos.x - rect.min.x) as f64));
                map.insert("y".into(), Value::from((pos.y - rect.min.y) as f64));
                emit(events, &w, "click", Val::Str(Value::Object(map).to_string()));
            }
            if resp.double_clicked() {
                let pos = resp.interact_pointer_pos().unwrap_or(rect.min);
                let mut map = serde_json::Map::new();
                map.insert("x".into(), Value::from((pos.x - rect.min.x) as f64));
                map.insert("y".into(), Value::from((pos.y - rect.min.y) as f64));
                emit(events, &w, "double", Val::Str(Value::Object(map).to_string()));
            }
        }
    }

    store.widgets.insert(id, w);
}

/// 读属性（给 JS 的 `控件.文字` 之类用）
pub fn get_prop(w: &Widget, prop: &str) -> Val {
    match prop {
        "text" => match w.kind {
            Kind::Textarea | Kind::Entry | Kind::Label | Kind::Button | Kind::Checkbox => {
                Val::Str(w.props.text.clone())
            }
            _ => Val::Str(w.props.text.clone()),
        },
        "title" => Val::Str(w.props.title.clone()),
        "checked" => Val::Bool(w.props.checked),
        "value" => match w.kind {
            Kind::Select => Val::Str(
                w.props
                    .values
                    .get(w.props.value as usize)
                    .cloned()
                    .unwrap_or_default(),
            ),
            Kind::Entry | Kind::Textarea => Val::Str(w.props.text.clone()),
            _ => Val::Num(w.props.value),
        },
        "values" => Val::Str(
            w.props
                .values
                .iter()
                .map(|v| format!("\"{v}\""))
                .collect::<Vec<_>>()
                .join(","),
        ),
        "visible" => Val::Bool(w.props.visible),
        "enabled" => Val::Bool(w.props.enabled),
        "fontsize" => Val::Num(w.props.fontsize as f64),
        "color" => Val::Str(w.props.color.clone().unwrap_or_default()),
        "background" => Val::Str(w.props.background.clone().unwrap_or_default()),
        _ => Val::Null,
    }
}

/// 写属性；返回是否需要额外处理
pub fn set_prop(w: &mut Widget, prop: &str, value: &Val) -> bool {
    match prop {
        "text" => {
            w.props.text = value.as_str();
            true
        }
        "title" => {
            w.props.title = value.as_str();
            true
        }
        "checked" => {
            w.props.checked = value.as_bool();
            true
        }
        "value" => match w.kind {
            Kind::Select => {
                let text = value.as_str();
                if let Some(i) = w.props.values.iter().position(|v| v == &text) {
                    w.props.value = i as f64;
                } else {
                    w.props.value = value.as_num();
                }
                true
            }
            Kind::Entry | Kind::Textarea => {
                w.props.text = num_or_text(value);
                true
            }
            _ => {
                w.props.value = value.as_num();
                true
            }
        },
        "values" => {
            if let Val::Str(s) = value {
                let parsed: Vec<String> = serde_json::from_str::<Vec<Value>>(s)
                    .map(|items| items.into_iter().map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).collect())
                    .unwrap_or_default();
                w.props.values = parsed;
            }
            true
        }
        "visible" => {
            w.props.visible = value.as_bool();
            true
        }
        "enabled" => {
            w.props.enabled = value.as_bool();
            true
        }
        "fontsize" => {
            w.props.fontsize = value.as_num() as f32;
            true
        }
        "color" => {
            w.props.color = Some(value.as_str());
            true
        }
        "background" => {
            w.props.background = Some(value.as_str());
            true
        }
        _ => false,
    }
}

fn num_or_text(v: &Val) -> String {
    match v {
        Val::Str(s) => s.clone(),
        other => num_to_string(other.as_num()),
    }
}
