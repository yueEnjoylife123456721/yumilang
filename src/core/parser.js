// YumiLang 语法分析器：把 Token 流变成 AST
import { tokenize, WORD_OPS } from './lexer.js';
import { syntaxError } from './errors.js';

const CMP_OPS = new Set(['==', '!=', '<', '>', '<=', '>=']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=']);
const BLOCK_START = new Set(['若', '否则', '否则若', '函数', '当', '重复', '遍历', '返回']);

const isSoftNl = (t) => t.type === 'nl' && (t.raw === ';' || t.raw === '。');

export function parse(source) {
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
