# YumiLang

> 一门对标 Python、像 Scratch 一样好上手的中文编程语言。
> 中文关键字，中英文符号全兼容，一套核心代码多端复用。

当前版本：**v1.2.0**（见 [VERSION](file:///workspace/VERSION) 与 [CHANGELOG](file:///workspace/CHANGELOG.md)）

```yumi
# 你好，世界
名字 是 "小羽"
打印 "你好，{名字}！这是第 {1 + 1} 行代码。"

函数 累加(n)
    合计 是 0
    遍历 i 于 范围(1, n + 1)
        合计 += i
    返回 合计

重复 3 次
    打印 "1 到 3 的和是 {累加(3)}"
```

## 为什么是 YumiLang

| 目标 | 做法 |
| --- | --- |
| 中文学得会 | 关键字全是中文（`若`/`重复`/`当`/`遍历`/`函数`/`返回`），同时保留英文别名 |
| 符号不折腾 | `，`＝`,`、`：`＝`:`、`（`＝`(`、`。`＝换行、`＝`＝`=`、`＞`＝`>`；全角数字、全角字母也能跑 |
| 写得足够短 | 一行函数、无括号调用、文本插值、行内 `若…则…`、`x 是 1` 直接赋值 |
| 错误看得懂 | 中文报错 + 行列定位 + 源码指认 + 修改建议 |
| 一套代码多端 | 核心是零依赖 ESM 模块：桌面窗口（Electron / 免安装）、浏览器 IDE、Node CLI、Web Worker、嵌入式库都跑同一份解释器 |

## 三端一览

| 端 | 启动 | 特点 |
| --- | --- | --- |
| 桌面窗口 | `npm run desktop` | 原生窗口 + 中文菜单 + 系统文件对话框，`.yumi` 双击打开，`F5` 运行 |
| 桌面窗口（免安装） | `npm run desktop:lite` | 复用系统 Chrome/Edge，应用模式开独立窗口，不下载 Electron |
| 网页 IDE | `npm run ide` 或双击 `dist/yumi-ide.html` | 零依赖单文件，可放任意静态托管 |
| 命令行 | `yumi 程序.yumi` | 运行文件 / `-e` 片段 / REPL / 管道输入 |

## 快速开始

### 桌面版（窗口化操作，推荐）

```bash
npm install          # 只装 Electron 一个开发依赖
npm run build        # 生成 IDE 页面
npm run desktop      # 打开桌面窗口
```

桌面版是原生窗口应用：中文菜单栏、系统打开/保存对话框、`.yumi` 文件双击打开、`F5` 运行、`F11` 全屏。

不想安装 Electron 也能得到独立窗口（复用系统里的 Chrome / Edge / Chromium）：

```bash
npm run desktop:lite
```

### 网页版 IDE

```bash
npm run build   # 生成单文件 IDE
npm run ide     # 打开 http://localhost:5173/
```

也可以直接双击 [dist/yumi-ide.html](file:///workspace/dist/yumi-ide.html) —— 单文件、离线可用、零依赖。

### 命令行

```bash
yumi 程序.yumi          # 运行文件
yumi -e '打印 "你好"'   # 运行一段代码
yumi                    # 交互式 REPL
echo 小明 | yumi 程序.yumi   # 用管道喂给 输入()
```

无需安装依赖，Node 18+ 直接跑：`node bin/yumi.js examples/01-你好世界.yumi`

### 作为库嵌入

```js
import { runSafe, parse, VERSION } from 'yumilang';

const r = runSafe('打印 "hi"', { output: (line) => console.log(line) });
if (!r.ok) console.error(r.error.format(source));
```

## 语法速览

### 变量与运算

```yumi
设 年龄 为 18      # 也可以：年龄 是 18 / let 年龄 = 18 / x = 1
常 PI 为 3.14159
年龄 += 1

打印 1 + 2 * 3, 7 // 2, 7 % 2, 2 ** 10
打印 10 减去 3      # 中文运算符：加上 减去 乘以 除以 整除 取余 之幂
打印 真 且 假, 真 或 假, 非 假
打印 分数 >= 90 ? "优秀" : "继续"
```

### 判断与循环

```yumi
若 分数 >= 90 则
    打印 "优秀"
否则若 分数 >= 60 则
    打印 "及格"
否则
    打印 "加油"

若 分数 >= 60 则 打印 "及格"        # 单行写法
若 分数 >= 60 { 打印 "及格" }        # 花括号写法

重复 3 次
    打印 "循环"

当 i < 10
    i += 1

遍历 项 于 [1, 2, 3]
    打印 项
```

`跳出` / `跳过` 对应 `break` / `continue`。

### 函数

```yumi
函数 平方(n) 得 n * n           # 一行函数
函数 问候(名字, 前缀 = "你好")
    返回 "{前缀}，{名字}！"

双倍 是 (x) => x * 2            # 匿名函数
打印 [1, 2, 3].映射(双倍)
```

### 数据

```yumi
列表1 是 [3, 1, 2]
列表1.排序()
列表1.添加(9)
打印 列表1[0], 列表1[-1], 列表1.长度

人 是 { 名字: "小明", 年龄: 18 }
人.城市 是 "北京"
打印 人.名字, 人["年龄"], 人.键()

打印 [1, 2, 3, 4].筛选((x) => x % 2 == 0)
```

### 标准库

```yumi
打印 长度("abc"), 类型(1), 数("12") + 1, 范围(1, 4)
数学.平方根(9)   数学.圆周率   随机.整数(1, 100)   时间.现在()
文本.包含("abc", "b")   字典.合并({a: 1}, {b: 2})
```

模块：`数学 文本 列表 字典 时间 随机 系统 文件`。
`文件` 模块（读/写/存在/列表）只在命令行版可用，网页 IDE 出于安全考虑不提供。

## 设计约定

- **注释** 用 `#`。`//` 是整除运算符，不是注释。
- **缩进** 用 4 个空格（或一个 Tab），同一块要一致；也可以用 `{ }`。
- **一行多句** 用 `；` 或 `;` 分隔；`。` 也是语句结束符。
- **中文词与关键字紧挨时建议加空格**：`若x>3则` 能正确切分（后面跟 ASCII），但 `若甲>3则` 会把 `若甲` 当成变量名。
- **真值** 只有 `假 空 0 "" [] {}` 为假，其余为真。
- 语言目前不含 class / import / 异常处理，1.x 后续版本再评估。

## 项目结构

```
bin/yumi.js          命令行入口（文件 / -e / REPL）
src/core/           语言核心（零依赖 ESM，浏览器与 Node 共用）
  lexer.js           词法：中英符号归一化、中文连写切词、缩进
  parser.js          语法：缩进块 / 花括号块 / 行内体 / 插值
  interpreter.js     解释执行：作用域、闭包、步数上限
  stdlib.js          内置函数、模块、类型方法
  values.js          值的表示与转换
src/ide/             网页 IDE 源码（模板 / 样式 / 交互）
desktop/main.cjs     Electron 主进程：窗口、中文菜单、文件对话框
desktop/preload.cjs  安全桥接，只向页面暴露文件与命令能力
desktop/launch.js    免安装窗口版：本地服务 + 系统 Chromium 应用模式
tools/build-ide.js   把核心 + IDE 打包成单文件 HTML
examples/            8 个示例程序
tests/               自动化测试（node --test）
dist/yumi-ide.html   构建产物：单文件离线 IDE
```

## 开发

```bash
node --test tests/*.test.js   # 跑测试
npm run build                 # 重新生成 dist/yumi-ide.html 与 index.html
npm run ide                   # 本地起网页 IDE
npm run desktop               # 启动 Electron 桌面版
npm run desktop:lite          # 免安装桌面窗口
```

桌面版与网页版共用同一份 `dist/yumi-ide.html`；页面通过 `window.yumiDesktop` 判断是否在桌面壳中，
存在时文件操作走原生对话框，不存在时退回浏览器下载，因此两端行为一致、无需维护两套界面。

## 版本管理

- 版本号遵循语义化版本，唯一来源为 `VERSION` 与 `package.json`。
- 每个发布版本在 `CHANGELOG.md` 记录变更，并打 Git 标签 `vX.Y.Z`。
- 分支约定：`main` 始终可运行；功能开发走 `feat/xxx`，修复走 `fix/xxx`。

## License

MIT
