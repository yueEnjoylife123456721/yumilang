// YumiLang 解释器：直接遍历 AST 执行
import { runtimeError } from './errors.js';
import {
  typeName, toStr, truthy, equals, toNumber, isDict,
} from './values.js';
import { BUILTINS, MODULES, getMethod } from './stdlib.js';

class ReturnSig { constructor(v) { this.value = v; } }
const BREAK = Symbol('break');
const CONTINUE = Symbol('continue');

export class Env {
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

export class Interpreter {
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
