// 窗口控件测试：使用窗口宿主的 --mock 模式，不需要图形界面
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSafe } from '../src/core/index.js';
import { GuiRuntime } from '../src/cli/gui.js';

function execGui(src) {
  const out = [];
  const gui = new GuiRuntime({ mock: true });
  const r = runSafe(src, { output: (s) => out.push(s), inputs: [], gui });
  gui.dispose();
  if (!r.ok) throw r.error;
  return out.join('\n');
}

test('窗口控件 + 按钮回调', () => {
  const out = execGui(`应用 是 窗口("测试", 400, 300)
标签(应用, "你好")
函数 点我()
    打印 "被点击了"
按钮(应用, "点我").点击(点我)
应用.运行()`);
  assert.match(out, /被点击了/);
});

test('输入框内容读写', () => {
  assert.equal(execGui(`应用 是 窗口("t")
框 是 输入框(应用, "初始")
框.内容 是 "改过了"
打印 框.内容
应用.运行()`), '改过了');
});

test('勾选框与进度条属性', () => {
  const out = execGui(`应用 是 窗口("t")
p 是 进度条(应用, 100)
p.值 是 42
c 是 勾选框(应用, "同意")
c.选中 是 真
打印 c.选中
应用.运行()`);
  assert.equal(out, '真');
});

test('画布方法可调用', () => {
  const out = execGui(`应用 是 窗口("t")
布 是 画布(应用, 200, 120)
布.画线(0, 0, 10, 10, "#ff0000", 2)
布.画矩形(10, 10, 20, 20, "#00ff00")
布.画圆(50, 50, 8, "#0000ff", "#aaaaff")
布.画文字(4, 4, "hi", 12)
布.清除()
打印 "画布 OK"
应用.运行()`);
  assert.equal(out, '画布 OK');
});

test('没有窗口环境时给出中文提示', () => {
  const r = runSafe('窗口("a")', { output: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.error.message, /窗口环境/);
});

test('匿名多行函数给出可操作提示', () => {
  const r = runSafe('按钮(窗口("a"), "x").点击(函数()\n    打印 1)\n', { output: () => {} });
  assert.equal(r.ok, false);
  assert.match(`${r.error.message}${r.error.hint}`, /具名函数|单表达式/);
});
