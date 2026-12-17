// YumiLang 桌面版（Rust + egui）的窗口桥接层
// 核心解释器只认 ctx.gui 这套协议，这里把协议转发给 Rust 原生控件，
// 因此同一份语言核心可以跑在浏览器、命令行和桌面版里，行为一致。
(function () {
  'use strict';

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

  const isWidget = (v) => !!v && typeof v === 'object' && v.__gui === true;

  const fail = (msg, hint) => {
    const e = new Error(msg);
    e.name = 'YumiError';
    e.kind = '运行时错误';
    if (hint) e.hint = hint;
    throw e;
  };

  const num = (v, name) => {
    const n = Number(v);
    if (Number.isNaN(n)) fail(`「${name}」需要数字，收到：${String(v)}`);
    return n;
  };

  const plain = (v) => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.map(plain);
    if (typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v)) out[k] = plain(v[k]);
      return out;
    }
    return String(v);
  };

  const str = (v) => (typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)));

  // 同步调用 Rust：发送一条请求，阻塞等待结果
  const rpc = (msg) => {
    const raw = __yumi_rpc(JSON.stringify(plain(msg)));
    let res;
    try { res = JSON.parse(raw); } catch { fail('窗口通信失败'); }
    if (res && res.ok === false) fail(res.error || '窗口操作失败');
    return res || {};
  };

  class Widget {
    constructor(id, type, ctx) {
      this.__gui = true;
      this.id = id;
      this.type = type;
      this.ctx = ctx;
    }

    __resolve(name) { return Gui.resolve(this, name); }
    __set(name, value) { return Gui.setProp(this, name, value); }
  }

  const Gui = {
    seq: 0,
    callbacks: new Map(),

    // ---------- 创建控件 ----------
    create(typeName, args, ctx) {
      const hostType = TYPE_MAP[typeName];
      if (!hostType) fail(`不支持的窗口控件：${typeName}`);

      let parentId = 0;
      let rest = args;
      if (isWidget(args[0])) { parentId = args[0].id; rest = args.slice(1); }

      const props = {};
      switch (typeName) {
        case '窗口':
          props.title = rest[0] === undefined ? 'YumiLang' : str(rest[0]);
          props.width = rest[1] === undefined ? 640 : num(rest[1], '窗口宽度');
          props.height = rest[2] === undefined ? 460 : num(rest[2], '窗口高度');
          break;
        case '标签':
        case '按钮':
        case '勾选框':
        case '输入框':
        case '多行文本':
          props.text = rest[0] === undefined ? '' : str(rest[0]);
          break;
        case '下拉框':
          props.values = (Array.isArray(rest[0]) ? rest[0] : rest).map(str);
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
          if (rest[2] !== undefined) props.background = str(rest[2]);
          break;
        default:
          break;
      }

      const id = ++this.seq;
      rpc({ op: 'create', id, parent: parentId, type: hostType, props });
      return new Widget(id, typeName, ctx);
    },

    resolve(widget, name) {
      const table = METHOD_MAP[widget.type] || {};
      const action = table[name] || COMMON_METHODS[name];
      if (action) return { fn: this.method(widget, name) };
      if (PROP_MAP[name]) return { value: this.getProp(widget, name) };
      const props = [...new Set(Object.keys(PROP_MAP))];
      const methods = [...Object.keys(table), ...Object.keys(COMMON_METHODS)];
      fail(`${widget.type} 没有「${name}」`,
        `可用的属性：${props.join('、')}${methods.length ? `；可用的方法：${methods.join('、')}` : ''}`);
    },

    propName(widget, name) {
      const p = PROP_MAP[name];
      if (!p) {
        fail(`${widget.type} 没有属性「${name}」`,
          '可用的属性：文字/内容、标题、选中、值、字号、颜色、背景、可见、启用');
      }
      return p;
    },

    getProp(widget, name) {
      const prop = this.propName(widget, name);
      const r = rpc({ op: 'get', id: widget.id, prop });
      return r.value === undefined ? null : r.value;
    },

    setProp(widget, name, value) {
      const prop = this.propName(widget, name);
      rpc({ op: 'set', id: widget.id, prop, value: plain(value) });
      return value;
    },

    method(widget, name) {
      const table = METHOD_MAP[widget.type] || {};
      const action = table[name] || COMMON_METHODS[name];
      if (!action) {
        const available = [...Object.keys(table), ...Object.keys(COMMON_METHODS)].join('、');
        fail(`${widget.type} 没有方法「${name}」`, available ? `可用的方法：${available}` : '这个控件没有可调用的方法');
      }
      return {
        __native: true,
        name,
        fn: (args, ctx) => this.invoke(widget, action, name, args, ctx),
      };
    },

    invoke(widget, action, name, args, ctx) {
      const ev = EVENTS[name];
      if (ev) {
        const fn = args[0];
        if (!fn || (!fn.__fn && !fn.__native)) {
          fail(`「${name}」需要传入一个函数`, '例如：按钮.点击(() => 打印 "点到了")');
        }
        const token = `cb${++this.seq}`;
        this.callbacks.set(token, { fn, ctx });
        rpc({ op: 'bind', id: widget.id, event: ev, token });
        return widget;
      }
      if (action === 'run') return this.runWindow();
      if (action === 'close') {
        rpc({ op: 'quit', id: widget.id });
        return null;
      }
      if (action === 'stop') {
        rpc({ op: 'timer_stop', token: widget.id });
        return null;
      }
      if (action === 'hide' || action === 'show' || action === 'enable' || action === 'disable') {
        const map = { hide: ['visible', false], show: ['visible', true], enable: ['enabled', true], disable: ['enabled', false] };
        const [prop, value] = map[action];
        rpc({ op: 'set', id: widget.id, prop, value });
        return widget;
      }
      rpc({ op: 'call', id: widget.id, method: action, args: plain(args) });
      return null;
    },

    // 事件循环：一直处理窗口事件，直到用户关掉窗口
    runWindow() {
      rpc({ op: 'run' });
      for (;;) {
        let line = '';
        try { line = __yumi_next_event(); } catch { break; }
        if (!line) break;
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        const cb = this.callbacks.get(m.token);
        if (!cb) continue;
        try {
          cb.ctx.interpreter.callValue(cb.fn, [m.value === undefined ? null : m.value], { line: 0, col: 0 });
        } catch (e) {
          // 回调里的错误直接显示到输出里，避免整个窗口卡死
          try { __yumi_output(`❌ 窗口回调出错：${e && e.message ? e.message : e}`); } catch { /* 忽略 */ }
        }
      }
      this.callbacks.clear();
      return null;
    },

    // ---------- 对话框 ----------
    dialog(kind, args, ctx) {
      const message = args[0] === undefined ? '' : str(args[0]);
      const title = args[1] === undefined ? '' : str(args[1]);
      const payload = { op: 'dialog', kind, message, title };
      if (kind === 'save' && args[1] !== undefined) payload.default = str(args[1]);
      const r = rpc(payload);
      return r.value === undefined ? null : r.value;
    },

    // ---------- 定时器 ----------
    timer(ms, fn, repeat, ctx) {
      if (!fn || (!fn.__fn && !fn.__native)) {
        fail('定时器需要传入一个函数', '例如：定时(500, () => 打印 "滴答")');
      }
      const token = `tm${++this.seq}`;
      this.callbacks.set(token, { fn, ctx });
      rpc({ op: 'timer', ms: num(ms === undefined || ms === null ? 100 : ms, '定时毫秒数'), token, repeat: !!repeat });
      return new Widget(token, '定时器', ctx);
    },
  };

  globalThis.__YUMI_GUI__ = Gui;
})();
