// YumiLang 值的表示与转换：数字 / 文本 / 逻辑 / 空 / 列表 / 字典 / 函数
export const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  !v.__fn && !v.__native && !v.__module;

export function typeName(v) {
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

export function truthy(v) {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
}

export function numToStr(n) {
  if (Number.isNaN(n)) return '非数';
  if (!Number.isFinite(n)) return n > 0 ? '无穷大' : '负无穷';
  if (Number.isInteger(n)) return String(n);
  return String(parseFloat(n.toPrecision(12)));
}

export function toStr(v) {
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

export function equals(a, b) {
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

export function toNumber(v) {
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

export function toList(v) {
  if (Array.isArray(v)) return v.slice();
  if (typeof v === 'string') return [...v];
  if (isDict(v)) return Object.keys(v);
  return [v];
}
