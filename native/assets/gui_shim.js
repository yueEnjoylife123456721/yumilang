// YumiLang 桌面版（Rust + egui）的窗口桥接层
// 核心解释器只认 ctx.gui 这套协议，这里把协议转发给 Rust 原生控件，
// 因此同一份语言核心可以跑在浏览器、命令行和桌面版里，行为一致。
(function () {
  'use strict';

  const TYPE_MAP = {
    窗口: 'window', 标签: 'label', 按钮: 'button', 输入框: 'entry', 多行文本: 'textarea',
    下拉框: 'select', 勾选框: 'checkbox', 滑块: 'slider', 进度条: 'progress',
    画布: 'canvas', 行: 'row', 列: 'col', 分割线: 'separator',
    单选框: 'radio', 列表框: 'listbox', 表格: 'table', 标签页: 'notebook', 页: 'page',
    分组框: 'group', 数值输入: 'spin', 滚动区: 'scroll', 图片: 'image', 分隔面板: 'paned',
    菜单栏: 'menubar', 菜单: 'menu', 菜单项: 'menuitem',
  };

  const PROP_MAP = {
    文字: 'text', 文本: 'text', 内容: 'text', 标题: 'title', 选项: 'values',
    选中: 'checked', 值: 'value', 进度: 'value',
    字号: 'fontsize', 颜色: 'color', 背景: 'background',
    可见: 'visible', 启用: 'enabled',
    列: 'columns', 表头: 'columns', 行: 'rows', 数据: 'rows',
    菜单: 'menu', 提示: 'tooltip', 占位: 'hint', 快捷键: 'shortcut',
    密码: 'password', 只读: 'readonly', 横排: 'horizontal', 步长: 'step',
    最大长度: 'maxlen', 粗体: 'bold', 斜体: 'italic',
    选中项: 'selected', 选中行: 'selectedrow', 宽度: 'width', 高度: 'height',
  };

  const METHOD_MAP = {
    窗口: {
      运行: 'run', 关闭: 'close', 清空: 'clear', 关闭时: 'onClose', 尺寸: 'size', 聚焦: 'focus',
      居中: 'center', 置顶: 'ontop', 全屏: 'fullscreen', 最大化: 'maximize',
      可调整: 'resizable', 无边框: 'decorated', 最小尺寸: 'minsize', 图标: 'icon', 按键时: 'onKey',
      每帧: 'frame',
    },
    按钮: { 点击: 'click', 双击: 'double', 聚焦: 'focus' },
    标签: { 点击: 'click', 双击: 'double' },
    输入框: { 输入时: 'input', 聚焦: 'focus' },
    多行文本: { 追加: 'append', 清空: 'clear', 输入时: 'input', 聚焦: 'focus', 滚动到底: 'scrollend' },
    下拉框: { 选择时: 'select' },
    单选框: { 选择时: 'change', 改变时: 'change' },
    勾选框: { 改变时: 'change' },
    滑块: { 改变时: 'change' },
    数值输入: { 改变时: 'change' },
    列表框: {
      选择时: 'select', 双击: 'double', 添加: 'add', 删除: 'remove', 清空: 'clear', 选中: 'select',
    },
    表格: {
      选择时: 'select', 双击: 'double', 添加行: 'addrow', 删除行: 'removerow',
      清空: 'clear', 选中行: 'selectrow',
    },
    标签页: { 添加页: 'addpage', 切换时: 'change', 改变时: 'change', 选中: 'selecttab' },
    图片: { 点击: 'click', 双击: 'double', 重载: 'reload' },
    菜单项: { 点击: 'click' },
    画布: {
      画线: 'line', 画矩形: 'rect', 画圆: 'circle', 画椭圆: 'oval',
      画折线: 'polyline', 画多边形: 'polygon', 画文字: 'text', 清除: 'clear',
      点击: 'click', 双击: 'double', 移动时: 'move', 按下时: 'down', 释放时: 'up', 滚轮时: 'wheel',
      右键菜单: 'menu',
    },
    定时器: { 停止: 'stop' },
  };

  const COMMON_METHODS = { 隐藏: 'hide', 显示: 'show', 启用: 'enable', 禁用: 'disable', 聚焦: 'focus' };

  // 画布上只改画面、不返回结果的操作
  const CANVAS_OPS = new Set(['line', 'rect', 'circle', 'oval', 'polyline', 'polygon', 'text', 'clear']);

  const EVENTS = {
    点击: 'click', 双击: 'double', 输入时: 'input', 改变时: 'change',
    选择时: 'select', 关闭时: 'close', 改变: 'change',
    按键时: 'key', 移动时: 'move', 按下时: 'down', 释放时: 'up', 滚轮时: 'wheel',
    菜单选择时: 'menu', 右键菜单: 'menu', 切换时: 'change',
    每帧: 'frame',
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

  // 只投递不等待：画布绘制这类没有返回值的操作，连续发出去后界面一次画完，
  // 动画时不会因为每次绘制都等一轮界面刷新而掉帧
  const send = (msg) => {
    try { __yumi_post(JSON.stringify(plain(msg))); } catch { /* 忽略 */ }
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
    // 当前回调里还没提交的画布绘制操作：控件 id -> [[动作, 参数], ...]
    pendingCanvas: new Map(),
    inCallback: false,

    queueCanvas(id, action, args) {
      let list = this.pendingCanvas.get(id);
      if (!list) {
        list = [];
        this.pendingCanvas.set(id, list);
      }
      list.push([action, args]);
    },

    // 把攒下的绘制一次性交给界面
    flushCanvas() {
      if (this.pendingCanvas.size === 0) return;
      for (const [id, ops] of this.pendingCanvas) {
        send({ op: 'call', id, method: 'batch', args: [JSON.stringify(ops)] });
      }
      this.pendingCanvas.clear();
    },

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
        case '分组框':
          props.text = rest[0] === undefined ? '' : str(rest[0]);
          break;
        case '菜单':
          props.text = rest[0] === undefined ? '菜单' : str(rest[0]);
          break;
        case '菜单项':
          props.text = rest[0] === undefined ? '' : str(rest[0]);
          if (rest[1] !== undefined) props.shortcut = str(rest[1]);
          break;
        case '下拉框':
        case '单选框':
        case '列表框':
          props.values = (Array.isArray(rest[0]) ? rest[0] : rest).map(str);
          break;
        case '滑块':
          props.min = rest[0] === undefined ? 0 : num(rest[0], '滑块最小值');
          props.max = rest[1] === undefined ? 100 : num(rest[1], '滑块最大值');
          break;
        case '数值输入':
          props.min = rest[0] === undefined ? 0 : num(rest[0], '最小值');
          props.max = rest[1] === undefined ? 100 : num(rest[1], '最大值');
          if (rest[2] !== undefined) props.step = num(rest[2], '步长');
          if (rest[3] !== undefined) props.value = num(rest[3], '初始值');
          break;
        case '进度条':
          props.max = rest[0] === undefined ? 100 : num(rest[0], '进度条最大值');
          break;
        case '画布':
          props.width = rest[0] === undefined ? 380 : num(rest[0], '画布宽度');
          props.height = rest[1] === undefined ? 260 : num(rest[1], '画布高度');
          if (rest[2] !== undefined) props.background = str(rest[2]);
          break;
        case '表格':
          props.columns = (Array.isArray(rest[0]) ? rest[0] : []).map(str);
          if (rest[1] !== undefined) props.height = num(rest[1], '表格高度');
          break;
        case '滚动区':
          if (rest[0] !== undefined) props.height = num(rest[0], '滚动区高度');
          break;
        case '图片':
          props.text = rest[0] === undefined ? '' : str(rest[0]);
          if (rest[1] !== undefined) props.width = num(rest[1], '图片宽度');
          if (rest[2] !== undefined) props.height = num(rest[2], '图片高度');
          break;
        case '分隔面板': {
          const dir = rest[0] === undefined ? '竖' : str(rest[0]);
          props.horizontal = ['横', '左右', 'h', 'horizontal', 'lr'].includes(dir);
          props.value = 0.5;
          break;
        }
        default:
          break;
      }

      const id = ++this.seq;
      rpc({ op: 'create', id, parent: parentId, type: hostType, props });
      return new Widget(id, typeName, ctx);
    },

    resolve(widget, name) {
      const table = METHOD_MAP[widget.type] || {};
      const action = table[name] || COMMON_METHODS[name] || (EVENTS[name] ? EVENTS[name] : null);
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
      const action = table[name] || COMMON_METHODS[name] || (EVENTS[name] ? EVENTS[name] : null);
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
      if (action === 'addpage') {
        const r = rpc({ op: 'call', id: widget.id, method: action, args: plain(args) });
        return new Widget(Number(r.value), '页', ctx);
      }
      if (action === 'close') {
        rpc({ op: 'quit', id: widget.id });
        return null;
      }
      if (action === 'stop') {
        rpc({ op: 'timer_stop', token: widget.id });
        return null;
      }
      if (action === 'decorated') {
        // 「无边框(真)」表示不要系统边框，而底层参数是 decorated，所以这里取反
        const wantBorderless = args[0] === undefined ? true : !!args[0];
        rpc({ op: 'call', id: widget.id, method: 'decorated', args: [!wantBorderless] });
        return widget;
      }
      if (action === 'hide' || action === 'show' || action === 'enable' || action === 'disable') {
        const map = { hide: ['visible', false], show: ['visible', true], enable: ['enabled', true], disable: ['enabled', false] };
        const [prop, value] = map[action];
        rpc({ op: 'set', id: widget.id, prop, value });
        return widget;
      }
      // 画布的绘制操作先攒着，等这次回调结束再一起提交，
      // 界面一次画完，既快又不会出现画到一半的画面
      if (widget.type === '画布' && CANVAS_OPS.has(action)) {
        if (this.inCallback) {
          this.queueCanvas(widget.id, action, plain(args));
        } else {
          send({ op: 'call', id: widget.id, method: action, args: plain(args) });
        }
        return null;
      }
      rpc({ op: 'call', id: widget.id, method: action, args: plain(args) });
      const chain = ['center', 'ontop', 'fullscreen', 'maximize', 'resizable', 'decorated', 'minsize', 'icon', 'size', 'focus'];
      return chain.includes(action) ? widget : null;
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
        this.inCallback = true;
        try {
          cb.ctx.interpreter.callValue(cb.fn, [m.value === undefined ? null : m.value], { line: 0, col: 0 });
        } catch (e) {
          // 回调里的错误直接显示到输出里，避免整个窗口卡死
          try { __yumi_output(`❌ 窗口回调出错：${e && e.message ? e.message : e}`); } catch { /* 忽略 */ }
        } finally {
          this.inCallback = false;
          this.flushCanvas();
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
      let value = r.value === undefined ? null : r.value;
      if (kind === 'font' && typeof value === 'string' && value.startsWith('{')) {
        try { value = JSON.parse(value); } catch { /* 保持原样 */ }
      }
      return value;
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

  // ---------- 语言层扩展函数（由 runner 注入到全局环境） ----------
  const nativeFn = (name, fn) => ({ __native: true, name, fn });
  const widgetFn = (name) => nativeFn(name, (args, ctx) => Gui.create(name, args, ctx));
  globalThis.__YUMI_EXTRA__ = {
    单选框: widgetFn('单选框'),
    列表框: widgetFn('列表框'),
    表格: widgetFn('表格'),
    标签页: widgetFn('标签页'),
    分组框: widgetFn('分组框'),
    数值输入: widgetFn('数值输入'),
    滚动区: widgetFn('滚动区'),
    图片: widgetFn('图片'),
    分隔面板: widgetFn('分隔面板'),
    菜单栏: widgetFn('菜单栏'),
    菜单: widgetFn('菜单'),
    菜单项: widgetFn('菜单项'),
    剪贴板写入: nativeFn('剪贴板写入', (args) => {
      rpc({ op: 'clipboard_set', text: str(args[0]) });
      return null;
    }),
    剪贴板读取: nativeFn('剪贴板读取', () => {
      const r = rpc({ op: 'clipboard_get' });
      return r.value === undefined ? '' : r.value;
    }),
    警告框: nativeFn('警告框', (args) => Gui.dialog('warn', args)),
    错误框: nativeFn('错误框', (args) => Gui.dialog('error', args)),
    选颜色: nativeFn('选颜色', (args) => Gui.dialog('color', args)),
    选字体: nativeFn('选字体', (args) => Gui.dialog('font', args)),
  };
})();
