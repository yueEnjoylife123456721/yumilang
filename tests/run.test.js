// YumiLang 自动化测试：node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSafe } from '../src/core/index.js';

function exec(src, inputs = []) {
  const out = [];
  const r = runSafe(src, { output: (s) => out.push(s), inputs });
  if (!r.ok) throw r.error;
  return out.join('\n');
}

function fails(src) {
  const r = runSafe(src, { output: () => {}, inputs: [] });
  assert.equal(r.ok, false, '这段代码本应报错');
  return r.error;
}

test('打印与中英符号互通', () => {
  assert.equal(exec('打印 "你好"'), '你好');
  assert.equal(exec('print("hi")'), 'hi');
  assert.equal(exec('print（"全角括号"）'), '全角括号');
  assert.equal(exec('打印 "甲"，"乙"。'), '甲 乙');
});

test('变量：设 / 是 / 英文 let', () => {
  assert.equal(exec('设 x 为 1\n打印 x'), '1');
  assert.equal(exec('x 是 2\n打印 x'), '2');
  assert.equal(exec('let x = 3\nprint x'), '3');
  assert.equal(exec('x ＝ 4\n打印 x＋1'), '5');
});

test('常量不可改', () => {
  const e = fails('常 PI 为 3.14\nPI 是 4');
  assert.match(e.message, /常量/);
});

test('算术与优先级', () => {
  assert.equal(exec('打印 2 + 3 * 4'), '14');
  assert.equal(exec('打印 (2 + 3) * 4'), '20');
  assert.equal(exec('打印 7 // 2, 7 % 2, 2 ** 10'), '3 1 1024');
  assert.equal(exec('打印 10 减去 3'), '7');
});

test('文本插值与拼接', () => {
  assert.equal(exec('设 名字 为 "小羽"\n打印 "你好，{名字}！{1 + 2}"'), '你好，小羽！3');
  assert.equal(exec('打印 "a" + 1 + 2'), 'a12');
  assert.equal(exec('打印 1 + 2 + "a"'), '3a');
});

test('比较与逻辑', () => {
  assert.equal(exec('打印 1 < 2, 2 等于 2, 3 不等于 4'), '真 真 真');
  assert.equal(exec('打印 真 且 假, 真 或 假, 非 假'), '假 真 真');
  assert.equal(exec('打印 1 > 0 ? "正" : "负"'), '正');
});

test('若 / 否则 / 否则若', () => {
  const src = `分数 是 85
若 分数 >= 90 则
    打印 "优"
否则若 分数 >= 80 则
    打印 "良"
否则
    打印 "加油"`;
  assert.equal(exec(src), '良');
  assert.equal(exec('若 1 > 2 则 打印 "A" 否则 打印 "B"'), 'B');
});

test('当 / 重复 / 跳出 / 跳过', () => {
  assert.equal(exec(`i 是 0
当 i < 5
    i += 1
重复 3 次
    i += 1
打印 i`), '8');
  assert.equal(exec(`i 是 0
当 真
    i += 1
    若 i >= 3 则 跳出
打印 i`), '3');
  assert.equal(exec(`合计 是 0
遍历 n 于 范围(1, 6)
    若 n % 2 == 0 则 跳过
    合计 += n
打印 合计`), '9');
});

test('函数：具名 / 匿名 / 默认参数 / 递归', () => {
  assert.equal(exec('函数 加(a, b = 10) 得 a + b\n打印 加(1), 加(1, 2)'), '11 3');
  assert.equal(exec(`函数 阶乘(n)
    若 n <= 1 则 返回 1
    返回 n * 阶乘(n - 1)
打印 阶乘(5)`), '120');
  assert.equal(exec('双倍 是 (x) => x * 2\n打印 双倍(21)'), '42');
});

test('闭包', () => {
  const src = `函数 计数器()
    计数 是 0
    函数 下一次()
        计数 += 1
        返回 计数
    返回 下一次
c 是 计数器()
打印 c(), c(), c()`;
  assert.equal(exec(src), '1 2 3');
});

test('列表与索引', () => {
  assert.equal(exec('xs 是 [1, 2, 3]\n打印 xs[0], xs[-1], xs.长度'), '1 3 3');
  assert.equal(exec('xs 是 [1, 2]\nxs[1] = 9\nxs.添加(3)\n打印 xs'), '[1, 9, 3]');
  assert.equal(exec('打印 [1,2] + [3]'), '[1, 2, 3]');
  assert.equal(exec('打印 [3,1,2].排序(), [1,2,2].去重()'), '[1, 2, 3] [1, 2]');
  assert.equal(exec('打印 [1,2,3].映射((x) => x * 2), [1,2,3,4].筛选((x) => x > 2)'), '[2, 4, 6] [3, 4]');
  assert.equal(exec('打印 [1,2,3].连接("-")'), '1-2-3');
});

test('字典', () => {
  assert.equal(exec('d 是 { 名字: "小明", 年龄: 18 }\n打印 d.名字, d["年龄"], d.长度'), '小明 18 2');
  assert.equal(exec('d 是 {}\nd.城市 是 "北京"\n打印 d.有("城市"), d.键()'), '真 ["城市"]');
  assert.equal(exec('打印 字典.有({a: 1}, "a")'), '真');
});

test('文本方法', () => {
  assert.equal(exec('打印 "abc".长度, "abc".反转(), "ABC".小写()'), '3 cba abc');
  assert.equal(exec('打印 "a,b,c".分割(",")'), '["a", "b", "c"]');
  assert.equal(exec('打印 "  你好  ".去空格() + "!"'), '你好!');
});

test('遍历字典与字符串', () => {
  assert.equal(exec('累计 是 ""\n遍历 字 于 "abc"\n    累计 += 字\n打印 累计'), 'abc');
  assert.equal(exec('键 是 ""\n遍历 k 于 {a: 1, b: 2}\n    键 += k\n打印 键'), 'ab');
});

test('输入与输出', () => {
  assert.equal(exec('名字 是 输入("请输入：")\n打印 "你好，" + 名字', ['小羽']),
    '请输入：\n你好，小羽');
});

test('内置函数', () => {
  assert.equal(exec('打印 长度([1,2]), 类型(1), 数("12") + 1, 字(3) + "!"'), '2 数字 13 3!');
  assert.equal(exec('打印 范围(1, 5), 求和([1,2,3]), 平均([1,2,3]), 最大(1,9,3)'), '[1, 2, 3, 4] 6 2 9');
  assert.equal(exec('打印 数学.平方根(9), 数学.取整(3.7), 随机.整数(1,1)'), '3 3 1');
});

test('英文关键字全流程', () => {
  const src = `def fib(n)
    if n < 2
        return n
    return fib(n - 1) + fib(n - 2)
for i in range(5)
    print fib(i)`;
  assert.equal(exec(src), '0\n1\n1\n2\n3');
});

test('花括号块', () => {
  assert.equal(exec('若 1 < 2 { 打印 "A"; 打印 "B" }'), 'A\nB');
  assert.equal(exec('重复 2 { 打印 "x" }'), 'x\nx');
});

test('错误信息友好', () => {
  const e1 = fails('打印 未定义变量');
  assert.match(e1.message, /找不到/);
  assert.equal(e1.line, 1);
  const e2 = fails('打印 1 +');
  assert.equal(e2.kind, '语法错误');
  const e3 = fails('打印 1 / 0');
  assert.match(e3.message, /除数/);
  const e4 = fails('打印 [1][5]');
  assert.match(e4.message, /超出范围/);
});

test('死循环保护', () => {
  const r = runSafe('当 真\n    打印 "x"', { output: () => {}, limit: 5000 });
  assert.equal(r.ok, false);
  assert.match(r.error.message, /上限/);
});

test('中文连写：若x>3则自动切分', () => {
  assert.equal(exec('x 是 5\n若x>3则 print "大"'), '大');
});
