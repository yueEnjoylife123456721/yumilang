/* YumiLang 1.4.0 · 核心解释器（已内联，无外部依赖） */
(function () {
"use strict";
// ==================== values.js ====================
// YumiLang 值的表示与转换：数字 / 文本 / 逻辑 / 空 / 列表 / 字典 / 函数
const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  !v.__fn && !v.__native && !v.__module;

function typeName(v) {
  if (v === null || v === undefined) return '空';
  if (typeof v === 'number') return '数字';
  if (typeof v === 'string') return '文本';
  if (typeof v === 'boolean') return '逻辑';
  if (Array.isArray(v)) return '列表';
  if (v.__fn || v.__native) return '函数';
  if (v.__module) return '模块';
  if (isDict(v)) return '字典';
  return '未知';
}

function truthy(v) {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
}

function numToStr(n) {
  if (Number.isNaN(n)) return '非数';
  if (!Number.isFinite(n)) return n > 0 ? '无穷大' : '负无穷';
  if (Number.isInteger(n)) return String(n);
  return String(parseFloat(n.toPrecision(12)));
}

function toStr(v) {
  if (v === null || v === undefined) return '空';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return numToStr(v);
  if (typeof v === 'boolean') return v ? '真' : '假';
  if (Array.isArray(v)) return `[${v.map((x) => (typeof x === 'string' ? `"${x}"` : toStr(x))).join(', ')}]`;
  if (v.__fn) return `<函数 ${v.name || '匿名'}>`;
  if (v.__native) return `<内置函数 ${v.name}>`;
  if (v.__module) return `<模块 ${v.name}>`;
  return `{${Object.keys(v).map((k) => `${k}: ${typeof v[k] === 'string' ? `"${v[k]}"` : toStr(v[k])}`).join(', ')}}`;
}

function equals(a, b) {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((x, i) => equals(x, b[i]));
  }
  if (isDict(a) && isDict(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && equals(a[k], b[k]));
  }
  return false;
}

function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null) return 0;
  if (typeof v === 'string') {
    const s = v.trim().replace(/,/g, '').replace(/，/g, '');
    if (s === '') return 0;
    const n = Number(s);
    if (Number.isNaN(n)) return NaN;
    return n;
  }
  return NaN;
}

function toList(v) {
  if (Array.isArray(v)) return v.slice();
  if (typeof v === 'string') return [...v];
  if (isDict(v)) return Object.keys(v);
  return [v];
}

// ==================== errors.js ====================
// YumiLang 统一错误类型
class YumiError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = opts.kind || '语法错误';
    this.kind = opts.kind || '语法错误';
    this.line = opts.line ?? null;
    this.col = opts.col ?? null;
    this.hint = opts.hint || '';
  }

  // 面向使用者的友好输出
  format(source, file = '') {
    const where = this.line ? `第 ${this.line} 行` + (this.col ? ` 第 ${this.col} 列` : '') : '';
    const head = `❌ ${this.kind}${where ? `（${where}）` : ''}：${this.message}`;
    const lines = [head];
    if (source && this.line) {
      const text = String(source).split(/\r?\n/)[this.line - 1];
      if (text !== undefined) {
        lines.push(`   ${this.line} │ ${text}`);
        if (this.col) lines.push(`   ${' '.repeat(String(this.line).length)} │ ${' '.repeat(Math.max(0, this.col - 1))}^`);
      }
    }
    if (this.hint) lines.push(`💡 ${this.hint}`);
    if (file) lines.push(`📄 ${file}`);
    return lines.join('\n');
  }

  toJSON() {
    return { kind: this.kind, message: this.message, line: this.line, col: this.col, hint: this.hint };
  }
}

const syntaxError = (message, tok, hint = '') =>
  new YumiError(message, { kind: '语法错误', line: tok?.line, col: tok?.col, hint });

const runtimeError = (message, node, hint = '') =>
  new YumiError(message, { kind: '运行时错误', line: node?.line, col: node?.col, hint });

// ==================== lexer.js ====================
// YumiLang 词法分析器
// 设计要点：中英文符号等价（，与, 等价；。与; 等价 …），关键字中英双写


// 关键字别名 -> 规范名
const KEYWORDS = new Map(Object.entries({
  若: '若', 如果: '若', if: '若',
  则: '则', 那么: '则', then: '则',
  否则: '否则', 不然: '否则', else: '否则',
  否则若: '否则若', 不然若: '否则若', elif: '否则若',
  重复: '重复', 循环: '重复', repeat: '重复',
  当: '当', 每当: '当', while: '当',
  遍历: '遍历', 对于: '遍历', 每个: '遍历', for: '遍历',
  于: '于', 在: '于', in: '于',
  函数: '函数', 定义: '函数', def: '函数', fn: '函数', func: '函数', function: '函数',
  返回: '返回', return: '返回',
  设: '设', 让: '设', 令: '设', let: '设', var: '设',
  常: '常', 常量: '常', const: '常',
  真: '真', 对: '真', true: '真',
  假: '假', 错: '假', false: '假',
  空: '空', 无: '空', nil: '空', null: '空', None: '空',
  且: '且', 并且: '且', and: '且',
  或: '或', 或者: '或', or: '或',
  非: '非', not: '非',
  跳出: '跳出', break: '跳出',
  跳过: '跳过', 继续: '跳过', continue: '跳过',
  得: '得',
  次: '次',
  是: '是',
  为: '为',
}));

// 允许用中文词代替符号运算符
const WORD_OPS = new Map(Object.entries({
  等于: '==', 不等于: '!=', 大于: '>', 小于: '<',
  大于等于: '>=', 小于等于: '<=',
  加上: '+', 减去: '-', 乘以: '*', 除以: '/', 整除: '//', 取余: '%', 模: '%', 之幂: '**',
  并且: '且', 或者: '或',
}));

// 全角 / 中文标点 -> 标准符号
const PUNCT = {
  '，': ',', '、': ',', '。': ';', '；': ';', ';': ';', '：': ':', '！': '!', '？': '?',
  '（': '(', '）': ')', '【': '[', '】': ']', '〔': '[', '〕': ']', '［': '[', '］': ']',
  '｛': '{', '｝': '}', '《': '"', '》': '"',
  '＝': '=', '＋': '+', '－': '-', '＊': '*', '／': '/', '％': '%',
  '＜': '<', '＞': '>', '｜': '|', '＆': '&', '＾': '^', '＿': '_', '～': '~',
  '·': '.', '．': '.', '　': ' ', '\u00a0': ' ',
};

const OPEN_QUOTES = { '"': '"', "'": "'", '“': '”', '‘': '’', '「': '」', '『': '』', '`': '`' };

const OPS = [
  '**=', '//=', '==', '!=', '>=', '<=', '**', '//', '+=', '-=', '*=', '/=', '%=', '=>', '&&', '||',
  '+', '-', '*', '/', '%', '=', '<', '>', '!', '?', ':', ',', '.', '(', ')', '[', ']', '{', '}', '|', '&',
];

const isDigit = (c) => c >= '0' && c <= '9';
const isAsciiLetter = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
const isCJK = (c) => {
  const cp = c.codePointAt(0);
  return (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff);
};

function normalize(ch) {
  if (PUNCT[ch]) return PUNCT[ch];
  const cp = ch.codePointAt(0);
  // 全角 ASCII 区（０-９ Ａ-Ｚ ａ-ｚ 等）
  if (cp >= 0xff01 && cp <= 0xff5e) return String.fromCharCode(cp - 0xfee0);
  return ch;
}

const isIdentStart = (ch) => isAsciiLetter(ch) || ch === '_' || ch === '$' || isCJK(ch);
const isIdentPart = (ch) => isIdentStart(ch) || isDigit(ch);

// 中文无空格写法：若x>3 则自动切出关键字（仅当关键字后面紧跟 ASCII 字符时）
function splitKeyword(word) {
  if (KEYWORDS.has(word) || !isCJK(word[0])) return null;
  let best = null;
  for (const kw of KEYWORDS.keys()) {
    if (kw.length < word.length && word.startsWith(kw)) {
      const next = word[kw.length];
      if (!isCJK(next) && (!best || kw.length > best.length)) best = kw;
    }
  }
  return best;
}

function tokenize(src, startLine = 1) {
  const tokens = [];
  let i = 0;
  let line = startLine;
  let col = 1;
  const n = src.length;
  const indentStack = [0];
  let lineStart = true;

  const push = (type, value, raw, l, c) => tokens.push({ type, value, raw, line: l, col: c });

  while (i < n) {
    // ---- 行首：处理缩进 ----
    if (lineStart) {
      let j = i;
      let width = 0;
      while (j < n) {
        const ch = src[j];
        if (ch === ' ') width += 1;
        else if (ch === '\t') width += 4;
        else if (ch === '\u3000') width += 2;
        else break;
        j++;
      }
      const isEmpty = j >= n || src[j] === '\n' || src[j] === '\r' || src[j] === '#';
      if (isEmpty) { // 空行 / 纯注释行：不参与缩进
        while (j < n && src[j] !== '\n') j++;
        if (j < n) { j++; line++; }
        i = j; col = 1;
        continue;
      }
      const cur = indentStack[indentStack.length - 1];
      if (width > cur) {
        indentStack.push(width);
        push('indent', '', null, line, 1);
      } else if (width < cur) {
        while (indentStack.length > 1 && width < indentStack[indentStack.length - 1]) {
          indentStack.pop();
          push('dedent', '', null, line, 1);
        }
        if (width !== indentStack[indentStack.length - 1]) {
          throw new YumiError('缩进对不齐', {
            kind: '语法错误', line, col: 1,
            hint: '这一行的缩进空格数与上面的语句块不一致，请统一使用 4 个空格（或一个 Tab）',
          });
        }
      }
      i = j; col = width + 1; lineStart = false;
      continue;
    }

    const ch = src[i];

    if (ch === ' ' || ch === '\t' || ch === '\u3000') { i++; col++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') {
      push('nl', '\n', '\n', line, col);
      i++; line++; col = 1; lineStart = true;
      continue;
    }
    if (ch === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }

    // ---- 字符串 ----
    if (OPEN_QUOTES[ch]) {
      const close = OPEN_QUOTES[ch];
      const sLine = line;
      const sCol = col;
      let j = i + 1;
      let buf = '';
      const parts = [];
      let closed = false;
      while (j < n) {
        const c = src[j];
        if (c === '\\' && j + 1 < n) {
          const e = src[j + 1];
          buf += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
          j += 2; continue;
        }
        if (c === close) { closed = true; j++; break; }
        if (c === '\n') break;
        if (c === '{' && ch !== "'" && ch !== '‘') {
          // 插值 {表达式}
          let depth = 0;
          let k = j;
          let exprSrc = '';
          for (; k < n; k++) {
            if (src[k] === '{') depth++;
            else if (src[k] === '}') { depth--; if (depth === 0) break; }
            exprSrc += src[k];
          }
          if (depth === 0) {
            if (buf) { parts.push({ type: 'text', value: buf }); buf = ''; }
            parts.push({ type: 'expr', src: exprSrc.slice(1), line: sLine });
            j = k + 1;
            continue;
          }
        }
        buf += c;
        j++;
      }
      if (!closed) {
        throw new YumiError('字符串没有闭合', {
          kind: '语法错误', line: sLine, col: sCol,
          hint: `请补上结尾的 ${close}`,
        });
      }
      if (buf) parts.push({ type: 'text', value: buf });
      push('str', { parts }, src.slice(i, j), sLine, sCol);
      col += j - i;
      i = j;
      continue;
    }

    // ---- 数字 ----
    const nc = normalize(ch);
    if (isDigit(nc) || (nc === '.' && isDigit(normalize(src[i + 1] || '')))) {
      const sCol = col;
      let j = i;
      let out = '';
      if (nc === '0' && /[xX]/.test(src[j + 1] || '')) {
        j += 2;
        let hex = '0x';
        while (j < n && /[0-9a-fA-F_]/.test(src[j])) { hex += src[j]; j++; }
        push('num', Number(hex.replace(/_/g, '')), hex, line, sCol);
        col += j - i; i = j; continue;
      }
      while (j < n) {
        const c2 = normalize(src[j]);
        if (isDigit(c2) || c2 === '_') { out += c2; j++; } else break;
      }
      if (normalize(src[j] || '') === '.' && isDigit(normalize(src[j + 1] || ''))) {
        out += '.'; j++;
        while (j < n) {
          const c2 = normalize(src[j]);
          if (isDigit(c2) || c2 === '_') { out += c2; j++; } else break;
        }
      }
      if (/[eE]/.test(normalize(src[j] || '')) && /[-+0-9]/.test(normalize(src[j + 1] || ''))) {
        out += 'e'; j++;
        const s = normalize(src[j]);
        if (s === '-' || s === '+') { out += s; j++; }
        while (j < n && isDigit(normalize(src[j]))) { out += normalize(src[j]); j++; }
      }
      push('num', Number(out.replace(/_/g, '')), out, line, sCol);
      col += j - i; i = j; continue;
    }

    // ---- 标识符 / 关键字（含全角字母与中文） ----
    const nch = normalize(ch);
    if (isIdentStart(nch)) {      const sLine = line;
      const sCol = col;
      let j = i;
      let word = '';
      while (j < n) {
        const c = normalize(src[j]);
        if (isIdentPart(c)) { word += c; j++; } else break;
      }
      // 中文连写拆分：若x -> 若 x
      let restWord = word;
      while (restWord) {
        const kw = splitKeyword(restWord);
        if (kw) {
          push('kw', KEYWORDS.get(kw), kw, sLine, sCol);
          restWord = restWord.slice(kw.length);
          continue;
        }
        if (KEYWORDS.has(restWord)) push('kw', KEYWORDS.get(restWord), restWord, sLine, sCol);
        else push('ident', restWord, restWord, sLine, sCol);
        restWord = '';
      }
      col += j - i;
      i = j;
      continue;
    }

    // ---- 运算符 / 标点 ----
    const sCol = col;
    const n1 = normalize(src[i]);
    const n2 = n1 + normalize(src[i + 1] || '');
    let matched = null;
    for (const op of OPS) {
      if (src.startsWith(op, i)) { matched = op; break; }
    }
    if (!matched) {
      if (OPS.includes(n2) && (n2 !== n1)) matched = n2;
      else if (OPS.includes(n1)) matched = n1;
    }
    if (matched) {
      if (matched === ';') {
        push('nl', '\n', ';', line, sCol);
      } else {
        push('op', matched, matched, line, sCol);
      }
      i += matched.length; col += matched.length;
      continue;
    }

    // ---- 中文标点单独处理（如 。 ， ：） ----
    const norm = PUNCT[ch];
    if (norm) {
      if (norm === ';') push('nl', '\n', ch, line, sCol);
      else push('op', norm, ch, line, sCol);
      i++; col++;
      continue;
    }

    throw new YumiError(`无法识别的字符「${ch}」`, {
      kind: '语法错误', line, col: sCol,
      hint: '请检查是否混入了特殊符号；字符串里的符号请用引号包起来',
    });
  }

  push('nl', '\n', null, line, col);
  while (indentStack.length > 1) { indentStack.pop(); push('dedent', '', null, line, col); }
  push('eof', null, null, line, col);
  return tokens;
}

// ==================== stdlib.js ====================
// YumiLang 标准库：内置函数 + 模块 + 类型方法



const native = (name, fn) => ({ __native: true, name, fn });
const moduleOf = (name, members) => ({ __module: true, name, members });

const needArgs = (args, n, fname, ctx) => {
  if (args.length < n) {
    throw runtimeError(`「${fname}」需要 ${n} 个参数，只给了 ${args.length} 个`, ctx.node);
  }
};

const num = (v, fname, ctx) => {
  const n = toNumber(v);
  if (Number.isNaN(n)) {
    throw runtimeError(`「${fname}」需要数字，收到的是${typeName(v)}：${toStr(v)}`, ctx.node,
      '可以从文本转数字：数("-3.5")');
  }
  return n;
};

const listOf = (v, fname, ctx) => {
  if (!Array.isArray(v)) {
    throw runtimeError(`「${fname}」需要列表，收到的是${typeName(v)}`, ctx.node,
      '可以用 列表(...) 把内容转成列表');
  }
  return v;
};

const joinArgs = (args) => args.map((a) => (typeof a === 'string' ? a : toStr(a))).join(' ');

// ---------- 内置函数 ----------
const BUILTINS = new Map();

function def(names, fn) {
  const obj = native(names[0], fn);
  for (const n of names) BUILTINS.set(n, obj);
}

def(['打印', '输出', '显示', 'print', 'say'], (args, ctx) => {
  ctx.output(joinArgs(args));
  return null;
});

def(['输入', 'input', 'ask'], (args, ctx) => {
  const prompt = args.length ? toStr(args[0]) : '';
  if (prompt) ctx.output(prompt);
  return toStr(ctx.input(prompt));
});

def(['长度', 'len', 'size'], (args, ctx) => {
  needArgs(args, 1, '长度', ctx);
  const v = args[0];
  if (typeof v === 'string') return [...v].length;
  if (Array.isArray(v)) return v.length;
  if (isDict(v)) return Object.keys(v).length;
  throw runtimeError(`长度() 不能用于${typeName(v)}`, ctx.node, '试试 字(x).长度 或 列表(x).长度');
});

def(['类型', 'type', 'typeof'], (args, ctx) => {
  needArgs(args, 1, '类型', ctx);
  return typeName(args[0]);
});

def(['数', '数字', '转数字', 'num', 'number'], (args, ctx) => {
  needArgs(args, 1, '数', ctx);
  const n = toNumber(args[0]);
  if (Number.isNaN(n)) {
    throw runtimeError(`「${toStr(args[0])}」不能转成数字`, ctx.node, '数字文本要写成 "123" 或 "3.14"');
  }
  return n;
});

def(['字', '文本', '转文本', 'str', 'string'], (args, ctx) => {
  needArgs(args, 1, '字', ctx);
  return toStr(args[0]);
});

def(['列表', 'list'], (args, ctx) => {
  needArgs(args, 1, '列表', ctx);
  return toList(args[0]);
});

def(['范围', 'range', '数列'], (args, ctx) => {
  const a = args.length >= 2 ? num(args[0], '范围', ctx) : 0;
  const b = args.length >= 2 ? num(args[1], '范围', ctx) : num(args[0] ?? 0, '范围', ctx);
  const step = args.length >= 3 ? num(args[2], '范围', ctx) : (b >= a ? 1 : -1);
  if (step === 0) throw runtimeError('范围() 的步长不能是 0', ctx.node);
  const out = [];
  if (step > 0) for (let i = a; i < b; i += step) out.push(i);
  else for (let i = a; i > b; i += step) out.push(i);
  return out;
});

def(['求和', 'sum'], (args, ctx) => listOf(args[0], '求和', ctx).reduce((s, v) => s + num(v, '求和', ctx), 0));
def(['平均', '均值', 'avg'], (args, ctx) => {
  const xs = listOf(args[0], '平均', ctx);
  if (!xs.length) throw runtimeError('空列表没有平均值', ctx.node);
  return xs.reduce((s, v) => s + num(v, '平均', ctx), 0) / xs.length;
});
def(['最大', 'max'], (args, ctx) => {
  const xs = Array.isArray(args[0]) ? args[0] : args;
  if (!xs.length) throw runtimeError('没有可以比较的值', ctx.node);
  return xs.slice(1).reduce((a, b) => (b > a ? b : a), xs[0]);
});
def(['最小', 'min'], (args, ctx) => {
  const xs = Array.isArray(args[0]) ? args[0] : args;
  if (!xs.length) throw runtimeError('没有可以比较的值', ctx.node);
  return xs.slice(1).reduce((a, b) => (b < a ? b : a), xs[0]);
});
def(['绝对值', 'abs'], (args, ctx) => Math.abs(num(args[0], '绝对值', ctx)));
def(['取整', '整数', 'int'], (args, ctx) => Math.trunc(num(args[0], '取整', ctx)));
def(['四舍五入', 'round'], (args, ctx) => {
  const v = num(args[0], '四舍五入', ctx);
  const d = args.length > 1 ? num(args[1], '四舍五入', ctx) : 0;
  const f = 10 ** d;
  return Math.round(v * f) / f;
});
def(['随机数', 'random'], () => Math.random());
def(['报错', 'error', 'throw'], (args, ctx) => {
  throw runtimeError(args.length ? toStr(args[0]) : '程序主动中止', ctx.node);
});

// ---------- 窗口控件（需要桌面窗口环境，由命令行版注入） ----------
const needGui = (ctx, name) => {
  if (!ctx.gui) {
    throw runtimeError(`「${name}」需要窗口环境`, ctx.node,
      '窗口程序请用命令行运行：yumi 程序.yumi；网页 IDE 运行在浏览器沙箱里，无法创建系统窗口');
  }
  return ctx.gui;
};

const guiCreate = (name) => (args, ctx) => needGui(ctx, name).create(name, args, ctx);

def(['窗口', 'window'], guiCreate('窗口'));
def(['标签', 'label'], guiCreate('标签'));
def(['按钮', 'button'], guiCreate('按钮'));
def(['输入框', 'entry', 'inputbox'], guiCreate('输入框'));
def(['多行文本', 'textarea'], guiCreate('多行文本'));
def(['下拉框', 'select', 'combobox'], guiCreate('下拉框'));
def(['勾选框', 'checkbox'], guiCreate('勾选框'));
def(['滑块', 'slider'], guiCreate('滑块'));
def(['进度条', 'progress'], guiCreate('进度条'));
def(['画布', 'canvas'], guiCreate('画布'));
def(['行', 'row'], guiCreate('行'));
def(['列', 'column'], guiCreate('列'));
def(['分割线', 'separator'], guiCreate('分割线'));

def(['提示框', 'alert'], (args, ctx) => needGui(ctx, '提示框').dialog('alert', args, ctx));
def(['确认框', 'confirm'], (args, ctx) => needGui(ctx, '确认框').dialog('confirm', args, ctx));
def(['输入提示', 'ask'], (args, ctx) => needGui(ctx, '输入提示').dialog('prompt', args, ctx));
def(['选择文件', 'open_file'], (args, ctx) => needGui(ctx, '选择文件').dialog('open', args, ctx));
def(['保存文件', 'save_file'], (args, ctx) => needGui(ctx, '保存文件').dialog('save', args, ctx));
def(['定时', 'every'], (args, ctx) => needGui(ctx, '定时').timer(args[0], args[1], true, ctx));
def(['延时', 'later'], (args, ctx) => needGui(ctx, '延时').timer(args[0], args[1], false, ctx));

// ---------- 模块 ----------
const 数学 = moduleOf('数学', {
  圆周率: Math.PI,
  自然常数: Math.E,
  绝对值: native('绝对值', (a, c) => Math.abs(num(a[0], '绝对值', c))),
  平方根: native('平方根', (a, c) => {
    const v = num(a[0], '平方根', c);
    if (v < 0) throw runtimeError('负数不能开平方根', c.node, '先判断一下数值是否为负');
    return Math.sqrt(v);
  }),
  幂: native('幂', (a, c) => num(a[0], '幂', c) ** num(a[1], '幂', c)),
  取整: native('取整', (a, c) => Math.trunc(num(a[0], '取整', c))),
  向上取整: native('向上取整', (a, c) => Math.ceil(num(a[0], '向上取整', c))),
  向下取整: native('向下取整', (a, c) => Math.floor(num(a[0], '向下取整', c))),
  四舍五入: native('四舍五入', (a, c) => {
    const v = num(a[0], '四舍五入', c);
    const d = a.length > 1 ? num(a[1], '四舍五入', c) : 0;
    return Math.round(v * 10 ** d) / 10 ** d;
  }),
  对数: native('对数', (a, c) => Math.log(num(a[0], '对数', c))),
  正弦: native('正弦', (a, c) => Math.sin(num(a[0], '正弦', c))),
  余弦: native('余弦', (a, c) => Math.cos(num(a[0], '余弦', c))),
  正切: native('正切', (a, c) => Math.tan(num(a[0], '正切', c))),
  阶乘: native('阶乘', (a, c) => {
    const n = num(a[0], '阶乘', c);
    if (n < 0 || !Number.isInteger(n)) throw runtimeError('阶乘需要非负整数', c.node);
    let r = 1;
    for (let i = 2; i <= n; i++) r *= i;
    return r;
  }),
  整除: native('整除', (a, c) => Math.floor(num(a[0], '整除', c) / num(a[1], '整除', c))),
  最大: native('最大', (a) => Math.max(...(Array.isArray(a[0]) ? a[0] : a))),
  最小: native('最小', (a) => Math.min(...(Array.isArray(a[0]) ? a[0] : a))),
});

const 文本 = moduleOf('文本', {
  分割: native('分割', (a) => toStr(a[0]).split(a.length > 1 ? toStr(a[1]) : '')),
  替换: native('替换', (a) => toStr(a[0]).split(toStr(a[1])).join(toStr(a[2] ?? ''))),
  包含: native('包含', (a) => toStr(a[0]).includes(toStr(a[1]))),
  开头是: native('开头是', (a) => toStr(a[0]).startsWith(toStr(a[1]))),
  结尾是: native('结尾是', (a) => toStr(a[0]).endsWith(toStr(a[1]))),
  去空格: native('去空格', (a) => toStr(a[0]).trim()),
  转大写: native('转大写', (a) => toStr(a[0]).toUpperCase()),
  转小写: native('转小写', (a) => toStr(a[0]).toLowerCase()),
  重复: native('重复', (a, c) => toStr(a[0]).repeat(Math.max(0, Math.trunc(num(a[1], '重复', c))))),
  字符: native('字符', (a, c) => [...toStr(a[0])][Math.trunc(num(a[1], '字符', c))] ?? ''),
  反转: native('反转', (a) => [...toStr(a[0])].reverse().join('')),
  格式化: native('格式化', (a) => {
    let s = toStr(a[0]);
    a.slice(1).forEach((v, i) => { s = s.split(`{${i}}`).join(toStr(v)); });
    return s;
  }),
  填充: native('填充', (a, c) => {
    const s = toStr(a[0]);
    const n = Math.trunc(num(a[1], '填充', c));
    const ch = a.length > 2 ? toStr(a[2]) : ' ';
    return s.length >= n ? s : ch.repeat(n - s.length) + s;
  }),
});

const 列表 = moduleOf('列表', {
  排序: native('排序', (a, c) => listOf(a[0], '排序', c).slice().sort()),
  反转: native('反转', (a, c) => listOf(a[0], '反转', c).slice().reverse()),
  去重: native('去重', (a, c) => [...new Set(listOf(a[0], '去重', c))]),
  连接: native('连接', (a, c) => listOf(a[0], '连接', c).join(a.length > 1 ? toStr(a[1]) : '')),
  切片: native('切片', (a, c) => {
    const xs = listOf(a[0], '切片', c);
    const start = a.length > 1 ? Math.trunc(num(a[1], '切片', c)) : 0;
    const end = a.length > 2 ? Math.trunc(num(a[2], '切片', c)) : xs.length;
    return xs.slice(start < 0 ? start + xs.length : start, end < 0 ? end + xs.length : end);
  }),
  求和: native('求和', (a, c) => listOf(a[0], '求和', c).reduce((s, v) => s + toNumber(v), 0)),
  最大: native('最大', (a, c) => Math.max(...listOf(a[0], '最大', c))),
  最小: native('最小', (a, c) => Math.min(...listOf(a[0], '最小', c))),
  包含: native('包含', (a, c) => listOf(a[0], '包含', c).some((v) => equals(v, a[1]))),
});

const 字典 = moduleOf('字典', {
  键: native('键', (a) => Object.keys(a[0] ?? {})),
  值: native('值', (a) => Object.values(a[0] ?? {})),
  条目: native('条目', (a) => Object.entries(a[0] ?? {}).map(([k, v]) => ({ 键: k, 值: v }))),
  有: native('有', (a) => Object.prototype.hasOwnProperty.call(a[0] ?? {}, toStr(a[1]))),
  合并: native('合并', (a) => ({ ...a[0], ...a[1] })),
});

const 时间 = moduleOf('时间', {
  现在: native('现在', () => formatTime(new Date())),
  今天: native('今天', () => formatTime(new Date()).slice(0, 10)),
  时间戳: native('时间戳', () => Date.now()),
  时长: native('时长', (a) => {
    const ms = num(a[0], '时长', {});
    if (ms < 1000) return `${Math.round(ms)} 毫秒`;
    if (ms < 60000) return `${(ms / 1000).toFixed(2)} 秒`;
    return `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`;
  }),
});

function formatTime(d) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const 随机 = moduleOf('随机', {
  整数: native('整数', (a, c) => {
    const lo = a.length > 1 ? Math.ceil(num(a[0], '随机.整数', c)) : 0;
    const hi = a.length > 1 ? Math.floor(num(a[1], '随机.整数', c)) : Math.floor(num(a[0] ?? 100, '随机.整数', c));
    return lo + Math.floor(Math.random() * (hi - lo + 1));
  }),
  小数: native('小数', () => Math.random()),
  选择: native('选择', (a, c) => {
    const xs = listOf(a[0], '随机.选择', c);
    if (!xs.length) throw runtimeError('空列表里没有可以选择的元素', c.node);
    return xs[Math.floor(Math.random() * xs.length)];
  }),
  打乱: native('打乱', (a, c) => {
    const xs = listOf(a[0], '随机.打乱', c).slice();
    for (let i = xs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [xs[i], xs[j]] = [xs[j], xs[i]];
    }
    return xs;
  }),
});

const 系统 = moduleOf('系统', {
  平台: '多平台',
  版本: '1.1.0',
  参数: native('参数', (a, c) => c.args || []),
  取环境: native('取环境', (a, c) => (c.env ? (c.env[toStr(a[0])] ?? '') : '')),
  退出: native('退出', (a, c) => {
    if (c.exit) { c.exit(Math.trunc(toNumber(a[0] ?? 0))); return null; }
    throw runtimeError('当前环境不支持退出程序', c.node);
  }),
});

const 文件 = moduleOf('文件', {
  读: native('读', (a, c) => c.fs ? c.fs.read(toStr(a[0])) : cannotFs(c)),
  写: native('写', (a, c) => (c.fs ? c.fs.write(toStr(a[0]), toStr(a[1])) : cannotFs(c)) || null),
  存在: native('存在', (a, c) => (c.fs ? c.fs.exists(toStr(a[0])) : cannotFs(c))),
  列表: native('列表', (a, c) => (c.fs ? c.fs.list(toStr(a[0] ?? '.')) : cannotFs(c))),
});

const cannotFs = (c) => {
  throw runtimeError('当前环境不能直接读写文件', c.node,
    '网页版 IDE 请用「下载/打开」按钮；命令行版 yumi 支持 文件.读() / 文件.写()');
};

const MODULES = new Map([
  ['数学', 数学], ['math', 数学],
  ['文本', 文本], ['text', 文本],
  ['列表', 列表], ['数组', 列表],
  ['字典', 字典], ['dict', 字典],
  ['时间', 时间], ['time', 时间],
  ['随机', 随机], ['random', 随机],
  ['系统', 系统], ['sys', 系统],
  ['文件', 文件], ['file', 文件],
]);

// ---------- 类型方法 ----------
const M_ARRAY = new Map();
const M_STR = new Map();
const M_DICT = new Map();

const reg = (table, names, impl) => { for (const n of names) table.set(n, impl); };

reg(M_ARRAY, ['添加', '追加', 'add', 'push', 'append'], (self, args) => {
  for (const a of args) {
    if (Array.isArray(a)) self.push(...a); else self.push(a);
  }
  return self;
});
reg(M_ARRAY, ['移除', 'remove'], (self, args) => {
  const i = self.findIndex((v) => equals(v, args[0]));
  if (i < 0) return false;
  self.splice(i, 1);
  return true;
});
reg(M_ARRAY, ['删除', 'delete', '弹出', 'pop'], (self, args) => {
  if (!args.length) return self.pop() ?? null;
  let i = Math.trunc(toNumber(args[0]));
  if (i < 0) i += self.length;
  if (i < 0 || i >= self.length) return null;
  return self.splice(i, 1)[0];
});
reg(M_ARRAY, ['插入', 'insert'], (self, args, ctx) => {
  let i = Math.trunc(num(args[0], '插入', ctx));
  if (i < 0) i += self.length;
  self.splice(Math.max(0, Math.min(i, self.length)), 0, args[1] ?? null);
  return self;
});
reg(M_ARRAY, ['包含', 'has', 'includes'], (self, args) => self.some((v) => equals(v, args[0])));
reg(M_ARRAY, ['索引', 'indexOf', 'index'], (self, args) => {
  const i = self.findIndex((v) => equals(v, args[0]));
  return i;
});
reg(M_ARRAY, ['排序', 'sort'], (self, args, ctx) => {
  const desc = args.length > 0 && truthy(args[0]);
  self.sort((x, y) => (x > y ? 1 : x < y ? -1 : 0));
  if (desc) self.reverse();
  return self;
});
reg(M_ARRAY, ['反转', 'reverse'], (self) => { self.reverse(); return self; });
reg(M_ARRAY, ['去重', 'unique'], (self) => {
  const out = [];
  for (const v of self) if (!out.some((x) => equals(x, v))) out.push(v);
  self.length = 0;
  self.push(...out);
  return self;
});
reg(M_ARRAY, ['连接', 'join'], (self, args) => self.map(toStr).join(args.length ? toStr(args[0]) : ''));
reg(M_ARRAY, ['切片', 'slice'], (self, args) => {
  const s = args.length ? Math.trunc(toNumber(args[0])) : 0;
  const e = args.length > 1 ? Math.trunc(toNumber(args[1])) : self.length;
  return self.slice(s < 0 ? s + self.length : s, e < 0 ? e + self.length : e);
});
reg(M_ARRAY, ['映射', 'map'], (self, args, ctx) => {
  if (typeof args[0] !== 'object' || !args[0].__fn && !args[0].__native) {
    throw runtimeError('映射() 需要传入一个函数', ctx.node, '例如：列表.映射((x) => x * 2)');
  }
  return self.map((v, i) => ctx.callValue(args[0], [v, i]));
});
reg(M_ARRAY, ['筛选', 'filter'], (self, args, ctx) => {
  if (!args[0] || (!args[0].__fn && !args[0].__native)) {
    throw runtimeError('筛选() 需要传入一个函数', ctx.node, '例如：列表.筛选((x) => x > 3)');
  }
  return self.filter((v, i) => truthy(ctx.callValue(args[0], [v, i])));
});
reg(M_ARRAY, ['求和', 'sum'], (self) => self.reduce((s, v) => s + toNumber(v), 0));
reg(M_ARRAY, ['清空', 'clear'], (self) => { self.length = 0; return self; });

reg(M_STR, ['分割', 'split'], (self, args) => (args.length ? self.split(toStr(args[0])) : [...self]));
reg(M_STR, ['替换', 'replace'], (self, args) => self.split(toStr(args[0])).join(toStr(args[1] ?? '')));
reg(M_STR, ['包含', 'has', 'includes'], (self, args) => self.includes(toStr(args[0])));
reg(M_STR, ['开头是', 'startsWith'], (self, args) => self.startsWith(toStr(args[0])));
reg(M_STR, ['结尾是', 'endsWith'], (self, args) => self.endsWith(toStr(args[0])));
reg(M_STR, ['去空格', 'trim'], (self) => self.trim());
reg(M_STR, ['大写', 'upper'], (self) => self.toUpperCase());
reg(M_STR, ['小写', 'lower'], (self) => self.toLowerCase());
reg(M_STR, ['重复', 'repeat'], (self, args) => self.repeat(Math.max(0, Math.trunc(toNumber(args[0] ?? 1)))));
reg(M_STR, ['字符', 'charAt', 'at'], (self, args) => {
  let i = Math.trunc(toNumber(args[0] ?? 0));
  const cs = [...self];
  if (i < 0) i += cs.length;
  return cs[i] ?? '';
});
reg(M_STR, ['索引', 'indexOf'], (self, args) => self.indexOf(toStr(args[0])));
reg(M_STR, ['反转', 'reverse'], (self) => [...self].reverse().join(''));
reg(M_STR, ['填充', 'pad'], (self, args) => {
  const n = Math.trunc(toNumber(args[0] ?? 0));
  const ch = args.length > 1 ? toStr(args[1]) : ' ';
  return self.length >= n ? self : ch.repeat(n - self.length) + self;
});
reg(M_STR, ['切片', 'slice'], (self, args) => {
  const cs = [...self];
  const s = args.length ? Math.trunc(toNumber(args[0])) : 0;
  const e = args.length > 1 ? Math.trunc(toNumber(args[1])) : cs.length;
  return cs.slice(s < 0 ? s + cs.length : s, e < 0 ? e + cs.length : e).join('');
});

reg(M_DICT, ['键', 'keys'], (self) => Object.keys(self));
reg(M_DICT, ['值', 'values'], (self) => Object.values(self));
reg(M_DICT, ['条目', 'entries'], (self) => Object.entries(self).map(([k, v]) => ({ 键: k, 值: v })));
reg(M_DICT, ['有', 'has'], (self, args) => Object.prototype.hasOwnProperty.call(self, toStr(args[0])));
reg(M_DICT, ['删除', 'delete', 'remove'], (self, args) => {
  const k = toStr(args[0]);
  if (!Object.prototype.hasOwnProperty.call(self, k)) return false;
  delete self[k];
  return true;
});
reg(M_DICT, ['合并', 'merge'], (self, args) => {
  if (!isDict(args[0])) return self;
  for (const [k, v] of Object.entries(args[0])) self[k] = v;
  return self;
});

function getMethod(obj, name) {
  let table = null;
  if (Array.isArray(obj)) table = M_ARRAY;
  else if (typeof obj === 'string') table = M_STR;
  else if (isDict(obj)) table = M_DICT;
  if (!table || !table.has(name)) return null;
  const impl = table.get(name);
  return native(name, (args, ctx) => impl(obj, args, ctx));
}

// ==================== interpreter.js ====================
// YumiLang 解释器：直接遍历 AST 执行




class ReturnSig { constructor(v) { this.value = v; } }
const BREAK = Symbol('break');
const CONTINUE = Symbol('continue');

class Env {
  constructor(parent = null) {
    this.vars = new Map();
    this.consts = new Set();
    this.parent = parent;
  }

  define(name, value, isConst = false) {
    this.vars.set(name, value);
    if (isConst) this.consts.add(name);
  }

  has(name) {
    if (this.vars.has(name)) return true;
    return this.parent ? this.parent.has(name) : false;
  }

  get(name, node) {
    if (this.vars.has(name)) return this.vars.get(name);
    if (this.parent) return this.parent.get(name, node);
    throw runtimeError(`找不到「${name}」`, node, '变量要先定义再使用，例如：设 名字 为 "小明"');
  }

  set(name, value, node) {
    let env = this;
    while (env) {
      if (env.vars.has(name)) {
        if (env.consts.has(name)) throw runtimeError(`常量「${name}」不能被重新赋值`, node, '改用「设」来定义可变变量');
        env.vars.set(name, value);
        return value;
      }
      env = env.parent;
    }
    this.vars.set(name, value);
    return value;
  }
}

class Interpreter {
  constructor(opts = {}) {
    this.output = opts.output || (() => {});
    this.input = opts.input || (() => '');
    this.limit = opts.limit ?? 8000000;
    this.args = opts.args || [];
    this.fs = opts.fs || null;
    this.gui = opts.gui || null;
    this.exit = opts.exit || null;
    this.envVars = opts.env || null;
    this.steps = 0;
    this.depth = 0;
    this.env = null;
  }

  run(ast, seedEnv = null) {
    this.steps = 0;
    this.depth = 0;
    let env = seedEnv;
    if (!env) {
      env = new Env(null);
      for (const [name, fn] of BUILTINS) env.define(name, fn);
      for (const [name, mod] of MODULES) env.define(name, mod);
    }
    this.env = env;
    for (const stmt of ast.body) this.exec(stmt, env);
    return env;
  }

  tick(node) {
    this.steps++;
    if (this.steps > this.limit) {
      throw runtimeError('程序运行步数超出上限，可能写成了死循环', node,
        '检查 当 / 重复 的循环条件是否一定会结束');
    }
  }

  // ---------- 语句 ----------
  exec(node, env) {
    this.tick(node);
    switch (node.kind) {
      case 'VarDecl': {
        const value = node.value ? this.evalExpr(node.value, env) : null;
        env.define(node.name, value, node.const);
        return;
      }
      case 'Assign': {
        const value = this.evalExpr(node.value, env);
        const newValue = node.op === '=' ? value : this.binary(
          node.op.slice(0, -1), this.readTarget(node.target, env), value, node,
        );
        this.writeTarget(node.target, newValue, env, node);
        return;
      }
      case 'ExprStmt':
        this.evalExpr(node.expr, env);
        return;
      case 'If':
        if (truthy(this.evalExpr(node.test, env))) {
          for (const s of node.cons) this.exec(s, env);
        } else if (node.alt) {
          for (const s of node.alt) this.exec(s, env);
        }
        return;
      case 'While': {
        while (truthy(this.evalExpr(node.test, env))) {
          try {
            for (const s of node.body) this.exec(s, env);
          } catch (sig) {
            if (sig === BREAK) break;
            if (sig === CONTINUE) continue;
            throw sig;
          }
          this.tick(node);
        }
        return;
      }
      case 'Repeat': {
        let times = node.count === null ? Infinity : Math.floor(toNumber(this.evalExpr(node.count, env)));
        if (Number.isNaN(times)) throw runtimeError('重复次数必须是数字', node);
        for (let i = 0; i < times; i++) {
          try {
            for (const s of node.body) this.exec(s, env);
          } catch (sig) {
            if (sig === BREAK) break;
            if (sig === CONTINUE) continue;
            throw sig;
          }
          this.tick(node);
        }
        return;
      }
      case 'ForEach': {
        const iterable = this.evalExpr(node.iter, env);
        let items;
        if (Array.isArray(iterable)) items = iterable.slice();
        else if (typeof iterable === 'string') items = [...iterable];
        else if (isDict(iterable)) items = Object.keys(iterable);
        else if (typeof iterable === 'number') items = Array.from({ length: Math.max(0, iterable) }, (_, i) => i);
        else throw runtimeError(`${typeName(iterable)} 不能用来遍历`, node, '能遍历的有：列表、文本、字典、数字（0 到 n-1）');
        for (const item of items) {
          env.set(node.name, item, node);
          try {
            for (const s of node.body) this.exec(s, env);
          } catch (sig) {
            if (sig === BREAK) break;
            if (sig === CONTINUE) continue;
            throw sig;
          }
          this.tick(node);
        }
        return;
      }
      case 'FuncDecl': {
        const fn = {
          __fn: true,
          name: node.name,
          params: node.params,
          body: node.body,
          exprBody: node.exprBody,
          env,
        };
        env.define(node.name, fn);
        return;
      }
      case 'Return':
        throw new ReturnSig(node.value ? this.evalExpr(node.value, env) : null);
      case 'Break':
        throw BREAK;
      case 'Continue':
        throw CONTINUE;
      case 'Block':
        for (const s of node.body) this.exec(s, env);
        return;
      case 'Program':
        for (const s of node.body) this.exec(s, env);
        return;
      default:
        throw runtimeError(`还不支持这种语句：${node.kind}`, node);
    }
  }

  readTarget(target, env) {
    if (target.kind === 'Ident') return env.get(target.name, target);
    if (target.kind === 'Member') return this.memberOf(this.evalExpr(target.object, env), target.name, target);
    if (target.kind === 'Index') {
      return this.indexGet(this.evalExpr(target.object, env), this.evalExpr(target.index, env), target);
    }
    throw runtimeError('赋值左边不是变量', target);
  }

  writeTarget(target, value, env, node) {
    if (target.kind === 'Ident') { env.set(target.name, value, target); return; }
    if (target.kind === 'Member') {
      const obj = this.evalExpr(target.object, env);
      if (obj && obj.__gui) { obj.__set(target.name, value); return; }
      if (!isDict(obj)) throw runtimeError(`只有字典才能设置属性，${typeName(obj)}不行`, node, '可以先用 { } 创建一个字典');
      obj[target.name] = value;
      return;
    }
    if (target.kind === 'Index') {
      const obj = this.evalExpr(target.object, env);
      const idx = this.evalExpr(target.index, env);
      this.indexSet(obj, idx, value, target);
      return;
    }
    throw runtimeError('赋值左边不是变量', node);
  }

  // ---------- 表达式 ----------
  evalExpr(node, env) {
    this.tick(node);
    switch (node.kind) {
      case 'Num': return node.value;
      case 'Bool': return node.value;
      case 'Null': return null;
      case 'Str': {
        if (node.value !== null) return node.value;
        return node.parts.map((p) => (p.type === 'text' ? p.value : toStr(this.evalExpr(p.expr, env)))).join('');
      }
      case 'Ident': return env.get(node.name, node);
      case 'ListLit': return node.items.map((it) => this.evalExpr(it, env));
      case 'DictLit': {
        const obj = Object.create(null);
        for (const e of node.entries) {
          const key = e.key.kind === 'Str' ? (e.key.value ?? this.evalExpr(e.key, env)) : this.evalExpr(e.key, env);
          obj[toStr(key)] = this.evalExpr(e.value, env);
        }
        return obj;
      }
      case 'Unary': {
        const v = this.evalExpr(node.arg, env);
        if (node.op === '非') return !truthy(v);
        const n = toNumber(v);
        if (Number.isNaN(n)) throw runtimeError(`${toStr(v)} 不能取负数`, node);
        return -n;
      }
      case 'Logical': {
        const left = this.evalExpr(node.left, env);
        if (node.op === '且') return truthy(left) ? this.evalExpr(node.right, env) : left;
        return truthy(left) ? left : this.evalExpr(node.right, env);
      }
      case 'Ternary':
        return truthy(this.evalExpr(node.test, env))
          ? this.evalExpr(node.cons, env)
          : this.evalExpr(node.alt, env);
      case 'Binary': {
        const l = this.evalExpr(node.left, env);
        const r = this.evalExpr(node.right, env);
        return this.binary(node.op, l, r, node);
      }
      case 'Member': return this.memberOf(this.evalExpr(node.object, env), node.name, node);
      case 'Index': return this.indexGet(this.evalExpr(node.object, env), this.evalExpr(node.index, env), node);
      case 'Call': return this.evalCall(node, env);
      case 'Lambda':
        return { __fn: true, name: '', params: node.params, body: [], exprBody: node.body, env };
      default:
        throw runtimeError(`还不支持这种表达式：${node.kind}`, node);
    }
  }

  evalCall(node, env) {
    const callee = node.callee;
    let fn;
    if (callee.kind === 'Member') {
      const obj = this.evalExpr(callee.object, env);
      fn = this.memberOf(obj, callee.name, callee);
    } else {
      fn = this.evalExpr(callee, env);
    }
    const args = node.args.map((a) => this.evalExpr(a, env));
    return this.callValue(fn, args, node);
  }

  callValue(fn, args, node) {
    if (fn && fn.__native) {
      return fn.fn(args, this.context(node));
    }
    if (fn && fn.__fn) {
      this.depth++;
      if (this.depth > 1200) {
        throw runtimeError('函数调用层数太深，可能无限递归了', node, '检查递归函数是否有结束条件');
      }
      const local = new Env(fn.env);
      fn.params.forEach((p, i) => {
        if (i < args.length) local.define(p.name, args[i]);
        else if (p.def) local.define(p.name, this.evalExpr(p.def, fn.env));
        else throw runtimeError(`函数「${fn.name || '匿名'}」缺少参数「${p.name}」`, node,
          `这个函数需要 ${fn.params.length} 个参数，现在只给了 ${args.length} 个`);
      });
      try {
        if (fn.exprBody) return this.evalExpr(fn.exprBody, local);
        for (const s of fn.body) this.exec(s, local);
        return null;
      } catch (sig) {
        if (sig instanceof ReturnSig) return sig.value;
        throw sig;
      } finally {
        this.depth--;
      }
    }
    throw runtimeError(`${typeName(fn)} 不能当函数调用`, node,
      fn === null ? '是不是忘了定义这个函数？' : `「${toStr(fn)}」不是函数`);
  }

  context(node) {
    return {
      callValue: (fn, args) => this.callValue(fn, args, node),
      output: this.output,
      input: this.input,
      args: this.args,
      fs: this.fs,
      gui: this.gui,
      exit: this.exit,
      env: this.envVars,
      node,
      interpreter: this,
    };
  }

  // 取成员：窗口控件走 GUI 运行时，其余走内置规则
  memberOf(obj, name, node) {
    if (obj && obj.__gui) {
      try {
        const r = obj.__resolve(name);
        return r && r.fn ? r.fn : r.value;
      } catch (e) {
        if (e && e.line === null) { e.line = node ? node.line : null; e.col = node ? node.col : null; }
        throw e;
      }
    }
    return this.getMember(obj, name, node);
  }

  getMember(obj, name, node) {
    if (obj && obj.__module) {
      if (Object.prototype.hasOwnProperty.call(obj.members, name)) return obj.members[name];
      throw runtimeError(`模块「${obj.name}」里没有「${name}」`, node,
        `可用：${Object.keys(obj.members).join('、')}`);
    }
    if (obj && (obj.__fn || obj.__native)) {
      if (name === '名字') return obj.name || '匿名';
      throw runtimeError(`函数没有「${name}」属性`, node);
    }
    if (isDict(obj) && Object.prototype.hasOwnProperty.call(obj, name)) return obj[name];
    if (Array.isArray(obj) && (name === '长度' || name === '个数')) return obj.length;
    if (typeof obj === 'string' && (name === '长度' || name === '个数')) return [...obj].length;
    if (isDict(obj) && name === '长度') return Object.keys(obj).length;
    const method = getMethod(obj, name);
    if (method) return method;
    if (isDict(obj)) {
      const keys = Object.keys(obj);
      throw runtimeError(`字典里没有「${name}」`, node, keys.length ? `现有键：${keys.join('、')}` : '这是一个空字典');
    }
    throw runtimeError(`${typeName(obj)} 没有「${name}」`, node, '检查一下名字是否写错，或者这个方法是否属于这种类型');
  }

  indexGet(obj, idx, node) {
    if (Array.isArray(obj)) {
      const i = this.normalizeIndex(idx, obj.length, node);
      if (i < 0 || i >= obj.length) throw runtimeError(`列表下标 ${toStr(idx)} 超出范围（长度 ${obj.length}）`, node, '下标从 0 开始，也可以用 -1 表示最后一个');
      return obj[i];
    }
    if (typeof obj === 'string') {
      const chars = [...obj];
      const i = this.normalizeIndex(idx, chars.length, node);
      if (i < 0 || i >= chars.length) throw runtimeError(`文本下标 ${toStr(idx)} 超出范围（长度 ${chars.length}）`, node, '下标从 0 开始，也可以用 -1 表示最后一个字');
      return chars[i];
    }
    if (isDict(obj)) {
      const key = toStr(idx);
      if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
      throw runtimeError(`字典里没有键「${key}」`, node, '可以先用 键() 看一下有哪些键');
    }
    throw runtimeError(`${typeName(obj)} 不能用下标取值`, node);
  }

  indexSet(obj, idx, value, node) {
    if (Array.isArray(obj)) {
      let i = Math.trunc(toNumber(idx));
      if (i < 0) i += obj.length;
      if (i === obj.length) { obj.push(value); return; }
      if (i < 0 || i > obj.length) throw runtimeError(`列表下标 ${toStr(idx)} 超出范围（长度 ${obj.length}）`, node);
      obj[i] = value;
      return;
    }
    if (isDict(obj)) { obj[toStr(idx)] = value; return; }
    throw runtimeError(`${typeName(obj)} 不能用下标赋值`, node);
  }

  normalizeIndex(idx, len, node) {
    if (typeof idx === 'string') {
      throw runtimeError(`下标必须是数字，不能是文本「${idx}」`, node, '试试 数(下标)');
    }
    let i = Math.trunc(toNumber(idx));
    if (Number.isNaN(i)) throw runtimeError(`下标 ${toStr(idx)} 不是有效数字`, node);
    if (i < 0) i += len;
    return i;
  }

  binary(op, l, r, node) {
    switch (op) {
      case '+':
        if (typeof l === 'string' || typeof r === 'string') return toStr(l) + toStr(r);
        if (Array.isArray(l) && Array.isArray(r)) return l.concat(r);
        if (isDict(l) && isDict(r)) return { ...l, ...r };
        return this.arith(op, l, r, node);
      case '-': return this.arith(op, l, r, node);
      case '*':
        if (typeof l === 'string' && typeof r === 'number') return l.repeat(Math.max(0, Math.trunc(r)));
        if (typeof r === 'string' && typeof l === 'number') return r.repeat(Math.max(0, Math.trunc(l)));
        return this.arith(op, l, r, node);
      case '/': {
        const a = this.numOf(l, node, '/');
        const b = this.numOf(r, node, '/');
        if (b === 0) throw runtimeError('除数不能是 0', node, '先用 若 判断一下除数是否为零');
        return a / b;
      }
      case '//': {
        const a = this.numOf(l, node, '//');
        const b = this.numOf(r, node, '//');
        if (b === 0) throw runtimeError('除数不能是 0', node, '先用 若 判断一下除数是否为零');
        return Math.floor(a / b);
      }
      case '%': {
        const a = this.numOf(l, node, '%');
        const b = this.numOf(r, node, '%');
        if (b === 0) throw runtimeError('取余的除数不能是 0', node);
        return ((a % b) + b) % b;
      }
      case '**': return this.numOf(l, node, '**') ** this.numOf(r, node, '**');
      case '==': return equals(l, r);
      case '!=': return !equals(l, r);
      case '<': case '>': case '<=': case '>=': return this.compare(op, l, r, node);
      default:
        throw runtimeError(`不认识的运算符「${op}」`, node);
    }
  }

  arith(op, l, r, node) {
    const a = this.numOf(l, node, op);
    const b = this.numOf(r, node, op);
    switch (op) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      default: throw runtimeError(`不认识的算术运算符「${op}」`, node);
    }
  }

  numOf(v, node, op) {
    const n = toNumber(v);
    if (Number.isNaN(n)) {
      throw runtimeError(`「${toStr(v)}」是${typeName(v)}，不能参与 ${op} 运算`, node, '需要数字时可以用 数("12") 转换一下');
    }
    return n;
  }

  compare(op, l, r, node) {
    const ok = (typeof l === 'number' && typeof r === 'number') || (typeof l === 'string' && typeof r === 'string');
    if (!ok) {
      throw runtimeError(`${typeName(l)} 和 ${typeName(r)} 不能比较大小`, node, '同类型才能比较：数字和数字，文本和文本');
    }
    switch (op) {
      case '<': return l < r;
      case '>': return l > r;
      case '<=': return l <= r;
      default: return l >= r;
    }
  }
}

// ==================== parser.js ====================
// YumiLang 语法分析器：把 Token 流变成 AST



const CMP_OPS = new Set(['==', '!=', '<', '>', '<=', '>=']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=']);
const BLOCK_START = new Set(['若', '否则', '否则若', '函数', '当', '重复', '遍历', '返回']);

const isSoftNl = (t) => t.type === 'nl' && (t.raw === ';' || t.raw === '。');

function parse(source) {
  const p = new Parser(tokenize(source), source);
  return p.parseProgram();
}

class Parser {
  constructor(tokens, source) {
    this.t = tokens;
    this.pos = 0;
    this.source = source;
    this.eof = tokens[tokens.length - 1];
    this.allowNext = false; // 刚刚结束了一个缩进块/花括号块
  }

  peek(k = 0) { return this.t[Math.min(this.pos + k, this.t.length - 1)]; }
  next() { const tok = this.t[this.pos]; if (this.pos < this.t.length - 1) this.pos++; return tok; }
  isOp(v, k = 0) { const t = this.peek(k); return t.type === 'op' && t.value === v; }
  isKw(v, k = 0) { const t = this.peek(k); return t.type === 'kw' && t.value === v; }
  isNl(k = 0) { return this.peek(k).type === 'nl'; }

  expectOp(v, hint) {
    if (!this.isOp(v)) throw syntaxError(`这里需要「${v}」，却遇到了 ${this.describe(this.peek())}`, this.peek(), hint);
    return this.next();
  }

  describe(t) {
    if (t.type === 'eof') return '文件结尾';
    if (t.type === 'nl') return '换行';
    if (t.type === 'indent') return '缩进';
    if (t.type === 'dedent') return '减少缩进';
    if (t.type === 'str') return '字符串';
    if (t.type === 'num') return `数字 ${t.raw}`;
    return `「${t.raw ?? t.value}」`;
  }

  skipNl() { while (this.peek().type === 'nl') this.next(); }

  // ---------- 语句 ----------
  parseProgram() {
    const body = [];
    this.skipNl();
    while (this.peek().type !== 'eof') {
      if (this.peek().type === 'nl') { this.skipNl(); continue; }
      if (this.peek().type === 'dedent' || this.peek().type === 'indent') { this.next(); this.skipNl(); continue; }
      if (this.isOp('}')) { this.next(); this.skipNl(); continue; }
      body.push(this.parseStatement());
      this.endStatement();
    }
    return { kind: 'Program', body, line: 1 };
  }

  endStatement() {
    if (this.allowNext) { this.allowNext = false; if (this.isNl()) this.next(); return; }
    if (this.isNl()) { this.next(); return; }
    const t = this.peek();
    if (t.type === 'dedent' || t.type === 'eof' || (t.type === 'op' && t.value === '}')) return;
    throw syntaxError(
      `一条语句写完后不能紧跟 ${this.describe(t)}`,
      t,
      '可能是漏了换行，或者两个语句之间需要用「；」分开',
    );
  }

  parseStatement() {
    const t = this.peek();

    if (this.isOp('{')) return { kind: 'Block', body: this.parseBraceBlock(), line: t.line };
    if (this.isOp('}')) throw syntaxError('多余的「}」', t, '请检查花括号是否成对');

    if (t.type === 'kw') {
      switch (t.value) {
        case '设': return this.parseVarDecl(false);
        case '常': return this.parseVarDecl(true);
        case '若': return this.parseIf();
        case '否则': case '否则若':
          throw syntaxError('「否则」没有找到与之匹配的「若」', t, '请检查 若/否则 的配对与缩进');
        case '当': return this.parseWhile();
        case '重复': return this.parseRepeat();
        case '遍历': return this.parseFor();
        case '函数': return this.parseFuncDecl();
        case '返回': return this.parseReturn();
        case '跳出': this.next(); return { kind: 'Break', line: t.line, col: t.col };
        case '跳过': this.next(); return { kind: 'Continue', line: t.line, col: t.col };
        case '得':
          throw syntaxError('「得」只能用在函数定义里', t, '例如：函数 加(a, b) 得 a + b');
        default: break;
      }
    }
    return this.parseSimple();
  }

  // 变量声明：设 x 为 1；设 a, b 为 1, 2
  parseVarDecl(isConst) {
    const kw = this.next();
    const items = [];
    for (;;) {
      const nameTok = this.peek();
      if (nameTok.type !== 'ident') {
        throw syntaxError(`这里需要一个变量名，却遇到了 ${this.describe(nameTok)}`, nameTok, '变量名可以用中文，例如：设 年龄 为 18');
      }
      this.next();
      let value = null;
      if (this.isKw('为') || this.isKw('是') || this.isOp('=') || this.isOp(':')) {
        this.next();
        value = this.parseExpression();
      }
      items.push({ name: nameTok.value, value, line: nameTok.line, col: nameTok.col });
      if (this.isOp(',')) { this.next(); continue; }
      break;
    }
    const decls = items.map((it) => ({
      kind: 'VarDecl',
      name: it.name,
      const: isConst,
      value: it.value,
      line: it.line,
      col: it.col,
    }));
    if (decls.length === 1) return decls[0];
    return { kind: 'Block', body: decls, line: kw.line };
  }

  // 读取由 则 / ： 引导的语句块
  parseBody(keywordTok) {
    if (this.isKw('则') || this.isOp(':')) this.next();
    if (this.isOp('{')) return this.parseBraceBlock();
    if (this.isNl()) {
      // 换行 + 缩进块，或者只有一行内联
      const save = this.pos;
      this.skipNl();
      if (this.peek().type === 'indent') {
        this.next();
        const body = [];
        this.skipNl();
        while (this.peek().type !== 'dedent' && this.peek().type !== 'eof') {
          body.push(this.parseStatement());
          this.skipNl();
        }
        if (this.peek().type === 'dedent') { this.next(); this.allowNext = true; }
        return body;
      }
      this.pos = save;
    }
    return this.parseInlineBody(keywordTok);
  }

  parseInlineBody(keywordTok) {
    const body = [];
    for (;;) {
      if (this.peek().type === 'nl' || this.peek().type === 'eof' ||
          this.peek().type === 'dedent' || this.peek().type === 'indent' || this.isOp('}')) {
        if (body.length === 0) {
          throw syntaxError('这里应该有一条语句', this.peek(), '例如：若 分数 > 60 则 打印 "及格"');
        }
        break;
      }
      body.push(this.parseStatement());
      if (isSoftNl(this.peek())) {
        while (isSoftNl(this.peek())) this.next();
        const nt = this.peek();
        if (nt.type === 'eof' || nt.type === 'nl' || nt.type === 'dedent' || nt.type === 'indent' ||
            (nt.type === 'op' && nt.value === '}') || (nt.type === 'kw' && BLOCK_START.has(nt.value))) break;
        continue;
      }
      break;
    }
    return body;
  }

  parseBraceBlock() {
    this.expectOp('{');
    const body = [];
    this.skipNoise();
    while (!this.isOp('}')) {
      if (this.peek().type === 'eof') {
        throw syntaxError('花括号没有闭合', this.eof, '请补上配对的「}」，或者改用缩进块');
      }
      body.push(this.parseStatement());
      this.skipNoise();
    }
    this.next(); // 吃掉 }
    this.allowNext = true;
    return body;
  }

  // 花括号内部忽略缩进记号
  skipNoise() {
    while (this.peek().type === 'nl' || this.peek().type === 'indent' || this.peek().type === 'dedent') this.next();
  }

  parseIf() {
    const tok = this.next(); // 若
    const test = this.parseExpression();
    const cons = this.parseBody(tok);
    return this.finishIf(tok, test, cons);
  }

  // 处理「否则 / 否则若」链条
  finishIf(tok, test, cons) {
    const save = this.pos;
    while (this.isNl()) this.next();
    let alt = null;
    if (this.isKw('否则若')) {
      this.next();
      const nt = this.parseExpression();
      const nc = this.parseBody(tok);
      alt = [this.finishIf(tok, nt, nc)];
    } else if (this.isKw('否则')) {
      this.next();
      alt = this.parseBody(tok);
    } else {
      this.pos = save;
    }
    return { kind: 'If', test, cons, alt, line: tok.line, col: tok.col };
  }

  parseWhile() {
    const tok = this.next();
    const test = this.parseExpression();
    const body = this.parseBody(tok);
    return { kind: 'While', test, body, line: tok.line, col: tok.col };
  }

  parseRepeat() {
    const tok = this.next();
    const count = this.peek().type === 'nl' ? null : this.parseExpression();
    if (this.isKw('次')) this.next();
    const body = this.parseBody(tok);
    return { kind: 'Repeat', count, body, line: tok.line, col: tok.col };
  }

  parseFor() {
    const tok = this.next();
    const nameTok = this.peek();
    if (nameTok.type !== 'ident') {
      throw syntaxError('遍历后面需要一个变量名', nameTok, '例如：遍历 项 于 [1, 2, 3]');
    }
    this.next();
    if (!this.isKw('于')) {
      throw syntaxError('遍历语句缺少「于」', this.peek(), '例如：遍历 项 于 列表');
    }
    this.next();
    const iter = this.parseExpression();
    const body = this.parseBody(tok);
    return { kind: 'ForEach', name: nameTok.value, iter, body, line: tok.line, col: tok.col };
  }

  parseFuncDecl() {
    const tok = this.next();
    const nameTok = this.peek();
    if (nameTok.type === 'op' && nameTok.value === '(') {
      throw syntaxError('函数定义需要一个名字', nameTok, '如果是匿名函数，请直接把它当表达式使用，例如：(x) => x * 2');
    }
    if (nameTok.type !== 'ident') {
      throw syntaxError('函数名不能是关键字或符号', nameTok, '例如：函数 打招呼(名字)');
    }
    this.next();
    const params = this.parseParams();
    if (this.isKw('得')) {
      this.next();
      const value = this.parseExpression();
      return { kind: 'FuncDecl', name: nameTok.value, params, body: [], exprBody: value, line: tok.line, col: tok.col };
    }
    const body = this.parseBody(tok);
    return { kind: 'FuncDecl', name: nameTok.value, params, body, exprBody: null, line: tok.line, col: tok.col };
  }

  parseParams() {
    const params = [];
    if (!this.isOp('(')) { // 允许 函数 f a, b 的写法
      if (this.peek().type === 'ident') {
        for (;;) {
          const p = { name: this.next().value, def: null };
          if (this.isOp('=')) { this.next(); p.def = this.parseExpression(); }
          params.push(p);
          if (this.isOp(',')) { this.next(); continue; }
          break;
        }
        return params;
      }
      return params;
    }
    this.expectOp('(');
    while (!this.isOp(')')) {
      const t = this.peek();
      if (t.type !== 'ident') throw syntaxError('参数名必须是普通名字', t, '例如：函数 加(a, b)');
      this.next();
      const p = { name: t.value, def: null };
      if (this.isOp('=')) { this.next(); p.def = this.parseExpression(); }
      params.push(p);
      if (this.isOp(',')) { this.next(); continue; }
      break;
    }
    this.expectOp(')', '参数列表需要用「)」结束');
    return params;
  }

  parseReturn() {
    const tok = this.next();
    const t = this.peek();
    const empty = t.type === 'nl' || t.type === 'eof' || t.type === 'dedent' || (t.type === 'op' && t.value === '}');
    const value = empty ? null : this.parseExpression();
    return { kind: 'Return', value, line: tok.line, col: tok.col };
  }

  // 赋值 / 表达式 / 无括号调用
  parseSimple() {
    const t = this.peek();

    // 中文赋值：x 是 1 / d.键 是 1
    if ((t.type === 'ident') && (this.isKw('是', 1) || this.isKw('为', 1))) {
      this.next(); this.next();
      const value = this.parseExpression();
      return { kind: 'Assign', target: { kind: 'Ident', name: t.value, line: t.line, col: t.col }, op: '=', value, line: t.line, col: t.col };
    }
    if (t.type === 'ident' && this.looksLikeAssign()) {
      const target = this.parsePostfix();
      this.next(); // 是 / 为
      const value = this.parseExpression();
      return { kind: 'Assign', target, op: '=', value, line: t.line, col: t.col };
    }

    // 无括号调用：打印 "你好"
    if (t.type === 'ident' && this.startsParenlessArg()) {
      this.next();
      const args = [];
      while (!this.atStatementEnd()) {
        args.push(this.parseExpression());
        if (this.isOp(',')) { this.next(); continue; }
        break;
      }
      return {
        kind: 'ExprStmt',
        expr: { kind: 'Call', callee: { kind: 'Ident', name: t.value, line: t.line, col: t.col }, args, line: t.line, col: t.col },
        line: t.line, col: t.col,
      };
    }

    const expr = this.parseExpression();
    if (this.peek().type === 'op' && ASSIGN_OPS.has(this.peek().value)) {
      const opTok = this.next();
      const value = this.parseExpression();
      return { kind: 'Assign', target: expr, op: opTok.value, value, line: t.line, col: t.col };
    }
    return { kind: 'ExprStmt', expr, line: t.line, col: t.col };
  }

  // 判断是不是「a.b.c 是 ...」这种中文赋值
  looksLikeAssign() {
    let i = this.pos;
    const tk = this.t;
    if (tk[i].type !== 'ident') return false;
    i++;
    for (;;) {
      const cur = tk[i];
      if (cur.type === 'op' && cur.value === '.') {
        if (tk[i + 1]?.type !== 'ident') return false;
        i += 2;
        continue;
      }
      if (cur.type === 'op' && cur.value === '[') {
        let depth = 0;
        for (; i < tk.length; i++) {
          if (tk[i].type === 'op' && tk[i].value === '[') depth++;
          else if (tk[i].type === 'op' && tk[i].value === ']') {
            depth--;
            if (depth === 0) { i++; break; }
          } else if (tk[i].type === 'eof') return false;
        }
        continue;
      }
      break;
    }
    const after = tk[i];
    return !!after && after.type === 'kw' && (after.value === '是' || after.value === '为');
  }

  atStatementEnd() {
    const t = this.peek();
    return t.type === 'nl' || t.type === 'eof' || t.type === 'dedent' ||
      (t.type === 'op' && (t.value === '}' || t.value === '{'));
  }

  // 判断当前 ident 后面是不是「无括号调用」的参数
  startsParenlessArg() {
    const cur = this.peek();
    const nx = this.peek(1);
    if (nx.type === 'num' || nx.type === 'str') return true;
    if (nx.type === 'kw') return ['真', '假', '空', '非', '函数'].includes(nx.value);
    if (nx.type === 'ident') return true;
    if (nx.type === 'op') {
      if (nx.value === '(' || nx.value === '[' || nx.value === '{') {
        // 紧贴着写的是调用/索引；隔开写的是「无括号调用的参数」
        const endCol = cur.col + String(cur.raw ?? cur.value).length;
        return nx.col > endCol;
      }
    }
    return false;
  }

  // ---------- 表达式 ----------
  parseExpression() { return this.parseTernary(); }

  parseTernary() {
    const cond = this.parseOr();
    if (this.isOp('?')) {
      this.next();
      const a = this.parseTernary();
      if (!this.isOp(':')) throw syntaxError('三目表达式缺少「:」', this.peek(), '格式：条件 ? 真值 : 假值');
      this.next();
      const b = this.parseTernary();
      return { kind: 'Ternary', test: cond, cons: a, alt: b, line: cond.line, col: cond.col };
    }
    return cond;
  }

  parseOr() {
    let left = this.parseAnd();
    for (;;) {
      if (this.isKw('或') || this.isOp('||')) {
        this.next();
        const right = this.parseAnd();
        left = { kind: 'Logical', op: '或', left, right, line: left.line, col: left.col };
      } else return left;
    }
  }

  parseAnd() {
    let left = this.parseCompare();
    while (this.isKw('且') || this.isOp('&&')) {
      this.next();
      const right = this.parseCompare();
      left = { kind: 'Logical', op: '且', left, right, line: left.line, col: left.col };
    }
    return left;
  }

  parseCompare() {
    let left = this.parseAdd();
    for (;;) {
      const t = this.peek();
      let op = null;
      if (t.type === 'op' && CMP_OPS.has(t.value)) op = t.value;
      else if (t.type === 'kw' && (t.value === '是' || t.value === '为')) op = '==';
      else if (t.type === 'ident' && WORD_OPS.has(t.value) && CMP_OPS.has(WORD_OPS.get(t.value))) op = WORD_OPS.get(t.value);
      if (!op) return left;
      this.next();
      const right = this.parseAdd();
      left = { kind: 'Binary', op, left, right, line: left.line, col: left.col };
    }
  }

  parseAdd() {
    let left = this.parseMul();
    for (;;) {
      const t = this.peek();
      let op = null;
      if (t.type === 'op' && (t.value === '+' || t.value === '-')) op = t.value;
      else if (t.type === 'ident' && ['加上', '减去'].includes(t.value)) op = WORD_OPS.get(t.value);
      if (!op) return left;
      this.next();
      const right = this.parseMul();
      left = { kind: 'Binary', op, left, right, line: left.line, col: left.col };
    }
  }

  parseMul() {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      let op = null;
      if (t.type === 'op' && ['*', '/', '%', '//'].includes(t.value)) op = t.value;
      else if (t.type === 'ident' && ['乘以', '除以', '整除', '取余', '模'].includes(t.value)) op = WORD_OPS.get(t.value);
      if (!op) return left;
      this.next();
      const right = this.parseUnary();
      left = { kind: 'Binary', op, left, right, line: left.line, col: left.col };
    }
  }

  parseUnary() {
    const t = this.peek();
    if (t.type === 'op' && (t.value === '-' || t.value === '!')) {
      this.next();
      return { kind: 'Unary', op: t.value === '!' ? '非' : '-', arg: this.parseUnary(), line: t.line, col: t.col };
    }
    if (t.type === 'kw' && t.value === '非') {
      this.next();
      return { kind: 'Unary', op: '非', arg: this.parseUnary(), line: t.line, col: t.col };
    }
    return this.parsePower();
  }

  parsePower() {
    const base = this.parsePostfix();
    if (this.isOp('**') || (this.peek().type === 'ident' && this.peek().value === '之幂')) {
      this.next();
      const exp = this.parseUnary();
      return { kind: 'Binary', op: '**', left: base, right: exp, line: base.line, col: base.col };
    }
    return base;
  }

  parsePostfix() {
    let expr = this.parsePrimary();
    for (;;) {
      if (this.isOp('(')) {
        this.next();
        const args = [];
        while (!this.isOp(')')) {
          args.push(this.parseExpression());
          if (this.isOp(',')) { this.next(); continue; }
          break;
        }
        this.expectOp(')', '函数调用需要用「)」结束，注意中英文括号都可以');
        expr = { kind: 'Call', callee: expr, args, line: expr.line, col: expr.col };
      } else if (this.isOp('[')) {
        this.next();
        const idx = this.parseExpression();
        this.expectOp(']', '索引需要用「]」结束');
        expr = { kind: 'Index', object: expr, index: idx, line: expr.line, col: expr.col };
      } else if (this.isOp('.')) {
        this.next();
        const nameTok = this.peek();
        if (nameTok.type !== 'ident' && nameTok.type !== 'kw') {
          throw syntaxError('「.」后面需要属性名', nameTok, '例如：列表.长度');
        }
        this.next();
        expr = { kind: 'Member', object: expr, name: nameTok.raw ?? nameTok.value, line: expr.line, col: expr.col };
      } else return expr;
    }
  }

  parsePrimary() {
    const t = this.peek();

    if (t.type === 'num') { this.next(); return { kind: 'Num', value: t.value, line: t.line, col: t.col }; }
    if (t.type === 'str') { this.next(); return this.parseStringToken(t); }
    if (t.type === 'kw') {
      if (t.value === '真') { this.next(); return { kind: 'Bool', value: true, line: t.line, col: t.col }; }
      if (t.value === '假') { this.next(); return { kind: 'Bool', value: false, line: t.line, col: t.col }; }
      if (t.value === '空') { this.next(); return { kind: 'Null', line: t.line, col: t.col }; }
      if (t.value === '函数') {
        this.next();
        const params = this.parseParams();
        if (this.isKw('得') || this.isOp('=>')) this.next();
        else if (this.peek().type === 'nl' || this.peek().type === 'indent') {
          throw syntaxError('匿名函数只能写单行表达式', this.peek(),
            '多行回调请先定义具名函数，例如：函数 点我() … 然后写 按钮.点击(点我)');
        }
        const body = this.parseExpression();
        return { kind: 'Lambda', params, body, line: t.line, col: t.col };
      }
      if (t.value === '非') { this.next(); return { kind: 'Unary', op: '非', arg: this.parseUnary(), line: t.line, col: t.col }; }
      throw syntaxError(`${this.describe(t)} 不能出现在表达式里`, t, '请检查关键字是否用错了位置');
    }
    if (t.type === 'ident') {
      this.next();
      if (this.isOp('=>')) { // x => x * 2
        this.next();
        const body = this.parseExpression();
        return { kind: 'Lambda', params: [{ name: t.value, def: null }], body, line: t.line, col: t.col };
      }
      return { kind: 'Ident', name: t.value, line: t.line, col: t.col };
    }
    if (this.isOp('(')) {
      // 可能是箭头函数 (a, b) => ...
      if (this.looksLikeLambda()) {
        const params = this.parseParams();
        if (!(this.isOp('=>') || this.isKw('得'))) throw syntaxError('匿名函数缺少「=>」或「得」', this.peek());
        this.next();
        const body = this.parseExpression();
        return { kind: 'Lambda', params, body, line: t.line, col: t.col };
      }
      this.next();
      const inner = this.parseExpression();
      this.expectOp(')', '括号没有闭合，请补上「)」');
      return inner;
    }
    if (this.isOp('[')) {
      this.next();
      const items = [];
      while (!this.isOp(']')) {
        items.push(this.parseExpression());
        if (this.isOp(',')) { this.next(); continue; }
        break;
      }
      this.expectOp(']', '列表需要用「]」结束');
      return { kind: 'ListLit', items, line: t.line, col: t.col };
    }
    if (this.isOp('{')) {
      this.next();
      const entries = [];
      while (!this.isOp('}')) {
        const keyTok = this.peek();
        let key;
        if (keyTok.type === 'ident') { this.next(); key = { kind: 'Str', value: keyTok.value }; }
        else if (keyTok.type === 'str') { this.next(); key = this.parseStringToken(keyTok); }
        else if (keyTok.type === 'num') { this.next(); key = { kind: 'Num', value: keyTok.value }; }
        else throw syntaxError('字典的键必须是名字、字符串或数字', keyTok, '例如：{ 名字: "小明", 年龄: 18 }');
        this.expectOp(':', '字典的键和值之间需要「:」');
        const value = this.parseExpression();
        entries.push({ key, value });
        if (this.isOp(',')) { this.next(); continue; }
        break;
      }
      this.expectOp('}', '字典需要用「}」结束');
      return { kind: 'DictLit', entries, line: t.line, col: t.col };
    }

    throw syntaxError(`这里不该出现 ${this.describe(t)}`, t,
      '常见原因：运算符两边缺少数值，或者逗号、括号没有配对');
  }

  looksLikeLambda() {
    let depth = 0;
    let i = this.pos;
    for (; i < this.t.length; i++) {
      const tk = this.t[i];
      if (tk.type === 'op' && (tk.value === '(' || tk.value === '[' || tk.value === '{')) depth++;
      else if (tk.type === 'op' && (tk.value === ')' || tk.value === ']' || tk.value === '}')) {
        depth--;
        if (depth === 0) break;
      }
    }
    const after = this.t[i + 1];
    return !!after && ((after.type === 'op' && after.value === '=>') || (after.type === 'kw' && after.value === '得'));
  }

  parseStringToken(tok) {
    const parts = [];
    for (const part of tok.value.parts) {
      if (part.type === 'text') { parts.push({ type: 'text', value: part.value }); continue; }
      const sub = new Parser(tokenize(part.src, part.line), part.src);
      sub.skipNl();
      const expr = sub.parseExpression();
      parts.push({ type: 'expr', expr });
    }
    const only = parts.length === 1 && parts[0].type === 'text';
    return { kind: 'Str', value: only ? parts[0].value : null, parts, line: tok.line, col: tok.col };
  }
}

// ==================== index.js ====================
// YumiLang 公共入口：一套核心，多端复用（浏览器 / Node / 嵌入式）







const VERSION = '1.4.0';
const LANG = 'YumiLang';

/**
 * 运行一段 YumiLang 源码
 * @param {string} source 源码
 * @param {object} opts { output(line), input(prompt), inputs:[...], args:[], fs:{read,write,exists,list}, limit, env }
 */
function run(source, opts = {}) {
  const cleaned = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const output = opts.output || (() => {});
  const queue = opts.inputs ? [...opts.inputs] : null;
  const input = opts.input || (() => {
    if (queue && queue.length) return queue.shift();
    throw new YumiError('程序在等待输入，但已经没有可用的输入了', {
      kind: '运行时错误',
      hint: '网页版 IDE：在「程序输入」里按行填写内容，一行对应一次 输入()',
    });
  });
  const interp = new Interpreter({
    output,
    input,
    limit: opts.limit,
    args: opts.args,
    fs: opts.fs,
    gui: opts.gui,
    exit: opts.exit,
    env: opts.env,
  });
  const ast = parse(cleaned);
  const env = interp.run(ast, opts.scope || null);
  return { ok: true, env, interpreter: interp, steps: interp.steps };
}

function runSafe(source, opts = {}) {
  try {
    return run(source, opts);
  } catch (e) {
    if (e instanceof YumiError) return { ok: false, error: e };
    return { ok: false, error: new YumiError(String(e?.message || e), { kind: '内部错误' }) };
  }
}

globalThis.__YUMI_CORE__ = { run, runSafe, tokenize, parse, VERSION, LANG, KEYWORDS, Interpreter, Env, YumiError, toStr };
})();