/* YumiLang IDE 前端逻辑（与核心解耦，通过 self.__YUMI_CORE__ 调用解释器） */
(function () {
  const coreSrc = document.getElementById('yumi-core').textContent;
  new Function(coreSrc)();
  const CORE = self.__YUMI_CORE__;
  const EXAMPLES = JSON.parse(document.getElementById('yumi-examples').textContent || '[]');
  const KEYWORDS = new Set(CORE.KEYWORDS ? [...CORE.KEYWORDS.keys()] : []);
  const BUILTINS = new Set(['打印', '输出', '显示', '输入', '长度', '类型', '数', '字', '列表', '范围',
    '求和', '平均', '最大', '最小', '取整', '四舍五入', '绝对值', '随机数', '报错',
    '数学', '文本', '字典', '时间', '随机', '系统', '文件', '数组', 'len', 'print', 'input']);

  const $ = (id) => document.getElementById(id);
  const codeEl = $('code');
  const hlEl = $('hl');
  const hlCode = hlEl.querySelector('code');
  const gutter = $('gutter');
  const outEl = $('out');
  const inputEl = $('inputs');
  const selEl = $('sel-example');

  const state = { name: '未命名.yumi', running: false, worker: null, dirty: false };
  const DESKTOP = typeof window.yumiDesktop !== 'undefined' ? window.yumiDesktop : null;

  const WELCOME = `# 欢迎使用 YumiLang 1.1
# 中文关键字，中英文符号都能用，回车即可运行

名字 是 "小羽"
打印 "你好，{名字}！"

函数 累加(n)
    合计 是 0
    遍历 i 于 范围(1, n + 1)
        合计 += i
    返回 合计

重复 3 次
    打印 "1 到 3 的和是 {累加(3)}"
`;

  /* ---------------- 语法高亮 ---------------- */
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const HL_RE = /(#[^\n]*)|("(?:[^"\\]|\\.)*"|“(?:[^”\\]|\\.)*”|'(?:[^'\\]|\\.)*'|「[^」]*」|『[^』]*』)|(\d[\d_]*(?:\.\d+)?)|([A-Za-z_$][A-Za-z0-9_$]*|[\u4e00-\u9fff][\u4e00-\u9fff0-9A-Za-z_]*)|([+\-*/%=<>!&|?:,.;()\[\]{}]+)/g;

  function highlightLine(line) {
    let out = '';
    let last = 0;
    let m;
    HL_RE.lastIndex = 0;
    while ((m = HL_RE.exec(line)) !== null) {
      if (m.index > last) out += esc(line.slice(last, m.index));
      const text = m[0];
      if (m[1]) out += `<span class="tok-com">${esc(text)}</span>`;
      else if (m[2]) out += `<span class="tok-str">${esc(text)}</span>`;
      else if (m[3]) out += `<span class="tok-num">${esc(text)}</span>`;
      else if (m[4]) {
        if (KEYWORDS.has(text)) out += `<span class="tok-kw">${esc(text)}</span>`;
        else if (BUILTINS.has(text)) out += `<span class="tok-fn">${esc(text)}</span>`;
        else out += esc(text);
      } else out += `<span class="tok-op">${esc(text)}</span>`;
      last = m.index + text.length;
    }
    if (last < line.length) out += esc(line.slice(last));
    return out + '\n';
  }

  function render() {
    const src = codeEl.value;
    const lines = src.split('\n');
    hlCode.innerHTML = lines.map(highlightLine).join('') || '\n';
    gutter.textContent = lines.map((_, i) => i + 1).join('\n');
    syncScroll();
    $('statInfo').textContent = `${src.length} 字符 · ${lines.length} 行`;
  }

  function syncScroll() {
    hlEl.scrollTop = codeEl.scrollTop;
    hlEl.scrollLeft = codeEl.scrollLeft;
    gutter.scrollTop = codeEl.scrollTop;
  }

  /* ---------------- 光标状态 ---------------- */
  function updatePos() {
    const upto = codeEl.value.slice(0, codeEl.selectionStart);
    const line = upto.split('\n').length;
    const col = upto.length - upto.lastIndexOf('\n');
    $('statPos').textContent = `第 ${line} 行，第 ${col} 列`;
  }

  /* ---------------- 编辑增强 ---------------- */
  const PAIRS = { '(': ')', '（': '）', '[': ']', '【': '】', '{': '}', '｛': '｝', '"': '"', '“': '”', '「': '」', "'": "'" };
  const INDENT = '    ';

  codeEl.value = '';
  function setCode(text, name) {
    codeEl.value = text;
    if (name) { state.name = name; $('fileName').textContent = name; }
    localStorage.setItem('yumi.code', text);
    state.dirty = false;
    $('dirtyFlag').textContent = '';
    render(); updatePos();
    codeEl.scrollTop = 0;
    syncScroll();
  }

  codeEl.addEventListener('input', () => {
    localStorage.setItem('yumi.code', codeEl.value);
    state.dirty = true;
    $('dirtyFlag').textContent = '● 未保存（浏览器已缓存）';
    render(); updatePos();
  });
  codeEl.addEventListener('scroll', syncScroll);
  codeEl.addEventListener('keyup', updatePos);
  codeEl.addEventListener('click', updatePos);
  codeEl.addEventListener('select', updatePos);

  codeEl.addEventListener('keydown', (e) => {
    const start = codeEl.selectionStart;
    const end = codeEl.selectionEnd;
    const val = codeEl.value;

    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); startRun(); return; }
    if (e.key === 'F5') { e.preventDefault(); if (e.shiftKey) $('btn-stop').click(); else startRun(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }

    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const block = val.slice(lineStart, end);
        const changed = block.replace(/^ {1,4}/gm, '');
        codeEl.setRangeText(changed, lineStart, end, 'select');
      } else {
        codeEl.setRangeText(INDENT, start, end, 'end');
      }
      codeEl.dispatchEvent(new Event('input'));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const lineStart = val.lastIndexOf('\n', start - 1) + 1;
      const currentLine = val.slice(lineStart, start);
      let indent = (currentLine.match(/^[ \t]*/) || [''])[0];
      const trimmed = currentLine.trimEnd();
      if (/[则｛{]|:\s*$/.test(trimmed) || /^(函数|重复|当|遍历|若|否则|否则若|def|if|for|while|else)/.test(trimmed)) {
        indent += INDENT;
      }
      const after = val.slice(start, start + 2);
      if (/^\s*[})｝]/.test(after)) indent = indent.slice(0, Math.max(0, indent.length - INDENT.length));
      codeEl.setRangeText('\n' + indent, start, end, 'end');
      codeEl.dispatchEvent(new Event('input'));
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      const lineStart = val.lastIndexOf('\n', start - 1) + 1;
      const lineEnd0 = val.indexOf('\n', start);
      const lineEnd = lineEnd0 < 0 ? val.length : lineEnd0;
      const line = val.slice(lineStart, lineEnd);
      const next = /^\s*#\s?/.test(line) ? line.replace(/^(\s*)#\s?/, '$1') : line.replace(/^(\s*)/, '$1# ');
      codeEl.setRangeText(next, lineStart, lineEnd, 'end');
      codeEl.dispatchEvent(new Event('input'));
      return;
    }

    if (PAIRS[e.key] && start === end) {
      const close = PAIRS[e.key];
      e.preventDefault();
      codeEl.setRangeText(e.key + close, start, end, 'end');
      codeEl.selectionStart = codeEl.selectionEnd = start + 1;
      codeEl.dispatchEvent(new Event('input'));
      return;
    }

    if ((e.key === ')' || e.key === ']' || e.key === '}' || e.key === '）' || e.key === '】' || e.key === '｝') &&
        start === end && codeEl.value[start] === e.key) {
      e.preventDefault();
      codeEl.selectionStart = codeEl.selectionEnd = start + 1;
      return;
    }
  });

  /* ---------------- 控制台 ---------------- */
  function clearConsole() { outEl.innerHTML = ''; }
  function append(text, cls) {
    const span = document.createElement('span');
    if (cls) span.className = cls;
    span.textContent = text + '\n';
    outEl.appendChild(span);
    while (outEl.childElementCount > 3000) outEl.removeChild(outEl.firstChild);
    outEl.scrollTop = outEl.scrollHeight;
  }

  function formatError(err, src) {
    const where = err.line ? `第 ${err.line} 行` + (err.col ? ` 第 ${err.col} 列` : '') : '';
    let s = `❌ ${err.kind || '错误'}${where ? `（${where}）` : ''}：${err.message}`;
    if (err.line) {
      const line = src.split('\n')[err.line - 1];
      if (line !== undefined) {
        s += `\n   ${err.line} │ ${line}`;
        if (err.col) s += `\n   ${' '.repeat(String(err.line).length)} │ ${' '.repeat(Math.max(0, err.col - 1))}^`;
      }
    }
    if (err.hint) s += `\n💡 ${err.hint}`;
    return s;
  }

  /* ---------------- 运行 ---------------- */
  const HARNESS = `
self.onmessage = function (e) {
  var d = e.data || {};
  if (d.type !== 'run') return;
  var api = self.__YUMI_CORE__;
  var t0 = Date.now();
  try {
    var r = api.runSafe(d.code, {
      output: function (s) { self.postMessage({ type: 'out', text: String(s) }); },
      inputs: d.inputs || [],
      limit: 8000000
    });
    if (r.ok) self.postMessage({ type: 'done', ms: Date.now() - t0 });
    else self.postMessage({ type: 'error', error: (r.error && r.error.toJSON) ? r.error.toJSON() : { kind: '错误', message: String((r.error && r.error.message) || r.error) } });
  } catch (err) {
    self.postMessage({ type: 'error', error: { kind: '内部错误', message: String((err && err.message) || err) } });
  }
};`;

  function setRunning(on) {
    state.running = on;
    $('btn-run').disabled = on;
    $('btn-stop').disabled = !on;
    $('statRun').textContent = on ? '运行中…' : '就绪';
  }

  function startRun() {
    if (state.running) return;
    clearConsole();
    const source = codeEl.value;
    if (!source.trim()) { append('（代码是空的）', 'hint'); return; }
    setRunning(true);
    $('statRun').textContent = '运行中…';
    const blob = new Blob([coreSrc, '\n', HARNESS], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    let worker;
    try {
      worker = new Worker(url);
    } catch (e) {
      // 某些环境（如 file:// 页面、严格 CSP）不允许 Blob Worker，退回主线程执行
      URL.revokeObjectURL(url);
      runOnMain(source);
      return;
    }
    state.worker = worker;
    URL.revokeObjectURL(url);

    worker.onmessage = (ev) => {
      const msg = ev.data;
      if (msg.type === 'out') append(msg.text);
      else if (msg.type === 'error') {
        append(formatError(msg.error, source), 'err');
        $('statRun').textContent = '出错';
      } else if (msg.type === 'done') {
        append(`—— 运行结束（${msg.ms} ms）`, 'ok');
        $('statRun').textContent = `完成 ${msg.ms}ms`;
        finish();
      }
    };
    worker.onerror = (err) => {
      append(`❌ 内部错误：${err.message}`, 'err');
      finish();
    };
    worker.postMessage({ type: 'run', code: source, inputs: inputEl.value.split('\n'), limit: 8000000 });
  }

  function runOnMain(source) {
    const t0 = Date.now();
    try {
      const r = CORE.runSafe(source, {
        output: (s) => append(String(s)),
        inputs: inputEl.value.split('\n'),
        limit: 8000000,
      });
      if (r.ok) {
        append(`—— 运行结束（${Date.now() - t0} ms）`, 'ok');
        $('statRun').textContent = `完成 ${Date.now() - t0}ms`;
      } else {
        const err = r.error && r.error.toJSON ? r.error.toJSON() : { kind: '错误', message: String(r.error && r.error.message) };
        append(formatError(err, source), 'err');
        $('statRun').textContent = '出错';
      }
    } catch (e) {
      append(formatError({ kind: '内部错误', message: String((e && e.message) || e) }, source), 'err');
      $('statRun').textContent = '出错';
    }
    finish();
  }

  function finish() {
    if (state.worker) { state.worker.terminate(); state.worker = null; }
    setRunning(false);
  }

  $('btn-run').addEventListener('click', startRun);
  $('btn-stop').addEventListener('click', () => {
    if (!state.running) return;
    finish();
    append('⏹ 已停止运行', 'sys');
    $('statRun').textContent = '已停止';
  });

  /* ---------------- 文件操作 ---------------- */
  async function save() {
    if (DESKTOP) {
      try {
        const r = await DESKTOP.saveFile(state.name || '未命名.yumi', codeEl.value);
        if (!r) return;
        state.name = r.name;
        $('fileName').textContent = r.name;
        state.dirty = false;
        $('dirtyFlag').textContent = '';
        $('statRun').textContent = '已保存';
        append(`已保存到 ${r.path}`, 'sys');
      } catch (e) {
        append(`保存失败：${e.message || e}`, 'err');
      }
      return;
    }
    const blob = new Blob([codeEl.value], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = state.name || '程序.yumi';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    state.dirty = false;
    $('dirtyFlag').textContent = '';
    $('statRun').textContent = '已下载';
  }

  async function openFromDisk() {
    if (DESKTOP) {
      try {
        const r = await DESKTOP.openFile();
        if (!r) return;
        setCode(r.content, r.name);
        clearConsole();
        append(`已打开 ${r.path}`, 'sys');
      } catch (e) {
        append(`打开失败：${e.message || e}`, 'err');
      }
      return;
    }
    fileInput.click();
  }

  $('btn-download').addEventListener('click', save);
  $('btn-new').addEventListener('click', () => {
    if (codeEl.value.trim() && !confirm('新建会清空当前编辑区，确定吗？')) return;
    setCode(WELCOME, '未命名.yumi');
    clearConsole();
    append('已新建文件。', 'sys');
  });

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.yumi,.txt,text/plain';
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => { setCode(String(reader.result), f.name); clearConsole(); append(`已打开 ${f.name}`, 'sys'); };
    reader.readAsText(f, 'utf-8');
    fileInput.value = '';
  });
  $('btn-open').addEventListener('click', () => openFromDisk());

  /* ---------------- 示例 ---------------- */
  EXAMPLES.forEach((ex) => {
    const opt = document.createElement('option');
    opt.value = ex.name;
    opt.textContent = ex.name.replace(/\.yumi$/, '');
    selEl.appendChild(opt);
  });
  selEl.addEventListener('change', () => {
    const ex = EXAMPLES.find((x) => x.name === selEl.value);
    selEl.value = '';
    if (!ex) return;
    setCode(ex.code, ex.name);
    clearConsole();
    append(`已载入示例：${ex.name}`, 'sys');
    const tab = document.querySelector('.tab[data-tab="out"]');
    if (tab) tab.click();
  });

  /* ---------------- 标签页 ---------------- */
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      ['out', 'in', 'help'].forEach((k) => {
        $('tab-' + k).classList.toggle('hidden', k !== tab.dataset.tab);
      });
    });
  });
  $('btn-clear').addEventListener('click', () => clearConsole());

  /* ---------------- 主题 ---------------- */
  const savedTheme = localStorage.getItem('yumi.theme');
  if (savedTheme === 'light') document.body.classList.add('theme-light');
  $('btn-theme').textContent = document.body.classList.contains('theme-light') ? '☀️' : '🌙';
  $('btn-theme').addEventListener('click', () => {
    document.body.classList.toggle('theme-light');
    const light = document.body.classList.contains('theme-light');
    localStorage.setItem('yumi.theme', light ? 'light' : 'dark');
    $('btn-theme').textContent = light ? '☀️' : '🌙';
  });

  /* ---------------- 桌面版桥接（Electron） ---------------- */
  if (DESKTOP) {
    $('btn-download').textContent = '保存';
    const verEl = document.querySelector('.ver');
    if (verEl) verEl.textContent = `v${DESKTOP.version || CORE.VERSION} · 桌面版`;
    DESKTOP.onCommand((cmd, payload) => {
      if (cmd === 'run') startRun();
      else if (cmd === 'stop') $('btn-stop').click();
      else if (cmd === 'new') $('btn-new').click();
      else if (cmd === 'open') openFromDisk();
      else if (cmd === 'save' || cmd === 'save-as') save();
      else if (cmd === 'clear') clearConsole();
      else if (cmd === 'help') document.querySelector('.tab[data-tab="help"]').click();
      else if (cmd === 'open-content' && payload) {
        setCode(payload.content, payload.name);
        clearConsole();
        append(`已打开 ${payload.path || payload.name}`, 'sys');
      }
    });
  }

  /* ---------------- 初始化 ---------------- */
  const saved = localStorage.getItem('yumi.code');
  const savedInputs = localStorage.getItem('yumi.inputs') || '';
  inputEl.value = savedInputs;
  inputEl.addEventListener('input', () => localStorage.setItem('yumi.inputs', inputEl.value));
  setCode(saved && saved.trim() ? saved : WELCOME, '未命名.yumi');
  outEl.innerHTML = '';
  append(`YumiLang ${CORE.VERSION} 已就绪 · Ctrl+Enter 运行`, 'sys');
})();
