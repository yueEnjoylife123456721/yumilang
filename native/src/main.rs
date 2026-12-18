// YumiLang 桌面版入口：同一个可执行文件，既是 IDE，也是命令行运行器
mod app;
mod bridge;
mod fonts;
mod generated;
mod highlight;
mod js;
mod util;
mod widgets;

use std::path::PathBuf;
use std::sync::Arc;

use app::{Host, Ide, Screen, YumiApp};

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();

    if argv.iter().any(|a| a == "--version" || a == "-v") {
        println!("YumiLang {} · 桌面版", generated::VERSION);
        return;
    }
    if argv.iter().any(|a| a == "--help" || a == "-h") {
        print_help();
        return;
    }

    let mut console = false;
    let mut code: Option<String> = None;
    let mut file: Option<PathBuf> = None;
    let mut program_args: Vec<String> = Vec::new();
    let mut index = 0;

    while index < argv.len() {
        let arg = argv[index].clone();
        match arg.as_str() {
            "--console" => console = true,
            "-e" | "--eval" => {
                index += 1;
                code = argv.get(index).cloned();
            }
            "--ide" => file = None,
            other => {
                if other.starts_with('-') {
                    eprintln!("不认识的参数：{other}");
                    print_help();
                    std::process::exit(2);
                }
                if file.is_none() {
                    file = Some(PathBuf::from(other));
                } else {
                    program_args.push(other.to_string());
                }
            }
        }
        index += 1;
    }

    // 直接执行一段代码
    if let Some(source) = code {
        let job = js::Job {
            source,
            args: program_args,
            file: String::new(),
        };
        js::run_job(job, Arc::new(js::HeadlessIo), false);
        return;
    }

    // 运行一个文件
    if let Some(path) = file {
        run_file(path, program_args, console);
        return;
    }

    // 默认：打开编辑器
    open_ide();
}

fn run_file(path: PathBuf, args: Vec<String>, console: bool) {
    let source = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("❌ 打不开文件 {}：{e}", path.display());
            std::process::exit(1);
        }
    };
    let display = path.display().to_string();

    if console || !has_display() {
        if !console {
            eprintln!("（当前环境没有图形界面，已按命令行方式运行）");
        }
        let job = js::Job {
            source,
            args,
            file: display,
        };
        js::run_job(job, Arc::new(js::HeadlessIo), false);
        return;
    }

    let (host, bridge) = Host::new();
    hide_console_window();
    let job = js::Job {
        source,
        args,
        file: display,
    };
    let worker_bridge = bridge.clone();
    std::thread::spawn(move || {
        js::run_job(job, Arc::new(js::GuiIo { bridge: worker_bridge }), true);
    });

    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("YumiLang")
            .with_visible(false)
            .with_inner_size([200.0, 120.0]),
        ..Default::default()
    };

    let host = Box::new(host);
    let bridge_for_app = bridge.clone();
    let result = eframe::run_native(
        "YumiLang",
        options,
        Box::new(move |cc| {
            cc.egui_ctx.set_visuals(eframe::egui::Visuals::dark());
            fonts::install(&cc.egui_ctx);
            bridge_for_app.attach_ctx(cc.egui_ctx.clone());
            Ok(Box::new(YumiApp {
                screen: Screen::Host(host),
            }))
        }),
    );

    if let Err(e) = result {
        eprintln!("❌ 无法创建窗口：{e}");
        eprintln!("   如果这台机器没有图形界面，可以加 --console 用纯命令行运行。");
        std::process::exit(1);
    }
}

fn open_ide() {
    hide_console_window();
    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("YumiLang")
            .with_inner_size([1200.0, 800.0])
            .with_min_inner_size([760.0, 480.0]),
        ..Default::default()
    };

    let result = eframe::run_native(
        "YumiLang",
        options,
        Box::new(|cc| {
            cc.egui_ctx.set_visuals(eframe::egui::Visuals::dark());
            cc.egui_ctx.all_styles_mut(|style| {
                style.spacing.item_spacing = eframe::egui::vec2(8.0, 6.0);
            });
            let note = fonts::install(&cc.egui_ctx);
            if std::env::var("YUMI_NO_FONT").is_ok() { let _ = &note; }
            Ok(Box::new(YumiApp {
                screen: Screen::Ide(Box::new(Ide::new(note))),
            }))
        }),
    );

    if let Err(e) = result {
        eprintln!("❌ 无法打开编辑器窗口：{e}");
        std::process::exit(1);
    }
}

/// Windows 上双击打开图形界面时，把自带的黑色命令行窗口收起来；
/// 用 --console 运行时不会走到这里，命令行输出照常可见。
#[cfg(windows)]
fn hide_console_window() {
    extern "system" {
        fn FreeConsole() -> i32;
    }
    unsafe {
        FreeConsole();
    }
}

#[cfg(not(windows))]
fn hide_console_window() {}

/// 有没有图形界面可用（没有就自动走命令行模式）
fn has_display() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("DISPLAY").is_some() || std::env::var_os("WAYLAND_DISPLAY").is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

fn print_help() {
    println!(
        "YumiLang {} · 桌面版

用法：
  yumi                     打开编辑器
  yumi 程序.yumi [参数…]    运行程序（有窗口时自动弹出原生窗口）
  yumi -e \"打印 1+1\"       直接运行一段代码
  yumi --console 程序.yumi  只用命令行运行（不创建窗口）

选项：
  -e, --eval <代码>   运行一段代码
  --console           强制命令行模式
  --ide               打开编辑器
  -v, --version       查看版本
  -h, --help          查看帮助

安装：把 yumi（Windows 上是 yumi.exe）放到任意目录，双击即用，不需要安装任何运行环境。",
        generated::VERSION
    );
}
