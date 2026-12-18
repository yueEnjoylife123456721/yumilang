// 为桌面版（Rust + QuickJS）生成内嵌资源：
//   1. native/assets/yumi_core.js —— 核心解释器打包（挂到 globalThis.__YUMI_CORE__）
//   2. native/src/generated.rs  —— 关键字表 / 内置函数表 / 示例程序 / 版本号
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const coreDir = path.join(root, 'src', 'core');
const ORDER = ['values.js', 'errors.js', 'lexer.js', 'stdlib.js', 'interpreter.js', 'parser.js', 'index.js'];

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

let code = ORDER
  .map((f) => `// ==================== ${f} ====================\n${fs.readFileSync(path.join(coreDir, f), 'utf8')}`)
  .join('\n');

code = code
  .replace(/^import[\s\S]*?from\s+['"][^'"\n]+['"];?[ \t]*$/gm, '')
  .replace(/^export\s+\{[^}]*\};?[ \t]*$/gm, '')
  .replace(/^export\s+(const|let|function|class)\s/gm, '$1 ')
  .replace(/^import\s+['"][^'"]+['"];?[ \t]*$/gm, '');

const bundle = `/* YumiLang ${pkg.version} · 核心解释器（已内联，无外部依赖） */
(function () {
"use strict";
${code}
globalThis.__YUMI_CORE__ = { run, runSafe, tokenize, parse, VERSION, LANG, KEYWORDS, Interpreter, Env, YumiError, toStr };
})();`;

const assetsDir = path.join(root, 'native', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'yumi_core.js'), bundle, 'utf8');

// ---------- 从词法/标准库里抽取高亮用的词表 ----------
const lexerSrc = fs.readFileSync(path.join(coreDir, 'lexer.js'), 'utf8');
const stdlibSrc = fs.readFileSync(path.join(coreDir, 'stdlib.js'), 'utf8');

const keywords = new Set();
const kwBlock = lexerSrc.match(/export const KEYWORDS = new Map\(Object\.entries\(\{([\s\S]*?)\}\)\);/);
if (kwBlock) {
  for (const m of kwBlock[1].matchAll(/([^\s:,{}'"]+)\s*:/g)) keywords.add(m[1]);
}
const opBlock = lexerSrc.match(/export const WORD_OPS = new Map\(Object\.entries\(\{([\s\S]*?)\}\)\);/);
if (opBlock) {
  for (const m of opBlock[1].matchAll(/([^\s:,{}'"]+)\s*:/g)) keywords.add(m[1]);
}

const builtins = new Set();
for (const m of stdlibSrc.matchAll(/def\(\[([^\]]+)\]/g)) {
  for (const s of m[1].matchAll(/'([^']+)'/g)) builtins.add(s[1]);
}

// 桌面版窗口扩展（gui_shim.js 里注入的函数与控件）
for (const name of ['单选框', '列表框', '表格', '标签页', '分组框', '数值输入', '滚动区', '图片',
  '分隔面板', '菜单栏', '菜单', '菜单项', '剪贴板写入', '剪贴板读取', '警告框', '错误框', '选颜色', '选字体']) {
  builtins.add(name);
}

const examplesDir = path.join(root, 'examples');
const examples = fs.existsSync(examplesDir)
  ? fs.readdirSync(examplesDir).filter((f) => f.endsWith('.yumi')).sort()
  : [];

const rsStr = (s) => JSON.stringify(s);
const lines = [];
lines.push('// 本文件由 tools/build-native-core.js 自动生成，不要手工修改');
lines.push(`pub const VERSION: &str = ${rsStr(pkg.version)};`);
lines.push('');
lines.push(`pub const KEYWORDS: &[&str] = &[${[...keywords].map(rsStr).join(', ')}];`);
lines.push('');
lines.push(`pub const BUILTINS: &[&str] = &[${[...builtins].map(rsStr).join(', ')}];`);
lines.push('');
lines.push('pub const EXAMPLES: &[(&str, &str)] = &[');
for (const name of examples) {
  lines.push(`    (${rsStr(name)}, include_str!("../../examples/${name}")),`);
}
lines.push('];');
lines.push('');

fs.writeFileSync(path.join(root, 'native', 'src', 'generated.rs'), `${lines.join('\n')}`, 'utf8');

console.log(`✅ native/assets/yumi_core.js（${(bundle.length / 1024).toFixed(1)} KB）`);
console.log(`✅ native/src/generated.rs：${keywords.size} 个关键字、${builtins.size} 个内置名、${examples.length} 个示例`);
