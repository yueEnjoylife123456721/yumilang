// 桌面版主界面：左侧是 IDE，程序运行时每个「窗口()」都是一个真实的系统窗口
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::sync::{Arc, Mutex};

use eframe::egui::{self, Color32, RichText, Ui, ViewportCommand};

use serde_json::Value;

use crate::bridge::{Bridge, Cmd, Kind, Reply, Val};
use crate::generated;
use crate::util::parse_color;
use crate::highlight::Highlighter;
use crate::widgets::{self, Store};

pub struct YumiApp {
    pub screen: Screen,
}

pub enum Screen {
    Ide(Box<Ide>),
    Host(Box<Host>),
}

impl eframe::App for YumiApp {
    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        match &mut self.screen {
            Screen::Ide(ide) => ide.logic(ctx),
            Screen::Host(host) => host.logic(ctx),
        }
    }

    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        if let Screen::Ide(ide) = &mut self.screen {
            ide.ui(ui);
        }
    }
}

// ==================== 文件对话框（自绘，不依赖系统组件） ====================

pub struct FileDialog {
    save: bool,
    title: String,
    dir: PathBuf,
    name: String,
    entries: Vec<(String, bool)>,
    error: String,
}

impl FileDialog {
    fn new(save: bool, title: &str, start: PathBuf, name: &str) -> Self {
        let dir = if start.is_dir() {
            start
        } else {
            std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
        };
        let mut d = FileDialog {
            save,
            title: title.to_string(),
            dir,
            name: name.to_string(),
            entries: Vec::new(),
            error: String::new(),
        };
        d.refresh();
        d
    }

    fn refresh(&mut self) {
        self.entries.clear();
        match std::fs::read_dir(&self.dir) {
            Ok(rd) => {
                let mut dirs: Vec<(String, bool)> = Vec::new();
                for entry in rd.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with('.') {
                        continue;
                    }
                    let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                    let keep = is_dir || name.ends_with(".yumi") || name.ends_with(".txt") || name.ends_with(".md");
                    if keep {
                        dirs.push((name, is_dir));
                    }
                }
                dirs.sort_by(|a, b| match (a.1, b.1) {
                    (true, false) => std::cmp::Ordering::Less,
                    (false, true) => std::cmp::Ordering::Greater,
                    _ => a.0.cmp(&b.0),
                });
                self.entries = dirs;
                self.error.clear();
            }
            Err(e) => self.error = format!("无法读取目录：{e}"),
        }
    }

    /// 返回 Some(路径) 表示确认，Some(空路径) 表示取消
    fn show(&mut self, ctx: &egui::Context) -> Option<Option<PathBuf>> {
        let mut result = None;
        let mut open = true;
        egui::Window::new(self.title.clone())
            .collapsible(false)
            .resizable(true)
            .default_width(560.0)
            .default_height(440.0)
            .anchor(egui::Align2::CENTER_CENTER, egui::vec2(0.0, 0.0))
            .open(&mut open)
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    if ui.button("上一级").clicked() {
                        if let Some(parent) = self.dir.parent() {
                            self.dir = parent.to_path_buf();
                            self.refresh();
                        }
                    }
                    ui.label(RichText::new(self.dir.display().to_string()).monospace().size(12.0));
                });
                ui.separator();
                egui::ScrollArea::vertical().max_height(250.0).show(ui, |ui| {
                    let entries = self.entries.clone();
                    for (name, is_dir) in entries {
                        let label = if is_dir {
                            format!("> {name}/")
                        } else {
                            format!("   {name}")
                        };
                        if ui.selectable_label(false, label).clicked() {
                            if is_dir {
                                self.dir = self.dir.join(&name);
                                self.refresh();
                            } else {
                                self.name = name;
                            }
                        }
                    }
                    if self.entries.is_empty() {
                        ui.weak("这个目录里没有可显示的文件");
                    }
                });
                if !self.error.is_empty() {
                    ui.colored_label(Color32::from_rgb(220, 90, 90), &self.error);
                }
                ui.separator();
                ui.horizontal(|ui| {
                    ui.label("文件名");
                    ui.add(egui::TextEdit::singleline(&mut self.name).desired_width(320.0));
                });
                ui.horizontal(|ui| {
                    let action = if self.save { "保存" } else { "打开" };
                    if ui.button(action).clicked() {
                        let name = self.name.trim().to_string();
                        if name.is_empty() {
                            self.error = "请填写文件名".to_string();
                        } else {
                            let mut path = self.dir.join(&name);
                            if !path.extension().is_some() {
                                path.set_extension("yumi");
                            }
                            result = Some(Some(path));
                        }
                    }
                    if ui.button("取消").clicked() {
                        result = Some(None);
                    }
                });
            });
        if !open && result.is_none() {
            return Some(None);
        }
        result
    }
}

// ==================== IDE ====================

struct Doc {
    path: Option<PathBuf>,
    name: String,
    text: String,
    dirty: bool,
}


/// 持续读取子进程输出：按行发送；没有换行的提示语（如输入提示）也立即发送
fn spawn_output_reader<R: std::io::Read + Send + 'static>(stream: R, tx: mpsc::Sender<String>) {
    std::thread::spawn(move || {
        use std::io::Read;
        let mut reader = std::io::BufReader::new(stream);
        let mut buf = [0u8; 4096];
        let mut pending = String::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    pending.push_str(&String::from_utf8_lossy(&buf[..n]));
                    while let Some(pos) = pending.find('\n') {
                        let mut line: String = pending.drain(..=pos).collect();
                        line.pop();
                        if line.ends_with('\r') {
                            line.pop();
                        }
                        if tx.send(line).is_err() {
                            return;
                        }
                    }
                    if !pending.is_empty() {
                        let rest = std::mem::take(&mut pending);
                        if tx.send(rest).is_err() {
                            return;
                        }
                    }
                }
                Err(_) => break,
            }
        }
        if !pending.is_empty() {
            let _ = tx.send(pending);
        }
    });
}

struct Run {
    child: Child,
    rx: Receiver<String>,
    /// 送给子进程标准输入的行（程序退出后通道随之关闭）
    stdin_tx: mpsc::Sender<String>,
    finished: bool,
    temp: Option<PathBuf>,
}

pub struct Ide {
    docs: Vec<Doc>,
    active: usize,
    output: Vec<String>,
    /// 控制台当前这一行的输入
    console_input: String,
    /// 还没运行时就先敲下的输入，运行时按顺序喂给程序
    pending_input: Vec<String>,
    status: String,
    run: Option<Run>,
    dialog: Option<FileDialog>,
    about: bool,
    help: bool,
    highlighter: std::rc::Rc<std::cell::RefCell<Highlighter>>,
    line: usize,
    col: usize,
    close_confirm: Option<usize>,
    font_note: Option<String>,
    /// 有新输出时把控制台滚到最底部
    scroll_console: bool,
    /// 编辑器配色序号（0 深灰 / 1 纯黑 / 2 护眼 / 3 暖夜 / 4 浅色）
    bg_theme: usize,
    /// 首次运行时把全局样式固定成深色
    base_ready: bool,
    seq: usize,
}

const WELCOME: &str = "# 欢迎使用 YumiLang，按 F5 运行这段程序\n打印 \"你好，世界！\"\n\n# 想开窗口？试试「示例」菜单里的窗口程序\n名字 是 \"小羽\"\n打印 \"很高兴认识你，{名字}！\"";

/// 编辑器可选背景：名称、面板色、次级面板色、输入框底色
const EDITOR_THEMES: [(&str, (u8, u8, u8), (u8, u8, u8), (u8, u8, u8)); 5] = [
    ("深灰", (27, 27, 27), (32, 32, 32), (16, 16, 16)),
    ("纯黑", (0, 0, 0), (11, 11, 11), (0, 0, 0)),
    ("护眼", (28, 36, 28), (34, 44, 34), (16, 24, 16)),
    ("暖夜", (36, 29, 24), (44, 36, 29), (23, 17, 13)),
    ("浅色", (246, 247, 249), (255, 255, 255), (255, 255, 255)),
];

impl Ide {
    pub fn new(font_note: Option<String>) -> Self {
        Ide {
            docs: vec![Doc {
                path: None,
                name: "未命名.yumi".to_string(),
                text: WELCOME.to_string(),
                dirty: false,
            }],
            active: 0,
            output: vec!["YumiLang 编辑器已就绪 · 按 F5 运行".to_string()],
            console_input: String::new(),
            pending_input: Vec::new(),
            status: status_line(),
            run: None,
            dialog: None,
            about: false,
            help: false,
            highlighter: std::rc::Rc::new(std::cell::RefCell::new(Highlighter::new(15.0))),
            line: 1,
            col: 1,
            close_confirm: None,
            font_note,
            scroll_console: false,
            bg_theme: 0,
            base_ready: false,
            seq: 0,
        }
    }

    /// 把当前配色套到这一帧的界面上
    ///
    /// 只改这一帧的局部样式，不动全局主题：实测全局切换 Visuals 后，
    /// 编辑器里的文字会有一帧画不出来，要等输入或缩放才恢复。
    fn apply_theme(&mut self, ui: &mut Ui) {
        let idx = self.bg_theme.min(EDITOR_THEMES.len() - 1);
        let (_, panel, window, input) = EDITOR_THEMES[idx];
        let light = idx == 4;
        // 代码高亮跟着换深浅配色
        crate::highlight::set_light(light);

        let panel = Color32::from_rgb(panel.0, panel.1, panel.2);
        let window = Color32::from_rgb(window.0, window.1, window.2);
        let input = Color32::from_rgb(input.0, input.1, input.2);
        let v = ui.visuals_mut();
        v.panel_fill = panel;
        v.window_fill = window;
        v.extreme_bg_color = input;
        v.faint_bg_color = window;
        if light {
            v.override_text_color = Some(Color32::from_rgb(32, 32, 32));
            v.window_stroke = egui::Stroke::new(1.0, Color32::from_rgb(205, 208, 214));
            v.widgets.noninteractive.fg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(90, 92, 96));
            v.widgets.noninteractive.bg_fill = panel;
            v.widgets.noninteractive.weak_bg_fill = panel;
            v.widgets.inactive.fg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(40, 40, 40));
            v.widgets.inactive.bg_fill = Color32::from_rgb(228, 231, 236);
            v.widgets.inactive.weak_bg_fill = Color32::from_rgb(232, 235, 240);
            v.widgets.inactive.bg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(198, 202, 208));
            v.widgets.hovered.fg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(20, 20, 20));
            v.widgets.hovered.bg_fill = Color32::from_rgb(214, 223, 236);
            v.widgets.hovered.weak_bg_fill = Color32::from_rgb(218, 226, 240);
            v.widgets.hovered.bg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(160, 170, 185));
            v.widgets.active.fg_stroke = egui::Stroke::new(1.0, Color32::BLACK);
            v.widgets.active.bg_fill = Color32::from_rgb(200, 212, 232);
            v.widgets.active.weak_bg_fill = Color32::from_rgb(204, 216, 236);
            v.widgets.active.bg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(150, 160, 176));
            v.selection.bg_fill = Color32::from_rgb(181, 206, 244);
            v.selection.stroke = egui::Stroke::new(1.0, Color32::from_rgb(30, 30, 30));
            v.hyperlink_color = Color32::from_rgb(0, 90, 200);
        } else {
            v.override_text_color = Some(Color32::from_rgb(214, 214, 214));
            v.window_stroke = egui::Stroke::new(1.0, Color32::from_rgb(60, 60, 60));
            v.widgets.noninteractive.fg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(150, 150, 150));
            v.widgets.noninteractive.bg_fill = panel;
            v.widgets.noninteractive.weak_bg_fill = panel;
            v.widgets.inactive.fg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(214, 214, 214));
            v.widgets.inactive.bg_fill = Color32::from_rgb(45, 45, 45);
            v.widgets.inactive.weak_bg_fill = Color32::from_rgb(45, 45, 45);
            v.widgets.inactive.bg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(70, 70, 70));
            v.widgets.hovered.fg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(240, 240, 240));
            v.widgets.hovered.bg_fill = Color32::from_rgb(60, 60, 60);
            v.widgets.hovered.weak_bg_fill = Color32::from_rgb(56, 56, 56);
            v.widgets.hovered.bg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(96, 96, 96));
            v.widgets.active.fg_stroke = egui::Stroke::new(1.0, Color32::WHITE);
            v.widgets.active.bg_fill = Color32::from_rgb(70, 70, 70);
            v.widgets.active.weak_bg_fill = Color32::from_rgb(66, 66, 66);
            v.widgets.active.bg_stroke = egui::Stroke::new(1.0, Color32::from_rgb(110, 110, 110));
            v.selection.bg_fill = Color32::from_rgb(38, 79, 120);
            v.selection.stroke = egui::Stroke::new(1.0, Color32::from_rgb(220, 220, 220));
            v.hyperlink_color = Color32::from_rgb(110, 170, 255);
        }
    }

    fn push_output(&mut self, line: String) {
        self.output.push(line);
        if self.output.len() > 4000 {
            self.output.drain(..1000);
        }
        self.scroll_console = true;
    }

    /// 控制台回车：回显这一行并送给运行中的程序；还没运行就先存起来
    fn send_console_line(&mut self) {
        let line = std::mem::take(&mut self.console_input);
        self.push_output(format!("› {line}"));
        match &self.run {
            Some(run) => {
                let _ = run.stdin_tx.send(line);
            }
            None => {
                self.pending_input.push(line);
                self.status = "输入已暂存，下次运行时会自动发送".to_string();
            }
        }
    }

    // ---------- 每帧逻辑（窗口不可见时也会被调用） ----------
    pub fn logic(&mut self, ctx: &egui::Context) {
        if !self.base_ready {
            // 固定用深色底样式，弹窗和滚动条不会跟着系统主题跳
            ctx.set_theme(egui::Theme::Dark);
            self.base_ready = true;
        }
        let mut lines: Vec<String> = Vec::new();
        let mut finished = false;
        if let Some(run) = &mut self.run {
            loop {
                match run.rx.try_recv() {
                    Ok(line) => lines.push(line),
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        finished = true;
                        break;
                    }
                }
            }
            if !finished {
                if let Ok(Some(code)) = run.child.try_wait() {
                    run.finished = true;
                    finished = true;
                    lines.push(if code.success() {
                        "程序运行结束".to_string()
                    } else {
                        format!("程序结束（退出码 {:?}）", code.code())
                    });
                }
            }
        }
        for line in lines {
            self.push_output(line);
        }
        if finished {
            if let Some(run) = self.run.take() {
                if let Some(temp) = run.temp {
                    let _ = std::fs::remove_file(temp);
                }
            }
            self.status = status_line();
        }
    }

    fn running(&self) -> bool {
        self.run.is_some()
    }

    // ---------- 运行 / 停止 ----------
    fn run_now(&mut self) {
        if self.running() {
            return;
        }
        let doc = &self.docs[self.active];
        let text = doc.text.clone();
        let path = match &doc.path {
            Some(p) => p.clone(),
            None => {
                self.seq += 1;
                let mut p = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                p.push(format!(".yumi-run-{}.yumi", self.seq));
                p
            }
        };
        if let Err(e) = std::fs::write(&path, text.as_bytes()) {
            self.push_output(format!("❌ 无法写入临时文件：{e}"));
            return;
        }
        if let Some(d) = self.docs.get_mut(self.active) {
            if d.path.is_some() {
                d.dirty = false;
            }
        }

        let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("yumi"));
        let mut cmd = Command::new(exe);
        cmd.arg(&path);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        self.output.push(format!("▶ 运行 {}", path.display()));
        match cmd.spawn() {
            Ok(mut child) => {
                let (tx, rx) = mpsc::channel::<String>();
                if let Some(out) = child.stdout.take() {
                    spawn_output_reader(out, tx.clone());
                }
                if let Some(err) = child.stderr.take() {
                    spawn_output_reader(err, tx.clone());
                }
                // 控制台里输入的每一行通过这个通道送进子进程标准输入
                let (stdin_tx, stdin_rx) = mpsc::channel::<String>();
                if let Some(mut stdin) = child.stdin.take() {
                    std::thread::spawn(move || {
                        for line in stdin_rx {
                            if writeln!(stdin, "{line}").is_err() || stdin.flush().is_err() {
                                break;
                            }
                        }
                    });
                }
                // 运行前已经敲好的输入，按顺序先送进去
                for line in std::mem::take(&mut self.pending_input) {
                    if stdin_tx.send(line).is_err() {
                        break;
                    }
                }
                self.status = "运行中…".to_string();
                let temp = if self.docs[self.active].path.is_none() {
                    Some(path.clone())
                } else {
                    None
                };
                self.run = Some(Run {
                    child,
                    rx,
                    stdin_tx,
                    finished: false,
                    temp,
                });
            }
            Err(e) => {
                self.push_output(format!("❌ 启动失败：{e}"));
                self.status = status_line();
            }
        }
    }

    fn stop(&mut self) {
        if let Some(run) = &mut self.run {
            let _ = run.child.kill();
            self.output.push("已停止".to_string());
        }
        self.run = None;
        self.status = status_line();
    }

    // ---------- 文件操作 ----------
    fn new_doc(&mut self) {
        self.docs.push(Doc {
            path: None,
            name: format!("未命名-{}.yumi", self.docs.len() + 1),
            text: String::new(),
            dirty: false,
        });
        self.active = self.docs.len() - 1;
    }

    fn open_path(&mut self, path: PathBuf) {
        for (i, d) in self.docs.iter().enumerate() {
            if d.path.as_deref() == Some(path.as_path()) {
                self.active = i;
                return;
            }
        }
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                let name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "未命名.yumi".to_string());
                self.docs.push(Doc {
                    path: Some(path),
                    name,
                    text,
                    dirty: false,
                });
                self.active = self.docs.len() - 1;
            }
            Err(e) => self.push_output(format!("❌ 打开失败：{e}")),
        }
    }

    fn save(&mut self, save_as: bool) -> bool {
        let doc = &self.docs[self.active];
        let target = if save_as || doc.path.is_none() {
            None
        } else {
            doc.path.clone()
        };
        match target {
            Some(path) => {
                let text = doc.text.clone();
                match std::fs::write(&path, text.as_bytes()) {
                    Ok(_) => {
                        self.docs[self.active].dirty = false;
                        self.push_output(format!("已保存 {}", path.display()));
                        true
                    }
                    Err(e) => {
                        self.push_output(format!("❌ 保存失败：{e}"));
                        false
                    }
                }
            }
            None => {
                let start = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                let name = self.docs[self.active].name.clone();
                self.dialog = Some(FileDialog::new(true, "保存文件", start, &name));
                false
            }
        }
    }

    fn close_tab(&mut self, idx: usize) {
        if idx >= self.docs.len() {
            return;
        }
        if self.docs.len() == 1 {
            self.docs[0] = Doc {
                path: None,
                name: "未命名.yumi".to_string(),
                text: String::new(),
                dirty: false,
            };
            return;
        }
        self.docs.remove(idx);
        if self.active >= self.docs.len() {
            self.active = self.docs.len() - 1;
        }
    }

    fn load_example(&mut self, name: &str, code: &str) {
        self.docs.push(Doc {
            path: None,
            name: name.to_string(),
            text: code.to_string(),
            dirty: false,
        });
        self.active = self.docs.len() - 1;
    }

    // ---------- 界面 ----------
    pub fn ui(&mut self, ui: &mut Ui) {
        let ctx = ui.ctx().clone();
        self.apply_theme(ui);
        // 顶栏、标签栏、状态栏的底色跟随当前配色（这几处面板是透明的，不填会露出深色底）
        let theme = EDITOR_THEMES[self.bg_theme.min(EDITOR_THEMES.len() - 1)];
        let bar_bg = Color32::from_rgb(theme.1 .0, theme.1 .1, theme.1 .2);

        // 弹窗
        if let Some(mut dialog) = self.dialog.take() {
            match dialog.show(&ctx) {
                Some(Some(path)) => {
                    if dialog_is_save(&dialog) {
                        let text = self.docs[self.active].text.clone();
                        match std::fs::write(&path, text.as_bytes()) {
                            Ok(_) => {
                                let name = path
                                    .file_name()
                                    .map(|n| n.to_string_lossy().to_string())
                                    .unwrap_or_default();
                                self.docs[self.active].path = Some(path);
                                self.docs[self.active].name = name;
                                self.docs[self.active].dirty = false;
                                self.push_output(format!("已保存 {}", self.docs[self.active].name));
                            }
                            Err(e) => self.push_output(format!("❌ 保存失败：{e}")),
                        }
                    } else {
                        self.open_path(path);
                    }
                }
                Some(None) => {}
                None => self.dialog = Some(dialog),
            }
        }

        if self.about {
            egui::Window::new("关于 YumiLang")
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, egui::vec2(0.0, 0.0))
                .open(&mut self.about)
                .show(&ctx, |ui| {
                    ui.heading(format!("YumiLang {}", generated::VERSION));
                    ui.label("中文优先的桌面编程语言，一套核心多端复用。");
                    ui.add_space(6.0);
                    ui.label("· 原生窗口，不依赖浏览器内核");
                    ui.label("· 单个可执行文件，装上就能用");
                    ui.label("· 中英文符号等价，怎么写都认");
                    ui.label("· Linux / Windows / macOS 同一份源码");
                });
        }

        if self.help {
            egui::Window::new("语法速查")
                .collapsible(false)
                .default_width(520.0)
                .anchor(egui::Align2::CENTER_CENTER, egui::vec2(0.0, 0.0))
                .open(&mut self.help)
                .show(&ctx, |ui| {
                    egui::ScrollArea::vertical().max_height(460.0).show(ui, |ui| {
                        ui.label(RichText::new(CHEATSHEET).monospace().size(13.0));
                    });
                });
        }

        if let Some(idx) = self.close_confirm {
            egui::Window::new("未保存的修改")
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, egui::vec2(0.0, 0.0))
                .show(&ctx, |ui| {
                    ui.label(format!("「{}」有未保存的修改，仍要关闭吗？", self.docs[idx].name));
                    ui.horizontal(|ui| {
                        if ui.button("保存并关闭").clicked() {
                            self.active = idx;
                            if self.save(false) {
                                self.close_tab(idx);
                            }
                            self.close_confirm = None;
                        }
                        if ui.button("直接关闭").clicked() {
                            self.close_tab(idx);
                            self.close_confirm = None;
                        }
                        if ui.button("取消").clicked() {
                            self.close_confirm = None;
                        }
                    });
                });
        }

        // 顶部菜单
        egui::Panel::top("yumi-menu")
            .frame(
                egui::Frame::NONE
                    .fill(bar_bg)
                    .inner_margin(egui::Margin::symmetric(6, 3)),
            )
            .show(ui, |ui| {
                egui::MenuBar::new().ui(ui, |ui| {
                    ui.menu_button("文件", |ui| {
                        if ui.button("新建        Ctrl+N").clicked() {
                            self.new_doc();
                            ui.close();
                        }
                        if ui.button("打开…      Ctrl+O").clicked() {
                            let start = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                            self.dialog = Some(FileDialog::new(false, "打开文件", start, ""));
                            ui.close();
                        }
                        if ui.button("保存        Ctrl+S").clicked() {
                            self.save(false);
                            ui.close();
                        }
                        if ui.button("另存为…").clicked() {
                            self.save(true);
                            ui.close();
                        }
                        ui.separator();
                        if ui.button("关闭当前标签").clicked() {
                            if self.docs[self.active].dirty {
                                self.close_confirm = Some(self.active);
                            } else {
                                let idx = self.active;
                                self.close_tab(idx);
                            }
                            ui.close();
                        }
                        if ui.button("退出").clicked() {
                            ui.ctx().send_viewport_cmd(ViewportCommand::Close);
                        }
                    });
                    ui.menu_button("运行", |ui| {
                        if ui.button("运行        F5").clicked() {
                            self.run_now();
                            ui.close();
                        }
                        if ui.button("停止").clicked() {
                            self.stop();
                            ui.close();
                        }
                        if ui.button("清空输出").clicked() {
                            self.output.clear();
                            ui.close();
                        }
                    });
                    ui.menu_button("示例", |ui| {
                        for (name, code) in generated::EXAMPLES {
                            if ui.button(*name).clicked() {
                                self.load_example(name, code);
                                ui.close();
                            }
                        }
                    });
                    ui.menu_button("设置", |ui| {
                        ui.label(RichText::new("背景颜色").size(12.0).weak());
                        for (i, (name, ..)) in EDITOR_THEMES.iter().enumerate() {
                            if ui.radio(self.bg_theme == i, *name).clicked() {
                                self.bg_theme = i;
                                ui.close();
                            }
                        }
                    });
                    ui.menu_button("帮助", |ui| {
                        if ui.button("语法速查").clicked() {
                            self.help = true;
                            ui.close();
                        }
                        if ui.button("关于").clicked() {
                            self.about = true;
                            ui.close();
                        }
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if self.running() {
                            if ui.button("■ 停止").clicked() {
                                self.stop();
                            }
                        } else if ui.button("▶ 运行").clicked() {
                            self.run_now();
                        }
                    });
                });
            });

        // 底部状态栏
        egui::Panel::bottom("yumi-status")
            .frame(
                egui::Frame::NONE
                    .fill(bar_bg)
                    .inner_margin(egui::Margin::symmetric(8, 2)),
            )
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(&self.status).size(12.0).weak());
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.label(
                            RichText::new(format!(
                                "第 {} 行 第 {} 列 · YumiLang {}",
                                self.line,
                                self.col,
                                generated::VERSION
                            ))
                            .size(12.0)
                            .weak(),
                        );
                    });
                });
            });

        // 底部控制台：输出与输入在同一块里，像终端一样边看边敲
        egui::Panel::bottom("yumi-console")
            .resizable(true)
            .default_size(190.0)
            .min_size(110.0)
            .max_size(300.0)
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("控制台").size(12.0).strong());
                    let tip = if self.running() {
                        "程序运行中 · 在下面输入，回车发送"
                    } else {
                        "F5 运行 · 也可以先输入，运行后自动发送"
                    };
                    ui.label(RichText::new(tip).size(12.0).weak());
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui.small_button("清空").clicked() {
                            self.output.clear();
                        }
                    });
                });
                ui.separator();

                // 上面是输出，输入行固定在面板底部
                let list_h = (ui.available_height() - 38.0).max(40.0);
                let mut area = egui::ScrollArea::vertical()
                    .id_salt("yumi-console-scroll")
                    .auto_shrink([false, false])
                    .max_height(list_h);
                if self.scroll_console {
                    area = area.vertical_scroll_offset(1_000_000.0);
                    self.scroll_console = false;
                }
                area.show(ui, |ui| {
                        for line in &self.output {
                            let mut text = RichText::new(line).monospace().size(13.0);
                            if line.starts_with("› ") {
                                text = text.color(Color32::from_rgb(110, 200, 160));
                            }
                            ui.label(text);
                        }
                    });

                ui.separator();
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("›")
                            .monospace()
                            .size(15.0)
                            .color(Color32::from_rgb(110, 200, 160)),
                    );
                    let resp = ui.add_sized(
                        [ui.available_width(), 24.0],
                        egui::TextEdit::singleline(&mut self.console_input)
                            .hint_text("输入后回车，发送给程序")
                            .font(egui::TextStyle::Monospace),
                    );
                    let enter = ui.input(|i| i.key_pressed(egui::Key::Enter));
                    if resp.lost_focus() && enter {
                        self.send_console_line();
                        resp.request_focus();
                    }
                });
            });

        // 标签栏
        egui::Panel::top("yumi-tabs")
            .frame(
                egui::Frame::NONE
                    .fill(bar_bg)
                    .inner_margin(egui::Margin::symmetric(4, 2)),
            )
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    let mut to_close = None;
                    let mut to_activate = None;
                    for (i, doc) in self.docs.iter().enumerate() {
                        let title = if doc.dirty {
                            format!("● {}", doc.name)
                        } else {
                            doc.name.clone()
                        };
                        let selected = i == self.active;
                        let resp = ui.selectable_label(selected, title);
                        if resp.clicked() {
                            to_activate = Some(i);
                        }
                        resp.context_menu(|ui| {
                            if ui.button("关闭").clicked() {
                                to_close = Some(i);
                                ui.close();
                            }
                        });
                    }
                    if let Some(i) = to_activate {
                        self.active = i;
                    }
                    if let Some(i) = to_close {
                        if self.docs[i].dirty {
                            self.close_confirm = Some(i);
                        } else {
                            self.close_tab(i);
                        }
                    }
                });
            });

        // 编辑器
        let active = self.active.min(self.docs.len().saturating_sub(1));
        let hl_cell = self.highlighter.clone();
        let mut layouter = move |ui: &Ui, text: &dyn egui::TextBuffer, wrap: f32| {
            hl_cell.borrow_mut().layout(ui, text.as_str(), wrap)
        };
        let mut line = self.line;
        let mut col = self.col;
        let mut changed = false;
        egui::CentralPanel::default().show(ui, |ui| {
            let text = &mut self.docs[active].text;
            let before = text.clone();
            egui::ScrollArea::both()
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    let output = egui::TextEdit::multiline(text)
                        .desired_width(f32::INFINITY)
                        .desired_rows(30)
                        .code_editor()
                        .layouter(&mut layouter)
                        .show(ui);
                    if let Some(range) = output.cursor_range {
                        let idx = range.primary.index.0;
                        let prefix: String = text.chars().take(idx).collect();
                        line = prefix.matches('\n').count() + 1;
                        col = prefix.rsplit('\n').next().map(|s| s.chars().count() + 1).unwrap_or(1);
                    }
            });
            if *text != before {
                changed = true;
            }
        });
        self.line = line;
        self.col = col;
        if changed {
            self.docs[active].dirty = true;
        }

        // 快捷键
        if ctx.input_mut(|i| i.consume_key(egui::Modifiers::CTRL, egui::Key::S)) {
            self.save(false);
        }
        if ctx.input_mut(|i| i.consume_key(egui::Modifiers::CTRL, egui::Key::O)) {
            let start = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
            self.dialog = Some(FileDialog::new(false, "打开文件", start, ""));
        }
        if ctx.input_mut(|i| i.consume_key(egui::Modifiers::CTRL, egui::Key::N)) {
            self.new_doc();
        }
        if ctx.input_mut(|i| i.consume_key(egui::Modifiers::NONE, egui::Key::F5)) {
            self.run_now();
        }

        if let Some(note) = &self.font_note {
            let _ = note;
        }
    }
}

fn dialog_is_save(d: &FileDialog) -> bool {
    d.save
}

fn status_line() -> String {
    format!("就绪 · YumiLang {} 桌面版", generated::VERSION)
}

const CHEATSHEET: &str = r##"变量
  设 名字 为 "小明"        设 年龄 为 18
  常 圆周率 为 3.14159      常量不可修改
  名字 = "小红"             直接赋值也可以

输出与输入
  打印 "你好"               也可以写 输出 / print
  打印 "年龄：{年龄}"        文本里用 {表达式} 插值
  名字 是 输入("你叫什么？")  等待用户输入

判断
  若 年龄 >= 18 则
      打印 "成年"
  否则若 年龄 >= 12 则
      打印 "少年"
  否则
      打印 "儿童"

循环
  重复 5 次
      打印 "第 {次} 次"       循环里可以用「次」计数
  当 条件
      ...
  遍历 项 于 [1, 2, 3]
      ...
  跳出 / 跳过

函数
  函数 打招呼(名字, 问候 = "你好")
      返回 "{问候}，{名字}！"
  打印 打招呼("小羽")

集合
  列表 是 [1, 2, 3]
  字典 是 {"名字": "小羽", "年龄": 18}
  列表.添加(4)   列表.长度   字典["名字"]

窗口（原生系统窗口）
  窗口 是 窗口("标题", 640, 460)
  标签(窗口, "你好")
  按钮(窗口, "点我").点击(() => 提示框("点到了"))
  输入框(窗口, "默认文字")
  勾选框(窗口, "同意").改变时((值) => 打印 值)
  滑块(窗口, 0, 100).改变时((值) => 打印 值)
  进度条(窗口, 100)
  下拉框(窗口, ["甲", "乙", "丙"]).选择时((值) => 打印 值)
  画布(窗口, 380, 260).画圆(100, 80, 30)
  行(窗口) / 列(窗口) / 分割线(窗口)
  单选框(窗口, ["甲", "乙"])      列表框(窗口, ["一", "二"])
  表格(窗口, ["姓名", "分数"])     表格.添加行(["小明", 92])
  页签 是 标签页(窗口)            页 是 页签.添加页("第一页")
  分组框(窗口, "分组")             数值输入(窗口, 0, 100)
  滚动区(窗口, 200)                图片(窗口, "照片.png", 120, 120)
  分隔面板(窗口, "竖")             拖动中间的分隔条可调整
  栏 是 菜单栏(窗口)               文件 是 菜单(栏, "文件")
  菜单项(文件, "退出", "Ctrl+Q").点击(退出程序)
  控件.提示 是 "悬停说明"          控件.菜单 是 ["复制", "粘贴"]
  窗口.居中()  窗口.置顶(真)  窗口.全屏(真)  窗口.按键时(f)
  窗口.每帧(f)              每秒约 60 次刷新，f 收到 {dt, t, w, h}
  窗口.运行()                进入窗口事件循环

对话框
  提示框("消息")  确认框("确定吗？")  输入提示("名字")
  警告框("小心")  错误框("出错了")
  选择文件()  保存文件()  选颜色("#4b7bec")  选字体()
  剪贴板写入("文字")  剪贴板读取()

符号随便写
  ，和 , 一样     。和 ; 一样    （）和 () 一样
  「文本」和 "文本" 一样          ！和 ! 一样
"##;

// ==================== 程序窗口宿主 ====================

struct PendingDialog {
    kind: String,
    title: String,
    message: String,
    input: String,
    file: Option<FileDialog>,
    reply: mpsc::Sender<Reply>,
    color: [f32; 3],
    font_size: f32,
    bold: bool,
    italic: bool,
}

struct HostUi {
    store: Store,
    dialogs: Vec<PendingDialog>,
    bridge: Arc<Bridge>,
    quit: bool,
    next_id: u64,
    /// 程序启动时刻，用来给「每帧」回调算出运行了多少秒
    start: std::time::Instant,
    /// 每个窗口上一次发出「每帧」事件的时刻，用来算真实帧间隔
    frame_at: std::collections::HashMap<u64, std::time::Instant>,
}

pub struct Host {
    bridge: Arc<Bridge>,
    rx: Receiver<Cmd>,
    shared: Arc<Mutex<HostUi>>,
    timers: std::collections::HashMap<String, Arc<AtomicBool>>,
    finished: bool,
    exit_sent: bool,
    output: Vec<String>,
    clipboard: Option<arboard::Clipboard>,
    clip_fallback: String,
    root_hidden: bool,
    theme_ready: bool,
}

impl Host {
    pub fn new() -> (Self, Arc<Bridge>) {
        let (bridge, rx) = Bridge::new();
        let shared = Arc::new(Mutex::new(HostUi {
            store: Store::default(),
            dialogs: Vec::new(),
            bridge: bridge.clone(),
            quit: false,
            next_id: 1_000_000,
            start: std::time::Instant::now(),
            frame_at: std::collections::HashMap::new(),
        }));
        (
            Host {
                bridge: bridge.clone(),
                rx,
                shared,
                timers: std::collections::HashMap::new(),
                finished: false,
                exit_sent: false,
                output: Vec::new(),
                clipboard: None,
                clip_fallback: String::new(),
                root_hidden: false,
                theme_ready: false,
            },
            bridge,
        )
    }

    pub fn logic(&mut self, ctx: &egui::Context) {
        // 固定用深色控件，避免跟随系统主题变化导致窗口忽明忽暗
        if !self.theme_ready {
            ctx.set_visuals(egui::Visuals::dark());
            self.theme_ready = true;
        }
        // 运行程序时不需要编辑器主窗口，把它藏起来（某些窗口管理器会忽略初始的隐藏设置）
        if !self.root_hidden {
            ctx.send_viewport_cmd(ViewportCommand::Visible(false));
            self.root_hidden = true;
        }
        while let Ok(cmd) = self.rx.try_recv() {
            self.handle(cmd, ctx);
        }

        let mut quit = false;
        {
            let mut shared = self.shared.lock().unwrap();
            let mut closed: Vec<u64> = Vec::new();
            for win in shared.store.windows.iter_mut() {
                if win.close_requested {
                    win.close_requested = false;
                    closed.push(win.id);
                }
            }
            for id in closed {
                let token = shared
                    .store
                    .widgets
                    .get(&id)
                    .and_then(|w| w.events.get("close").cloned());
                match token {
                    Some(t) => {
                        shared.bridge.push_event(format!("{{\"token\":\"{t}\"}}"));
                    }
                    None => {
                        ctx.send_viewport_cmd_to(viewport_id(id), ViewportCommand::Close);
                        shared.store.remove_window(id);
                    }
                }
            }
            if shared.quit || (self.finished && shared.store.windows.is_empty()) {
                quit = true;
            }
        }

        if quit && !self.exit_sent {
            self.exit_sent = true;
            self.bridge.push_event(String::new());
            // 先让 JS 侧输出落地，再直接退出：某些窗口管理器下关闭子视口会让 winit 在
            // 窗口销毁后再去查询坐标而崩溃，这里主动结束进程更稳。
            use std::io::Write;
            let _ = std::io::stdout().flush();
            std::process::exit(0);
        }

        draw_windows(ctx, self);
    }

    fn handle(&mut self, cmd: Cmd, ctx: &egui::Context) {
        match cmd {
            Cmd::Create {
                id,
                parent,
                kind,
                props,
                reply,
            } => {
                let mut shared = self.shared.lock().unwrap();
                if kind == Kind::Window {
                    shared.store.add_window(id, &props);
                } else {
                    let parent_id = if parent == 0 {
                        shared.store.default_parent()
                    } else {
                        parent
                    };
                    shared.store.widgets.insert(
                        id,
                        widgets::Widget {
                            id,
                            kind,
                            parent: parent_id,
                            props,
                            children: Vec::new(),
                            events: std::collections::HashMap::new(),
                            canvas: Vec::new(),
                            focus: false,
                            image_tex: None,
                            image_error: None,
                            autoscroll: false,
                        },
                    );
                    if let Some(p) = shared.store.widgets.get_mut(&parent_id) {
                        p.children.push(id);
                    }
                }
                let _ = reply.send(Ok(Val::Null));
            }
            Cmd::Set {
                id,
                prop,
                value,
                reply,
            } => {
                let mut shared = self.shared.lock().unwrap();
                let mut ok = false;
                let mut is_window = false;
                if let Some(w) = shared.store.widgets.get_mut(&id) {
                    is_window = w.kind == Kind::Window;
                    ok = widgets::set_prop(w, &prop, &value);
                }
                if ok && is_window {
                    if let Some(win) = shared.store.windows.iter_mut().find(|x| x.id == id) {
                        if prop == "title" {
                            win.title = value.as_str();
                            win.dirty = true;
                        }
                    }
                }
                let _ = reply.send(if ok {
                    Ok(Val::Null)
                } else {
                    Err(format!("没有这个控件或属性：{id}/{prop}"))
                });
            }
            Cmd::Get { id, prop, reply } => {
                let shared = self.shared.lock().unwrap();
                let v = shared
                    .store
                    .widgets
                    .get(&id)
                    .map(|w| widgets::get_prop(w, &prop))
                    .unwrap_or(Val::Null);
                let _ = reply.send(Ok(v));
            }
            Cmd::Bind {
                id,
                event,
                token,
                reply,
            } => {
                let mut shared = self.shared.lock().unwrap();
                if let Some(w) = shared.store.widgets.get_mut(&id) {
                    w.events.insert(event, token);
                }
                let _ = reply.send(Ok(Val::Null));
            }
            Cmd::Call {
                id,
                method,
                args,
                reply,
            } => {
                let mut shared = self.shared.lock().unwrap();
                let result = Self::call_widget(&mut shared, ctx, id, &method, &args);
                let _ = reply.send(Ok(result));
            }
            Cmd::Dialog {
                kind,
                message,
                title,
                default,
                reply,
            } => {
                let mut shared = self.shared.lock().unwrap();
                let mut file = None;
                if kind == "open" || kind == "save" {
                    let start = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
                    let name = default.clone().unwrap_or_default();
                    file = Some(FileDialog::new(kind == "save", &title, start, &name));
                }
                shared.dialogs.push(PendingDialog {
                    kind,
                    title,
                    message,
                    input: default.unwrap_or_default(),
                    file,
                    reply,
                    color: [64.0, 132.0, 235.0],
                    font_size: 15.0,
                    bold: false,
                    italic: false,
                });
            }
            Cmd::Timer {
                ms,
                token,
                repeat,
                reply,
            } => {
                let flag = Arc::new(AtomicBool::new(false));
                self.timers.insert(token.clone(), flag.clone());
                let bridge = self.bridge.clone();
                let tk = token.clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_millis(ms.max(10)));
                    if flag.load(Ordering::Relaxed) {
                        break;
                    }
                    bridge.push_event(format!("{{\"token\":\"{tk}\"}}"));
                    if !repeat {
                        break;
                    }
                });
                let _ = reply.send(Ok(Val::Null));
            }
            Cmd::TimerStop { token, reply } => {
                if let Some(flag) = self.timers.remove(&token) {
                    flag.store(true, Ordering::Relaxed);
                }
                let _ = reply.send(Ok(Val::Null));
            }
            Cmd::Run { reply } => {
                let _ = reply.send(Ok(Val::Null));
            }
            Cmd::Quit { id, reply } => {
                {
                    let mut shared = self.shared.lock().unwrap();
                    shared.store.remove_window(id);
                    if shared.store.windows.is_empty() {
                        shared.quit = true;
                    }
                }
                let _ = reply.send(Ok(Val::Null));
            }
            Cmd::ClipboardGet { reply } => {
                let mut text = String::new();
                if self.clipboard.is_none() {
                    self.clipboard = arboard::Clipboard::new().ok();
                }
                if let Some(cb) = &mut self.clipboard {
                    if let Ok(t) = cb.get_text() {
                        text = t;
                    }
                }
                if text.is_empty() {
                    text = self.clip_fallback.clone();
                }
                let _ = reply.send(Ok(Val::Str(text)));
            }
            Cmd::ClipboardSet { text, reply } => {
                self.clip_fallback = text.clone();
                if self.clipboard.is_none() {
                    self.clipboard = arboard::Clipboard::new().ok();
                }
                if let Some(cb) = &mut self.clipboard {
                    let _ = cb.set_text(text.clone());
                }
                ctx.copy_text(text);
                let _ = reply.send(Ok(Val::Null));
            }
            Cmd::Output(line) => {
                println!("{line}");
                self.output.push(line);
            }
            Cmd::Input { prompt, reply } => {
                if !prompt.is_empty() {
                    print!("{prompt}");
                    let _ = std::io::stdout().flush();
                }
                std::thread::spawn(move || {
                    use std::io::BufRead;
                    let mut line = String::new();
                    let _ = std::io::stdin().lock().read_line(&mut line);
                    let _ = reply.send(line.trim_end_matches(['\n', '\r']).to_string());
                });
            }
            Cmd::Error(text) => {
                eprintln!("{text}");
                self.output.push(text);
            }
            Cmd::Done => {
                self.finished = true;
            }
        }
    }

    fn call_widget(
        shared: &mut HostUi,
        ctx: &egui::Context,
        id: u64,
        method: &str,
        args: &[Val],
    ) -> Val {
        // 标签页新增页：需要额外创建一个页面容器
        let kind = shared.store.widgets.get(&id).map(|w| w.kind);
        if kind == Some(Kind::Notebook) && method == "addpage" {
            let title = args.first().map(|v| v.as_str()).unwrap_or_default();
            let pid = shared.next_id;
            shared.next_id += 1;
            shared.store.widgets.insert(
                pid,
                widgets::Widget {
                    id: pid,
                    kind: Kind::Page,
                    parent: id,
                    props: crate::bridge::Props {
                        title: title.clone(),
                        ..Default::default()
                    },
                    children: Vec::new(),
                    events: std::collections::HashMap::new(),
                    canvas: Vec::new(),
                    focus: false,
                    image_tex: None,
                    image_error: None,
                    autoscroll: false,
                },
            );
            if let Some(nb) = shared.store.widgets.get_mut(&id) {
                nb.children.push(pid);
                nb.props.values.push(title);
                if nb.props.values.len() == 1 {
                    nb.props.value = 0.0;
                }
            }
            return Val::Num(pid as f64);
        }

        let store = &mut shared.store;
        let Some(w) = store.widgets.get_mut(&id) else {
            return Val::Null;
        };

        // ---------- 窗口管理 ----------
        if w.kind == Kind::Window {
            if let Some(win) = store.windows.iter_mut().find(|x| x.id == id) {
                match method {
                    "size" => {
                        if let Some(width) = args.first().map(|v| v.as_num() as f32) {
                            win.width = width;
                            w.props.width = Some(width);
                        }
                        if let Some(height) = args.get(1).map(|v| v.as_num() as f32) {
                            win.height = height;
                            w.props.height = Some(height);
                        }
                        win.dirty = true;
                    }
                    "center" => {
                        win.centered = true;
                        win.center_done = false;
                        win.dirty = true;
                    }
                    "ontop" => {
                        win.topmost = args.first().map(|v| v.as_bool()).unwrap_or(true);
                        win.dirty = true;
                    }
                    "fullscreen" => {
                        win.fullscreen = args.first().map(|v| v.as_bool()).unwrap_or(true);
                        win.dirty = true;
                    }
                    "maximize" => {
                        win.maximized = args.first().map(|v| v.as_bool()).unwrap_or(true);
                        win.dirty = true;
                    }
                    "resizable" => {
                        win.resizable = args.first().map(|v| v.as_bool()).unwrap_or(true);
                        win.dirty = true;
                    }
                    "decorated" => {
                        win.decorated = args.first().map(|v| v.as_bool()).unwrap_or(true);
                        win.dirty = true;
                    }
                    "minsize" => {
                        if let Some(width) = args.first().map(|v| v.as_num() as f32) {
                            win.min_w = width.max(80.0);
                        }
                        if let Some(height) = args.get(1).map(|v| v.as_num() as f32) {
                            win.min_h = height.max(60.0);
                        }
                        win.dirty = true;
                    }
                    "focus" => {
                        ctx.send_viewport_cmd_to(viewport_id(id), ViewportCommand::Focus);
                    }
                    "icon" => {
                        if let Some(path) = args.first().map(|v| v.as_str()) {
                            if let Some(icon) = load_icon(&path) {
                                ctx.send_viewport_cmd_to(
                                    viewport_id(id),
                                    ViewportCommand::Icon(Some(std::sync::Arc::new(icon))),
                                );
                            }
                        }
                    }
                    _ => {}
                }
                return Val::Null;
            }
        }

        // ---------- 普通控件 ----------
        match (w.kind, method) {
            // 一次回调里的绘制合成一批送到，界面画完这批才刷新，不会出现画到一半的画面
            (Kind::Canvas, "batch") => {
                let raw = args.first().map(|v| v.as_str()).unwrap_or_default();
                if let Ok(Value::Array(ops)) = serde_json::from_str::<Value>(&raw) {
                    for op in ops {
                        let name = op.get(0).and_then(|v| v.as_str()).unwrap_or("");
                        let call_args: Vec<Val> = op
                            .get(1)
                            .and_then(|v| v.as_array())
                            .map(|items| items.iter().map(Val::from_json).collect())
                            .unwrap_or_default();
                        canvas_op(w, name, &call_args);
                    }
                    ctx.request_repaint();
                }
            }
            (Kind::Canvas, other) => canvas_op(w, other, &args),
            (Kind::Textarea, "append") => w
                .props
                .text
                .push_str(&args.first().map(|v| v.as_str()).unwrap_or_default()),
            (Kind::Textarea, "scrollend") => w.autoscroll = true,
            (Kind::Textarea, "clear") | (Kind::Entry, "clear") => w.props.text.clear(),
            (Kind::Entry, "focus") | (Kind::Textarea, "focus") => w.focus = true,
            (Kind::Listbox, "add") => {
                w.props.values.push(args.first().map(|v| v.as_str()).unwrap_or_default())
            }
            (Kind::Listbox, "remove") | (Kind::Table, "removerow") => {
                let index = args.first().map(|v| v.as_num() as usize).unwrap_or(0);
                if w.kind == Kind::Listbox {
                    if index < w.props.values.len() {
                        w.props.values.remove(index);
                    }
                } else if index < w.props.rows.len() {
                    w.props.rows.remove(index);
                }
            }
            (Kind::Table, "addrow") => {
                if let Some(first) = args.first() {
                    w.props.rows.push(as_list(first));
                } else {
                    w.props.rows.push(Vec::new());
                }
            }
            (Kind::Listbox, "clear") => {
                w.props.values.clear();
                w.props.value = 0.0;
            }
            (Kind::Table, "clear") => {
                w.props.rows.clear();
                w.props.value = 0.0;
            }
            (Kind::Listbox, "select") | (Kind::Table, "selectrow") | (Kind::Notebook, "selecttab") => {
                w.props.value = args.first().map(|v| v.as_num()).unwrap_or(0.0);
            }
            (Kind::Notebook, "pages") => {
                return Val::Str(serde_json::json!(w.props.values).to_string());
            }
            (Kind::Image, "reload") => {
                w.image_tex = None;
                w.image_error = None;
            }
            (kind, "size") => {
                let width = args.first().map(|v| v.as_num() as f32);
                let height = args.get(1).map(|v| v.as_num() as f32);
                if let Some(width) = width {
                    w.props.width = Some(width);
                }
                if let Some(height) = height {
                    w.props.height = Some(height);
                }
                if kind == Kind::Window {
                    if let Some(win) = store.windows.iter_mut().find(|x| x.id == id) {
                        if let Some(width) = width {
                            win.width = width;
                        }
                        if let Some(height) = height {
                            win.height = height;
                        }
                        win.dirty = true;
                    }
                }
            }
            (_, "clear") => w.children.clear(),
            _ => {}
        }
        Val::Null
    }
}

/// 加载窗口图标（PNG / ICO 等，image 库支持的格式都行）
fn load_icon(path: &str) -> Option<egui::IconData> {
    let img = image::open(path).ok()?.to_rgba8();
    Some(egui::IconData {
        rgba: img.as_raw().clone(),
        width: img.width(),
        height: img.height(),
    })
}

/// 把 [[x, y], ...] 形式的数据转成画布坐标点
/// 把一个画布绘制动作记到控件上；整批绘制和单次绘制都走这里
fn canvas_op(w: &mut widgets::Widget, method: &str, args: &[Val]) {
    let n = |i: usize| args.get(i).map(|v| v.as_num() as f32).unwrap_or(0.0);
    match method {
        "line" => {
            let color = args.get(4).and_then(|v| crate::util::parse_color(&v.as_str(), None));
            let width = args.get(5).map(|v| v.as_num() as f32).unwrap_or(2.0);
            w.canvas
                .push(widgets::CanvasOp::Line(n(0), n(1), n(2), n(3), color, width));
        }
        "rect" => {
            let outline = args.get(4).and_then(|v| crate::util::parse_color(&v.as_str(), None));
            let fill = args
                .get(5)
                .filter(|v| !v.as_str().is_empty())
                .and_then(|v| crate::util::parse_color(&v.as_str(), None));
            w.canvas
                .push(widgets::CanvasOp::Rect(n(0), n(1), n(2), n(3), outline, fill));
        }
        "circle" => {
            let outline = args.get(3).and_then(|v| crate::util::parse_color(&v.as_str(), None));
            let fill = args
                .get(4)
                .filter(|v| !v.as_str().is_empty())
                .and_then(|v| crate::util::parse_color(&v.as_str(), None));
            w.canvas
                .push(widgets::CanvasOp::Circle(n(0), n(1), n(2), outline, fill));
        }
        "oval" => {
            let outline = args.get(4).and_then(|v| crate::util::parse_color(&v.as_str(), None));
            let fill = args
                .get(5)
                .filter(|v| !v.as_str().is_empty())
                .and_then(|v| crate::util::parse_color(&v.as_str(), None));
            w.canvas.push(widgets::CanvasOp::Ellipse(
                n(0), n(1), n(2), n(3), outline, fill,
            ));
        }
        "polyline" | "polygon" => {
            let points = args.first().map(parse_points).unwrap_or_default();
            let outline = args.get(1).and_then(|v| crate::util::parse_color(&v.as_str(), None));
            let fill = args
                .get(2)
                .filter(|v| !v.as_str().is_empty())
                .and_then(|v| crate::util::parse_color(&v.as_str(), None));
            w.canvas
                .push(widgets::CanvasOp::Polygon(points, outline, fill, method == "polygon"));
        }
        "text" => {
            let text = args.get(2).map(|v| v.as_str()).unwrap_or_default();
            let size = args.get(3).map(|v| v.as_num() as f32).unwrap_or(14.0);
            let color = args.get(4).and_then(|v| crate::util::parse_color(&v.as_str(), None));
            w.canvas
                .push(widgets::CanvasOp::Text(n(0), n(1), text, size, color));
        }
        "clear" => w.canvas.clear(),
        _ => {}
    }
}

fn parse_points(v: &Val) -> Vec<(f32, f32)> {
    let text = v.as_str();
    let parsed: Vec<Vec<f64>> = serde_json::from_str(&text).unwrap_or_default();
    parsed
        .into_iter()
        .filter_map(|p| {
            if p.len() >= 2 {
                Some((p[0] as f32, p[1] as f32))
            } else {
                None
            }
        })
        .collect()
}

/// 把列表值（可能是 JSON 数组字符串）转成文本列表
fn as_list(v: &Val) -> Vec<String> {
    let text = v.as_str();
    if let Ok(items) = serde_json::from_str::<Vec<Value>>(&text) {
        return items
            .into_iter()
            .map(|item| item.as_str().map(str::to_string).unwrap_or_else(|| item.to_string()))
            .collect();
    }
    if text.is_empty() {
        Vec::new()
    } else {
        vec![text]
    }
}

fn viewport_id(window_id: u64) -> egui::ViewportId {
    egui::ViewportId::from_hash_of(format!("yumi-window-{window_id}"))
}

/// 每个程序窗口一个真实的系统窗口
pub fn draw_windows(ctx: &egui::Context, host: &Host) {
    struct WinView {
        id: u64,
        title: String,
        width: f32,
        height: f32,
        resizable: bool,
        decorated: bool,
        min_w: f32,
        min_h: f32,
        topmost: bool,
        fullscreen: bool,
        maximized: bool,
        background: Option<Color32>,
        /// 这个窗口是否绑定了「每帧」回调
        has_frame: bool,
    }

    let windows: Vec<WinView> = {
        let shared = host.shared.lock().unwrap();
        shared
            .store
            .windows
            .iter()
            .map(|w| WinView {
                id: w.id,
                title: w.title.clone(),
                width: w.width,
                height: w.height,
                resizable: w.resizable,
                decorated: w.decorated,
                min_w: w.min_w,
                min_h: w.min_h,
                topmost: w.topmost,
                fullscreen: w.fullscreen,
                maximized: w.maximized,
                background: shared
                    .store
                    .widgets
                    .get(&w.id)
                    .and_then(|wid| wid.props.background.clone())
                    .as_deref()
                    .and_then(|c| parse_color(c, None)),
                has_frame: shared
                    .store
                    .widgets
                    .get(&w.id)
                    .map(|wid| wid.events.contains_key("frame"))
                    .unwrap_or(false),
            })
            .collect()
    };

    // 有动画窗口时，投递类操作不再各自请求刷新，统一跟着每帧的节奏走
    {
        let any = windows.iter().any(|w| w.has_frame);
        let bridge = host.shared.lock().unwrap().bridge.clone();
        bridge.set_frames_active(any);
        if any {
            bridge.ensure_ticker();
        }
    }

    for (index, v) in windows.into_iter().enumerate() {
        let shared = host.shared.clone();
        let bridge = host.bridge.clone();
        let is_first = index == 0;
        let id = v.id;
        let mut builder = egui::ViewportBuilder::default()
            .with_title(v.title)
            .with_inner_size([v.width, v.height])
            .with_min_inner_size([v.min_w, v.min_h])
            .with_resizable(v.resizable)
            .with_decorations(v.decorated)
            .with_fullscreen(v.fullscreen)
            .with_maximized(v.maximized)
            .with_transparent(false);
        if v.topmost {
            builder = builder.with_always_on_top();
        }
        ctx.show_viewport_deferred(viewport_id(id), builder, move |ui, _class| {
            let ctx = ui.ctx().clone();
            // 关闭按钮
            if ctx.input(|i| i.viewport().close_requested()) {
                let mut s = shared.lock().unwrap();
                if let Some(win) = s.store.windows.iter_mut().find(|w| w.id == id) {
                    win.close_requested = true;
                }
                drop(s);
                ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            }

            // 把程序里改过的窗口属性同步给系统窗口
            {
                let mut s = shared.lock().unwrap();
                if let Some(win) = s.store.windows.iter_mut().find(|w| w.id == id) {
                    if win.dirty {
                        ctx.send_viewport_cmd(ViewportCommand::Title(win.title.clone()));
                        ctx.send_viewport_cmd(ViewportCommand::InnerSize(egui::vec2(
                            win.width, win.height,
                        )));
                        ctx.send_viewport_cmd(ViewportCommand::Resizable(win.resizable));
                        ctx.send_viewport_cmd(ViewportCommand::Decorations(win.decorated));
                        ctx.send_viewport_cmd(ViewportCommand::MinInnerSize(egui::vec2(
                            win.min_w, win.min_h,
                        )));
                        let level = if win.topmost {
                            egui::WindowLevel::AlwaysOnTop
                        } else {
                            egui::WindowLevel::Normal
                        };
                        ctx.send_viewport_cmd(ViewportCommand::WindowLevel(level));
                        if win.fullscreen {
                            ctx.send_viewport_cmd(ViewportCommand::Fullscreen(true));
                        }
                        if win.maximized {
                            ctx.send_viewport_cmd(ViewportCommand::Maximized(true));
                        }
                        win.dirty = false;
                    }
                    if win.centered && !win.center_done {
                        let monitor = ctx.input(|i| i.viewport().monitor_size);
                        if let Some(monitor) = monitor {
                            let pos = egui::pos2(
                                (monitor.x - win.width) / 2.0,
                                (monitor.y - win.height) / 2.0,
                            );
                            ctx.send_viewport_cmd(ViewportCommand::OuterPosition(pos));
                            win.center_done = true;
                        }
                    }
                }
            }

            let mut events: widgets::Events = Vec::new();
            {
                let mut s = shared.lock().unwrap();
                let mut store = std::mem::take(&mut s.store);
                let mut frame = egui::Frame::central_panel(ui.style())
                    .inner_margin(egui::Margin::same(10));
                if let Some(bg) = v.background {
                    let bright = bg.r() as u32 + bg.g() as u32 + bg.b() as u32 > 420;
                    if bright {
                        *ui.visuals_mut() = egui::Visuals::light();
                    }
                    ui.visuals_mut().panel_fill = bg;
                    ui.visuals_mut().extreme_bg_color = if bright {
                        Color32::from_rgb(236, 239, 244)
                    } else {
                        bg.linear_multiply(0.82)
                    };
                    frame = frame.fill(bg);
                }
                frame.show(ui, |ui| {
                    // 关键：让背景铺满整个窗口，避免只画到内容高度造成“半透明”
                    ui.set_min_size(ui.available_size());
                    widgets::draw(ui, &mut store, id, &mut events);
                });
                s.store = store;
            }
            if !events.is_empty() {
                let s = shared.lock().unwrap();
                for (token, value) in events {
                    s.bridge.push_event(event_json(&token, Some(&value)));
                }
            }

            // 键盘按键事件
            let keys = collect_keys(&ctx);
            if !keys.is_empty() {
                let s = shared.lock().unwrap();
                if let Some(token) = s
                    .store
                    .widgets
                    .get(&id)
                    .and_then(|w| w.events.get("key").cloned())
                {
                    for key in keys {
                        s.bridge.push_event(event_json(&token, Some(&Val::Str(key))));
                    }
                }
            }

            // 「每帧」回调：有窗口绑定它时，界面按约 60 帧每秒刷新，
            // 并把这一帧的间隔、运行时间和窗口尺寸一起送过去
            if v.has_frame {
                let mut s = shared.lock().unwrap();
                let token = s
                    .store
                    .widgets
                    .get(&id)
                    .and_then(|w| w.events.get("frame").cloned());
                if let Some(token) = token {
                    let now = std::time::Instant::now();
                    let gap = s.frame_at.get(&id).map(|t| now.duration_since(*t));
                    // 按真实时间推进：程序偶尔慢下来时动画不会跟着变慢，也不会因刷新太密而加速
                    if gap.is_none_or(|g| g >= std::time::Duration::from_millis(15)) {
                        s.frame_at.insert(id, now);
                        let dt = gap
                            .map(|g| g.as_secs_f64())
                            .unwrap_or(0.016)
                            .clamp(0.001, 0.1);
                        let t = now.duration_since(s.start).as_secs_f64();
                        let (w, h) = match ctx.input(|i| i.viewport().inner_rect.map(|r| r.size())) {
                            Some(size) => (size.x, size.y),
                            None => (v.width, v.height),
                        };
                        let payload = format!(
                            "{{\"dt\":{dt:.4},\"t\":{t:.4},\"w\":{w:.1},\"h\":{h:.1}}}"
                        );
                        s.bridge
                            .push_frame(&token, event_json(&token, Some(&Val::Str(payload))));
                    }
                }
            }

            if is_first {
                draw_dialogs(&ctx, &shared);
            }
            if v.has_frame {
                // 动画窗口由主窗口的定时器驱动，节奏稳定在每秒 60 次左右
                bridge.request_repaint_after(std::time::Duration::from_millis(16));
            } else {
                ctx.request_repaint_after(std::time::Duration::from_millis(120));
            }
        });
    }
}

/// 收集这一帧收到的按键，格式如 `Enter`、`Ctrl+S`
fn collect_keys(ctx: &egui::Context) -> Vec<String> {
    let mut keys = Vec::new();
    ctx.input(|i| {
        if i.viewport().focused == Some(false) {
            return;
        }
        for event in &i.events {
            if let egui::Event::Key {
                key,
                pressed: true,
                modifiers,
                ..
            } = event
            {
                let mut text = String::new();
                if modifiers.ctrl {
                    text.push_str("Ctrl+");
                }
                if modifiers.alt {
                    text.push_str("Alt+");
                }
                if modifiers.shift {
                    text.push_str("Shift+");
                }
                if modifiers.command && !modifiers.ctrl {
                    text.push_str("Win+");
                }
                text.push_str(&format!("{key:?}"));
                keys.push(text);
            }
        }
    });
    keys
}

fn event_json(token: &str, value: Option<&Val>) -> String {
    let mut map = serde_json::Map::new();
    map.insert("token".into(), serde_json::Value::String(token.to_string()));
    match value {
        Some(Val::Str(s)) if s.starts_with('{') && s.ends_with('}') => {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(s) {
                map.insert("value".into(), parsed);
            } else {
                map.insert("value".into(), serde_json::Value::String(s.clone()));
            }
        }
        Some(v) => {
            map.insert("value".into(), v.to_json());
        }
        None => {}
    }
    serde_json::Value::Object(map).to_string()
}

fn draw_dialogs(ctx: &egui::Context, shared: &Arc<Mutex<HostUi>>) {
    let mut resolved: Option<(usize, Reply)> = None;
    {
        let mut s = shared.lock().unwrap();
        for (i, dialog) in s.dialogs.iter_mut().enumerate() {
            if dialog.kind == "open" || dialog.kind == "save" {
                if let Some(file) = dialog.file.as_mut() {
                    if let Some(result) = file.show(ctx) {
                        let value = match result {
                            Some(path) => Val::Str(path.display().to_string()),
                            None => Val::Null,
                        };
                        resolved = Some((i, Ok(value)));
                    }
                }
                continue;
            }

            let title = if dialog.title.is_empty() {
                match dialog.kind.as_str() {
                    "warn" => "警告",
                    "error" => "错误",
                    "confirm" => "请确认",
                    "prompt" => "请输入",
                    "color" => "选择颜色",
                    "font" => "选择字体",
                    _ => "提示",
                }
            } else {
                &dialog.title
            };
            let open = true;
            egui::Window::new(title)
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, egui::vec2(0.0, 0.0))
                .show(ctx, |ui| {
                    let (icon, tint) = match dialog.kind.as_str() {
                        "warn" => ("⚠", Color32::from_rgb(214, 150, 40)),
                        "error" => ("✖", Color32::from_rgb(210, 80, 80)),
                        "confirm" => ("？", Color32::from_rgb(64, 132, 235)),
                        _ => ("", Color32::TRANSPARENT),
                    };
                    if icon.is_empty() {
                        if !dialog.message.is_empty() {
                            ui.label(&dialog.message);
                        }
                    } else {
                        ui.horizontal(|ui| {
                            ui.label(RichText::new(icon).size(22.0).color(tint));
                            if !dialog.message.is_empty() {
                                ui.label(&dialog.message);
                            }
                        });
                    }
                    ui.add_space(8.0);
                    match dialog.kind.as_str() {
                        "prompt" => {
                            let resp = ui.add(
                                egui::TextEdit::singleline(&mut dialog.input).desired_width(260.0),
                            );
                            ui.add_space(6.0);
                            ui.horizontal(|ui| {
                                if ui.button("确定").clicked() || resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
                                    resolved = Some((i, Ok(Val::Str(dialog.input.clone()))));
                                }
                                if ui.button("取消").clicked() {
                                    resolved = Some((i, Ok(Val::Null)));
                                }
                            });
                        }
                        "confirm" => {
                            ui.horizontal(|ui| {
                                if ui.button("确定").clicked() {
                                    resolved = Some((i, Ok(Val::Bool(true))));
                                }
                                if ui.button("取消").clicked() {
                                    resolved = Some((i, Ok(Val::Bool(false))));
                                }
                            });
                        }
                        "color" => {
                            ui.horizontal(|ui| {
                                ui.label("红");
                                ui.add(egui::Slider::new(&mut dialog.color[0], 0.0..=255.0).show_value(false));
                                ui.label("绿");
                                ui.add(egui::Slider::new(&mut dialog.color[1], 0.0..=255.0).show_value(false));
                                ui.label("蓝");
                                ui.add(egui::Slider::new(&mut dialog.color[2], 0.0..=255.0).show_value(false));
                            });
                            let rgb = [
                                dialog.color[0].round().clamp(0.0, 255.0) as u8,
                                dialog.color[1].round().clamp(0.0, 255.0) as u8,
                                dialog.color[2].round().clamp(0.0, 255.0) as u8,
                            ];
                            let hex = format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2]);
                            ui.horizontal(|ui| {
                                let (rect, _) = ui.allocate_exact_size(
                                    egui::vec2(52.0, 24.0),
                                    egui::Sense::hover(),
                                );
                                ui.painter().rect_filled(rect, 3.0, Color32::from_rgb(rgb[0], rgb[1], rgb[2]));
                                ui.label(RichText::new(&hex).monospace());
                            });
                            ui.add_space(6.0);
                            ui.horizontal(|ui| {
                                if ui.button("确定").clicked() {
                                    resolved = Some((i, Ok(Val::Str(hex.clone()))));
                                }
                                if ui.button("取消").clicked() {
                                    resolved = Some((i, Ok(Val::Null)));
                                }
                            });
                        }
                        "font" => {
                            ui.horizontal(|ui| {
                                ui.label("字号");
                                ui.add(
                                    egui::DragValue::new(&mut dialog.font_size)
                                        .range(8.0..=72.0)
                                        .speed(1.0)
                                        .max_decimals(0),
                                );
                            });
                            ui.horizontal(|ui| {
                                ui.checkbox(&mut dialog.bold, "粗体");
                                ui.checkbox(&mut dialog.italic, "斜体");
                            });
                            ui.add_space(4.0);
                            let mut preview = RichText::new("示例文字 Aa 123").size(dialog.font_size);
                            if dialog.bold {
                                preview = preview.strong();
                            }
                            if dialog.italic {
                                preview = preview.italics();
                            }
                            ui.label(preview);
                            ui.add_space(6.0);
                            ui.horizontal(|ui| {
                                if ui.button("确定").clicked() {
                                    let payload = serde_json::json!({
                                        "字号": dialog.font_size.round() as i64,
                                        "粗体": dialog.bold,
                                        "斜体": dialog.italic,
                                    });
                                    resolved = Some((i, Ok(Val::Str(payload.to_string()))));
                                }
                                if ui.button("取消").clicked() {
                                    resolved = Some((i, Ok(Val::Null)));
                                }
                            });
                        }
                        _ => {
                            if ui.button("确定").clicked() {
                                resolved = Some((i, Ok(Val::Null)));
                            }
                        }
                    }
                });
            if !open {
                resolved = Some((i, Ok(Val::Null)));
            }
        }
    }

    if let Some((index, reply)) = resolved {
        let mut s = shared.lock().unwrap();
        if index < s.dialogs.len() {
            let d = s.dialogs.remove(index);
            let _ = d.reply.send(reply);
        }
    }
}
