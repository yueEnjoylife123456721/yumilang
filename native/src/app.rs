// 桌面版主界面：左侧是 IDE，程序运行时每个「窗口()」都是一个真实的系统窗口
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::sync::{Arc, Mutex};

use eframe::egui::{self, Color32, RichText, Ui, ViewportCommand};

use crate::bridge::{Bridge, Cmd, Kind, Reply, Val};
use crate::generated;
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

struct Run {
    child: Child,
    rx: Receiver<String>,
    finished: bool,
    temp: Option<PathBuf>,
}

pub struct Ide {
    docs: Vec<Doc>,
    active: usize,
    output: Vec<String>,
    input_text: String,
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
    bottom_tab: usize,
    seq: usize,
}

const WELCOME: &str = "# 欢迎使用 YumiLang，按 F5 运行这段程序\n打印 \"你好，世界！\"\n\n# 想开窗口？试试「示例」菜单里的窗口程序\n名字 是 \"小羽\"\n打印 \"很高兴认识你，{名字}！\"";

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
            input_text: String::new(),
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
            bottom_tab: 0,
            seq: 0,
        }
    }

    fn push_output(&mut self, line: String) {
        self.output.push(line);
        if self.output.len() > 4000 {
            self.output.drain(..1000);
        }
    }

    // ---------- 每帧逻辑（窗口不可见时也会被调用） ----------
    pub fn logic(&mut self, _ctx: &egui::Context) {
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
                    let tx = tx.clone();
                    std::thread::spawn(move || {
                        let reader = BufReader::new(out);
                        for line in reader.lines().map_while(Result::ok) {
                            if tx.send(line).is_err() {
                                break;
                            }
                        }
                    });
                }
                if let Some(err) = child.stderr.take() {
                    let tx = tx.clone();
                    std::thread::spawn(move || {
                        let reader = BufReader::new(err);
                        for line in reader.lines().map_while(Result::ok) {
                            if tx.send(line).is_err() {
                                break;
                            }
                        }
                    });
                }
                if let Some(mut stdin) = child.stdin.take() {
                    let input = self.input_text.clone();
                    std::thread::spawn(move || {
                        if !input.trim().is_empty() {
                            let _ = writeln!(stdin, "{input}");
                            let _ = stdin.flush();
                        }
                    });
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
                    finished: false,
                    temp,
                });
                self.bottom_tab = 0;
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
            .frame(egui::Frame::NONE.inner_margin(egui::Margin::symmetric(6, 3)))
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
            .frame(egui::Frame::NONE.inner_margin(egui::Margin::symmetric(8, 2)))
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

        // 底部输出
        egui::Panel::bottom("yumi-bottom")
            .resizable(true)
            .default_size(170.0)
            .min_size(80.0)
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.selectable_value(&mut self.bottom_tab, 0, "输出");
                    ui.selectable_value(&mut self.bottom_tab, 1, "程序输入");
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui.small_button("清空").clicked() {
                            self.output.clear();
                        }
                    });
                });
                ui.separator();
                match self.bottom_tab {
                    0 => {
                        egui::ScrollArea::vertical()
                            .stick_to_bottom(true)
                            .auto_shrink([false, false])
                            .show(ui, |ui| {
                                for line in &self.output {
                                    ui.label(RichText::new(line).monospace().size(13.0));
                                }
                            });
                    }
                    _ => {
                        ui.label(RichText::new("每行对应一次 输入()，运行时会自动喂给程序").size(12.0).weak());
                        ui.add(
                            egui::TextEdit::multiline(&mut self.input_text)
                                .desired_rows(4)
                                .desired_width(f32::INFINITY)
                                .font(egui::TextStyle::Monospace),
                        );
                    }
                }
            });

        // 标签栏
        egui::Panel::top("yumi-tabs")
            .frame(egui::Frame::NONE.inner_margin(egui::Margin::symmetric(4, 2)))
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

const CHEATSHEET: &str = r#"变量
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
  窗口.运行()                进入窗口事件循环

对话框
  提示框("消息")  确认框("确定吗？")  输入提示("名字")
  选择文件()  保存文件()

符号随便写
  ，和 , 一样     。和 ; 一样    （）和 () 一样
  「文本」和 "文本" 一样          ！和 ! 一样
"#;

// ==================== 程序窗口宿主 ====================

struct PendingDialog {
    kind: String,
    title: String,
    message: String,
    input: String,
    file: Option<FileDialog>,
    reply: mpsc::Sender<Reply>,
}

struct HostUi {
    store: Store,
    dialogs: Vec<PendingDialog>,
    bridge: Arc<Bridge>,
    quit: bool,
}

pub struct Host {
    bridge: Arc<Bridge>,
    rx: Receiver<Cmd>,
    shared: Arc<Mutex<HostUi>>,
    timers: std::collections::HashMap<String, Arc<AtomicBool>>,
    finished: bool,
    exit_sent: bool,
    output: Vec<String>,
}

impl Host {
    pub fn new() -> (Self, Arc<Bridge>) {
        let (bridge, rx) = Bridge::new();
        let shared = Arc::new(Mutex::new(HostUi {
            store: Store::default(),
            dialogs: Vec::new(),
            bridge: bridge.clone(),
            quit: false,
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
            },
            bridge,
        )
    }

    pub fn logic(&mut self, ctx: &egui::Context) {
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
            ctx.send_viewport_cmd(ViewportCommand::Close);
        }

        draw_windows(ctx, self);
    }

    fn handle(&mut self, cmd: Cmd, _ctx: &egui::Context) {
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
                let ok = match shared.store.widgets.get_mut(&id) {
                    Some(w) => widgets::set_prop(w, &prop, &value),
                    None => false,
                };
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
                Self::call_widget(&mut shared, id, &method, &args);
                let _ = reply.send(Ok(Val::Null));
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

    fn call_widget(shared: &mut HostUi, id: u64, method: &str, args: &[Val]) {
        let Some(w) = shared.store.widgets.get_mut(&id) else {
            return;
        };
        match (w.kind, method) {
            (Kind::Canvas, "line") => {
                let n = |i: usize| args.get(i).map(|v| v.as_num() as f32).unwrap_or(0.0);
                let color = args.get(4).and_then(|v| crate::util::parse_color(&v.as_str(), None));
                let width = args.get(5).map(|v| v.as_num() as f32).unwrap_or(2.0);
                w.canvas
                    .push(widgets::CanvasOp::Line(n(0), n(1), n(2), n(3), color, width));
            }
            (Kind::Canvas, "rect") => {
                let n = |i: usize| args.get(i).map(|v| v.as_num() as f32).unwrap_or(0.0);
                let outline = args.get(4).and_then(|v| crate::util::parse_color(&v.as_str(), None));
                let fill = args
                    .get(5)
                    .filter(|v| !v.as_str().is_empty())
                    .and_then(|v| crate::util::parse_color(&v.as_str(), None));
                w.canvas
                    .push(widgets::CanvasOp::Rect(n(0), n(1), n(2), n(3), outline, fill));
            }
            (Kind::Canvas, "circle") => {
                let n = |i: usize| args.get(i).map(|v| v.as_num() as f32).unwrap_or(0.0);
                let outline = args.get(3).and_then(|v| crate::util::parse_color(&v.as_str(), None));
                let fill = args
                    .get(4)
                    .filter(|v| !v.as_str().is_empty())
                    .and_then(|v| crate::util::parse_color(&v.as_str(), None));
                w.canvas
                    .push(widgets::CanvasOp::Circle(n(0), n(1), n(2), outline, fill));
            }
            (Kind::Canvas, "text") => {
                let n = |i: usize| args.get(i).map(|v| v.as_num() as f32).unwrap_or(0.0);
                let text = args.get(2).map(|v| v.as_str()).unwrap_or_default();
                let size = args.get(3).map(|v| v.as_num() as f32).unwrap_or(14.0);
                let color = args.get(4).and_then(|v| crate::util::parse_color(&v.as_str(), None));
                w.canvas
                    .push(widgets::CanvasOp::Text(n(0), n(1), text, size, color));
            }
            (Kind::Canvas, "clear") => w.canvas.clear(),
            (Kind::Textarea, "append") => {
                w.props.text.push_str(&args.first().map(|v| v.as_str()).unwrap_or_default())
            }
            (Kind::Textarea, "clear") | (Kind::Entry, "clear") => w.props.text.clear(),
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
                    if let Some(win) = shared.store.windows.iter_mut().find(|x| x.id == id) {
                        if let Some(width) = width {
                            win.width = width;
                        }
                        if let Some(height) = height {
                            win.height = height;
                        }
                    }
                }
            }
            (_, "clear") => w.children.clear(),
            _ => {}
        }
    }
}

fn viewport_id(window_id: u64) -> egui::ViewportId {
    egui::ViewportId::from_hash_of(format!("yumi-window-{window_id}"))
}

/// 每个程序窗口一个真实的系统窗口
pub fn draw_windows(ctx: &egui::Context, host: &Host) {
    let windows: Vec<(u64, String, f32, f32)> = {
        let shared = host.shared.lock().unwrap();
        shared
            .store
            .windows
            .iter()
            .map(|w| (w.id, w.title.clone(), w.width, w.height))
            .collect()
    };

    for (index, (id, title, width, height)) in windows.into_iter().enumerate() {
        let shared = host.shared.clone();
        let is_first = index == 0;
        ctx.show_viewport_deferred(
            viewport_id(id),
            egui::ViewportBuilder::default()
                .with_title(title)
                .with_inner_size([width, height])
                .with_min_inner_size([200.0, 120.0]),
            move |ui, _class| {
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

                let mut events: widgets::Events = Vec::new();
                {
                    let mut s = shared.lock().unwrap();
                    let mut store = std::mem::take(&mut s.store);
                    egui::Frame::central_panel(ui.style())
                        .inner_margin(egui::Margin::same(10))
                        .show(ui, |ui| {
                            widgets::draw(ui, &mut store, id, &mut events);
                        });
                    s.store = store;
                }
                if !events.is_empty() {
                    let s = shared.lock().unwrap();
                    for (token, value) in events {
                        s.bridge
                            .push_event(event_json(&token, Some(&value)));
                    }
                }

                if is_first {
                    draw_dialogs(&ctx, &shared);
                }
                ctx.request_repaint_after(std::time::Duration::from_millis(120));
            },
        );
    }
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
                "提示"
            } else {
                &dialog.title
            };
            let open = true;
            egui::Window::new(title)
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, egui::vec2(0.0, 0.0))
                .show(ctx, |ui| {
                    ui.label(&dialog.message);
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
