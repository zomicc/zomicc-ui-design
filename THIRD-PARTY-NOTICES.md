# 第三方许可 / Third-party notices

本仓库的代码以 MIT 发布（见 LICENSE），但下面两类内容不在 MIT 之内，各自适用上游的许可。分发本仓库时请一并保留本文件和 `licenses/` 目录。

## 一、字体（`assets/fonts/`）

`assets/fonts/` 下的 44 个字体文件都是 **SIL Open Font License 1.1**。它们不是上游的原文件：每个都是从上游字体**裁剪出的子集**（西文字体只留基本拉丁字母、数字和常用标点；中文字体留 GB2312 汉字、拉丁字母和中日韩标点），其中中文字体还转成了 WOFF2。OFL 允许这样做，条件是继续按 OFL 发布、保留版权声明和许可原文、并且不侵犯上游的保留字体名。

关于保留字体名（Reserved Font Name）：

- **Playfair Display**（2 个文件）和 **得意黑 Smiley Sans**（1 个文件）的上游声明了保留字体名，所以这 3 个文件的内部名改成了 `MX Playfair`、`MX Smiley Sans`（也是内嵌进页面时用的别名）。字形没有改动，只有名字表变了。
- **霞鹜文楷 LXGW WenKai** 也声明了保留名，但它的许可附带一条附加许可：只为网页字体交付做的裁剪版、转成 WOFF2 后可以继续用原名，前提是不作为可安装的桌面字体提供。仓库里的用法正是这一种，所以没有改名。附加许可的原文见 `licenses/fonts/lxgwwenkai/OFL.txt`。
- **Noto Sans SC**、**DM Serif Display** 的保留名是 `Source`，和这里的名字不冲突。

每个字体文件内部的版权（name ID 0）和许可记录（name ID 13、14）都原样保留，可以从文件里直接读到。各字体对应的上游和许可原文：

| 文件 | 字体 | 上游版本 | 来源 | 许可原文 | 说明 |
|---|---|---|---|---|---|
| `Anton-Regular.ttf` | Anton | 2.116 | [来源](https://github.com/google/fonts/tree/main/ofl/anton) | [OFL](licenses/fonts/anton/OFL.txt) |  |
| `Archivo-VF.ttf` | Archivo | 2.001 | [来源](https://github.com/google/fonts/tree/main/ofl/archivo) | [OFL](licenses/fonts/archivo/OFL.txt) |  |
| `BebasNeue-Regular.ttf` | Bebas Neue | 2.000 | [来源](https://github.com/google/fonts/tree/main/ofl/bebasneue) | [OFL](licenses/fonts/bebasneue/OFL.txt) |  |
| `BodoniModa-VF.ttf` | Bodoni Moda | 2.005 | [来源](https://github.com/google/fonts/tree/main/ofl/bodonimoda) | [OFL](licenses/fonts/bodonimoda/OFL.txt) |  |
| `BricolageGrotesque-VF.ttf` | Bricolage Grotesque | 1.001 | [来源](https://github.com/google/fonts/tree/main/ofl/bricolagegrotesque) | [OFL](licenses/fonts/bricolagegrotesque/OFL.txt) |  |
| `Caveat-VF.ttf` | Caveat | 2.000 | [来源](https://github.com/google/fonts/tree/main/ofl/caveat) | [OFL](licenses/fonts/caveat/OFL.txt) |  |
| `CormorantGaramond-VF.ttf` | Cormorant Garamond | 4.001 | [来源](https://github.com/google/fonts/tree/main/ofl/cormorantgaramond) | [OFL](licenses/fonts/cormorantgaramond/OFL.txt) |  |
| `DMSans-VF.ttf` | DM Sans | 4.004 | [来源](https://github.com/google/fonts/tree/main/ofl/dmsans) | [OFL](licenses/fonts/dmsans/OFL.txt) |  |
| `DMSerifDisplay-Regular.ttf` | DM Serif Display | 5.200 | [来源](https://github.com/google/fonts/tree/main/ofl/dmserifdisplay) | [OFL](licenses/fonts/dmserifdisplay/OFL.txt) |  |
| `Figtree-VF.ttf` | Figtree | 2.002 | [来源](https://github.com/google/fonts/tree/main/ofl/figtree) | [OFL](licenses/fonts/figtree/OFL.txt) |  |
| `Fraunces-VF.ttf` | Fraunces | 1.000 | [来源](https://github.com/google/fonts/tree/main/ofl/fraunces) | [OFL](licenses/fonts/fraunces/OFL.txt) |  |
| `Geist-VF.ttf` | Geist | 1.800 | [来源](https://github.com/vercel/geist-font) | [OFL](licenses/fonts/geist/OFL.txt) |  |
| `GeistMono-VF.ttf` | Geist Mono | 1.701 | [来源](https://github.com/vercel/geist-font) | [OFL](licenses/fonts/geistmono/OFL.txt) |  |
| `Gloock-Regular.ttf` | Gloock | 1.000 | [来源](https://github.com/google/fonts/tree/main/ofl/gloock) | [OFL](licenses/fonts/gloock/OFL.txt) |  |
| `InstrumentSerif-Italic.ttf` | Instrument Serif | 1.000 | [来源](https://github.com/google/fonts/tree/main/ofl/instrumentserif) | [OFL](licenses/fonts/instrumentserif/OFL.txt) |  |
| `InstrumentSerif-Regular.ttf` | Instrument Serif | 1.000 | [来源](https://github.com/google/fonts/tree/main/ofl/instrumentserif) | [OFL](licenses/fonts/instrumentserif/OFL.txt) |  |
| `Inter-VF.ttf` | Inter | 4.001 | [来源](https://github.com/rsms/inter) | [OFL](licenses/fonts/inter/OFL.txt) |  |
| `JetBrainsMono-VF.ttf` | JetBrains Mono | 2.211 | [来源](https://github.com/JetBrains/JetBrainsMono) | [OFL](licenses/fonts/jetbrainsmono/OFL.txt) |  |
| `LXGWWenKai-Light.woff2` | 霞鹜文楷 LXGW WenKai | 1.520 | [来源](https://github.com/lxgw/LxgwWenKai) | [OFL](licenses/fonts/lxgwwenkai/OFL.txt) |  |
| `LXGWWenKai-Regular.woff2` | 霞鹜文楷 LXGW WenKai | 1.520 | [来源](https://github.com/lxgw/LxgwWenKai) | [OFL](licenses/fonts/lxgwwenkai/OFL.txt) |  |
| `MaShanZheng-Regular.woff2` | 马善政毛笔楷书 Ma Shan Zheng | 2.003 | [来源](https://github.com/google/fonts/tree/main/ofl/mashanzheng) | [OFL](licenses/fonts/mashanzheng/OFL.txt) |  |
| `Manrope-VF.ttf` | Manrope | 4.505 | [来源](https://github.com/google/fonts/tree/main/ofl/manrope) | [OFL](licenses/fonts/manrope/OFL.txt) |  |
| `Newsreader-Italic-VF.ttf` | Newsreader | 1.003 | [来源](https://github.com/google/fonts/tree/main/ofl/newsreader) | [OFL](licenses/fonts/newsreader/OFL.txt) |  |
| `Newsreader-VF.ttf` | Newsreader | 1.003 | [来源](https://github.com/google/fonts/tree/main/ofl/newsreader) | [OFL](licenses/fonts/newsreader/OFL.txt) |  |
| `Onest-VF.ttf` | Onest | 2.001 | [来源](https://github.com/google/fonts/tree/main/ofl/onest) | [OFL](licenses/fonts/onest/OFL.txt) |  |
| `Outfit-VF.ttf` | Outfit | 1.100 | [来源](https://github.com/google/fonts/tree/main/ofl/outfit) | [OFL](licenses/fonts/outfit/OFL.txt) |  |
| `PlayfairDisplay-Italic-VF.ttf` | Playfair Display | 1.203 | [来源](https://github.com/google/fonts/tree/main/ofl/playfairdisplay) | [OFL](licenses/fonts/playfairdisplay/OFL.txt) | 按上游保留字体名条款改了内部名（MX 别名） |
| `PlayfairDisplay-VF.ttf` | Playfair Display | 1.203 | [来源](https://github.com/google/fonts/tree/main/ofl/playfairdisplay) | [OFL](licenses/fonts/playfairdisplay/OFL.txt) | 按上游保留字体名条款改了内部名（MX 别名） |
| `PlusJakartaSans-VF.ttf` | Plus Jakarta Sans | 2.071 | [来源](https://github.com/google/fonts/tree/main/ofl/plusjakartasans) | [OFL](licenses/fonts/plusjakartasans/OFL.txt) |  |
| `SansSC-300.woff2` | Noto Sans SC | 2.004 | [来源](https://github.com/google/fonts/tree/main/ofl/notosanssc) | [OFL](licenses/fonts/notosanssc/OFL.txt) |  |
| `SansSC-400.woff2` | Noto Sans SC | 2.004 | [来源](https://github.com/google/fonts/tree/main/ofl/notosanssc) | [OFL](licenses/fonts/notosanssc/OFL.txt) |  |
| `SansSC-500.woff2` | Noto Sans SC | 2.004 | [来源](https://github.com/google/fonts/tree/main/ofl/notosanssc) | [OFL](licenses/fonts/notosanssc/OFL.txt) |  |
| `SansSC-700.woff2` | Noto Sans SC | 2.004 | [来源](https://github.com/google/fonts/tree/main/ofl/notosanssc) | [OFL](licenses/fonts/notosanssc/OFL.txt) |  |
| `SansSC-900.woff2` | Noto Sans SC | 2.004 | [来源](https://github.com/google/fonts/tree/main/ofl/notosanssc) | [OFL](licenses/fonts/notosanssc/OFL.txt) |  |
| `SerifSC-600.woff2` | Noto Serif SC | 2.003 | [来源](https://github.com/google/fonts/tree/main/ofl/notoserifsc) | [OFL](licenses/fonts/notoserifsc/OFL.txt) |  |
| `SerifSC-700.woff2` | Noto Serif SC | 2.003 | [来源](https://github.com/google/fonts/tree/main/ofl/notoserifsc) | [OFL](licenses/fonts/notoserifsc/OFL.txt) |  |
| `SerifSC-900.woff2` | Noto Serif SC | 2.003 | [来源](https://github.com/google/fonts/tree/main/ofl/notoserifsc) | [OFL](licenses/fonts/notoserifsc/OFL.txt) |  |
| `SmileySans-Oblique.woff2` | 得意黑 Smiley Sans | 2.0.1 | [来源](https://github.com/atelier-anchor/smiley-sans) | [OFL](licenses/fonts/smiley-sans/OFL.txt) | 按上游保留字体名条款改了内部名（MX 别名） |
| `SpaceGrotesk-VF.ttf` | Space Grotesk | 2.000 | [来源](https://github.com/google/fonts/tree/main/ofl/spacegrotesk) | [OFL](licenses/fonts/spacegrotesk/OFL.txt) |  |
| `Syne-VF.ttf` | Syne | 2.200 | [来源](https://github.com/google/fonts/tree/main/ofl/syne) | [OFL](licenses/fonts/syne/OFL.txt) |  |
| `Unbounded-VF.ttf` | Unbounded | 1.701 | [来源](https://github.com/google/fonts/tree/main/ofl/unbounded) | [OFL](licenses/fonts/unbounded/OFL.txt) |  |
| `ZCOOLKuaiLe-Regular.woff2` | 站酷快乐体 ZCOOL KuaiLe | 2.001 | [来源](https://github.com/google/fonts/tree/main/ofl/zcoolkuaile) | [OFL](licenses/fonts/zcoolkuaile/OFL.txt) |  |
| `ZCOOLQingKeHuangYou-Regular.woff2` | 站酷庆科黄油体 ZCOOL QingKe HuangYou | 1.000 | [来源](https://github.com/google/fonts/tree/main/ofl/zcoolqingkehuangyou) | [OFL](licenses/fonts/zcoolqingkehuangyou/OFL.txt) |  |
| `ZCOOLXiaoWei-Regular.woff2` | 站酷小薇体 ZCOOL XiaoWei | 1.000 | [来源](https://github.com/google/fonts/tree/main/ofl/zcoolxiaowei) | [OFL](licenses/fonts/zcoolxiaowei/OFL.txt) |  |

## 二、图标（`skel/`、`looks/`）

骨架、零件和样张里的描边图标（24 的 viewBox、线宽 2）取自下面两个开源图标库，以 SVG 路径数据的形式直接写在 HTML 里：

| 图标库 | 许可 | 许可原文 |
|---|---|---|
| [Feather Icons](https://github.com/feathericons/feather) | MIT | `licenses/icons/Feather-LICENSE.txt` |
| [Lucide](https://github.com/lucide-icons/lucide) | ISC（其中一部分图标源自 Feather，按 MIT） | `licenses/icons/Lucide-LICENSE.txt` |

## 三、样张照片（`looks/warm-photo/assets/`）

`warm-photo` 样张里的 6 张照片来自 Wikimedia Commons，许可是 **CC0 1.0（公有领域贡献）**，可以自由使用、修改和分发，不要求署名。它们按样张需要的比例裁过、压缩过。每张的作者和来源页面见 `looks/warm-photo/assets/SOURCES.md`。CC0 的全文：<https://creativecommons.org/publicdomain/zero/1.0/>

## 四、构建时用到、但没有打进仓库的东西

- `playwright-core`（Apache-2.0）：截图和机审用它驱动浏览器。仓库不带它，由使用者自己 `npm i playwright-core` 到 `scripts/` 下。
- 浏览器（Microsoft Edge、Chromium、Chrome）：用本机安装的，不随仓库分发。
