// 内嵌 JavaScript 引擎（QuickJS）跑 YumiLang 核心解释器
// 核心解释器是纯 JS 的，原生版通过一组以 __yumi_ 开头的函数把
// 输出、输入、文件、窗口能力接回 Rust，语言本身一行都不用改。
use std::sync::mpsc;
use std::sync::Arc;

use rquickjs::{Context, Function, Runtime};
use serde_json::Value;

use crate::bridge::{Bridge, Cmd, Kind, Props, Reply, Val};

pub const CORE_JS: &str = include_str!("../assets/yumi_core.js");
pub const GUI_SHIM_JS: &str = include_str!("../assets/gui_shim.js");
pub const RUNNER_JS: &str = include_str!("../assets/runner.js");

pub struct Job {
    pub source: String,
    pub args: Vec<String>,
    pub file: String,
}

/// 宿主侧能力：同一份 JS 核心，桌面窗口模式与纯命令行模式共用
pub trait Io: Send + Sync {
    fn output(&self, line: &str);
    fn input(&self, prompt: &str) -> String;
    fn rpc(&self, req: Value) -> Result<Option<Value>, String>;
    /// 只投递、不等回复；没有窗口时什么都不做
    fn post(&self, _req: Value) {}
    fn next_event(&self) -> Option<String>;
    fn error(&self, text: &str);
    fn done(&self);
}

// ---------- 纯命令行（无窗口） ----------
pub struct HeadlessIo;

impl Io for HeadlessIo {
    fn output(&self, line: &str) {
        use std::io::Write;
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{line}");
    }

    fn input(&self, prompt: &str) -> String {
        use std::io::{BufRead, Write};
        if !prompt.is_empty() {
            print!("{prompt}");
            let _ = std::io::stdout().flush();
        }
        let mut line = String::new();
        match std::io::stdin().lock().read_line(&mut line) {
            Ok(0) => String::new(),
            Ok(_) => line.trim_end_matches(['\n', '\r']).to_string(),
            Err(_) => String::new(),
        }
    }

    fn rpc(&self, _req: Value) -> Result<Option<Value>, String> {
        Err("当前是命令行模式，不能创建窗口".to_string())
    }

    fn next_event(&self) -> Option<String> {
        None
    }

    fn error(&self, text: &str) {
        use std::io::Write;
        let mut err = std::io::stderr().lock();
        let _ = writeln!(err, "{text}");
    }

    fn done(&self) {}
}

// ---------- 原生窗口模式 ----------
pub struct GuiIo {
    pub bridge: Arc<Bridge>,
}

fn gui_call(
    bridge: &Bridge,
    wait: bool,
    build: impl FnOnce(mpsc::Sender<Reply>) -> Cmd,
) -> Result<Option<Value>, String> {
    let (tx, rx) = mpsc::channel();
    if wait {
        bridge.send(build(tx));
    } else {
        bridge.send_quiet(build(tx));
        return Ok(None);
    }
    match rx.recv() {
        Ok(Ok(v)) => Ok(Some(v.to_json())),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("窗口已经关闭".to_string()),
    }
}

impl Io for GuiIo {
    fn output(&self, line: &str) {
        self.bridge.send(Cmd::Output(line.to_string()));
        self.bridge.request_repaint();
    }

    fn input(&self, prompt: &str) -> String {
        let (tx, rx) = mpsc::channel();
        self.bridge.send(Cmd::Input {
            prompt: prompt.to_string(),
            reply: tx,
        });
        rx.recv().unwrap_or_default()
    }

    fn rpc(&self, req: Value) -> Result<Option<Value>, String> {
        gui_rpc(&self.bridge, req, true)
    }

    fn post(&self, req: Value) {
        let _ = gui_rpc(&self.bridge, req, false);
    }

    fn next_event(&self) -> Option<String> {
        self.bridge.wait_event()
    }

    fn error(&self, text: &str) {
        self.bridge.send(Cmd::Error(text.to_string()));
        self.bridge.request_repaint();
    }

    fn done(&self) {
        self.bridge.send(Cmd::Done);
        self.bridge.request_repaint();
    }
}

/// 执行一个程序（阻塞到结束），由调用方决定放在哪个线程
pub fn run_job(job: Job, io: Arc<dyn Io>, with_gui: bool) {
    let rt = match Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            io.error(&format!("❌ 无法初始化脚本引擎：{e}"));
            return;
        }
    };
    let ctx = match Context::full(&rt) {
        Ok(c) => c,
        Err(e) => {
            io.error(&format!("❌ 无法初始化脚本环境：{e}"));
            return;
        }
    };

    ctx.with(|ctx| {
        if let Err(e) = install(&ctx, io.clone()) {
            io.error(&format!("❌ 原生能力注册失败：{e}"));
            return;
        }
        let globals = ctx.globals();
        if let Err(e) = globals.set("__YUMI_SOURCE__", job.source.clone()) {
            io.error(&format!("❌ 源码传入失败：{e}"));
            return;
        }
        if let Err(e) = globals.set("__YUMI_FILE__", job.file.clone()) {
            io.error(&format!("❌ 文件名传入失败：{e}"));
            return;
        }
        let args_json = serde_json::to_string(&job.args).unwrap_or_else(|_| "[]".to_string());
        if let Err(e) = ctx.eval::<(), _>(format!("globalThis.__YUMI_ARGS__ = {args_json};")) {
            io.error(&format!("❌ 参数传入失败：{e}"));
            return;
        }
        if let Err(e) = ctx.eval::<(), _>(CORE_JS) {
            io.error(&format!("❌ 语言核心加载失败：{e}"));
            return;
        }
        if with_gui {
            if let Err(e) = ctx.eval::<(), _>(GUI_SHIM_JS) {
                io.error(&format!("❌ 窗口桥接加载失败：{e}"));
                return;
            }
        }
        if let Err(e) = ctx.eval::<(), _>(RUNNER_JS) {
            io.error(&format!("❌ 程序执行失败：{e}"));
        }
    });
}

fn install(ctx: &rquickjs::Ctx<'_>, io: Arc<dyn Io>) -> rquickjs::Result<()> {
    let globals = ctx.globals();

    let out_io = io.clone();
    globals.set(
        "__yumi_output",
        Function::new(ctx.clone(), move |text: String| {
            out_io.output(&text);
        }),
    )?;

    let in_io = io.clone();
    globals.set(
        "__yumi_input",
        Function::new(ctx.clone(), move |prompt: String| -> String {
            in_io.input(&prompt)
        }),
    )?;

    let rpc_io = io.clone();
    globals.set(
        "__yumi_rpc",
        Function::new(ctx.clone(), move |req: String| -> String {
            let parsed: Value = match serde_json::from_str(&req) {
                Ok(v) => v,
                Err(e) => {
                    return serde_json::json!({"ok": false, "error": format!("窗口请求格式错误：{e}")})
                        .to_string()
                }
            };
            match rpc_io.rpc(parsed) {
                Ok(Some(value)) => serde_json::json!({"ok": true, "value": value}).to_string(),
                Ok(None) => serde_json::json!({"ok": true}).to_string(),
                Err(e) => serde_json::json!({"ok": false, "error": e}).to_string(),
            }
        }),
    )?;

    let post_io = io.clone();
    globals.set(
        "__yumi_post",
        Function::new(ctx.clone(), move |req: String| {
            if let Ok(parsed) = serde_json::from_str::<Value>(&req) {
                post_io.post(parsed);
            }
        }),
    )?;

    let ev_io = io.clone();
    globals.set(
        "__yumi_next_event",
        Function::new(ctx.clone(), move || -> String { ev_io.next_event().unwrap_or_default() }),
    )?;

    globals.set(
        "__yumi_fs",
        Function::new(ctx.clone(), move |op: String, a: String, b: String| -> String {
            match fs_op(&op, &a, &b) {
                Ok(v) => serde_json::json!({"ok": true, "value": v}).to_string(),
                Err(e) => serde_json::json!({"ok": false, "error": e}).to_string(),
            }
        }),
    )?;

    let err_io = io.clone();
    globals.set(
        "__yumi_error",
        Function::new(ctx.clone(), move |text: String| {
            err_io.error(&text);
        }),
    )?;

    let done_io = io;
    globals.set(
        "__yumi_done",
        Function::new(ctx.clone(), move || {
            done_io.done();
        }),
    )?;

    Ok(())
}

/// 文件读写（语言里的「文件」模块）
fn fs_op(op: &str, a: &str, b: &str) -> Result<Value, String> {
    use std::path::Path;
    let path = Path::new(a);
    match op {
        "read" => std::fs::read_to_string(path)
            .map(Value::String)
            .map_err(|e| format!("读取文件失败：{a}（{e}）")),
        "write" => {
            if let Some(dir) = path.parent() {
                if !dir.as_os_str().is_empty() {
                    let _ = std::fs::create_dir_all(dir);
                }
            }
            std::fs::write(path, b)
                .map(|_| Value::Null)
                .map_err(|e| format!("写入文件失败：{a}（{e}）"))
        }
        "exists" => Ok(Value::Bool(path.exists())),
        "list" => {
            let mut names: Vec<String> = Vec::new();
            let entries = std::fs::read_dir(path).map_err(|e| format!("读取目录失败：{a}（{e}）"))?;
            for entry in entries.flatten() {
                names.push(entry.file_name().to_string_lossy().to_string());
            }
            names.sort();
            Ok(Value::Array(names.into_iter().map(Value::String).collect()))
        }
        other => Err(format!("不认识的文件操作：{other}")),
    }
}

fn gui_rpc(bridge: &Bridge, req: Value, wait: bool) -> Result<Option<Value>, String> {
    let op = req.get("op").and_then(|v| v.as_str()).unwrap_or("");
    let id = req.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
    match op {
        "create" => {
            let parent = req.get("parent").and_then(|v| v.as_u64()).unwrap_or(0);
            let kind_name = req.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let kind = Kind::parse(kind_name).ok_or_else(|| format!("不支持的控件：{kind_name}"))?;
            let props = Props::from_json(req.get("props").unwrap_or(&Value::Null));
            gui_call(bridge, wait, |reply| Cmd::Create {
                id,
                parent,
                kind,
                props,
                reply,
            })
        }
        "set" => {
            let prop = req.get("prop").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let value = Val::from_json(req.get("value").unwrap_or(&Value::Null));
            gui_call(bridge, wait, |reply| Cmd::Set {
                id,
                prop,
                value,
                reply,
            })
        }
        "get" => {
            let prop = req.get("prop").and_then(|v| v.as_str()).unwrap_or("").to_string();
            gui_call(bridge, wait, |reply| Cmd::Get { id, prop, reply })
        }
        "bind" => {
            let event = req.get("event").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let token = req.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            gui_call(bridge, wait, |reply| Cmd::Bind {
                id,
                event,
                token,
                reply,
            })
        }
        "call" => {
            let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let args = req
                .get("args")
                .and_then(|v| v.as_array())
                .map(|items| items.iter().map(Val::from_json).collect())
                .unwrap_or_default();
            gui_call(bridge, wait, |reply| Cmd::Call {
                id,
                method,
                args,
                reply,
            })
        }
        "dialog" => {
            let kind = req.get("kind").and_then(|v| v.as_str()).unwrap_or("alert").to_string();
            let message = req.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let title = req.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let default = req.get("default").and_then(|v| v.as_str()).map(|s| s.to_string());
            gui_call(bridge, wait, |reply| Cmd::Dialog {
                kind,
                message,
                title,
                default,
                reply,
            })
        }
        "timer" => {
            let ms = req.get("ms").and_then(|v| v.as_u64()).unwrap_or(100);
            let token = req.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let repeat = req.get("repeat").and_then(|v| v.as_bool()).unwrap_or(false);
            gui_call(bridge, wait, |reply| Cmd::Timer {
                ms,
                token,
                repeat,
                reply,
            })
        }
        "timer_stop" => {
            let token = req.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            gui_call(bridge, wait, |reply| Cmd::TimerStop { token, reply })
        }
        "run" => gui_call(bridge, wait, |reply| Cmd::Run { reply }),
        "quit" => gui_call(bridge, wait, |reply| Cmd::Quit { id, reply }),
        "clipboard_set" => {
            let text = req.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
            gui_call(bridge, wait, |reply| Cmd::ClipboardSet { text, reply })
        }
        "clipboard_get" => gui_call(bridge, wait, |reply| Cmd::ClipboardGet { reply }),
        other => Err(format!("窗口协议不认识的操作：{other}")),
    }
    }
