// YumiLang 统一错误类型
export class YumiError extends Error {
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

export const syntaxError = (message, tok, hint = '') =>
  new YumiError(message, { kind: '语法错误', line: tok?.line, col: tok?.col, hint });

export const runtimeError = (message, node, hint = '') =>
  new YumiError(message, { kind: '运行时错误', line: node?.line, col: node?.col, hint });
