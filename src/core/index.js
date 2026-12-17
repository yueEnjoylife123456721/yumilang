// YumiLang 公共入口：一套核心，多端复用（浏览器 / Node / 嵌入式）
import { tokenize, KEYWORDS } from './lexer.js';
import { parse } from './parser.js';
import { Interpreter, Env } from './interpreter.js';
import { YumiError } from './errors.js';
import { toStr } from './values.js';

export { tokenize, parse, Interpreter, Env, YumiError, toStr, KEYWORDS };
export const VERSION = '1.4.0';
export const LANG = 'YumiLang';

/**
 * 运行一段 YumiLang 源码
 * @param {string} source 源码
 * @param {object} opts { output(line), input(prompt), inputs:[...], args:[], fs:{read,write,exists,list}, limit, env }
 */
export function run(source, opts = {}) {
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

export function runSafe(source, opts = {}) {
  try {
    return run(source, opts);
  } catch (e) {
    if (e instanceof YumiError) return { ok: false, error: e };
    return { ok: false, error: new YumiError(String(e?.message || e), { kind: '内部错误' }) };
  }
}
