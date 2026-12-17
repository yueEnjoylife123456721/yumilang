#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""YumiLang 窗口宿主（tkinter 后端）

由 YumiLang 运行时以子进程方式启动，双方在 stdin/stdout 上用「一行一个 JSON」通信。
tkinter 是 Python 标准库自带的 GUI，使用系统原生控件：不依赖 Chromium、不打包浏览器内核、
也不需要 pip 安装任何东西，内存占用与一个普通 tk 程序相当。

Node -> Host
  {"op":"create","id":1,"parent":0,"type":"button","props":{"text":"确定"}}
  {"op":"set","id":1,"prop":"text","value":"新文字"}
  {"op":"get","id":1,"prop":"text"}
  {"op":"call","id":1,"method":"line","args":[0,0,10,10,"#ff0",2]}
  {"op":"bind","id":1,"event":"click","token":"c1"}
  {"op":"dialog","kind":"alert","message":"...","title":"...","default":"..."}
  {"op":"timer","ms":500,"token":"t1","repeat":true}
  {"op":"run"} | {"op":"quit"}

Host -> Node
  {"ok":true} | {"ok":false,"error":"..."}
  {"event":"click","token":"c1","value":...}
  {"event":"exit"}
"""

import json
import queue
import sys
import threading

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")

_out_lock = threading.Lock()
_cmds = queue.Queue()
_out_file = None


def send(obj):
    line = json.dumps(obj, ensure_ascii=False) + "\n"
    with _out_lock:
        if _out_file is not None:
            _out_file.write(line)
            _out_file.flush()
        else:
            sys.stdout.write(line)
            sys.stdout.flush()


def reader():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        _cmds.put(msg)
    _cmds.put({"op": "__eof__"})


def to_text(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "真" if v else "假"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


FONT_CANDIDATES = [
    "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB",
    "Noto Sans CJK SC", "Source Han Sans SC", "WenQuanYi Micro Hei", "SimHei",
    "Heiti SC", "Arial Unicode MS", "DejaVu Sans",
]

WINDOW_TYPES = {"window"}


class Host:
    def __init__(self, mock=False):
        self.mock = mock
        self.widgets = {}     # id -> widget
        self.meta = {}        # id -> {"type","w","var","parent","props"}
        self.binds = {}       # (id, event) -> token
        self.timers = {}      # token -> after id
        self.window_count = 0
        self.next_id = 1
        self.alive = False

        if mock:
            return

        global tk
        import tkinter as tk
        from tkinter import ttk, font as tkfont, messagebox, filedialog, simpledialog
        self.ttk = ttk
        self.messagebox = messagebox
        self.filedialog = filedialog
        self.simpledialog = simpledialog
        self.root = tk.Tk()
        self.root.withdraw()
        available = set(tkfont.families())
        family = next((f for f in FONT_CANDIDATES if f in available), "TkDefaultFont")
        self.family = family
        self.font = (family, 11)
        self.font_small = (family, 10)
        self._dark_style()

    def _dark_style(self):
        try:
            self.root.configure(bg="#f2f4f8")
            style = self.ttk.Style()
            if "clam" in style.theme_names():
                style.theme_use("clam")
        except Exception:
            pass

    # ---------------- 命令分发 ----------------
    def handle(self, msg):
        op = msg.get("op")
        try:
            if op == "create":
                self.op_create(msg)
            elif op == "set":
                self.set_prop(msg["id"], msg["prop"], msg.get("value"))
                send({"ok": True, "id": msg["id"]})
            elif op == "get":
                send({"ok": True, "id": msg["id"], "value": self.get_prop(msg["id"], msg["prop"])})
            elif op == "call":
                self.op_call(msg)
                send({"ok": True, "id": msg["id"]})
            elif op == "bind":
                wid = msg["id"]
                self.binds[(wid, msg["event"])] = msg["token"]
                self.bind_native(wid, msg["event"])
                send({"ok": True, "id": wid})
            elif op == "dialog":
                send({"ok": True, "value": self.op_dialog(msg)})
            elif op == "timer":
                self.op_timer(msg)
                send({"ok": True})
            elif op == "run":
                self.op_run()
            elif op == "quit":
                send({"ok": True})
                self.shutdown()
            elif op == "__eof__":
                self.shutdown()
            else:
                send({"ok": False, "error": "未知操作：" + str(op)})
        except Exception as e:  # 单个操作出错不要拖垮整个程序
            send({"ok": False, "error": "%s: %s" % (type(e).__name__, e)})

    # ---------------- 创建控件 ----------------
    def op_create(self, msg):
        wid = msg["id"]
        t = msg["type"]
        props = dict(msg.get("props") or {})
        parent_id = msg.get("parent") or 0

        if self.mock:
            self.meta[wid] = {"type": t, "w": None, "var": None, "parent": parent_id, "props": props}
            send({"ok": True, "id": wid})
            return

        tk_ = tk
        parent = self.widgets.get(parent_id) or self.root
        ptype = self.meta.get(parent_id, {}).get("type", "window")
        var = None

        if t == "window":
            if self.window_count == 0:
                w = self.root
                w.title(props.get("title", "YumiLang"))
            else:
                w = tk_.Toplevel(self.root)
                w.title(props.get("title", "YumiLang"))
            w.geometry("%dx%d" % (int(props.get("width", 640)), int(props.get("height", 460))))
            w.minsize(280, 160)
            w.protocol("WM_DELETE_WINDOW", lambda wid=wid: self.on_close(wid))
            self.window_count += 1
        elif t == "label":
            w = tk_.Label(parent, text=props.get("text", ""), font=self.font, anchor="w", justify="left")
        elif t == "button":
            w = tk_.Button(parent, text=props.get("text", "按钮"), font=self.font,
                           command=lambda wid=wid: self.fire(wid, "click"), padx=10, pady=3)
        elif t == "entry":
            var = tk_.StringVar(value=props.get("text", ""))
            w = tk_.Entry(parent, textvariable=var, font=self.font)
            w.bind("<KeyRelease>", lambda e, wid=wid: self.fire(wid, "input", self.get_prop(wid, "text")))
        elif t == "textarea":
            w = tk_.Text(parent, height=int(props.get("height", 6)), width=int(props.get("width", 42)),
                         font=self.font, wrap="word", undo=True)
            if props.get("text"):
                w.insert("1.0", to_text(props.get("text")))
        elif t == "select":
            var = tk_.StringVar()
            values = [to_text(v) for v in (props.get("values") or [])]
            w = self.ttk.Combobox(parent, textvariable=var, values=values,
                                  state="readonly", font=self.font)
            if values:
                var.set(values[0])
            w.bind("<<ComboboxSelected>>", lambda e, wid=wid: self.fire(wid, "select", self.get_prop(wid, "value")))
        elif t == "checkbox":
            var = tk_.BooleanVar(value=bool(props.get("checked", False)))
            w = tk_.Checkbutton(parent, text=props.get("text", ""), variable=var, font=self.font,
                                command=lambda wid=wid: self.fire(wid, "change", self.get_prop(wid, "checked")))
        elif t == "slider":
            w = tk_.Scale(parent, from_=props.get("min", 0), to=props.get("max", 100),
                          orient="horizontal", font=self.font_small,
                          command=lambda v, wid=wid: self.fire(wid, "change", self.get_prop(wid, "value")))
            if "value" in props:
                w.set(props["value"])
        elif t == "progress":
            w = self.ttk.Progressbar(parent, maximum=props.get("max", 100), value=props.get("value", 0))
        elif t == "canvas":
            w = tk_.Canvas(parent, width=int(props.get("width", 380)), height=int(props.get("height", 260)),
                           bg=props.get("bg", "#ffffff"), highlightthickness=1, highlightbackground="#d5dbe8")
            w.bind("<Button-1>", lambda e, wid=wid: self.fire(wid, "click", {"x": e.x, "y": e.y}))
        elif t == "row":
            w = tk_.Frame(parent)
        elif t == "col":
            w = tk_.Frame(parent)
        elif t == "separator":
            w = self.ttk.Separator(parent, orient="horizontal")
        else:
            send({"ok": False, "id": wid, "error": "不支持的控件类型：" + t})
            return

        self.widgets[wid] = w
        self.meta[wid] = {"type": t, "w": w, "var": var, "parent": parent_id, "props": props}
        self.pack(wid, w, ptype)
        if props.get("visible") is False:
            w.pack_forget()
        send({"ok": True, "id": wid})

    def pack(self, wid, w, parent_type):
        try:
            t = self.meta[wid]["type"]
            if parent_type == "row":
                w.pack(side="left", padx=4, pady=2)
            elif t == "separator":
                w.pack(side="top", fill="x", padx=10, pady=8)
            elif t == "canvas":
                w.pack(side="top", anchor="w", padx=10, pady=6)
            else:
                w.pack(side="top", anchor="w", fill="x", padx=10, pady=4)
        except Exception:
            pass

    # ---------------- 属性 ----------------
    def get_prop(self, wid, prop):
        m = self.meta.get(wid)
        if not m:
            return None
        t, w = m["type"], m["w"]
        if self.mock:
            p = m["props"]
            if prop == "text":
                return p.get("text", "")
            if prop == "checked":
                return bool(p.get("checked", False))
            if prop == "value":
                return p.get("value", p.get("text", 0))
            if prop == "title":
                return p.get("title", "")
            return p.get(prop)
        if prop == "text":
            if m["var"] is not None and t in ("entry", "select"):
                return m["var"].get()
            if t == "textarea":
                return w.get("1.0", "end-1c")
            if t == "window":
                return w.title()
            if t == "canvas":
                return ""
            return w.cget("text")
        if prop == "checked":
            return bool(m["var"].get()) if m["var"] is not None else False
        if prop == "value":
            if t == "slider":
                return w.get()
            if t == "progress":
                return float(w["value"])
            if t == "select":
                return m["var"].get()
            return 0
        if prop == "title":
            return w.title() if t == "window" else ""
        if prop == "size":
            return {"width": w.winfo_width(), "height": w.winfo_height()}
        return None

    def set_prop(self, wid, prop, value):
        m = self.meta.get(wid)
        if not m:
            return
        t, w = m["type"], m["w"]
        if self.mock:
            m["props"][prop if prop != "text" else "text"] = value
            if prop == "text" and t in ("entry", "select"):
                m["props"]["text"] = to_text(value)
            return
        if prop == "text":
            if m["var"] is not None and t in ("entry", "select"):
                m["var"].set(to_text(value))
            elif t == "textarea":
                w.delete("1.0", "end")
                w.insert("1.0", to_text(value))
            elif t == "canvas":
                pass
            else:
                w.configure(text=to_text(value))
        elif prop == "checked":
            if m["var"] is not None:
                m["var"].set(bool(value))
        elif prop == "value":
            if t == "slider":
                w.set(float(value))
            elif t == "progress":
                w["value"] = float(value)
            elif t == "select":
                m["var"].set(to_text(value))
            elif t == "window":
                pass
        elif prop == "values":
            if t == "select":
                w["values"] = [to_text(v) for v in (value or [])]
        elif prop == "fontsize":
            w.configure(font=(self.family, int(value)))
        elif prop == "color":
            if t == "window":
                pass
            elif t == "canvas":
                pass
            else:
                w.configure(fg=to_text(value))
        elif prop == "background":
            w.configure(bg=to_text(value))
        elif prop == "title":
            if t == "window":
                w.title(to_text(value))
        elif prop == "visible":
            if value:
                self.pack(wid, w, self.meta.get(m["parent"], {}).get("type", "window"))
            else:
                w.pack_forget()
        elif prop == "enabled":
            state = "normal" if value else "disabled"
            try:
                w.configure(state=state)
            except Exception:
                pass

    # ---------------- 调用方法 ----------------
    def op_call(self, msg):
        wid = msg["id"]
        m = self.meta.get(wid)
        method = msg["method"]
        args = list(msg.get("args") or [])
        if self.mock:
            if method in ("append",):
                m["props"]["text"] = m["props"].get("text", "") + to_text(args[0] if args else "")
            if method in ("clear",):
                m["props"]["text"] = ""
            return
        w = m["w"]
        t = m["type"]
        if t == "canvas":
            if method == "line":
                w.create_line(*args[:4], fill=to_text(args[4]) if len(args) > 4 else "#1d2436",
                              width=int(args[5]) if len(args) > 5 else 2)
            elif method == "rect":
                x, y, ww, hh = [float(a) for a in args[:4]]
                w.create_rectangle(x, y, x + ww, y + hh,
                                   outline=to_text(args[4]) if len(args) > 4 else "#1d2436",
                                   fill=to_text(args[5]) if len(args) > 5 and args[5] else "",
                                   width=2)
            elif method == "circle":
                x, y, r = [float(a) for a in args[:3]]
                w.create_oval(x - r, y - r, x + r, y + r,
                              outline=to_text(args[3]) if len(args) > 3 else "#1d2436",
                              fill=to_text(args[4]) if len(args) > 4 and args[4] else "",
                              width=2)
            elif method == "text":
                x, y = float(args[0]), float(args[1])
                w.create_text(x, y, text=to_text(args[2]), anchor="nw",
                              fill=to_text(args[4]) if len(args) > 4 and args[4] else "#1d2436",
                              font=(self.family, int(args[3]) if len(args) > 3 and args[3] else 11))
            elif method == "clear":
                w.delete("all")
            elif method == "delete":
                w.delete(args[0]) if args else None
        elif t == "textarea":
            if method == "append":
                w.insert("end", to_text(args[0] if args else ""))
                w.see("end")
            elif method == "clear":
                w.delete("1.0", "end")
        elif t == "entry":
            if method == "focus":
                w.focus_set()
        elif t == "window":
            if method == "clear":
                for cid, cm in list(self.meta.items()):
                    if cm.get("parent") == wid:
                        try:
                            cm["w"].destroy()
                        except Exception:
                            pass
                        self.meta.pop(cid, None)
                        self.widgets.pop(cid, None)
            elif method == "size":
                w.geometry("%dx%d" % (int(args[0]), int(args[1])))
            elif method == "focus":
                w.focus_force()
        else:
            if method == "focus":
                try:
                    w.focus_set()
                except Exception:
                    pass

    def bind_native(self, wid, event):
        m = self.meta.get(wid)
        if not m or self.mock:
            return
        w, t = m["w"], m["type"]
        try:
            if event == "double":
                w.bind("<Double-Button-1>", lambda e, wid=wid: self.fire(wid, "double"))
            elif event == "close" and t == "window":
                w.protocol("WM_DELETE_WINDOW", lambda wid=wid: self.fire(wid, "close"))
            elif event == "click" and t in ("label", "canvas"):
                if t == "label":
                    w.bind("<Button-1>", lambda e, wid=wid: self.fire(wid, "click"))
        except Exception:
            pass

    # ---------------- 事件 ----------------
    def fire(self, wid, event, value=None):
        token = self.binds.get((wid, event))
        if not token:
            return
        send({"event": event, "token": token, "value": value})

    def on_close(self, wid):
        if not self.binds.get((wid, "close")):
            self.shutdown()

    # ---------------- 对话框 ----------------
    def op_dialog(self, msg):
        kind = msg.get("kind", "alert")
        title = msg.get("title") or "YumiLang"
        message = to_text(msg.get("message", ""))
        if self.mock:
            return "" if kind in ("prompt", "open", "save") else (True if kind == "confirm" else None)
        if kind == "alert":
            self.messagebox.showinfo(title, message)
            return None
        if kind == "confirm":
            return bool(self.messagebox.askyesno(title, message))
        if kind == "prompt":
            return self.simpledialog.askstring(title, message, initialvalue=to_text(msg.get("default", ""))) or ""
        if kind == "open":
            return self.filedialog.askopenfilename(title=title) or ""
        if kind == "save":
            return self.filedialog.asksaveasfilename(title=title, initialfile=to_text(msg.get("default", ""))) or ""
        return None

    # ---------------- 定时器 ----------------
    def op_timer(self, msg):
        token = msg["token"]
        if msg.get("stop"):
            after_id = self.timers.pop(token, None)
            if after_id is not None and not self.mock:
                try:
                    self.root.after_cancel(after_id)
                except Exception:
                    pass
            send({"ok": True})
            return
        ms = max(1, int(msg.get("ms", 100)))
        repeat = bool(msg.get("repeat", True))

        def tick():
            if token not in self.timers:
                return
            send({"event": "timer", "token": token})
            if repeat and token in self.timers:
                self.timers[token] = self.root.after(ms, tick)
            else:
                self.timers.pop(token, None)

        if self.mock:
            return
        self.timers[token] = self.root.after(ms, tick)

    # ---------------- 主循环 ----------------
    def op_run(self):
        self.alive = True
        if self.mock:
            send({"ok": True})
            # 模拟一次交互：按创建顺序触发按钮点击、输入框输入
            for wid, m in list(self.meta.items()):
                if m["type"] == "button":
                    self.fire(wid, "click", None)
            send({"event": "exit"})
            return
        for m in self.meta.values():
            if m["type"] == "window":
                m["w"].deiconify()
                m["w"].update_idletasks()
        send({"ok": True})
        self.root.after(10, self.pump)
        self.root.mainloop()
        send({"event": "exit"})

    def pump(self):
        try:
            while True:
                msg = _cmds.get_nowait()
                if msg.get("op") == "__eof__":
                    self.shutdown()
                    return
                self.handle(msg)
        except queue.Empty:
            pass
        try:
            self.root.after(12, self.pump)
        except Exception:
            pass

    def shutdown(self):
        for token in list(self.timers.keys()):
            self.timers.pop(token, None)
        if self.mock:
            send({"event": "exit"})
            return
        try:
            self.root.quit()
            self.root.destroy()
        except Exception:
            pass


def main():
    global _out_file
    mock = "--mock" in sys.argv
    if "--out" in sys.argv:
        out_path = sys.argv[sys.argv.index("--out") + 1]
        _out_file = open(out_path, "a", encoding="utf-8", buffering=1)
    threading.Thread(target=reader, daemon=True).start()
    host = Host(mock=mock)
    if mock:
        while True:
            msg = _cmds.get()
            host.handle(msg)
            if msg.get("op") in ("run", "quit", "__eof__"):
                break
        return
    while True:
        msg = _cmds.get()
        if msg.get("op") in ("quit", "__eof__"):
            host.shutdown()
            break
        host.handle(msg)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        try:
            send({"ok": False, "error": "宿主异常：%s" % exc})
        except Exception:
            pass
        sys.exit(1)
