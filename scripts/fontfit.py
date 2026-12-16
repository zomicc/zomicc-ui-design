#!/usr/bin/env python3
"""fontfit.py — 把页面里声明的字体按"实际用字"子集化，并以 data: woff2 内嵌进单文件 HTML。

为什么要它：AI 生成页面"显得廉价"的头号原因是只能用系统字体（Windows 上就是微软雅黑/宋体）。
设计感很大一部分来自有辨识度的标题字体，但中文字体动辄 10MB+，没法整包内嵌。
做法：页面写完后，只把页面真正用到的字（标题字优先）切出来内嵌，单页通常 30~200KB。

页面里的声明方式（写在 <style> 里，一行一个，放在 CSS 最前面）：

    @mx-font serif-sc 900;          中文显示字体，900 字重
    @mx-font inter 400..600;        西文可变字体，保留 400~600 字重区间
    @mx-font playfair 700/italic;   斜体
    @mx-font sans-sc 400 3000;      第三个数字 = 最多覆盖多少个汉字（默认 300；正文也用它时调大）

名额先给标题的字，再给页面上出现最多的字。look.mjs 构建时会先渲染一遍，记下每套字体实际要画的文字
（卡片标题、名字、引用这类不是标题标签的），用 --must-from 传进来：这些字一定有，不占名额。
少了字，那几个字就掉回系统字体，同一段文字里就混进了另一种字体。

运行后每行声明被替换成一段 @font-face（带 /* @mx-font:... */ 标记）。可重复运行：
再次运行会先删掉旧块、按最新页面内容重新切字。同样的页面切出来的字体文件每次都一样。

依赖：Python 3.9+、fonttools、brotli。缺失时给出提示并以状态码 3 退出（页面仍能用系统字体显示）。

用法：
    python3 fontfit.py <page.html> [--budget-kb 700] [--prune-from 用到的字体.txt] [--must-from 要画的文字.json] [--dry]
    python3 fontfit.py --list                       列出可用字体 id
    python3 fontfit.py --build [--src <raw目录>]    维护用：预生成裁剪过的静态字体
    python3 fontfit.py --fix-names                  维护用：把 fonts 目录里现成文件的保留字体名改掉（没有源字体、没法重新 --build 时用）
"""
import argparse
import base64
import io
import json
import os
import re
import shutil
import sys
import time
from html.parser import HTMLParser

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_FONT_DIR = os.path.join(HERE, "..", "assets", "fonts")

LATIN = dict(kind="latin")
CJK = dict(kind="cjk")
# id → 源文件(字符串=单文件；字典={字重: 文件}), 内嵌后的 family 名, 类别, opsz 轴策略
REGISTRY = {
    "inter": dict(file="Inter-VF.ttf", family="MX Inter", **LATIN),
    "manrope": dict(file="Manrope-VF.ttf", family="MX Manrope", **LATIN),
    "dm-sans": dict(file="DMSans-VF.ttf", family="MX DM Sans", **LATIN),
    "jakarta": dict(file="PlusJakartaSans-VF.ttf", family="MX Jakarta", **LATIN),
    "space-grotesk": dict(file="SpaceGrotesk-VF.ttf", family="MX Space Grotesk", **LATIN),
    "instrument-serif": dict(file="InstrumentSerif-Regular.ttf", family="MX Instrument Serif", **LATIN),
    "instrument-serif-italic": dict(file="InstrumentSerif-Italic.ttf", family="MX Instrument Serif", style="italic", **LATIN),
    "fraunces": dict(file="Fraunces-VF.ttf", family="MX Fraunces", opsz="max", **LATIN),
    "playfair": dict(file="PlayfairDisplay-VF.ttf", family="MX Playfair", opsz="max", **LATIN),
    "playfair-italic": dict(file="PlayfairDisplay-Italic-VF.ttf", family="MX Playfair", style="italic", **LATIN),
    "syne": dict(file="Syne-VF.ttf", family="MX Syne", **LATIN),
    "bricolage": dict(file="BricolageGrotesque-VF.ttf", family="MX Bricolage", opsz="max", **LATIN),
    "jetbrains-mono": dict(file="JetBrainsMono-VF.ttf", family="MX JetBrains Mono", **LATIN),
    "geist": dict(file="Geist-VF.ttf", family="MX Geist", **LATIN),
    "geist-mono": dict(file="GeistMono-VF.ttf", family="MX Geist Mono", **LATIN),
    "unbounded": dict(file="Unbounded-VF.ttf", family="MX Unbounded", **LATIN),
    "archivo": dict(file="Archivo-VF.ttf", family="MX Archivo", **LATIN),
    "newsreader": dict(file="Newsreader-VF.ttf", family="MX Newsreader", opsz="max", **LATIN),
    "newsreader-italic": dict(file="Newsreader-Italic-VF.ttf", family="MX Newsreader", style="italic", **LATIN),
    "dm-serif": dict(file="DMSerifDisplay-Regular.ttf", family="MX DM Serif", **LATIN),
    "bodoni": dict(file="BodoniModa-VF.ttf", family="MX Bodoni", opsz="max", **LATIN),
    "cormorant": dict(file="CormorantGaramond-VF.ttf", family="MX Cormorant", **LATIN),
    "gloock": dict(file="Gloock-Regular.ttf", family="MX Gloock", **LATIN),
    "onest": dict(file="Onest-VF.ttf", family="MX Onest", **LATIN),
    "figtree": dict(file="Figtree-VF.ttf", family="MX Figtree", **LATIN),
    "outfit": dict(file="Outfit-VF.ttf", family="MX Outfit", **LATIN),
    "bebas": dict(file="BebasNeue-Regular.ttf", family="MX Bebas", **LATIN),
    "anton": dict(file="Anton-Regular.ttf", family="MX Anton", **LATIN),
    "caveat": dict(file="Caveat-VF.ttf", family="MX Caveat", **LATIN),
    "serif-sc": dict(file={600: "SerifSC-600.woff2", 700: "SerifSC-700.woff2", 900: "SerifSC-900.woff2"}, family="MX Serif SC", **CJK),
    "sans-sc": dict(file={300: "SansSC-300.woff2", 400: "SansSC-400.woff2", 500: "SansSC-500.woff2", 700: "SansSC-700.woff2", 900: "SansSC-900.woff2"}, family="MX Sans SC", **CJK),
    "smiley": dict(file="SmileySans-Oblique.woff2", family="MX Smiley Sans", **CJK),
    "wenkai": dict(file="LXGWWenKai-Regular.woff2", family="MX Wenkai", **CJK),
    "wenkai-light": dict(file="LXGWWenKai-Light.woff2", family="MX Wenkai Light", **CJK),
    "xiaowei": dict(file="ZCOOLXiaoWei-Regular.woff2", family="MX XiaoWei", **CJK),
    "huangyou": dict(file="ZCOOLQingKeHuangYou-Regular.woff2", family="MX HuangYou", **CJK),
    "kuaile": dict(file="ZCOOLKuaiLe-Regular.woff2", family="MX KuaiLe", **CJK),
    "mashan": dict(file="MaShanZheng-Regular.woff2", family="MX MaShan", **CJK),
}

LATIN_BASE = (
    list(range(0x20, 0x7F)) + list(range(0xA0, 0x100)) + list(range(0x2000, 0x2070))
    + [0x20AC, 0x2122, 0x2190, 0x2191, 0x2192, 0x2193, 0x2212, 0x2264, 0x2265, 0x25CF, 0x25B6, 0x25C0]
)
# 这些字不让拉丁字体来画：弯引号、间隔号、全角标点和 CJK 符号。拉丁字体里的弯引号又窄又直，夹在中文里
# 看着像半角的直引号；间隔号两侧没有留白。拉丁字体不带它们，浏览器自然退到字体栈里排在后面的中文字体。
CJK_PUNCT = {0x00B7, 0x2018, 0x2019, 0x201C, 0x201D} | set(range(0x3000, 0x3040)) | set(range(0xFF00, 0xFFF0))
DECL_RE = re.compile(r"@mx-font\s+([a-z0-9-]+)\s+(\d+)(?:\.\.(\d+))?(?:/(italic))?(?:\s+(\d+))?\s*;")
BLOCK_RE = re.compile(r"[ \t]*/\* @mx-font ([^*]+?) \*/\s*@font-face\s*\{.*?\}\s*/\* @mx-font-end \*/\s*\n?", re.S)
DISPLAY_CLASS = re.compile(r"(?:^|[\s_-])(?:display|hero|headline|logo|brand|title|ttl|num|stat|kpi|big|price|name|hd|h|tt|t1|t2)(?:[\s_-]|\d|$)", re.I)
HEAD_TAGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
VOID = {"br", "img", "input", "hr", "meta", "link", "source", "wbr", "area", "base", "col", "embed", "param", "track"}
RAW_TEXT = {"script", "style", "noscript", "template", "svg"}


class Collector(HTMLParser):
    """给全文用字分级：0=标题/展示类文本 1=普通可见文本 2=脚本与样式 3=属性文本。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.prio = [set(), set(), set(), set()]
        # 每个字在这一级里出现了几次：名额不够时按它排先后
        self.hits = [{}, {}, {}, {}]

    def _raw_depth(self):
        return sum(1 for t, _ in self.stack if t in RAW_TEXT)

    def _level(self):
        if self._raw_depth():
            return 2
        for tag, cls in self.stack:
            if tag in HEAD_TAGS or (cls and DISPLAY_CLASS.search(cls)):
                return 0
        return 1

    def _attrs(self, attrs):
        for k, v in attrs:
            if k in ("title", "alt", "placeholder", "aria-label", "content", "value") and v:
                self.prio[3].update(v)
                for ch in v:
                    self.hits[3][ch] = self.hits[3].get(ch, 0) + 1
        return " ".join(v for k, v in attrs if k == "class" and v) or ""

    def handle_starttag(self, tag, attrs):
        self.stack.append((tag, self._attrs(attrs)))

    def handle_startendtag(self, tag, attrs):
        self._attrs(attrs)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        lv = self._level()
        self.prio[lv].update(data)
        h = self.hits[lv]
        for ch in data:
            h[ch] = h.get(ch, 0) + 1

    def ordered(self, level):
        """这一级的字，出现多的在前，次数相同的按码位。
        不能直接遍历集合：Python 集合的遍历顺序每次运行都不一样，名额不够时选中哪些字就成了随机的，同一份页面两次构建的结果也对不上。"""
        h = self.hits[level]
        return sorted(self.prio[level], key=lambda ch: (-h.get(ch, 0), ord(ch)))


def is_cjk(cp):
    return 0x2E80 <= cp <= 0x9FFF or 0xF900 <= cp <= 0xFAFF or 0x3000 <= cp <= 0x303F or 0xFF00 <= cp <= 0xFFEF


def tools_ok():
    try:
        import brotli  # noqa: F401
        from fontTools import subset  # noqa: F401
        from fontTools.ttLib import TTFont  # noqa: F401
        return True
    except Exception as e:  # noqa: BLE001
        print(f"[fontfit] 缺少依赖（需要 fonttools 与 brotli）：{str(e)[:90]}")
        print("[fontfit] 安装：python3 -m pip install fonttools brotli（Windows 上把 python3 换成 py -3）。本次未内嵌字体，页面会用系统字体显示。")
        return False


# 上游在 OFL 里声明了保留字体名（Reserved Font Name）的字体。许可第 3 条：裁剪过的版本不能再叫原名。
# 这里记下改名规则（名字表里的旧名字 → 新名字，新名字就是内嵌时用的别名），--build 裁完和 --fix-names 都会套用。
# 霞鹜文楷（wenkai）也声明了保留名，但它的许可附带一条附加许可：只为网页交付裁剪、转成 WOFF2 的版本可以继续用原名，所以不改。
# Noto Sans SC、DM Serif Display 的保留名是 'Source'，和这里的名字不冲突。
RFN_RENAME = {
    "playfair": [("Playfair Display", "MX Playfair"), ("PlayfairDisplay", "MXPlayfair")],
    "playfair-italic": [("Playfair Display", "MX Playfair"), ("PlayfairDisplay", "MXPlayfair")],
    "smiley": [("Smiley Sans", "MX Smiley Sans"), ("SmileySans", "MXSmileySans")],
}
# 名字表里不动的记录：版权、版本、商标、设计者、厂商、许可
KEEP_NAME_IDS = {0, 5, 7, 8, 9, 11, 12, 13, 14}


def rename_rfn(font, fid):
    """把名字表里的保留字体名换成新名字（原地修改并返回）。只动名字类的记录，字形和上面列的那几类记录不碰。"""
    pairs = RFN_RENAME.get(fid)
    if not pairs:
        return font
    for rec in font["name"].names:
        if rec.nameID in KEEP_NAME_IDS:
            continue
        text = rec.toUnicode()
        new = text
        for old, rep in pairs:
            # 已经改成新名字的不再套一遍：否则 "MX Smiley Sans" 里的 "Smiley Sans" 又会被换一次，变成 "MX MX Smiley Sans"
            if rep in new:
                continue
            new = new.replace(old, rep)
        if new != text:
            rec.string = new
    return font


def fix_names(args):
    """把 fonts 目录里现成文件的保留字体名改掉。没有源字体、没法重新 --build 时用它；只改名字表，字形不动。"""
    from fontTools.ttLib import TTFont

    changed = 0
    for fid, entry in REGISTRY.items():
        if fid not in RFN_RENAME:
            continue
        names = entry["file"] if isinstance(entry["file"], dict) else {None: entry["file"]}
        for out_name in names.values():
            path = os.path.join(args.fonts_dir, out_name)
            if not os.path.exists(path):
                continue
            font = TTFont(path, lazy=False)
            before = [n.toUnicode() for n in font["name"].names]
            rename_rfn(font, fid)
            if before == [n.toUnicode() for n in font["name"].names]:
                print("skip", out_name)
                continue
            font.recalcTimestamp = False
            font.save(path)
            changed += 1
            print(f"renamed {out_name}")
    return changed


def subset_font(font, cps):
    """把字体裁到只含用到的字（原地修改并返回）。"""
    from fontTools import subset
    opts = subset.Options()
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.name_legacy = True
    opts.notdef_outline = True
    opts.hinting = False
    opts.desubroutinize = True
    opts.drop_tables += ["DSIG"]
    sub = subset.Subsetter(options=opts)
    sub.populate(unicodes=sorted(cps))
    sub.subset(font)
    return font


def to_woff2(font):
    buf = io.BytesIO()
    # 不让 fontTools 把"现在的时间"写进 head 表：同一份字每次写出来的文件要一模一样，改了一个字节压缩结果就跟着变
    font.recalcTimestamp = False
    font.flavor = "woff2"
    font.save(buf)
    return buf.getvalue()


def pick_file(entry, w):
    f = entry["file"]
    if isinstance(f, dict):
        return f[min(f, key=lambda k: (abs(k - w), k))]
    return f


WEIGHT_NAMES = {100: "Thin", 200: "ExtraLight", 300: "Light", 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "Black"}


def instance_named(font, loc, w):
    """实例化出静态字重，并把字体名改成对应的字重名。不改的话 Black 也叫 Thin，看机审报告的人会被误导。"""
    from fontTools.varLib import instancer
    try:
        return instancer.instantiateVariableFont(font, loc, inplace=False, updateFontNames=True)
    except Exception:  # noqa: BLE001 —— 有的字体 STAT 表不全，fontTools 改不了名，手动改
        font = instancer.instantiateVariableFont(font, loc, inplace=False, updateFontNames=False)
    sub = WEIGHT_NAMES.get(w, f"W{w}")
    name = font["name"]
    fam = name.getDebugName(16) or name.getDebugName(1)
    ps = name.getDebugName(6) or fam
    for rec in name.names:
        if rec.platformID != 3 or rec.langID != 0x409:
            continue
        if rec.nameID == 1:
            rec.string = fam
        elif rec.nameID == 2:
            rec.string = sub
        elif rec.nameID == 4:
            rec.string = fam if sub == "Regular" else f"{fam} {sub}"
        elif rec.nameID == 6:
            rec.string = ps.split("-")[0] + "-" + sub
        elif rec.nameID == 16:
            rec.string = fam
        elif rec.nameID == 17:
            rec.string = sub
    return font


def build(args):
    """把源字体预裁到常用字集（GB2312 汉字 + 拉丁 + 中日韩标点），可变字体先实例化为静态字重。"""
    from fontTools import subset
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer

    src = args.src or os.path.join(HERE, "..", "assets", "fonts-src", "raw")
    os.makedirs(args.fonts_dir, exist_ok=True)
    gb = set()
    for lead in range(0xB0, 0xF8):
        for trail in range(0xA1, 0xFF):
            try:
                gb.add(ord(bytes([lead, trail]).decode("gb2312")))
            except Exception:  # noqa: BLE001
                pass
    keep = set(LATIN_BASE) | gb | set(range(0x3000, 0x3040)) | set(range(0xFF00, 0xFFF0)) | set(range(0x2010, 0x2070))
    raw_sources = {"serif-sc": ("NotoSerifSC-VF.ttf", {600, 700, 900}), "sans-sc": ("NotoSansSC-VF.ttf", {300, 400, 500, 700, 900})}
    for fid, entry in REGISTRY.items():
        out_files = entry["file"] if isinstance(entry["file"], dict) else {None: entry["file"]}
        for w, out_name in out_files.items():
            out = os.path.join(args.fonts_dir, out_name)
            if os.path.exists(out) and not args.force:
                print("skip", out_name)
                continue
            t0 = time.time()
            if fid in raw_sources:
                path = os.path.join(src, raw_sources[fid][0])
            else:
                path = os.path.join(src, out_name.rsplit(".", 1)[0] + ".ttf")
                if not os.path.exists(path):
                    path = os.path.join(src, out_name.rsplit(".", 1)[0] + ".otf")
            if not os.path.exists(path):
                print(f"缺源文件：{path}")
                continue
            font = TTFont(path, lazy=False)
            # 可变字体分两种：声明了具体字重的（思源黑体 700）在这里实例化成静态字重；
            # 没声明字重的（拉丁字体，页面里按需实例化成 400..600 这样的区间）必须保留可变轴。
            # 这里曾经对后者也实例化并传 wght=None，fontTools 会把轴丢掉、退化成默认字重，
            # 结果页面上所有拉丁字重都失效：声明 800 的标题画出来是 400。
            if "fvar" in font and w is not None:
                loc = {ax.axisTag: (w if ax.axisTag == "wght" else ax.defaultValue) for ax in font["fvar"].axes}
                font = instance_named(font, loc, w)
            have = set(font.getBestCmap().keys())
            opts = subset.Options()
            opts.layout_features = ["*"]
            opts.name_IDs = ["*"]
            opts.name_legacy = True
            opts.hinting = False
            opts.desubroutinize = True
            opts.drop_tables += ["DSIG"]
            s = subset.Subsetter(options=opts)
            s.populate(unicodes=sorted(keep & have))
            s.subset(font)
            # 裁过的版本不能再叫上游的保留字体名
            rename_rfn(font, fid)
            font.recalcTimestamp = False
            font.flavor = "woff2"
            font.save(out)
            print(f"built {out_name} {os.path.getsize(out) // 1024} KB ({time.time() - t0:.1f}s)")
    for fid, entry in REGISTRY.items():
        if isinstance(entry["file"], dict) or entry["kind"] != "latin":
            continue
        srcf = os.path.join(src, entry["file"])
        dst = os.path.join(args.fonts_dir, entry["file"])
        if os.path.exists(srcf) and not os.path.exists(dst):
            shutil.copy2(srcf, dst)
    meta = {fid: {"family": e["family"], "kind": e["kind"], "weights": sorted(e["file"]) if isinstance(e["file"], dict) else "variable/static"} for fid, e in REGISTRY.items()}
    with open(os.path.join(args.fonts_dir, "fonts.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)


def parse_decl(body):
    """body 可以是完整的 `@mx-font xx 400;`，也可以是标记里存的 `xx 400;`。"""
    body = body.strip()
    m = DECL_RE.match(body if body.startswith("@mx-font") else "@mx-font " + body)
    if not m:
        return None
    f, a, b, st, c = m.groups()
    return (f, int(a), int(b) if b else None, st == "italic", int(c) if c else 300)


def fit(args):
    from fontTools.ttLib import TTFont

    page = os.path.abspath(args.page)
    with open(page, "r", encoding="utf-8", newline="") as f:
        html = f.read()
    # 旧块：先摘掉，声明留待重新生成（页面内容可能已变，用字要重切）
    old_specs = [d for d in (parse_decl(m.group(1)) for m in BLOCK_RE.finditer(html)) if d]
    html = BLOCK_RE.sub("", html)
    inline = [parse_decl(m.group(0)) for m in DECL_RE.finditer(html)]
    specs, seen = [], set()
    for d in inline + old_specs:
        if d and d not in seen:
            seen.add(d)
            specs.append(d)
    if not specs:
        print("[fontfit] 页面里没有 @mx-font 声明，未改动。")
        return 0
    # 页面上没有文字用到的字体不内嵌：look.mjs 渲染一遍后把用到的字体名写进这个文件（一行一个）。
    # 换掉标题字体之后，FOUNDATION 原来声明的那几套还在，不裁掉的话白占几十到一百多 KB
    drop = set()
    if args.prune_from:
        try:
            with open(args.prune_from, "r", encoding="utf-8") as f:
                used = {ln.strip() for ln in f if ln.strip()}
        except OSError:
            used = None
        if used is not None:
            drop = {s for s in specs if REGISTRY.get(s[0], {}).get("family") not in used}
            specs = [s for s in specs if s not in drop]
            if drop:
                print("[fontfit] 跳过 " + "、".join(
                    f"{REGISTRY[s[0]]['family']} {s[1]}" for s in sorted(drop) if s[0] in REGISTRY) + "：页面上没有文字用到")

    coll = Collector()
    coll.feed(html)

    # look.mjs 渲染一遍后记下的"每套字体实际要画的文字"（fontuse.mjs 写的 JSON）：中文字体里这些字一定要有，不占名额
    must = {}
    if args.must_from and os.path.exists(args.must_from):
        try:
            with open(args.must_from, "r", encoding="utf-8") as f:
                must = {str(k): set(v) for k, v in json.load(f).items() if isinstance(v, str)}
        except (OSError, ValueError):
            must = {}

    report, total, cache = [], 0, {}

    def emit(s):
        nonlocal total
        fid, w1, w2, italic, cmax = s
        e = REGISTRY.get(fid)
        wr = f"{w1} {w2}" if w2 else str(w1)
        over = 0
        decl = f"{fid} {w1}" + (f"..{w2}" if w2 else "") + ("/italic" if italic else "") + (f" {cmax}" if cmax != 300 else "")
        if not e:
            report.append(f"  ? 未知字体 id：{fid}")
            return f"/* @mx-font {decl} 未识别 */"
        fname = pick_file(e, w1)
        path = os.path.join(args.fonts_dir, fname)
        if not os.path.exists(path):
            report.append(f"  ? 字体文件缺失：{fname}")
            return f"/* @mx-font {decl} 字体文件缺失 */"
        t0 = time.time()
        if path not in cache:
            cache[path] = set(TTFont(path, lazy=True).getBestCmap().keys())
        have = cache[path]
        cps = {cp for cp in LATIN_BASE if cp in have}
        missing = []
        if e["kind"] == "cjk":
            head, rest, seen_cp = [], [], set()
            for level in (0, 1, 2, 3):
                for ch in coll.ordered(level):
                    cp = ord(ch)
                    if cp > 0x7F and cp in have and cp not in seen_cp and cp not in cps:
                        seen_cp.add(cp)
                        (head if level == 0 else rest).append(cp)
            # 标题的字全都要；剩下的名额给出现最多的字
            capped = set(head + rest[: max(0, cmax - len(head))])
            # 这套字体实际要画的文字（卡片标题、名字、引用这类不是标题标签的）里的字一定要有：缺了字，那几个字就掉回系统字体，
            # 同一段文字里就混进了另一种字体。这些字不占名额；多出来的个数在下面报出来，很多的话说明显示字体被用在了大段正文上
            shown = must.get(e["family"], set())
            need = {ord(ch) for ch in shown if ord(ch) > 0x7F and ord(ch) in have}
            cps |= capped | need
            over = len(need - capped)
            missing = sorted({ch for ch in (shown | coll.prio[0]) if is_cjk(ord(ch)) and ord(ch) not in have})
        else:
            cps -= CJK_PUNCT
            for level in (0, 1, 2, 3):
                for ch in coll.ordered(level):
                    cp = ord(ch)
                    if cp in have and not is_cjk(cp) and cp not in CJK_PUNCT:
                        cps.add(cp)
        work = TTFont(path, lazy=False)
        # 先裁字、再实例化。顺序反过来（先限定字重区间、再裁字）的话，fontTools 4.68 会在这类可变字体上报 KeyError。
        work = subset_font(work, cps)
        if "fvar" in work:
            from fontTools.varLib import instancer
            loc = {}
            for ax in work["fvar"].axes:
                if ax.axisTag == "wght":
                    loc["wght"] = (w1, w2) if w2 else w1
                elif ax.axisTag == "opsz":
                    loc["opsz"] = ax.maxValue if e.get("opsz") == "max" else ax.defaultValue
                else:
                    loc[ax.axisTag] = ax.defaultValue
            work = instancer.instantiateVariableFont(work, loc, inplace=True, updateFontNames=False)
        data = to_woff2(work)
        # 核对字重：声明单字重的，字体内部记的字重必须就是它；声明区间的，可变轴的范围必须正好是这个区间。
        # 这一步不能省——内嵌字体一旦退化成别的字重，浏览器照常渲染、不报错，页面上只是"标题不够粗"，肉眼很难发现。
        chk = TTFont(io.BytesIO(data), lazy=True)
        if w2:
            ax = next((a for a in chk["fvar"].axes if a.axisTag == "wght"), None) if "fvar" in chk else None
            real = f"{ax.minValue:g}..{ax.maxValue:g}" if ax else "没有可变轴"
        else:
            real = f"{chk['OS/2'].usWeightClass:g}" if "OS/2" in chk else "未知"
        if real != (f"{w1:g}..{w2:g}" if w2 else f"{w1:g}"):
            print(f"[fontfit] 字重核对未通过：{e['family']} 声明 {w1}{'..' + str(w2) if w2 else ''}，内嵌的字体实际是 {real}。"
                  f"请重新构建字体：python3 fontfit.py --build --force")
            return SystemExit(4)
        total += len(data)
        style = "italic" if (italic or e.get("style") == "italic") else "normal"
        cjk_n = sum(1 for cp in cps if cp > 0x7F)
        report.append(f"  + {e['family']:<20} {wr:<8} {style:<6} {len(data) / 1024:6.1f} KB  非拉丁字符 {cjk_n:<4} {time.time() - t0:.1f}s")
        if over:
            report.append(f"    ~ 这套字体还画着标题以外的文字，为此多内嵌了 {over} 个字（不占名额）。多的时候说明显示字体被用在了大段正文上，正文请改用系统字体")
        if missing:
            report.append(f"    ! 用这套字体的文字里有 {len(missing)} 个字该字体没有，会回落到系统字体：{''.join(missing[:24])}。换个说法，或者把那几个字单独指定成系统字体")
        b64 = base64.b64encode(data).decode("ascii")
        return (
            f"/* @mx-font {decl}; */\n"
            f'@font-face{{font-family:"{e["family"]}";font-style:{style};font-weight:{wr};font-display:swap;'
            f'src:url(data:font/woff2;base64,{b64}) format("woff2");}}\n'
            f"/* @mx-font-end */"
        )

    it = iter(specs[: len(inline)])

    def repl(m):
        try:
            s = next(it)
        except StopIteration:
            return m.group(0)
        if s in drop:
            return f"/* @mx-font {s[0]} {s[1]} 页面上没有文字用到，未内嵌 */"
        return emit(s)

    html = DECL_RE.sub(repl, html)
    extra = [s for s in specs[len(inline):] if s not in drop]
    if extra:
        block = "\n".join(emit(s) for s in extra)
        if "</style>" in html:
            html = html.replace("</style>", block + "\n</style>", 1)
        else:
            html = html.replace("</head>", "<style>\n" + block + "\n</style>\n</head>", 1)
    if not args.dry:
        with open(page, "w", encoding="utf-8", newline="") as f:
            f.write(html)
    size = os.path.getsize(page) / 1024
    print(f"[fontfit] {os.path.basename(page)}：内嵌 {len(specs) - sum(1 for r in report if r.strip().startswith('?'))} 个字体，共 {total / 1024:.0f} KB；文件现 {size:.0f} KB")
    for line in report:
        print(line)
    if total / 1024 > args.budget_kb:
        print(f"[fontfit] 注意：超过预算 {args.budget_kb} KB，可减少字重或汉字覆盖数。")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("page", nargs="?")
    ap.add_argument("--fonts-dir", default=DEFAULT_FONT_DIR)
    ap.add_argument("--prune-from", default="", help="一个文本文件，一行一个页面上用到的字体名；不在这个文件里的 @mx-font 声明不内嵌")
    ap.add_argument("--must-from", default="", help="fontuse.mjs 写的 JSON（{字体名: 用这套字体的全部文字}）：中文字体里这些字一定要有，不占名额")
    ap.add_argument("--src")
    ap.add_argument("--budget-kb", type=int, default=700)
    ap.add_argument("--build", action="store_true")
    ap.add_argument("--fix-names", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--list", action="store_true")
    args = ap.parse_args()
    if args.list:
        for fid, e in REGISTRY.items():
            ws = "/".join(str(w) for w in sorted(e["file"])) if isinstance(e["file"], dict) else "可变"
            print(f"{fid:<24} {e['family']:<20} {e['kind']:<5} {ws}")
        return 0
    if not tools_ok():
        return 3
    if args.build:
        build(args)
        return 0
    if args.fix_names:
        fix_names(args)
        return 0
    if not args.page:
        ap.print_help()
        return 2
    return fit(args)


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    sys.exit(main())
