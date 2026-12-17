// YumiLang 窗口运行时（Node 侧）
// 通过 stdio 与 Python tkinter 宿主通信：使用系统原生控件，不依赖 Chromium，
// 也不需要安装任何第三方包（tkinter 是 Python 标准库的一部分）。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { YumiError, toStr } from '../core/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST_SCRIPT = path.join(HERE, '..', '..', 'gui', 'tk_host.py');

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => Atomics.wait(sleepBuf, 0, 0, ms);

let pythonCache;
function findPython() {
  if (pythonCache !== undefined) return pythonCache;
  const candidates = process.platform === 'win32'
    ? [['python', []], ['py', ['-3']], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [cmd, prefix] of candidates) {
    try {
      const r = spawnSync(cmd, [...prefix, '-c', 'import tkinter'], { timeout: 5000, stdio: 'ignore' });
      if (r.status === 0) {
        pythonCache = { cmd, prefix };
        return pythonCache;
      }
    } catch {
      /* 继续尝试下一个 */
    }
  }
  pythonCache = null;
  return null;
}

const INSTALL_HINT = '窗口功能使用 Python 自带的 tkinter（原生控件、无需浏览器内核）：\n'
  + '  · Windows：安装 Python 3 时勾选 “tcl/tk and IDLE”\n'
  + '  · macOS：brew install python-tk，或使用官网版 Python\n'
  + '  · Ubuntu/Debian：sudo apt install python3-tk';

const TYPE_MAP = {
  窗口: 'window', 标签: 'label', 按钮: 'button', 输入框: 'entry', 多行文本: 'textarea',
  下拉框: 'select', 勾选框: 'checkbox', 滑块: 'slider', 进度条: 'progress',
  画布: 'canvas', 行: 'row', 列: 'col', 分割线: 'separator',
};

const PROP_MAP = {
  文字: 'text', 文本: 'text', 内容: 'text', 标题: 'title', 选项: 'values',
  选中: 'checked', 值: 'value', 进度: 'value',
  字号: 'fontsize', 颜色: 'color', 背景: 'background',
  可见: 'visible', 启用: 'enabled',
};

const METHOD_MAP = {
  窗口: { 运行: 'run', 关闭: 'close', 清空: 'clear', 关闭时: 'onClose', 尺寸: 'size', 聚焦: 'focus' },
  按钮: { 点击: 'click', 双击: 'double', 聚焦: 'focus' },
  标签: { 点击: 'click', 双击: 'double' },
  输入框: { 输入时: 'input', 聚焦: 'focus' },
  多行文本: { 追加: 'append', 清空: 'clear', 输入时: 'input', 聚焦: 'focus' },
  下拉框: { 选择时: 'select' },
  勾选框: { 改变时: 'change' },
  滑块: { 改变时: 'change' },
  画布: { 画线: 'line', 画矩形: 'rect', 画圆: 'circle', 画文字: 'text', 清除: 'clear', 点击: 'click', 双击: 'double' },
  定时器: { 停止: 'stop' },
};

const COMMON_METHODS = { 隐藏: 'hide', 显示: 'show', 启用: 'enable', 禁用: 'disable', 聚焦: 'focus' };

const EVENTS = {
  点击: 'click', 双击: 'double', 输入时: 'input', 改变时: 'change',
  选择时: 'select', 关闭时: 'close', 改变: 'change',
};

function isWidget(v) {
  return !!v && typeof v === 'object' && v.__gui === true;
}

function num(v, name) {
  const n = Number(v);
  if (Number.isNaN(n)) throw new YumiError(`「${name}」需要数字，收到：${toStr(v)}`, { kind: '运行时错误' });
  return n;
}

function plain(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = plain(v[k]);
    return out;
  }
  return String(v);
}

class GuiWidget {
  constructor(runtime, id, type, ctx) {
    this.__gui = true;
    this.runtime = runtime;
    this.id = id;
    this.type = type;
    this.ctx = ctx;
  }

  __resolve(name) { return this.runtime.resolve(this, name); }
  __set(name, value) { return this.runtime.setProp(this, name, value); }
}

export class GuiRuntime {
  constructor(opts = {}) {
    this.mock = !!opts.mock || process.env.YUMI_GUI_MOCK === '1';
    this.child = null;
    this.fd = null;
    this.decoder = new StringDecoder('utf8');
    this.buffer = '';
    this.chunk = Buffer.alloc(65536);
    this.pending = [];
    this.callbacks = new Map();
    this.seq = 0;
    this.nextId = 0;
    this.created = 0;
    this.ran = false;
    this.disposed = false;
  }

  // ---------- 进程与协议 ----------
  ensure() {
    if (this.child) return;
    const py = findPython();
    if (!py) throw new YumiError('没有找到可用的 Python + tkinter，无法创建窗口', { kind: '运行时错误', hint: INSTALL_HINT });
    if (!fs.existsSync(HOST_SCRIPT)) {
      throw new YumiError('缺少窗口宿主脚本 gui/tk_host.py', { kind: '环境错误', hint: '请确认安装包完整' });
    }
    // 宿主把消息追加到临时文件，Node 侧轮询读取：
    // 不依赖管道 fd 的阻塞读，Linux / macOS / Windows 行为一致。
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yumi-gui-'));
    this.outFile = path.join(this.dir, 'events.jsonl');
    fs.writeFileSync(this.outFile, '');
    this.offset = 0;
    const args = [...py.prefix, HOST_SCRIPT, '--out', this.outFile];
    if (this.mock) args.push('--mock');
    this.child = spawn(py.cmd, args, { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
    this.child.on('error', () => {});
  }

  send(msg) {
    this.ensure();
    this.child.stdin.write(`${JSON.stringify(plain(msg))}\n`);
  }

  readLine() {
    for (;;) {
      const idx = this.buffer.indexOf('\n');
      if (idx >= 0) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        return line;
      }
      let size = 0;
      try { size = fs.statSync(this.outFile).size; } catch { /* 文件还没建好 */ }
      if (size > this.offset) {
        let buf;
        try { buf = fs.readFileSync(this.outFile); } catch { buf = null; }
        if (buf && buf.length > this.offset) {
          this.buffer += this.decoder.write(buf.subarray(this.offset));
          this.offset = buf.length;
        }
        continue;
      }
      if (this.child && this.child.exitCode !== null) {
        throw new YumiError('窗口进程已退出', { kind: '运行时错误', hint: '窗口宿主异常结束时可能出现，请检查 Python 是否支持 tkinter' });
      }
      sleep(2);
    }
  }

  rpc(msg) {
    this.send(msg);
    for (;;) {
      const line = this.readLine();
      if (!line.trim()) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.event) { this.pending.push(m); continue; }
      if (m.ok === false) throw new YumiError(m.error || '窗口引擎出错', { kind: '运行时错误' });
      return m;
    }
  }

  dispatch(msg) {
    const cb = this.callbacks.get(msg.token);
    if (cb) {
      const arg = msg.value === undefined ? null : msg.value;
      try {
        cb.ctx.interpreter.callValue(cb.fn, [arg], { line: 0, col: 0 });
      } catch (e) {
        process.stderr.write(`❌ 窗口回调出错：${e.message || e}\n`);
        if (e.hint) process.stderr.write(`💡 ${e.hint}\n`);
      }
    }
    while (this.pending.length) {
      const next = this.pending.shift();
      if (next.event === 'exit') { this.pending.push(next); return; }
      this.dispatch(next);
    }
  }

  // ---------- 控件 ----------
  create(typeName, args, ctx) {
    const hostType = TYPE_MAP[typeName];
    if (!hostType) throw new YumiError(`不支持的窗口控件：${typeName}`, { kind: '运行时错误' });

    let parentId = 0;
    let rest = args;
    if (isWidget(args[0])) { parentId = args[0].id; rest = args.slice(1); }

    const props = {};
    switch (typeName) {
      case '窗口':
        props.title = rest[0] === undefined ? 'YumiLang' : toStr(rest[0]);
        props.width = rest[1] === undefined ? 640 : num(rest[1], '窗口宽度');
        props.height = rest[2] === undefined ? 460 : num(rest[2], '窗口高度');
        break;
      case '标签':
      case '按钮':
      case '勾选框':
        props.text = rest[0] === undefined ? '' : toStr(rest[0]);
        break;
      case '输入框':
      case '多行文本':
        props.text = rest[0] === undefined ? '' : toStr(rest[0]);
        break;
      case '下拉框':
        props.values = (Array.isArray(rest[0]) ? rest[0] : rest).map((v) => toStr(v));
        break;
      case '滑块':
        props.min = rest[0] === undefined ? 0 : num(rest[0], '滑块最小值');
        props.max = rest[1] === undefined ? 100 : num(rest[1], '滑块最大值');
        break;
      case '进度条':
        props.max = rest[0] === undefined ? 100 : num(rest[0], '进度条最大值');
        break;
      case '画布':
        props.width = rest[0] === undefined ? 380 : num(rest[0], '画布宽度');
        props.height = rest[1] === undefined ? 260 : num(rest[1], '画布高度');
        if (rest[2] !== undefined) props.bg = toStr(rest[2]);
        break;
      default:
        break;
    }

    const id = ++this.nextId;
    this.rpc({ op: 'create', id, parent: parentId, type: hostType, props });
    this.created++;
    return new GuiWidget(this, id, typeName, ctx);
  }

  resolve(widget, name) {
    const table = METHOD_MAP[widget.type] || {};
    const action = table[name] || COMMON_METHODS[name];
    if (action) return { fn: this.method(widget, name) };
    if (PROP_MAP[name]) return { value: this.getProp(widget, name) };
    const props = Object.keys(PROP_MAP);
    const methods = [...Object.keys(table), ...Object.keys(COMMON_METHODS)];
    throw new YumiError(`${widget.type} 没有「${name}」`, {
      kind: '运行时错误',
      hint: `可用的属性：${[...new Set(props)].join('、')}${methods.length ? `；可用的方法：${methods.join('、')}` : ''}`,
    });
  }

  propName(widget, name) {
    const p = PROP_MAP[name];
    if (!p) {
      throw new YumiError(`${widget.type} 没有属性「${name}」`, {
        kind: '运行时错误',
        hint: '可用的属性：文字/内容、标题、选中、值、字号、颜色、背景、可见、启用',
      });
    }
    return p;
  }

  getProp(widget, name) {
    const prop = this.propName(widget, name);
    const r = this.rpc({ op: 'get', id: widget.id, prop });
    return r.value === undefined ? null : r.value;
  }

  setProp(widget, name, value) {
    const prop = this.propName(widget, name);
    this.rpc({ op: 'set', id: widget.id, prop, value: plain(value) });
    return value;
  }

  method(widget, name) {
    const table = METHOD_MAP[widget.type] || {};
    const common = COMMON_METHODS[name];
    const action = table[name] || common;
    if (!action) {
      const available = [...Object.keys(table), ...Object.keys(COMMON_METHODS)].join('、');
      throw new YumiError(`${widget.type} 没有方法「${name}」`, {
        kind: '运行时错误',
        hint: available ? `可用的方法：${available}` : '这个控件没有可调用的方法',
      });
    }
    return {
      __native: true,
      name,
      fn: (args, ctx) => this.invoke(widget, action, name, args, ctx),
    };
  }

  invoke(widget, action, name, args, ctx) {
    // 事件绑定
    const ev = EVENTS[name];
    if (ev) {
      const fn = args[0];
      if (!fn || (!fn.__fn && !fn.__native)) {
        throw new YumiError(`「${name}」需要传入一个函数`, { kind: '运行时错误', hint: '例如：按钮.点击(() => 打印 "点到了")' });
      }
      const token = `cb${++this.seq}`;
      this.callbacks.set(token, { fn, ctx });
      this.rpc({ op: 'bind', id: widget.id, event: ev, token });
      return widget;
    }
    if (action === 'run') return this.runWindow(widget);
    if (action === 'close') {
      this.rpc({ op: 'quit' });
      return null;
    }
    if (action === 'stop') {
      this.rpc({ op: 'timer', token: widget.id, stop: true });
      return null;
    }
    if (action === 'hide' || action === 'show' || action === 'enable' || action === 'disable') {
      const map = { hide: ['visible', false], show: ['visible', true], enable: ['enabled', true], disable: ['enabled', false] };
      const [prop, value] = map[action];
      this.rpc({ op: 'set', id: widget.id, prop, value });
      return widget;
    }
    this.rpc({ op: 'call', id: widget.id, method: action, args: plain(args) });
    return null;
  }

  runWindow(widget) {
    if (this.ran) return null;
    this.ran = true;
    this.rpc({ op: 'run' });
    while (this.pending.length) this.dispatch(this.pending.shift());
    for (;;) {
      let line = '';
      try { line = this.readLine(); } catch { break; }
      if (!line.trim()) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.event === 'exit') break;
      if (m.event) this.dispatch(m);
    }
    this.dispose();
    return null;
  }

  // ---------- 对话框 ----------
  dialog(kind, args, ctx) {
    const message = args[0] === undefined ? '' : toStr(args[0]);
    const title = args[1] === undefined ? '' : toStr(args[1]);
    const payload = { op: 'dialog', kind, message, title };
    if (kind === 'save' && args[1] !== undefined) payload.default = toStr(args[1]);
    const r = this.rpc(payload);
    return r.value === undefined ? null : r.value;
  }

  // ---------- 定时器 ----------
  timer(ms, fn, repeat, ctx) {
    if (!fn || (!fn.__fn && !fn.__native)) {
      throw new YumiError('定时器需要传入一个函数', { kind: '运行时错误', hint: '例如：定时(500, () => 打印 "滴答")' });
    }
    const token = `tm${++this.seq}`;
    this.callbacks.set(token, { fn, ctx });
    this.rpc({ op: 'timer', ms: num(ms ?? 100, '定时毫秒数'), token, repeat: !!repeat });
    const widget = new GuiWidget(this, token, '定时器', ctx);
    return widget;
  }

  // ---------- 收尾 ----------
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.child) {
      try { this.child.stdin.end(); } catch { /* 忽略 */ }
      try { this.child.kill(); } catch { /* 忽略 */ }
      this.child = null;
    }
    if (this.dir) {
      try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
      this.dir = null;
    }
  }
}
