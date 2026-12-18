// 桌面版启动脚本：把内嵌核心解释器接到原生输出 / 输入 / 文件系统 / 窗口桥接上
(function () {
  'use strict';

  const core = globalThis.__YUMI_CORE__;
  if (!core) {
    __yumi_error('❌ 内部错误：语言核心没有加载成功');
    return;
  }

  const source = globalThis.__YUMI_SOURCE__ || '';
  const args = globalThis.__YUMI_ARGS__ || [];
  const file = globalThis.__YUMI_FILE__ || '';

  const fsCall = (op, a, b) => {
    const r = JSON.parse(__yumi_fs(op, a === null || a === undefined ? '' : String(a),
      b === null || b === undefined ? '' : String(b)));
    if (!r.ok) throw new core.YumiError(r.error || '文件操作失败', { kind: '运行时错误' });
    return r.value;
  };

  const fsBridge = {
    read: (p) => fsCall('read', p, ''),
    write: (p, c) => {
      fsCall('write', p, c);
      return null;
    },
    exists: (p) => fsCall('exists', p, '') === true,
    list: (p) => fsCall('list', p, ''),
  };

  const base = {
    output: (line) => __yumi_output(String(line)),
    input: (prompt) => __yumi_input(prompt === null || prompt === undefined ? '' : String(prompt)),
    args,
    fs: fsBridge,
    gui: globalThis.__YUMI_GUI__ || null,
    limit: 20000000,
  };

  // 窗口环境下追加语言层扩展（剪贴板、警告框、颜色/字体选择等）
  let scope = null;
  if (base.gui && globalThis.__YUMI_EXTRA__) {
    const boot = core.runSafe('', base);
    if (boot.ok && boot.env) {
      scope = boot.env;
      for (const [name, fn] of Object.entries(globalThis.__YUMI_EXTRA__)) scope.define(name, fn);
    }
  }

  let result;
  try {
    result = core.runSafe(source, scope ? Object.assign({}, base, { scope }) : base);
  } catch (e) {
    __yumi_error(`❌ 内部错误：${e && e.message ? e.message : e}`);
    return;
  }

  if (!result.ok) {
    const e = result.error;
    let text;
    try {
      text = e && typeof e.format === 'function' ? e.format(source, file) : String(e && e.message ? e.message : e);
    } catch (_) {
      text = String(e);
    }
    __yumi_error(text);
    return;
  }

  __yumi_done();
})();
