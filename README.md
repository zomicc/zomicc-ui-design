# zomicc-ui-design

给 AI agent 用的前端页面打磨 skill：**选一套设计语言，用有辨识度的开源字体，渲染后截图、机审、对照样张修到过关。**

适用于 ZCode、nanoMuse 这类支持 Agent Skills（`SKILL.md`）的 agent。仓库根目录就是 skill 本身，克隆下来放进 agent 的 skills 目录即可。

| `soft-pro` 明快专业 | `quiet-admin` 克制清晰 |
|---|---|
| ![soft-pro](docs/samples/soft-pro.jpg) | ![quiet-admin](docs/samples/quiet-admin.jpg) |
| `warm-photo` 实拍质感 | `read-doc` 易读编辑感 |
| ![warm-photo](docs/samples/warm-photo.jpg) | ![read-doc](docs/samples/read-doc.jpg) |

上表是四套设计语言各自的样张（电脑首屏），样张就是做页面时的完成度下限。

## 它怎么工作

1. 按页面类型选一套设计语言（look）：每套自带字体、配色、组件、骨架和样张。
2. `init` 起骨架，agent 把内容改写成需求里的。
3. `run` 一条命令走完：构建（注入样式、画图表、内嵌图片和字体）→ 截图（电脑、手机）→ 机审（字号、对比度、横向溢出、孤字、图片、脚本报错……逐条判定）。
4. agent 看截图、对照样张挑刺，改，再 `run`。通常 2 到 3 轮。

成品是自包含的单个 HTML（字体、图片全部内嵌），断网也能打开。

| 设计语言 | 适合的页面 | 气质 |
|---|---|---|
| `soft-pro` | 落地页、活动页、作品集、官网 | 明快、专业、现代 |
| `warm-photo` | 电商、餐饮、文旅、品牌官网 | 实拍图为主的质感 |
| `quiet-admin` | 仪表盘、数据报告、后台页 | 克制、清晰、可信 |
| `read-doc` | 文章、文档、博客、教程、简历 | 易读、编辑感 |

## 环境要求

| 依赖 | 要求 | 缺了会怎样 |
|---|---|---|
| Node | 20 或更新 | 什么都跑不了 |
| Python | 3.9+，外加 `Pillow`、`fonttools`、`brotli` | 不能构建（内嵌字体、图片、配图工具都要它） |
| `playwright-core` | npm 包（开发时用的是 1.62） | 不能截图、不能机审 |
| 浏览器 | Chromium 内核。Windows、macOS 默认用本机的 Edge；Linux 在 PATH 里找 Chromium / Chrome | 不能截图、不能机审 |

截不了图的环境会自动进入**无浏览器模式**：只构建，并且明说没有做截图和机审（见下文）。

各平台装依赖：

| 平台 | 做法 |
|---|---|
| Windows | Node、Python 到官网装（Python 安装时勾选 "Add python.exe to PATH"）；Edge 系统自带 |
| macOS | `brew install node python`；Edge 到官网装，或者用 `MX_BROWSER` 指定别的 Chromium 内核浏览器 |
| Debian / Ubuntu | `sudo apt install nodejs npm python3 python3-pip chromium`，Python 的三个库用下面 pip 的方式装 |
| 安卓 nanoMuse | 在它的沙箱里 `apk add nodejs npm python3 py3-pillow py3-fonttools py3-brotli chromium font-noto-cjk`，再 `npm i playwright-core --prefix <skill 目录>/scripts --registry=https://registry.npmmirror.com`（2026-12 起在 proot 沙箱里实测能截图、能机审；font-noto-cjk 必装，否则截图里中文空白） |

Python 的三个库也可以用 pip 装：`python3 -m pip install pillow fonttools brotli`（Windows 上把 `python3` 换成 `py -3`）。

`playwright-core` 装到 skill 的 `scripts/` 目录下（仓库不带它）：

```bash
npm i playwright-core --prefix <skill 目录>/scripts   # 国内网络慢时在后面加 --registry=https://registry.npmmirror.com
```

装完跑一遍自检，缺什么、在这台机器上怎么装，它会一次列清：

```bash
node <skill 目录>/scripts/look.mjs doctor   # 五项：Node、Python 和三个库、playwright-core、浏览器
```

## 安装 skill

| agent | 做法 |
|---|---|
| nanoMuse（安卓） | `nanomuse skills add https://github.com/zomicc/zomicc-ui-design`，然后在聊天里让它跑 `doctor`、装依赖 |
| ZCode | `git clone https://github.com/zomicc/zomicc-ui-design ~/.zcode/skills/zomicc-ui-design` |
| 其它支持 `SKILL.md` 的 agent | 把整个仓库放进它的 skills 目录，根目录就是 `SKILL.md` |

装好后对 agent 说一句话就行，比如：`/zomicc-ui-design 给「山雾咖啡」做一个品牌首页`。点名之后它只按这个 skill 的流程走。

## 手机模式

安卓 nanoMuse 的沙箱（Alpine 跑在 proot 里）**能跑完整流程**（2026-12 实测：构建、截图、机审都通过），前提是依赖装齐：

1. `node <skill 目录>/scripts/look.mjs doctor` 看缺什么。装 Node、Python 和三个库，**还要装 chromium 和 font-noto-cjk**（没有中文字体，截图里中文全是空白），再装 playwright-core。具体命令见上面"装依赖"表的安卓一行。
2. 浏览器启动脚本会自动带安卓沙箱需要的参数（`--no-sandbox --disable-gpu --disable-dev-shm-usage`），不用手工设置。
3. 实在装不上浏览器的环境，`run` 会降级成"只构建"：构建完打印"无浏览器模式"，**退出码是 5**，意思是构建成了、但没有验证。agent 不会把它当成通过，也不会当成失败去反复重跑。这时设 `MX_NO_BROWSER=1` 可以跳过浏览器检查。

手机上构建比电脑慢（沙箱比原生慢几倍），声明的字体会全部内嵌，页比电脑上做出来的大一些。

## 命令速查

`SKILL_DIR` 指 skill 所在目录。

```bash
node SKILL_DIR/scripts/look.mjs list                                      # 列出四套设计语言
node SKILL_DIR/scripts/look.mjs init soft-pro demo.src.html --kind landing   # 起骨架
node SKILL_DIR/scripts/look.mjs run demo.src.html                          # 构建 + 截图 + 机审，末尾列出该看的截图
node SKILL_DIR/scripts/look.mjs doctor                                    # 环境自检
node SKILL_DIR/scripts/look.mjs img --help                                 # 配图工具（搜图后的下载、裁切、九宫格、色调）
```

`run` 的退出码：`0` 机审通过；`1` 有硬规则没过或构建没过；`5` 无浏览器模式。

环境变量（都不设就用默认值）：

| 变量 | 作用 |
|---|---|
| `MX_PYTHON` | 调 Python 的命令。Windows 默认 `py -3`，别的系统默认 `python3` |
| `MX_BROWSER` | 浏览器可执行文件。不设时 Windows、macOS 用 Edge，Linux 找 Chromium / Chrome |
| `MX_NO_BROWSER` | 设了就不截图、不机审，`run` 只做构建和构建自检 |

## 目录结构

```
SKILL.md              流程本身：agent 只读这一份就够
JUDGE.md              两两盲评的做法（要判断"改了有没有更好"时用）
looks/<look>/         设计语言：LOOK.md（做法）、foundation.css（token 和组件）、骨架页、样张图
playbooks/            按页面类型的做法：落地页、电商、仪表盘、后台、文章、手机页、多页站点
skel/                 骨架（起页面的起点）和落地页、电商的现成零件
assets/fonts/         44 个开源字体文件（SIL OFL 1.1，裁剪版）和登记表 fonts.json
scripts/              look.mjs（入口）、机审、截图、图表、字体和图片工具
prompts/              盲评用的裁判提示词
licenses/             第三方许可原文：字体、图标
```

## 许可证

- 代码、文档和 skill 自产的内容：**MIT**，见 [LICENSE](LICENSE)。
- `assets/fonts/` 下的字体文件**不属于 MIT**，各自按 **SIL Open Font License 1.1** 发布，是从上游字体裁剪出的子集；逐个字体的来源、版本和许可原文见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
- 骨架和样张里的描边图标来自 **Feather**（MIT）和 **Lucide**（ISC），许可原文同样在 `licenses/` 下。
- `warm-photo` 样张里的 6 张照片是 **CC0**（公有领域），来源见 `looks/warm-photo/assets/SOURCES.md`。

## 已知限制

- 实测通过的是 **Windows 10/11 + Edge**（十几轮评估和回归都是在这套环境上跑的）。macOS、Linux 走的是同一套代码，**未实测**；安卓 nanoMuse **未实测**，这正是接下来要用真机验证的部分。
- 机审只量 1440 和 390 两个宽度；好看不好看机器判不了，skill 要求 agent 看截图、对照样张，而不是打分。
- 配图靠 agent 自己搜图下载，图片的授权要使用者自己把关，skill 会在交付时提醒。

在别的平台上跑过的话，欢迎把 `doctor` 和 `run` 的输出提 issue，尤其是手机上的。
