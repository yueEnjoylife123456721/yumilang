// 把核心解释器 + IDE 打包成单文件 HTML（可双击离线打开，也可直接放静态托管）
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

const bundle = `/* YumiLang ${pkg.version} · 核心已内联，无任何外部依赖 */
(function () {
"use strict";
${code}
self.__YUMI_CORE__ = { run, runSafe, tokenize, parse, VERSION, LANG, KEYWORDS, Interpreter, Env, YumiError, toStr };
})();`;

const examplesDir = path.join(root, 'examples');
const examples = fs.existsSync(examplesDir)
  ? fs.readdirSync(examplesDir).filter((f) => f.endsWith('.yumi')).sort()
      .map((name) => ({ name, code: fs.readFileSync(path.join(examplesDir, name), 'utf8') }))
  : [];

const tpl = fs.readFileSync(path.join(root, 'src', 'ide', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src', 'ide', 'ide.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'src', 'ide', 'ide.js'), 'utf8');

const html = tpl
  .replace('/*{{CSS}}*/', () => css)
  .replace('/*{{CORE}}*/', () => bundle)
  .replace('{{EXAMPLES}}', () => JSON.stringify(examples).replace(/<\/script>/gi, '<\\/script>'))
  .replace('v1.1.0</title>', () => `v${pkg.version}</title>`)
  .replace('/*{{APP}}*/', () => app);

const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(path.join(distDir, 'yumi-ide.html'), html, 'utf8');
fs.writeFileSync(path.join(root, 'index.html'), html, 'utf8');

// 防止模板残留标记
for (const marker of ['{{CSS}}', '{{CORE}}', '{{APP}}', '{{EXAMPLES}}']) {
  if (html.includes(marker)) throw new Error(`模板标记未替换：${marker}`);
}

console.log(`✅ 已生成 dist/yumi-ide.html（${(html.length / 1024).toFixed(1)} KB）与 index.html，内置 ${examples.length} 个示例`);
