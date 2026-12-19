// JS 线程 ↔ 界面线程之间的通信层
// 设计：JS 线程发一条命令后阻塞等回复，界面线程每帧取走所有命令并立刻回包，
// 这样语言核心的同步写法（创建窗口、读取属性）在原生环境下依然成立。
use std::collections::{HashMap, VecDeque};
use std::sync::{mpsc, Condvar, Mutex};

use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
}

impl Val {
    pub fn from_json(v: &Value) -> Val {
        match v {
            Value::Null => Val::Null,
            Value::Bool(b) => Val::Bool(*b),
            Value::Number(n) => Val::Num(n.as_f64().unwrap_or(0.0)),
            Value::String(s) => Val::Str(s.clone()),
            other => Val::Str(other.to_string()),
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Val::Null => Value::Null,
            Val::Bool(b) => Value::Bool(*b),
            Val::Num(n) => serde_json::json!(*n),
            Val::Str(s) => Value::String(s.clone()),
        }
    }

    pub fn as_str(&self) -> String {
        match self {
            Val::Null => String::new(),
            Val::Bool(b) => b.to_string(),
            Val::Num(n) => crate::util::num_to_string(*n),
            Val::Str(s) => s.clone(),
        }
    }

    pub fn as_num(&self) -> f64 {
        match self {
            Val::Num(n) => *n,
            Val::Bool(b) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            Val::Str(s) => s.trim().parse().unwrap_or(0.0),
            Val::Null => 0.0,
        }
    }

    pub fn as_bool(&self) -> bool {
        match self {
            Val::Bool(b) => *b,
            Val::Num(n) => *n != 0.0,
            Val::Str(s) => !s.is_empty(),
            Val::Null => false,
        }
    }
}

pub type Reply = Result<Val, String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Window,
    Label,
    Button,
    Entry,
    Textarea,
    Select,
    Checkbox,
    Slider,
    Progress,
    Canvas,
    Row,
    Column,
    Separator,
    Radio,
    Listbox,
    Table,
    Notebook,
    Page,
    Group,
    Spin,
    Scroll,
    Image,
    Paned,
    MenuBar,
    Menu,
    MenuItem,
}

impl Kind {
    pub fn parse(s: &str) -> Option<Kind> {
        Some(match s {
            "window" => Kind::Window,
            "label" => Kind::Label,
            "button" => Kind::Button,
            "entry" => Kind::Entry,
            "textarea" => Kind::Textarea,
            "select" => Kind::Select,
            "checkbox" => Kind::Checkbox,
            "slider" => Kind::Slider,
            "progress" => Kind::Progress,
            "canvas" => Kind::Canvas,
            "row" => Kind::Row,
            "col" => Kind::Column,
            "separator" => Kind::Separator,
            "radio" => Kind::Radio,
            "listbox" => Kind::Listbox,
            "table" => Kind::Table,
            "notebook" => Kind::Notebook,
            "page" => Kind::Page,
            "group" => Kind::Group,
            "spin" => Kind::Spin,
            "scroll" => Kind::Scroll,
            "image" => Kind::Image,
            "paned" => Kind::Paned,
            "menubar" => Kind::MenuBar,
            "menu" => Kind::Menu,
            "menuitem" => Kind::MenuItem,
            _ => return None,
        })
    }
}

/// 控件属性（与 gui_shim.js 里的 PROP_MAP 一一对应）
#[derive(Clone, Debug)]
pub struct Props {
    pub text: String,
    pub title: String,
    pub values: Vec<String>,
    pub checked: bool,
    pub value: f64,
    pub min: f64,
    pub max: f64,
    pub step: f64,
    pub fontsize: f32,
    pub color: Option<String>,
    pub background: Option<String>,
    pub visible: bool,
    pub enabled: bool,
    pub width: Option<f32>,
    pub height: Option<f32>,
    /// 表格的列标题
    pub columns: Vec<String>,
    /// 表格的行数据
    pub rows: Vec<Vec<String>>,
    /// 右键菜单项
    pub menu: Vec<String>,
    /// 鼠标悬停提示
    pub tooltip: String,
    /// 输入框占位文字 / 菜单项快捷键说明
    pub hint: String,
    pub shortcut: String,
    pub password: bool,
    pub readonly: bool,
    /// 单选框横排、分隔面板左右分割
    pub horizontal: bool,
    pub maxlen: usize,
    pub bold: bool,
    pub italic: bool,
}

impl Default for Props {
    fn default() -> Self {
        Props {
            text: String::new(),
            title: String::new(),
            values: Vec::new(),
            checked: false,
            value: 0.0,
            min: 0.0,
            max: 100.0,
            step: 1.0,
            fontsize: 0.0,
            color: None,
            background: None,
            visible: true,
            enabled: true,
            width: None,
            height: None,
            columns: Vec::new(),
            rows: Vec::new(),
            menu: Vec::new(),
            tooltip: String::new(),
            hint: String::new(),
            shortcut: String::new(),
            password: false,
            readonly: false,
            horizontal: false,
            maxlen: 0,
            bold: false,
            italic: false,
        }
    }
}

impl Props {
    pub fn from_json(v: &Value) -> Props {
        let mut p = Props::default();
        if let Value::Object(map) = v {
            for (k, val) in map {
                match k.as_str() {
                    "text" => p.text = json_str(val),
                    "title" => p.title = json_str(val),
                    "values" => {
                        if let Value::Array(items) = val {
                            p.values = items.iter().map(json_str).collect();
                        }
                    }
                    "checked" => p.checked = val.as_bool().unwrap_or(false),
                    "value" => p.value = val.as_f64().unwrap_or(0.0),
                    "min" => p.min = val.as_f64().unwrap_or(0.0),
                    "max" => p.max = val.as_f64().unwrap_or(100.0),
                    "step" => p.step = val.as_f64().unwrap_or(1.0),
                    "fontsize" => p.fontsize = val.as_f64().unwrap_or(0.0) as f32,
                    "color" => p.color = Some(json_str(val)),
                    "background" => p.background = Some(json_str(val)),
                    "visible" => p.visible = val.as_bool().unwrap_or(true),
                    "enabled" => p.enabled = val.as_bool().unwrap_or(true),
                    "width" => p.width = val.as_f64().map(|n| n as f32),
                    "height" => p.height = val.as_f64().map(|n| n as f32),
                    "columns" => {
                        if let Value::Array(items) = val {
                            p.columns = items.iter().map(json_str).collect();
                        }
                    }
                    "rows" => {
                        if let Value::Array(items) = val {
                            p.rows = items
                                .iter()
                                .map(|row| match row {
                                    Value::Array(cells) => cells.iter().map(json_str).collect(),
                                    other => vec![json_str(other)],
                                })
                                .collect();
                        }
                    }
                    "menu" => {
                        if let Value::Array(items) = val {
                            p.menu = items.iter().map(json_str).collect();
                        }
                    }
                    "tooltip" => p.tooltip = json_str(val),
                    "hint" => p.hint = json_str(val),
                    "shortcut" => p.shortcut = json_str(val),
                    "password" => p.password = val.as_bool().unwrap_or(false),
                    "readonly" => p.readonly = val.as_bool().unwrap_or(false),
                    "horizontal" => p.horizontal = val.as_bool().unwrap_or(false),
                    "maxlen" => p.maxlen = val.as_u64().unwrap_or(0) as usize,
                    "bold" => p.bold = val.as_bool().unwrap_or(false),
                    "italic" => p.italic = val.as_bool().unwrap_or(false),
                    _ => {}
                }
            }
        }
        p
    }
}

fn json_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// JS 线程发往界面线程的命令
pub enum Cmd {
    Create {
        id: u64,
        parent: u64,
        kind: Kind,
        props: Props,
        reply: mpsc::Sender<Reply>,
    },
    Set {
        id: u64,
        prop: String,
        value: Val,
        reply: mpsc::Sender<Reply>,
    },
    Get {
        id: u64,
        prop: String,
        reply: mpsc::Sender<Reply>,
    },
    Bind {
        id: u64,
        event: String,
        token: String,
        reply: mpsc::Sender<Reply>,
    },
    Call {
        id: u64,
        method: String,
        args: Vec<Val>,
        reply: mpsc::Sender<Reply>,
    },
    Dialog {
        kind: String,
        message: String,
        title: String,
        default: Option<String>,
        reply: mpsc::Sender<Reply>,
    },
    Timer {
        ms: u64,
        token: String,
        repeat: bool,
        reply: mpsc::Sender<Reply>,
    },
    TimerStop {
        token: String,
        reply: mpsc::Sender<Reply>,
    },
    /// 程序进入「窗口事件循环」
    Run {
        reply: mpsc::Sender<Reply>,
    },
    /// 程序主动关闭某个窗口
    Quit {
        id: u64,
        reply: mpsc::Sender<Reply>,
    },
    /// 读系统剪贴板
    ClipboardGet {
        reply: mpsc::Sender<Reply>,
    },
    /// 写系统剪贴板
    ClipboardSet {
        text: String,
        reply: mpsc::Sender<Reply>,
    },
    Output(String),
    Input {
        prompt: String,
        reply: mpsc::Sender<String>,
    },
    /// 程序抛出错误（已经格式化好的提示文本）
    Error(String),
    /// 程序正常结束
    Done,
}

/// 界面线程一侧的接收端 + JS 线程一侧的发送端
pub struct Bridge {
    tx: mpsc::Sender<Cmd>,
    events: Mutex<VecDeque<String>>,
    /// 每帧事件按回调分开存放：同一个回调只保留最新一帧，
    /// 程序一时画得慢就自动丢帧，而不是让事件越堆越多。
    frames: Mutex<HashMap<String, String>>,
    cv: Condvar,
    ctx: Mutex<Option<eframe::egui::Context>>,
    /// 上一次主动要刷新的时刻，用来把连续投递的操作合并成一次刷新
    last_repaint: Mutex<std::time::Instant>,
    /// 是否有窗口在用「每帧」回调：有的话由固定节奏驱动刷新，投递操作不再抢着刷新
    frames_active: std::sync::atomic::AtomicBool,
    /// 节奏线程是否已经启动
    ticker: std::sync::atomic::AtomicBool,
}

impl Bridge {
    pub fn new() -> (std::sync::Arc<Bridge>, mpsc::Receiver<Cmd>) {
        let (tx, rx) = mpsc::channel();
        (
            std::sync::Arc::new(Bridge {
                tx,
                events: Mutex::new(VecDeque::new()),
                frames: Mutex::new(HashMap::new()),
                cv: Condvar::new(),
                ctx: Mutex::new(None),
                last_repaint: Mutex::new(std::time::Instant::now()),
                frames_active: std::sync::atomic::AtomicBool::new(false),
                ticker: std::sync::atomic::AtomicBool::new(false),
            }),
            rx,
        )
    }

    pub fn attach_ctx(&self, ctx: eframe::egui::Context) {
        *self.ctx.lock().unwrap() = Some(ctx);
    }

    pub fn request_repaint(&self) {
        if let Some(ctx) = self.ctx.lock().unwrap().as_ref() {
            ctx.request_repaint();
        }
    }

    /// 让主窗口在指定时间后再刷新一次（动画窗口用它保持固定节奏）
    pub fn request_repaint_after(&self, delay: std::time::Duration) {
        if let Some(ctx) = self.ctx.lock().unwrap().as_ref() {
            ctx.request_repaint_after(delay);
        }
    }

    /// 界面线程告诉桥接层：当前有没有窗口在用「每帧」回调
    pub fn set_frames_active(&self, on: bool) {
        self.frames_active
            .store(on, std::sync::atomic::Ordering::Relaxed);
    }

    /// 启动界面节奏线程：有动画窗口时每 16 毫秒催一次刷新，
    /// 这样刷新节奏不依赖各平台的定时器精度
    pub fn ensure_ticker(self: &std::sync::Arc<Self>) {
        if self.ticker.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let weak = std::sync::Arc::downgrade(self);
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(16));
            let Some(bridge) = weak.upgrade() else { break };
            if bridge.frames_active.load(std::sync::atomic::Ordering::Relaxed) {
                bridge.request_repaint();
            }
        });
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
        self.request_repaint();
    }

    /// 只投递、不等待的发送：连续几十条画布操作也只触发一次刷新
    pub fn send_quiet(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
        // 动画窗口自己按固定节奏刷新，这些操作跟着下一帧一起画就行
        if self.frames_active.load(std::sync::atomic::Ordering::Relaxed) {
            return;
        }
        let mut last = self.last_repaint.lock().unwrap();
        if last.elapsed() >= std::time::Duration::from_millis(8) {
            *last = std::time::Instant::now();
            drop(last);
            self.request_repaint();
        }
    }

    /// 界面线程 → JS 线程：投递一个事件（JSON）或退出信号（空串）
    pub fn push_event(&self, json: String) {
        self.events.lock().unwrap().push_back(json);
        self.cv.notify_all();
    }

    /// 界面线程 → JS 线程：投递「每帧」事件，只保留最新一帧
    pub fn push_frame(&self, token: &str, json: String) {
        self.frames.lock().unwrap().insert(token.to_string(), json);
        self.cv.notify_all();
    }

    /// JS 线程：阻塞等待下一个事件；返回 None 表示窗口已全部关闭
    pub fn wait_event(&self) -> Option<String> {
        let mut q = self.events.lock().unwrap();
        loop {
            if let Some(item) = q.pop_front() {
                if item.is_empty() {
                    return None;
                }
                return Some(item);
            }
            let frame = {
                let mut frames = self.frames.lock().unwrap();
                let key = frames.keys().next().cloned();
                key.and_then(|k| frames.remove(&k))
            };
            if let Some(json) = frame {
                return Some(json);
            }
            q = self.cv.wait(q).unwrap();
        }
    }
}
