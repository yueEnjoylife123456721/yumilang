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
    Ellipse(f32, f32, f32, f32, Option<Color32>, Option<Color32>),
    /// 折线 / 多边形：点列表、描边色、填充色、是否闭合
    Polygon(Vec<(f32, f32)>, Option<Color32>, Option<Color32>, bool),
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
    /// 图片控件解码后的纹理（懒加载缓存）
    pub image_tex: Option<egui::TextureHandle>,
    pub image_error: Option<String>,
    /// 多行文本下一次绘制时滚动到底部
    pub autoscroll: bool,
}

pub struct Win {
    pub id: u64,
    pub title: String,
    pub width: f32,
    pub height: f32,
    /// 用户点了窗口关闭按钮
    pub close_requested: bool,
    pub resizable: bool,
    pub decorated: bool,
    pub min_w: f32,
    pub min_h: f32,
    pub centered: bool,
    pub center_done: bool,
    pub topmost: bool,
    pub fullscreen: bool,
    pub maximized: bool,
    /// 窗口属性有变化，下一帧同步给系统窗口
    pub dirty: bool,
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
            resizable: true,
            decorated: true,
            min_w: 240.0,
            min_h: 160.0,
            centered: false,
            center_done: false,
            topmost: false,
            fullscreen: false,
            maximized: false,
            dirty: false,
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
                image_tex: None,
                image_error: None,
                autoscroll: false,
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

/// 统一的文字样式：字号、颜色、粗体、斜体
fn rich(text: &str, w: &Widget, fg: Option<Color32>, base_size: f32) -> RichText {
    let mut t = RichText::new(text).size(font_size(base_size, &w.props));
    if let Some(c) = fg {
        t = t.color(c);
    }
    if w.props.bold {
        t = t.strong();
    }
    if w.props.italic {
        t = t.italics();
    }
    t
}

/// 附加能力：鼠标悬停提示 + 右键菜单
fn decorate(w: &Widget, resp: &egui::Response, events: &mut Events) {
    if !w.props.tooltip.is_empty() {
        resp.clone().on_hover_text(w.props.tooltip.clone());
    }
    if !w.props.menu.is_empty() {
        let menu = w.props.menu.clone();
        let mut picked: Option<usize> = None;
        resp.context_menu(|ui| {
            for (i, item) in menu.iter().enumerate() {
                if ui.button(item).clicked() {
                    picked = Some(i);
                    ui.close();
                }
            }
        });
        if let Some(i) = picked {
            let item = menu.get(i).cloned().unwrap_or_default();
            emit(
                events,
                w,
                "menu",
                Val::Str(serde_json::json!({ "序号": i, "项目": item }).to_string()),
            );
        }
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
            // 菜单栏固定在窗口顶部，其余控件按创建顺序排列
            let mut bars: Vec<u64> = Vec::new();
            let mut rest: Vec<u64> = Vec::new();
            for child in &children {
                match store.widgets.get(child) {
                    Some(cw) if cw.kind == Kind::MenuBar => bars.push(*child),
                    _ => rest.push(*child),
                }
            }
            for child in bars.iter().chain(rest.iter()) {
                draw(ui, store, *child, events);
            }
        }
        Kind::MenuBar => {
            egui::MenuBar::new().ui(ui, |ui| {
                for child in &children {
                    draw(ui, store, *child, events);
                }
            });
        }
        Kind::Menu => {
            let text = rich(&w.props.text, &w, fg, 15.0);
            ui.menu_button(text, |ui| {
                for child in &children {
                    draw(ui, store, *child, events);
                }
            });
        }
        Kind::MenuItem => {
            let text = rich(&w.props.text, &w, fg, 15.0);
            let mut button = egui::Button::new(text).min_size(egui::vec2(150.0, 24.0));
            if !w.props.shortcut.is_empty() {
                button = button.shortcut_text(w.props.shortcut.clone());
            }
            let resp = ui.add_enabled(enabled, button);
            if resp.clicked() {
                emit(events, &w, "click", Val::Null);
            }
            decorate(&w, &resp, events);
        }
        Kind::Label => {
            let text = rich(&w.props.text, &w, fg, 15.0);
            let resp = ui.add(egui::Label::new(text).wrap().sense(egui::Sense::click()));
            if resp.clicked() {
                emit(events, &w, "click", Val::Null);
            }
            if resp.double_clicked() {
                emit(events, &w, "double", Val::Null);
            }
            decorate(&w, &resp, events);
        }
        Kind::Button => {
            let text = rich(&w.props.text, &w, fg, 15.0);
            let mut button = egui::Button::new(text).min_size(egui::vec2(72.0, 28.0));
            if let Some(c) = w
                .props
                .background
                .as_deref()
                .and_then(|c| parse_color(c, None))
            {
                button = button.fill(c);
            }
            let resp = ui.add_enabled(enabled, button);
            if resp.clicked() {
                emit(events, &w, "click", Val::Null);
            }
            if resp.double_clicked() {
                emit(events, &w, "double", Val::Null);
            }
            decorate(&w, &resp, events);
        }
        Kind::Entry => {
            let text_color = fg.unwrap_or_else(|| ui.visuals().text_color());
            let size = font_size(15.0, &w.props);
            let mut edit = egui::TextEdit::singleline(&mut w.props.text)
                .text_color(text_color)
                .desired_width(w.props.width.unwrap_or(f32::INFINITY))
                .font(egui::FontId::proportional(size));
            if !w.props.hint.is_empty() {
                edit = edit.hint_text(w.props.hint.clone());
            }
            if w.props.password {
                edit = edit.password(true);
            }
            if w.props.maxlen > 0 {
                edit = edit.char_limit(w.props.maxlen);
            }
            if w.props.readonly {
                edit = edit.interactive(false);
            }
            let resp = ui.add_enabled(enabled, edit);
            if w.focus {
                resp.request_focus();
                w.focus = false;
            }
            if resp.changed() {
                emit(events, &w, "input", Val::Str(w.props.text.clone()));
            }
            decorate(&w, &resp, events);
        }
        Kind::Textarea => {
            let text_color = fg.unwrap_or_else(|| ui.visuals().text_color());
            let rows = ((w.props.height.unwrap_or(120.0) / 18.0) as usize).clamp(2, 40);
            let size = font_size(15.0, &w.props);
            let mut edit = egui::TextEdit::multiline(&mut w.props.text)
                .text_color(text_color)
                .desired_width(w.props.width.unwrap_or(f32::INFINITY))
                .desired_rows(rows)
                .font(egui::FontId::proportional(size));
            if !w.props.hint.is_empty() {
                edit = edit.hint_text(w.props.hint.clone());
            }
            if w.props.readonly {
                edit = edit.interactive(false);
            }
            let resp = ui.add_enabled(enabled, edit);
            if w.focus {
                resp.request_focus();
                w.focus = false;
            }
            if w.autoscroll {
                resp.scroll_to_me(Some(egui::Align::BOTTOM));
                w.autoscroll = false;
            }
            if resp.changed() {
                emit(events, &w, "input", Val::Str(w.props.text.clone()));
            }
            decorate(&w, &resp, events);
        }
        Kind::Select => {
            let idx = (w.props.value as usize).min(w.props.values.len().saturating_sub(1));
            let current = w.props.values.get(idx).cloned().unwrap_or_default();
            let mut chosen = None;
            let inner = egui::ComboBox::from_id_salt(("yumi-select", id))
                .width(w.props.width.unwrap_or(0.0))
                .selected_text(rich(&current, &w, fg, 15.0))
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
            decorate(&w, &inner.response, events);
        }
        Kind::Checkbox => {
            let text = rich(&w.props.text, &w, fg, 15.0);
            let resp = ui.add_enabled(enabled, egui::Checkbox::new(&mut w.props.checked, text));
            if resp.changed() {
                emit(events, &w, "change", Val::Bool(w.props.checked));
            }
            decorate(&w, &resp, events);
        }
        Kind::Radio => {
            let chosen = w.props.value as usize;
            let mut clicked: Option<usize> = None;
            let draw_one = |ui: &mut Ui, chosen: usize| {
                let mut picked = None;
                for (i, item) in w.props.values.iter().enumerate() {
                    if ui.radio(chosen == i, rich(item, &w, fg, 15.0)).clicked() {
                        picked = Some(i);
                    }
                }
                picked
            };
            if w.props.horizontal {
                ui.horizontal_wrapped(|ui| {
                    clicked = draw_one(ui, chosen);
                });
            } else {
                ui.vertical(|ui| {
                    clicked = draw_one(ui, chosen);
                });
            }
            if let Some(i) = clicked {
                w.props.value = i as f64;
                let value = w.props.values.get(i).cloned().unwrap_or_default();
                emit(events, &w, "change", Val::Str(value));
            }
        }
        Kind::Listbox => {
            let width = w.props.width.unwrap_or(220.0);
            let height = w.props.height.unwrap_or(160.0);
            let selected = w.props.value as usize;
            let mut picked: Option<usize> = None;
            let mut dbl: Option<usize> = None;
            let frame = egui::Frame::NONE
                .fill(ui.visuals().extreme_bg_color)
                .stroke(egui::Stroke::new(1.0, ui.visuals().widgets.noninteractive.bg_stroke.color))
                .inner_margin(egui::Margin::same(4));
            let inner = frame.show(ui, |ui| {
                ui.set_min_width(width);
                egui::ScrollArea::vertical()
                    .id_salt(("yumi-list", id))
                    .max_height(height)
                    .show(ui, |ui| {
                        for (i, item) in w.props.values.iter().enumerate() {
                            let resp = ui.selectable_label(i == selected, rich(item, &w, fg, 15.0));
                            if resp.clicked() {
                                picked = Some(i);
                            }
                            if resp.double_clicked() {
                                dbl = Some(i);
                            }
                        }
                        if w.props.values.is_empty() {
                            ui.weak("（空）");
                        }
                    });
            });
            if let Some(i) = picked {
                w.props.value = i as f64;
                let value = w.props.values.get(i).cloned().unwrap_or_default();
                emit(events, &w, "select", Val::Str(value));
            }
            if let Some(i) = dbl {
                let value = w.props.values.get(i).cloned().unwrap_or_default();
                emit(events, &w, "double", Val::Str(value));
            }
            decorate(&w, &inner.response, events);
        }
        Kind::Table => {
            let height = w.props.height.unwrap_or(200.0);
            let selected = w.props.value as usize;
            let mut picked: Option<usize> = None;
            let mut dbl: Option<usize> = None;
            let frame = egui::Frame::NONE
                .stroke(egui::Stroke::new(1.0, ui.visuals().widgets.noninteractive.bg_stroke.color))
                .inner_margin(egui::Margin::same(4));
            let inner = frame.show(ui, |ui| {
                egui::ScrollArea::both()
                    .id_salt(("yumi-table", id))
                    .max_height(height)
                    .show(ui, |ui| {
                        egui::Grid::new(("yumi-grid", id))
                            .striped(true)
                            .min_col_width(72.0)
                            .show(ui, |ui| {
                                if !w.props.columns.is_empty() {
                                    for col in &w.props.columns {
                                        ui.label(RichText::new(col).strong());
                                    }
                                    ui.end_row();
                                }
                                for (ri, row) in w.props.rows.iter().enumerate() {
                                    for cell in row {
                                        let resp = ui.selectable_label(ri == selected, rich(cell, &w, fg, 14.0));
                                        if resp.clicked() {
                                            picked = Some(ri);
                                        }
                                        if resp.double_clicked() {
                                            dbl = Some(ri);
                                        }
                                    }
                                    ui.end_row();
                                }
                                if w.props.rows.is_empty() {
                                    ui.weak("（没有数据）");
                                    ui.end_row();
                                }
                            });
                    });
            });
            if let Some(i) = picked {
                w.props.value = i as f64;
                let payload = table_payload(&w.props, i);
                emit(events, &w, "select", Val::Str(payload));
            }
            if let Some(i) = dbl {
                let payload = table_payload(&w.props, i);
                emit(events, &w, "double", Val::Str(payload));
            }
            decorate(&w, &inner.response, events);
        }
        Kind::Notebook => {
            let current = (w.props.value as usize).min(w.props.values.len().saturating_sub(1));
            let mut chosen: Option<usize> = None;
            ui.horizontal_wrapped(|ui| {
                for (i, title) in w.props.values.iter().enumerate() {
                    let resp = ui.selectable_label(i == current, rich(title, &w, fg, 15.0));
                    if resp.clicked() && i != current {
                        chosen = Some(i);
                    }
                }
            });
            if let Some(i) = chosen {
                w.props.value = i as f64;
                let title = w.props.values.get(i).cloned().unwrap_or_default();
                emit(events, &w, "change", Val::Str(title));
            }
            ui.separator();
            let index = (w.props.value as usize).min(children.len().saturating_sub(1));
            if let Some(child) = children.get(index) {
                draw(ui, store, *child, events);
            }
        }
        Kind::Page => {
            ui.vertical(|ui| {
                for child in &children {
                    draw(ui, store, *child, events);
                }
            });
        }
        Kind::Group => {
            let frame = egui::Frame::group(ui.style()).inner_margin(egui::Margin::same(8));
            let inner = frame.show(ui, |ui| {
                if !w.props.text.is_empty() {
                    ui.label(rich(&w.props.text, &w, fg, 14.0).strong());
                    ui.add_space(2.0);
                }
                ui.vertical(|ui| {
                    for child in &children {
                        draw(ui, store, *child, events);
                    }
                });
            });
            decorate(&w, &inner.response, events);
        }
        Kind::Spin => {
            let base = font_size(15.0, &w.props);
            let drag = egui::DragValue::new(&mut w.props.value)
                .range(w.props.min..=w.props.max)
                .speed(w.props.step)
                .max_decimals(2);
            let resp = ui.add_enabled(enabled, drag);
            if resp.changed() {
                emit(events, &w, "change", Val::Num(w.props.value));
            }
            if !w.props.hint.is_empty() {
                ui.label(RichText::new(&w.props.hint).size(base).weak());
            }
            decorate(&w, &resp, events);
        }
        Kind::Scroll => {
            let height = w.props.height.unwrap_or(220.0);
            let width = w.props.width.unwrap_or(0.0);
            let mut area = egui::ScrollArea::vertical()
                .id_salt(("yumi-scroll", id))
                .max_height(height);
            if width > 0.0 {
                area = area.max_width(width);
            }
            let inner = area.show(ui, |ui| {
                for child in &children {
                    draw(ui, store, *child, events);
                }
            });
            let _ = inner;
        }
        Kind::Image => {
            let path = w.props.text.clone();
            if w.image_tex.is_none() && w.image_error.is_none() && !path.is_empty() {
                match image::open(&path) {
                    Ok(img) => {
                        let rgba = img.to_rgba8();
                        let size = [rgba.width() as usize, rgba.height() as usize];
                        let pixels = egui::ColorImage::from_rgba_unmultiplied(size, rgba.as_raw());
                        w.image_tex = Some(ui.ctx().load_texture(
                            format!("yumi-image-{id}"),
                            pixels,
                            egui::TextureOptions::LINEAR,
                        ));
                    }
                    Err(e) => w.image_error = Some(format!("图片加载失败：{e}")),
                }
            }
            if let Some(err) = &w.image_error {
                ui.colored_label(Color32::from_rgb(210, 80, 80), err);
            } else if let Some(tex) = &w.image_tex {
                let natural = tex.size_vec2();
                let size = match (w.props.width, w.props.height) {
                    (Some(iw), Some(ih)) => egui::vec2(iw, ih),
                    (Some(iw), None) => egui::vec2(iw, natural.y * iw / natural.x.max(1.0)),
                    (None, Some(ih)) => egui::vec2(natural.x * ih / natural.y.max(1.0), ih),
                    _ => natural,
                };
                let image = egui::Image::new(egui::load::SizedTexture::new(tex.id(), size))
                    .sense(egui::Sense::click());
                let resp = ui.add(image);
                if resp.clicked() {
                    emit(events, &w, "click", Val::Null);
                }
                if resp.double_clicked() {
                    emit(events, &w, "double", Val::Null);
                }
                decorate(&w, &resp, events);
            } else {
                ui.weak("图片未加载");
            }
        }
        Kind::Paned => {
            let ratio = w.props.value.clamp(0.05, 0.95) as f32;
            let avail = ui.available_size();
            let total = if w.props.horizontal { avail.x } else { avail.y };
            let total = if total.is_finite() && total > 60.0 {
                total
            } else {
                320.0
            };
            let first = (total * ratio).clamp(40.0, total - 40.0);
            let bar = 6.0;
            if w.props.horizontal {
                let split_h = if avail.y.is_finite() && avail.y > 60.0 {
                    avail.y
                } else {
                    320.0
                };
                ui.horizontal(|ui| {
                    ui.allocate_ui_with_layout(
                        egui::vec2(first, split_h),
                        egui::Layout::top_down(egui::Align::Min),
                        |ui| {
                            ui.set_min_size(egui::vec2(first, split_h));
                            if let Some(child) = children.first() {
                                draw(ui, store, *child, events);
                            }
                        },
                    );
                    let resp = ui.allocate_response(
                        egui::vec2(bar, split_h),
                        egui::Sense::drag(),
                    );
                    let active = resp.hovered() || resp.is_pointer_button_down_on();
                    if active {
                        ui.ctx().set_cursor_icon(egui::CursorIcon::ResizeHorizontal);
                    }
                    let color = if active {
                        ui.visuals().widgets.hovered.bg_fill
                    } else {
                        ui.visuals().widgets.noninteractive.bg_stroke.color
                    };
                    ui.painter().rect_filled(resp.rect, 2.0, color);
                    if resp.is_pointer_button_down_on() {
                        let dx = ui.input(|i| i.pointer.delta().x);
                        w.props.value = (w.props.value + (dx / total) as f64).clamp(0.05, 0.95);
                    }
                    ui.allocate_ui_with_layout(
                        egui::vec2((total - first - bar).max(40.0), split_h),
                        egui::Layout::top_down(egui::Align::Min),
                        |ui| {
                            ui.set_min_size(egui::vec2((total - first - bar).max(40.0), split_h));
                            for child in children.iter().skip(1) {
                                draw(ui, store, *child, events);
                            }
                        },
                    );
                });
            } else {
                let split_w = if avail.x.is_finite() && avail.x > 60.0 {
                    avail.x
                } else {
                    360.0
                };
                ui.allocate_ui_with_layout(
                    egui::vec2(split_w, first),
                    egui::Layout::top_down(egui::Align::Min),
                    |ui| {
                        ui.set_min_size(egui::vec2(split_w, first));
                        if let Some(child) = children.first() {
                            draw(ui, store, *child, events);
                        }
                    },
                );
                let resp = ui.allocate_response(egui::vec2(split_w, bar), egui::Sense::drag());
                let active = resp.hovered() || resp.is_pointer_button_down_on();
                if active {
                    ui.ctx().set_cursor_icon(egui::CursorIcon::ResizeVertical);
                }
                let color = if active {
                    ui.visuals().widgets.hovered.bg_fill
                } else {
                    ui.visuals().widgets.noninteractive.bg_stroke.color
                };
                ui.painter().rect_filled(resp.rect, 2.0, color);
                if resp.is_pointer_button_down_on() {
                    let dy = ui.input(|i| i.pointer.delta().y);
                    w.props.value = (w.props.value + (dy / total) as f64).clamp(0.05, 0.95);
                }
                ui.allocate_ui_with_layout(
                    egui::vec2(split_w, (total - first - bar).max(40.0)),
                    egui::Layout::top_down(egui::Align::Min),
                    |ui| {
                        ui.set_min_size(egui::vec2(split_w, (total - first - bar).max(40.0)));
                        for child in children.iter().skip(1) {
                            draw(ui, store, *child, events);
                        }
                    },
                );
            }
        }
        Kind::Slider => {
            let resp = ui.add_enabled(
                enabled,
                egui::Slider::new(&mut w.props.value, w.props.min..=w.props.max)
                    .step_by(w.props.step.max(0.0))
                    .show_value(true)
                    .trailing_fill(true),
            );
            if resp.changed() {
                emit(events, &w, "change", Val::Num(w.props.value));
            }
            decorate(&w, &resp, events);
        }
        Kind::Progress => {
            let span = if w.props.max > w.props.min {
                w.props.max - w.props.min
            } else {
                100.0
            };
            let ratio = ((w.props.value - w.props.min) / span).clamp(0.0, 1.0) as f32;
            let mut bar = egui::ProgressBar::new(ratio)
                .desired_width(w.props.width.unwrap_or(220.0))
                .show_percentage();
            if !w.props.text.is_empty() {
                bar = bar.text(rich(&w.props.text, &w, fg, 14.0));
            }
            let resp = ui.add(bar);
            decorate(&w, &resp, events);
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
                ui.allocate_exact_size(egui::vec2(width, height), egui::Sense::click_and_drag());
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
                            egui::Stroke::new(
                                *width,
                                color.unwrap_or(Color32::from_rgb(29, 36, 54)),
                            ),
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
                            egui::Stroke::new(
                                2.0,
                                outline.unwrap_or(Color32::from_rgb(29, 36, 54)),
                            ),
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
                            egui::Stroke::new(
                                2.0,
                                outline.unwrap_or(Color32::from_rgb(29, 36, 54)),
                            ),
                        );
                    }
                    CanvasOp::Ellipse(x, y, rx, ry, outline, fill) => {
                        let center = egui::pos2(origin.x + x, origin.y + y);
                        let radius = egui::vec2(*rx, *ry);
                        if let Some(fill) = fill {
                            painter.add(egui::epaint::EllipseShape::filled(center, radius, *fill));
                        }
                        painter.add(egui::epaint::EllipseShape::stroke(
                            center,
                            radius,
                            egui::Stroke::new(
                                2.0,
                                outline.unwrap_or(Color32::from_rgb(29, 36, 54)),
                            ),
                        ));
                    }
                    CanvasOp::Polygon(points, outline, fill, closed) => {
                        if points.len() >= 2 {
                            let pts: Vec<egui::Pos2> = points
                                .iter()
                                .map(|(x, y)| egui::pos2(origin.x + x, origin.y + y))
                                .collect();
                            if *closed {
                                if let Some(fill) = fill {
                                    painter.add(egui::epaint::PathShape::convex_polygon(
                                        pts.clone(),
                                        *fill,
                                        egui::Stroke::NONE,
                                    ));
                                }
                                painter.add(egui::epaint::PathShape::closed_line(
                                    pts,
                                    egui::Stroke::new(
                                        2.0,
                                        outline.unwrap_or(Color32::from_rgb(29, 36, 54)),
                                    ),
                                ));
                            } else {
                                painter.add(egui::epaint::PathShape::line(
                                    pts,
                                    egui::Stroke::new(
                                        2.0,
                                        outline.unwrap_or(Color32::from_rgb(29, 36, 54)),
                                    ),
                                ));
                            }
                        }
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
            if resp.clicked() || resp.double_clicked() || resp.hovered() {
                let pos = resp
                    .interact_pointer_pos()
                    .or_else(|| ui.input(|i| i.pointer.hover_pos()))
                    .unwrap_or(rect.min);
                let payload = canvas_payload(&rect, pos);
                if resp.clicked() {
                    emit(events, &w, "click", Val::Str(payload.clone()));
                }
                if resp.double_clicked() {
                    emit(events, &w, "double", Val::Str(payload.clone()));
                }
                if resp.hovered() {
                    if ui.input(|i| i.pointer.primary_pressed()) {
                        emit(events, &w, "down", Val::Str(payload.clone()));
                    }
                    if ui.input(|i| i.pointer.primary_released()) {
                        emit(events, &w, "up", Val::Str(payload.clone()));
                    }
                    let wheel = ui.input(|i| i.smooth_scroll_delta.y);
                    if wheel.abs() > 0.01 {
                        let mut map = serde_json::Map::new();
                        map.insert("x".into(), Value::from((pos.x - rect.min.x) as f64));
                        map.insert("y".into(), Value::from((pos.y - rect.min.y) as f64));
                        map.insert("delta".into(), Value::from(wheel as f64));
                        emit(events, &w, "wheel", Val::Str(Value::Object(map).to_string()));
                    }
                    if ui.input(|i| i.pointer.delta()) != egui::Vec2::ZERO {
                        emit(events, &w, "move", Val::Str(payload));
                    }
                }
            }
            decorate(&w, &resp, events);
        }
    }

    store.widgets.insert(id, w);
}

fn table_payload(props: &Props, row: usize) -> String {
    serde_json::json!({
        "行号": row,
        "数据": props.rows.get(row).cloned().unwrap_or_default(),
    })
    .to_string()
}

fn canvas_payload(rect: &egui::Rect, pos: egui::Pos2) -> String {
    let mut map = serde_json::Map::new();
    map.insert("x".into(), Value::from((pos.x - rect.min.x) as f64));
    map.insert("y".into(), Value::from((pos.y - rect.min.y) as f64));
    Value::Object(map).to_string()
}

/// 读属性（给 JS 的 `控件.文字` 之类用）
pub fn get_prop(w: &Widget, prop: &str) -> Val {
    match prop {
        "text" => Val::Str(w.props.text.clone()),
        "title" => Val::Str(w.props.title.clone()),
        "checked" => Val::Bool(w.props.checked),
        "value" => match w.kind {
            Kind::Select | Kind::Radio => Val::Str(
                w.props
                    .values
                    .get(w.props.value as usize)
                    .cloned()
                    .unwrap_or_default(),
            ),
            Kind::Listbox => Val::Str(
                w.props
                    .values
                    .get(w.props.value as usize)
                    .cloned()
                    .unwrap_or_default(),
            ),
            Kind::Table => Val::Num(w.props.value),
            Kind::Entry | Kind::Textarea => Val::Str(w.props.text.clone()),
            _ => Val::Num(w.props.value),
        },
        "selected" => match w.kind {
            Kind::Listbox => Val::Str(
                w.props
                    .values
                    .get(w.props.value as usize)
                    .cloned()
                    .unwrap_or_default(),
            ),
            _ => Val::Num(w.props.value),
        },
        "values" => Val::Str(serde_json::json!(w.props.values).to_string()),
        "columns" => Val::Str(serde_json::json!(w.props.columns).to_string()),
        "rows" => Val::Str(serde_json::json!(w.props.rows).to_string()),
        "menu" => Val::Str(serde_json::json!(w.props.menu).to_string()),
        "visible" => Val::Bool(w.props.visible),
        "enabled" => Val::Bool(w.props.enabled),
        "fontsize" => Val::Num(w.props.fontsize as f64),
        "color" => Val::Str(w.props.color.clone().unwrap_or_default()),
        "background" => Val::Str(w.props.background.clone().unwrap_or_default()),
        "size" => Val::Str(
            serde_json::json!({
                "width": w.props.width.unwrap_or(0.0),
                "height": w.props.height.unwrap_or(0.0),
            })
            .to_string(),
        ),
        _ => Val::Null,
    }
}

/// 写属性；返回是否需要额外处理
pub fn set_prop(w: &mut Widget, prop: &str, value: &Val) -> bool {
    match prop {
        "text" => {
            w.props.text = value.as_str();
            if w.kind == Kind::Image {
                w.image_tex = None;
                w.image_error = None;
            }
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
            Kind::Select | Kind::Radio => {
                let text = value.as_str();
                if let Some(i) = w.props.values.iter().position(|v| v == &text) {
                    w.props.value = i as f64;
                } else {
                    w.props.value = value.as_num();
                }
                true
            }
            Kind::Listbox => {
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
        "selected" | "selectedrow" => {
            let text = value.as_str();
            if let Some(i) = w.props.values.iter().position(|v| v == &text) {
                w.props.value = i as f64;
            } else {
                w.props.value = value.as_num();
            }
            true
        }
        "values" | "columns" | "rows" | "menu" => {
            let text = value.as_str();
            let parsed: Vec<Value> = serde_json::from_str(&text).unwrap_or_default();
            match prop {
                "values" => {
                    w.props.values = parsed
                        .into_iter()
                        .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                        .collect();
                }
                "columns" => {
                    w.props.columns = parsed
                        .into_iter()
                        .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                        .collect();
                }
                "rows" => {
                    w.props.rows = parsed
                        .into_iter()
                        .map(|row| match row {
                            Value::Array(cells) => cells
                                .into_iter()
                                .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                                .collect(),
                            other => vec![other.to_string()],
                        })
                        .collect();
                }
                _ => {
                    w.props.menu = parsed
                        .into_iter()
                        .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                        .collect();
                }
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
        "bold" => {
            w.props.bold = value.as_bool();
            true
        }
        "italic" => {
            w.props.italic = value.as_bool();
            true
        }
        "password" => {
            w.props.password = value.as_bool();
            true
        }
        "readonly" => {
            w.props.readonly = value.as_bool();
            true
        }
        "horizontal" => {
            w.props.horizontal = value.as_bool();
            true
        }
        "tooltip" => {
            w.props.tooltip = value.as_str();
            true
        }
        "hint" => {
            w.props.hint = value.as_str();
            true
        }
        "shortcut" => {
            w.props.shortcut = value.as_str();
            true
        }
        "maxlen" => {
            w.props.maxlen = value.as_num().max(0.0) as usize;
            true
        }
        "step" => {
            w.props.step = value.as_num();
            true
        }
        "width" => {
            w.props.width = Some(value.as_num() as f32);
            true
        }
        "height" => {
            w.props.height = Some(value.as_num() as f32);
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
