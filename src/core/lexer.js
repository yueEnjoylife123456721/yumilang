// YumiLang 词法分析器
// 设计要点：中英文符号等价（，与, 等价；。与; 等价 …），关键字中英双写
import { YumiError } from './errors.js';

// 关键字别名 -> 规范名
export const KEYWORDS = new Map(Object.entries({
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
export const WORD_OPS = new Map(Object.entries({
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

export function tokenize(src, startLine = 1) {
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
