// YumiLang 标准库：内置函数 + 模块 + 类型方法
import { runtimeError } from './errors.js';
import {
  typeName, toStr, truthy, equals, toNumber, toList, isDict,
} from './values.js';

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
export const BUILTINS = new Map();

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

export const MODULES = new Map([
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

export function getMethod(obj, name) {
  let table = null;
  if (Array.isArray(obj)) table = M_ARRAY;
  else if (typeof obj === 'string') table = M_STR;
  else if (isDict(obj)) table = M_DICT;
  if (!table || !table.has(name)) return null;
  const impl = table.get(name);
  return native(name, (args, ctx) => impl(obj, args, ctx));
}
