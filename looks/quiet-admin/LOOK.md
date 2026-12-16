# quiet-admin 清爽后台

**气质**：深色侧栏配浅色内容区，五色分类，卡片入场、图表自己画出来。信息密，但一眼分得清哪块是哪块；可信优先。
**适合**：仪表盘、数据看板、后台管理、设置页、成员与权限、表格与表单。
**不适合**：对外营销页（用 `soft-pro` 或 `warm-photo`）。

## 先看样张

`ref.png` 首屏（侧栏、指标卡、图表）、`ref-2.png`（表格、表单、角色列表）、`ref-m.png` 移动端。**动效要用浏览器打开 `ref.html` 看**：刷新看入场，鼠标划过卡片和导航，点开关和标签页。

这是一个"成员与角色"页，同时示范了指标卡（带图标块和迷你走势）、折线图、环图、表格、表单、开关、列表、进度条。

## 字体

- 正文用 `--font-body`（Inter 加系统中文字体）。页面标题 `.h1` 和品牌名用 `--font-display`（思源黑体 Black，900 字重）——全页只有这里用黑体，层级靠字重和字号拉开。
- 页面标题 24px、900 字重；面板标题 16px、600 字重；正文与表格 14px；标签与表头 13px、500 字重。
- 数字一律 `.num`（JetBrains Mono，等宽）。KPI 数字 30px、500 字重——等宽字体只内嵌了 500 这一档，写 600 会被画成 500。
- 辅助文字 `--ink-3` 是 `#5F6A87`，白底上对比度约 5.4:1，不要再调淡。它放在链接、按钮、导航角标这类可点元素里时换成 `--ink-2`。

## 配色

**侧栏默认深色**（`#1C2342` 到 `#141829` 的渐变），当前导航项是强调色的渐变块。内容区是浅灰蓝底 `#F2F4FA` 加白卡片。想要浅色侧栏，把下面这一行贴进页面样式的 `:root`（PAGE 段）：

```css
:root{--side-bg:#FFFFFF;--side-grad:none;--side-line:var(--line);--side-ink:var(--ink);--side-ink-2:var(--ink-2);--side-ink-3:var(--ink-3);--side-hover:var(--surface-2);--side-on-bg:var(--accent);--side-on-grad:none;--side-on-ink:#FFFFFF;--side-badge:var(--surface-3);--side-badge-ink:var(--ink-2)}
```

强调色默认钴蓝 `#2B5CE6`（后台用蓝是行业惯例，可信）。想区分产品线可以换，在页面样式的 `:root` 里贴下面的一整行（要一起改：按钮和当前导航项上的渐变、浅底标签、分类色的第一种都跟着强调色走；主按钮、品牌色块、当前导航项下面那圈柔影也是跟着强调色算出来的，不用另外改）：

| 强调色 | 贴进页面 `:root` 的那一行 |
|---|---|
| 青 | `--accent:#0B6E7D;--accent-top:#0F7A88;--accent-soft:#D9EFF2;--accent-hover:#095B68;--c1:#0B6E7D;--c1-soft:#D9EFF2;--c1-ink:#095866;--c2:#3B4FD8;--c2-soft:#E5E8FC;--c2-ink:#2E3FAE;` |
| 靛青 | `--accent:#3B4FD8;--accent-top:#4659DE;--accent-soft:#E5E8FC;--accent-hover:#3041B5;--c1:#3B4FD8;--c1-soft:#E5E8FC;--c1-ink:#2E3FAE;` |
| 石墨 | `--accent:#2F333A;--accent-top:#3D424B;--accent-soft:#E9EAEC;--accent-hover:#1F2227;--c1:#2F333A;--c1-soft:#E9EAEC;--c1-ink:#22252B;` |

四组都验过（都不低于 4.9:1）：白字压在渐变的起点和终点上、白字压在强调色上、深色字压在浅底上。换成青的时候，第二种分类色也一起换成了靛青：原来的第二种（`#0FA596`）和青强调色是同一种颜色，折线图的第一条线和第二条线分不清。

**五色分类**是这套 look 用来做"颜色区分"的：指标卡的图标块、角色或分类的标签、头像、进度条、图表，各用一种，一眼分得清。每个颜色三个值：

| 用法 | 青 | 琥珀 | 紫 | 玫红 |
|---|---|---|---|---|
| 画线、图标 `--cN` | `#0FA596` | `#EE9A1C` | `#8A5CE6` | `#E4547C` |
| 浅底 `--cN-soft` | `#DCF4F1` | `#FDEFD9` | `#EFE8FC` | `#FBE4EC` |
| 浅底上的字 `--cN-ink` | `#0A6B62` | `#8A5605` | `#6239BF` | `#B32852` |

第一种（`--c1`）就是强调色。给元素加 `tint-1` 到 `tint-5`，它里面用到这三个值的地方就换成这一套颜色（`.tag`、`.av`、`.kpi-ic`、`.role .ic`、`.bar i`、`.dot`）。四张指标卡从 `tint-2` 用起，`tint-1` 留给按钮和当前导航项——机审数"首屏里强调色的实色落在了几处"，上限是 4（侧栏、标签页、分段切换里的当前项不算）。浅底上的字一律用 `--cN-ink`，不用 `--cN`（后者在浅底上只有 3.7:1，可点元素上的小字要 4.5:1）；浅底上放一个字的方块（`.role .ic`）也算字，用的是 `--c`。只有画线和纯图标（`.kpi-ic`、`.bar i`、`.dot`）才用 `--cN`。

语义色：`--up` 绿、`--down` 红、`--warn` 黄。**中文金融场景涨红跌绿**，把 `--up` 与 `--down` 的值对调（`-soft` 也一起对调），并保留语义命名。对调之后用到这两个变量的组件会跟着变：`.delta`（指标卡里的涨跌胶囊）才是你要的红涨；有两处不该跟着变，在 PAGE 段各补一条（用 token 写，不要写死色值）：`.pill.ok{background:var(--down-soft);color:var(--down)}` 让"正常""成功"这类状态胶囊还是绿的，`.icon-btn.bell::after{background:var(--up)}` 让通知的红点还是红的。

### 仪表盘不要做成蓝白通用模板

侧栏已经是深色的，这一条多半已经躲开了。还想再贴主题，从上面三组里换一组强调色：金融、交易用石墨或青；数据、增长用靛青。石墨 `#2F333A` 和近黑很接近：页面上靠"强调色和近黑"来区分的两样东西会撞色，这种时候换青或靛青。

## 动效

全部是 CSS 写的，不用脚本去改数字或位置——截图和机审量的是动画结束后的样子，用脚本做数字滚动会被量到半路上的数。

- **入场**：给卡片加 `reveal` 类，构建时自动注入脚本，卡片滚到眼前时浮上来（同一排的错开 70ms）。整套页面用同一个节奏，别有的块淡入有的块飞入。
- **图表**：折线从头画到尾、面积淡入、柱子从底部长出来、环图弹出来。自动的，不用管。
- **悬停**：加了 `lift` 的卡片会上浮 2px 并加深阴影；导航项、表格行、标签页、按钮、开关都有过渡。大表格面板不加 `lift`（鼠标在表格里移动时整块跟着晃）。
- 页面打开时侧栏从左滑入、顶栏落下。
- 系统开了"减少动态效果"时全部关掉。

## 版式配方

- 左侧栏 240px（吸顶占满高度）：品牌（渐变色块加黑体名字）、分组标题（13px，`.nav-title`，必须和它下面的 `<nav class="nav">` 包在同一个 `div` 里——侧栏是纵向弹性容器，标题直接放进去会和导航隔开 20px）、导航项（38px 高，圆角 8px，当前项是渐变块加左侧白条，右侧可带数字角标）、底部当前用户。
- 顶栏 60px：面包屑、右侧搜索框（胶囊形，带快捷键提示）、通知（带红点）。吸顶，半透明加毛玻璃。
- 内容区 28px 内边距，纵向间距 20px。
- 页头：左边标题（左侧 4px 强调色竖条）加一句说明，右边一到两个操作；时间范围这类切换用 `.seg`。
- KPI 行：3 到 5 张等宽卡，每张一种颜色。高度不超过 110px（图标块 40px 在左，标签和数字在右，涨跌一行在下面，迷你走势固定在右下角）。数字字号跟着卡片宽度降档（30、26、22、20px），10 个字的金额（`286,542.18`）放得下；窗口 1360px 以下四张卡排成两行，更长的金额把货币符号挪到标签里。
- 图表卡：主图占两栏，侧卡占一栏，两栏等高；侧卡矮了就在下面叠一块或补一行小统计。两栏里的东西再宽也撑不破页面（窄了由图表自己换版）。
- 表格面板：顶部标签页（当前项蓝字加下划线），筛选行，表头浅灰底 13px 灰字，行高约 55px，最后一列是操作（文字链接 `.link`，一列最多两个，危险的那一个加 `.danger`）。手机上表格横向滑动（最小宽度 `--tbl-min`，默认 900px），次要列加 `.hide-m` 藏起来。底部一行"共 N 条"加分页。
- 表单面板：标题加一句说明；字段纵向排列，标签在上；两个短字段并排；开关做成"标题、说明、右侧开关"的行；右下角"取消"和主按钮。
- 列表面板：左侧方形图标块（可以 `tint-N` 分色），中间名称与说明，右侧计数，行间细线。
- 圆角：面板 14px、输入框和按钮 8px；阴影只有面板一层很淡的，悬停时加深。

## 可复用的组件

`foundation.css`：`.h1` `.h2` `.num` `.muted` `.dot` `.tint-1` 到 `.tint-5` `.btn` `.btn-primary` `.btn-ghost` `.btn-sm` `.link`（表格操作列的文字链接，`.danger` 划过变红）`.seg` `.panel` `.lift` `.tag` `.tag.acc` `.pill.ok|warn|off` `.delta`（`.down` 跌、`.flat` 持平）`.field` `.input` `.select` `.row`（开关行）`.switch` `table` `.av` `.tabs` `.bar` `.reveal`。

`src.html` 的 PAGE 段：`.app` `.side` `.brand` `.nav` `.nav-title` `.top` `.search` `.icon-btn`（`.bell` 带红点）`.content` `.page-head` `.kpis` `.kpi` `.kpi-ic` `.kpi-foot` `.kpi-spark` `.charts` `.strip` `.table-panel` `.act` `.pager` `.grid2` `.panel-head` `.panel-body` `.form` `.role` `.log`，还有只在手机上生效的 `.hide-m`。

## 图表

不手画，也不引图表库。在源文件里写一个 `<svg data-chart="…">` 标签把数据放进属性，构建时自动生成内联 SVG：折线（带图例和面积）、柱状、环形（带图例）、迷你走势。写法见 `playbooks/dashboard.md` 的"图表"一节和 `scripts/chart.mjs` 开头的注释。

颜色自动按分类色取（`--ch-1` 起：蓝、青、琥珀、紫、玫红、灰），第二条线是虚线；图表标题前面的 `.dot` 和图例的第一条对上。给图表外层的卡片写 `--ch-1:var(--c3)` 可以单独换它的颜色，指标卡里的迷你走势就是这样跟着卡片颜色走的。 上限：环图最多 6 块（小项并成"其它"），环图中心只放一个短的数（28.7 万、3,842 这种长度，按像素宽度算，放不下时构建会报），中心下面那行说明四个字以内。图表按所在卡片的宽度自动换版，占两栏的主图卡、手机上都能填满、字不缩小。

## 组件的 HTML 结构

类名清单只说了有哪些类，结构在这里。照着写，尤其是 `.kpi`、`.bar`、`.switch`、`.pill`、`.seg` 这几个：

```html
<!-- 指标卡：图标块在左（跨标签和数字两行），涨跌一行在下面，迷你走势套在 .kpi-spark 里固定在右下角。四张卡从 tint-2 用起 -->
<div class="panel kpi tint-2 reveal"><span class="kpi-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20h18M7 16v-5m5 5V6m5 10v-8"/></svg></span><label>全部成员</label><strong class="num">24</strong><span class="kpi-spark"><svg data-chart="spark" data-series="14,17,18,21,24"></svg></span><div class="kpi-foot"><span class="delta">3</span><small>本月新增</small></div></div>

<!-- 涨跌胶囊：默认涨（绿），跌加 .down，持平用 .flat -->
<span class="delta">12.8%</span><span class="delta down">1.8%</span><span class="delta flat">持平</span>

<!-- 进度条：外面是轨道，里面必须有一个 <i> 当填充，宽度写在 <i> 上。只写一个空轨道是一根永远空着的灰条 -->
<div class="bar"><i style="width:62%"></i></div>

<!-- 开关：标题和说明在左，开关在右。点一下翻转 aria-checked -->
<div class="row"><div><b>发送欢迎邮件</b><span>附带团队介绍和上手指南</span></div><button class="switch" role="switch" aria-checked="true" aria-label="发送欢迎邮件"></button></div>

<!-- 状态胶囊：里面有一个 <i> 当圆点 -->
<span class="pill ok"><i></i>正常</span>

<!-- 分类标签：默认灰的，加 tint-N 分色 -->
<span class="tag tint-4">审核员</span>

<!-- 分段切换：当前项加 on -->
<nav class="seg"><a href="#">近 7 天</a><a class="on" href="#">近 30 天</a><a href="#">本年</a></nav>

<!-- 表单字段：标签在上，控件在下 -->
<div class="field"><label>邮箱地址</label><input class="input" placeholder="name@company.com"></div>
<div class="field"><label>角色</label><select class="select"><option>审核员</option></select></div>

<!-- 头像：一个字，加 tint-N 换颜色 -->
<span class="av tint-5">林</span>

<!-- 操作日志：一行一条。左边是句子，人名和被改的对象用 <b>；右边是时间（.when，不换行）。里面不要再套别的容器 -->
<div class="log"><span><b>林晓桐</b> 把 <b>陈默</b> 的角色改为数据分析师</span><span class="when num">12-12 18:40</span></div>

<!-- 表格操作列：一列里最多两个文字链接，危险的加 danger。表头那一格留空 -->
<td><span class="act"><a class="link" href="#">编辑</a><a class="link danger" href="#">停用</a></span></td>

<!-- 导航分组：分组标题和它下面的导航包在同一个 div 里 -->
<div>
  <div class="nav-title">系统</div>
  <nav class="nav"><a href="#"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>通用设置</a></nav>
</div>

<!-- 表单底部：取消 + 保存。放在 .form 里面、最后一个 .field 的后面；不要写成 class="form foot" -->
<div class="foot"><button class="btn btn-ghost">取消</button><button class="btn btn-primary">保存</button></div>

<!-- 标签页 -->
<nav class="tabs"><a class="on" href="#">全部成员 24</a><a href="#">管理员 4</a></nav>
```

## 仪表盘的区块顺序

侧栏、顶栏、页头（标题、时间范围切换、主操作）、KPI 行、主图表卡（占两栏，自带图例）、侧卡（占比环图加图例）、明细表或预警列表。数据要合理：数字之间能对得上（合计等于分项之和，百分比与数量一致）。

## 交互

开关可点（`aria-checked` 翻转）、标签页和分段切换可切、行 hover 变底色、输入框聚焦有蓝色描边光环、表单提交有校验提示。键盘焦点可见。机审量完版式之后会把页面上的标签页、按钮点一遍，点的过程中控制台新冒出来的报错会作为提醒列出来。

## 禁忌

发光和大面积渐变（整套 look 只允许侧栏那一处大面积渐变；主按钮、品牌色块、当前导航项下面那一圈跟着强调色走的柔影是仅有的三处彩色投影，别处不要再加）；彩色图标块用三种以上强调色（强调色只有一种，分类靠五色）；小于 12px 的文字；表格列对齐方式不一致（数字右对齐或全部左对齐，选定一种）；用脚本做数字滚动、自己另写一套入场动画。
