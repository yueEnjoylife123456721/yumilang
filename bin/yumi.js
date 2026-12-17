#!/usr/bin/env node
// YumiLang 命令行工具
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { runSafe, VERSION, YumiError } from '../src/core/index.js';
import { GuiRuntime } from '../src/cli/gui.js';

const HELP = `YumiLang ${VERSION} · 中文编程语言

用法：
  yumi 程序.yumi [参数...]     运行文件
  yumi -e "代码"               直接运行一段代码
  yumi                         进入交互模式（REPL）
  yumi --version               查看版本
  yumi --help                  查看帮助

示例：
  yumi 示例/你好.yumi
  yumi -e '打印 "你好，世界！"'
`;

// 同步读取标准输入，供 输入() 使用
function makeSyncInput() {
  const buf = Buffer.alloc(8192);
  let pending = '';
  let ended = false;

  const more = () => {
    for (;;) {
      try {
        const n = fs.readSync(0, buf, 0, buf.length, null);
        if (n === 0) return null;
        return buf.toString('utf8', 0, n);
      } catch (e) {
        if (e.code === 'EAGAIN') continue;
        return null;
      }
    }
  };

  return () => {
    if (ended) {
      throw new YumiError('输入已经结束，但程序还在等待输入', {
        kind: '运行时错误',
        hint: '可以用管道提供输入：echo 小明 | yumi 程序.yumi',
      });
    }
    while (!pending.includes('\n')) {
      const chunk = more();
      if (chunk === null) {
        ended = true;
        const rest = pending;
        pending = '';
        return rest.replace(/\r$/, '').trimEnd();
      }
      pending += chunk;
    }
    const i = pending.indexOf('\n');
    const line = pending.slice(0, i);
    pending = pending.slice(i + 1);
    return line.replace(/\r$/, '');
  };
}

function makeFs(baseDir) {
  const resolve = (p) => path.resolve(baseDir, String(p));
  return {
    read: (p) => fs.readFileSync(resolve(p), 'utf8'),
    write: (p, content) => {
      fs.writeFileSync(resolve(p), content ?? '', 'utf8');
      return true;
    },
    exists: (p) => fs.existsSync(resolve(p)),
    list: (p) => fs.readdirSync(resolve(p)),
  };
}

function execute(source, file, args) {
  const gui = new GuiRuntime();
  const result = runSafe(source, {
    output: (line) => process.stdout.write(`${line}\n`),
    input: makeSyncInput(),
    args,
    fs: makeFs(file ? path.dirname(path.resolve(file)) : process.cwd()),
    gui,
    exit: (code) => process.exit(code),
  });
  gui.dispose();
  if (result.ok && gui.created > 0 && !gui.ran) {
    process.stderr.write('💡 提示：窗口已经创建，但没有调用「窗口.运行()」，所以窗口不会显示\n');
  }
  if (!result.ok) {
    const err = result.error;
    if (err instanceof YumiError) process.stderr.write(`${err.format(source, file || '<代码片段>')}\n`);
    else process.stderr.write(`❌ 内部错误：${err.message}\n`);
    process.exitCode = 1;
    return false;
  }
  return true;
}

function repl() {
  process.stdout.write(`YumiLang ${VERSION} 交互模式 · 输入 退出() 或按 Ctrl+D 离开\n`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'yumi> ' });
  let buffer = '';
  let env = null;
  rl.prompt();
  rl.on('line', (line) => {
    if (line.trim() === '退出' || line.trim() === 'exit' || line.trim() === 'quit') { rl.close(); return; }
    buffer += `${line}\n`;
    const res = runSafe(buffer, {
      output: (s) => process.stdout.write(`${s}\n`),
      input: () => '',
      scope: env,
    });
    if (!res.ok) {
      const needMore = /这里应该有一条语句|文件结尾|缩进/.test(res.error.message || '');
      if (needMore && line.trim() !== '') { rl.setPrompt('  ...> '); rl.prompt(); return; }
      process.stderr.write(`${res.error.format ? res.error.format(buffer) : res.error.message}\n`);
      buffer = '';
      rl.setPrompt('yumi> ');
      rl.prompt();
      return;
    }
    env = res.env;
    buffer = '';
    rl.setPrompt('yumi> ');
    rl.prompt();
  });
  rl.on('close', () => process.stdout.write('\n再见！\n'));
}

const argv = process.argv.slice(2);
if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write(`YumiLang ${VERSION}\n`);
} else if (argv.includes('--help') || argv.includes('-h') || argv.length === 0) {
  process.stdout.write(HELP);
} else if (argv[0] === '-e' || argv[0] === '--eval') {
  const code = argv[1] ?? '';
  execute(code, '', argv.slice(2));
} else {
  const file = argv[0];
  if (!fs.existsSync(file)) {
    process.stderr.write(`❌ 找不到文件：${file}\n`);
    process.exit(1);
  }
  const source = fs.readFileSync(file, 'utf8');
  execute(source, file, argv.slice(1));
}
