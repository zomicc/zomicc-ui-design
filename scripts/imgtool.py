#!/usr/bin/env python3
"""imgtool.py — 页面配图流水线：找候选 → 看九宫格选图 → 裁切压缩 → 内嵌进单文件页面。

为什么需要：真实、贴题、裁切得当的图片是"页面像不像专业做的"的第二大因素（第一是字体）。
直接外链网图有三个坑：加载不稳定、尺寸比例不对被拉伸、上线后原图失效。所以一律下载、裁好、内嵌。

子命令：
  contact  --out <sheet.png> <url> [<url> ...]        把候选图拼成带序号的九宫格（用 Read 看图选）
  fetch    --out <dir> <url> [<url> ...] [--names hero,p-1]   下载选定的图（自动识别扩展名；不给 --names 时编号接着目录里已有的往后排，不覆盖已有的图；
                                                                      名字个数要和网址一样多，逗号或空格分隔都行）
  fit      --in <file> --out <file> [--w 1600] [--h 900] [--mode cover|contain] [--q 82] [--data]
                                                        裁切/缩放/压缩；--data 时输出 data URI 到 .txt
  embed    --page <html> [--max-w 1600] [--q 82] [--keep]   把页面引用的本地图片压缩并内嵌为 data URI

  embed 认两种写法：
    <img src="assets/hero.jpg">                          （相对 html 所在目录）
    <img src="assets/hero.jpg" data-fit="1600x900">      （指定目标像素，按 cover 裁切，默认 1600x0 = 只限宽）
  也可以是 CSS 里的 url(assets/bg.jpg)。加 --keep 时保留原文件引用不内嵌（多页站点用）。

依赖：Pillow。用法示例见 skill 的「图片」一节。
"""
import argparse
import base64
import io
import os
import re
import sys
import urllib.request

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36", "Referer": "https://www.bing.com/"}


def http_get(url, timeout=60):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers.get("content-type", "")


def load_image(src):
    """src 可以是本地路径或 http(s) URL。返回 PIL.Image（RGB）。"""
    from PIL import Image
    if src.lower().startswith(("http://", "https://")):
        data, _ = http_get(src)
        im = Image.open(io.BytesIO(data))
    else:
        im = Image.open(src)
    im.load()
    return im.convert("RGB")


FOCUS_WORDS = {"center": (0.5, 0.5), "top": (0.5, 0.0), "bottom": (0.5, 1.0), "left": (0.0, 0.5), "right": (1.0, 0.5),
               "top-left": (0.0, 0.0), "top-right": (1.0, 0.0), "bottom-left": (0.0, 1.0), "bottom-right": (1.0, 1.0)}


def parse_focus(text):
    """--focus 的取值：top / bottom / left / right / center 这种词，或者 "横向,纵向" 两个 0 到 1 的数（可带 %）。"""
    if not text:
        return (0.5, 0.5)
    t = text.strip().lower()
    if t in FOCUS_WORDS:
        return FOCUS_WORDS[t]
    try:
        a, b = t.replace("%", "").split(",")
        return (min(1.0, max(0.0, float(a) / (100 if "%" in text else 1))), min(1.0, max(0.0, float(b) / (100 if "%" in text else 1))))
    except Exception:  # noqa: BLE001
        sys.exit(f"[imgtool] --focus 看不懂：{text!r}。写 top / bottom / left / right，或者 0.5,0.2 这样的两个数")


def fit_image(im, w, h, mode="cover", focus=(0.5, 0.5)):
    """cover：填满目标框并裁切，裁哪一段由 focus 决定（横向、纵向各一个 0 到 1 的数，默认居中）；
    contain：完整放进目标框；h=0：只按宽度等比缩放（不放大小图）。"""
    from PIL import Image
    if not h:
        if im.width > w:
            im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
        return im
    scale = max(w / im.width, h / im.height) if mode == "cover" else min(w / im.width, h / im.height)
    nw, nh = max(w, round(im.width * scale)), max(h, round(im.height * scale))
    im = im.resize((nw, nh), Image.LANCZOS)
    left = round((nw - w) * min(1.0, max(0.0, focus[0])))
    top = round((nh - h) * min(1.0, max(0.0, focus[1])))
    return im.crop((left, top, left + w, top + h))


def to_jpeg_bytes(im, q=82):
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=q, optimize=True, progressive=True)
    return buf.getvalue()


def data_uri(b, mime="image/jpeg"):
    return f"data:{mime};base64," + base64.b64encode(b).decode("ascii")


def cmd_contact(args):
    from PIL import Image, ImageDraw, ImageFont
    # --ratio W:H：缩略图先按这个比例裁一遍再拼，九宫格里看到的就是裁完的样子（竖图裁成 16:9 往往是另一张图）
    cell, cols, pad, label_h = 420, 3, 10, 30
    try:
        rw, rh = (float(x) for x in args.ratio.replace("：", ":").split(":"))
    except Exception:  # noqa: BLE001
        sys.exit(f"[imgtool] --ratio 看不懂：{args.ratio!r}。写成 16:9 这样")
    ch = max(60, round(cell * rh / rw))
    focus = parse_focus(args.focus)
    thumbs = []
    for i, u in enumerate(args.urls):
        try:
            im = load_image(u)
            full = fit_image(im, 160, round(160 * im.height / im.width) or 160)  # 只用来看原始比例
            thumbs.append((i + 1, fit_image(im, cell, ch, "cover", focus), full, im.size))
        except Exception as e:  # noqa: BLE001
            print(f"  ! 第 {i + 1} 张下载/解析失败：{str(e)[:80]}")
    if not thumbs:
        sys.exit("没有一张候选图可用")
    rows = (len(thumbs) + cols - 1) // cols
    W = cols * cell + (cols + 1) * pad
    H = rows * (ch + label_h) + (rows + 1) * pad
    sheet = Image.new("RGB", (W, H), (28, 28, 30))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("arialbd.ttf", 22)
    except Exception:  # noqa: BLE001
        font = ImageFont.load_default()
    for k, (idx, th, full, size) in enumerate(thumbs):
        r, c = divmod(k, cols)
        x = pad + c * (cell + pad)
        y = pad + r * (ch + label_h + pad)
        sheet.paste(th, (x, y))
        # 左下角叠一张原图的小缩略图：看得出裁掉了哪一部分
        fw = 56
        fh = max(12, round(fw * full.height / full.width))
        if fh <= ch - 8:
            sheet.paste(full.resize((fw, fh), Image.LANCZOS), (x + 8, y + ch - fh - 8))
        draw.text((x + 4, y + ch + 4), f"#{idx}  {size[0]}x{size[1]}", fill=(240, 240, 240), font=font)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    sheet.save(args.out, quality=88)
    print(f"contact sheet -> {args.out}  （{len(thumbs)} 张候选，3 列，左上到右下；每张按 {args.ratio} 裁好，左下角的小图是原图）")
    print("  每张下面的 #编号就是它在命令里的 URL 序号（下载失败的编号会空出来）。选定后 fetch：只传你选的那几个 URL，文件名是 img1、img2…（接着目录里已有的编号往后排，不会覆盖已有的图）")


def cmd_fetch(args):
    urls = list(args.urls)
    # 先把参数核对清楚再动手下载：名字被当成网址、名字和网址对不上，是这一步最常见的两种错
    bad = [(i + 1, u) for i, u in enumerate(urls) if not re.match(r"^(https?:)?//|^data:", u, re.I)]
    if bad:
        for i, u in bad:
            print(f"ERR 第 {i} 个网址不是网址，而是「{u[:40]}」")
        print("  多半是名字写成了空格分隔，被当成了网址。写法：网址在前，名字放在 --names 后面用逗号分开，个数和网址一样多")
        print(u"  例：fetch --out assets <url1> <url2> <url3> --names hero,p-1,story")
        sys.exit(2)
    os.makedirs(args.out, exist_ok=True)
    if args.names:
        # 逗号分隔、空格分隔都认；带了扩展名或路径的只取名字
        names = []
        for tok in args.names:
            names += [os.path.splitext(os.path.basename(t))[0] for t in tok.split(",") if t.strip()]
        if len(names) != len(urls):
            print(f"ERR --names 给了 {len(names)} 个名字（{'、'.join(names) or '没有'}），网址有 {len(urls)} 个，要一一对应")
            print(u"  例：fetch --out assets <url1> <url2> <url3> --names hero,p-1,story")
            sys.exit(2)
        dup = sorted({n for n in names if names.count(n) > 1})
        if dup:
            print(u"ERR --names 里有重复的名字：" + "、".join(dup) + u"（后下载的会把先下载的覆盖掉）")
            sys.exit(2)
    else:
        # 默认编号接着目录里已有的 img<N> 往后排：每次都从 img1 开始的话，第二次 fetch 会把第一次下载的图悄悄覆盖掉
        used = {os.path.splitext(f)[0].lower() for f in os.listdir(args.out)}
        names, n = [], 1
        for _ in urls:
            while f"img{n}" in used:
                n += 1
            names.append(f"img{n}")
            used.add(f"img{n}")
        if names and names[0] != "img1":
            print(f"目录里已经有编号到 img{n - 1} 的图，这次从 {names[0]} 开始编号，已有的图不会被覆盖")
    os.makedirs(args.out, exist_ok=True)
    saved = []
    for i, u in enumerate(urls):
        try:
            data, ctype = http_get(u)
            ext = ".jpg"
            if "png" in ctype or data[:8] == b"\x89PNG\r\n\x1a\n":
                ext = ".png"
            elif "webp" in ctype or data[:4] == b"RIFF":
                ext = ".webp"
            name = names[i] if i < len(names) else f"img{i + 1}"
            p = os.path.join(args.out, name + ext)
            # 选中图是用来覆盖骨架占位图的（名字对得上：story 对 story.jpg）：存成占位图那个文件名。
            # 占位图都是 .jpg，选中的原图可能是 png，这里顺手转过来，页面里的引用不用改（第 11 轮的面馆页在这里卡了一下）
            target = _placeholder_target(args.out, name)
            if target and os.path.splitext(target)[1].lower() != ext:
                from PIL import Image
                buf = io.BytesIO()
                if target.lower().endswith((".jpg", ".jpeg")):
                    Image.open(io.BytesIO(data)).convert("RGB").save(buf, format="JPEG", quality=92)
                else:
                    Image.open(io.BytesIO(data)).save(buf, format="PNG")
                src_ext, data, ext, p = ext, buf.getvalue(), os.path.splitext(target)[1].lower(), os.path.join(args.out, target)
                print(f"     这张图覆盖了骨架的占位图 {target}（原图是 {src_ext}，已转成同名文件，页面里的引用不用改）")
            elif target:
                p = os.path.join(args.out, target)
            with open(p, "wb") as f:
                f.write(data)
            saved.append(p)
            from PIL import Image
            im = Image.open(p)
            print(f"ok  {p}  {im.width}x{im.height}  {len(data) // 1024} KB   <- 第 {i + 1} 个 URL：…{u[-56:]}")
            # 下完立刻看一眼原图尺寸：不到目标尺寸的，放大了会糊
            print(f"     用法：python3 imgtool.py fit --in {p} --out {p} --w 1600 --h 900   （按容器比例裁；原图 {im.width}x{im.height}，宽高比 {im.width / im.height:.2f}；文件名和扩展名照上面这一行抄；Windows 上把 python3 换成 py -3）")
        except Exception as e:  # noqa: BLE001
            print(f"ERR {u[:90]}  {str(e)[:80]}")
    # 最后汇总一遍：扩展名跟着原图走（.png 就是 .png），fit 的 --in、--out 照这份清单抄
    if saved:
        print(f"下载完成，共 {len(saved)} 张。后面 fit 的 --in、--out 照这几行抄，扩展名不要改：")
        for q in saved:
            print(f"  {q.replace(os.sep, '/')}")


def _fix_ext(inp, out):
    """--in 的扩展名写错了（下载下来是 .png，这里写成了 .jpg）：目录里只有一个同名不同扩展名的文件，就按它处理；
    --out 写的是同一个错的扩展名时，一并改过来。下载下来的扩展名跟着原图走，很容易记错，不该到这一步才报找不到文件"""
    if os.path.exists(inp):
        return inp, out
    stem = os.path.splitext(inp)[0]
    cands = [stem + e for e in (".jpg", ".jpeg", ".png", ".webp") if os.path.exists(stem + e)]
    if len(cands) != 1:
        return inp, out
    real_ext = os.path.splitext(cands[0])[1]
    fixed_out = os.path.splitext(out)[0] + real_ext if (os.path.splitext(out)[1].lower() == os.path.splitext(inp)[1].lower() and not os.path.exists(out)) else out
    print(f"[imgtool] 没有 {os.path.basename(inp)}，按同名的 {os.path.basename(cands[0])} 处理（扩展名以 fetch 的输出为准）")
    return cands[0], fixed_out


def cmd_fit(args):
    src_path, out_path = _fix_ext(args.inp, args.out)
    im = load_image(src_path)
    # 长宽比和目标差得离谱时，多半是上一步 crop 的参数写反了（第 14 轮：一张 96x900 的图被直接拉成 1600x900，没有任何提醒）
    if args.h and args.mode == "cover" and im.width > 0 and im.height > 0:
        ratio = (im.width / im.height) / (args.w / args.h)
        if (ratio > 6 or ratio < 1 / 6) and not args.force:
            sys.exit(f"[imgtool] fit 没有做：这张图是 {im.width}x{im.height}，长宽比和目标 {args.w}x{args.h} 差了 {max(ratio, 1 / ratio):.0f} 倍，硬拉会得到一张严重变形的图。\n"
                     "       多半是上一步 crop 的参数写反了：crop 的 --right 0.06 是\"右边只留到横向 6%\"；想切掉最右边 6%，要写 --right 0.94，或者直接用 --cut-right 0.06。\n"
                     "       确实要这样裁（比如从一张长图里取一条），加 --force")
    focus = parse_focus(args.focus)
    out = fit_image(im, args.w, args.h, args.mode, focus)
    b = to_jpeg_bytes(out, args.q)
    if args.data:
        p = os.path.splitext(out_path)[0] + ".txt"
        with open(p, "w", encoding="utf-8") as f:
            f.write(data_uri(b))
        print(f"data URI -> {p}  {len(b) // 1024} KB  {out.width}x{out.height}")
    else:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        with open(out_path, "wb") as f:
            f.write(b)
        # 裁了原图的哪一段：竖图裁成横图时最容易把主体裁掉，这里把位置说出来，并提示怎么换一段
        if args.h and args.mode == "cover":
            scale = max(args.w / im.width, args.h / im.height)
            nw, nh = max(args.w, round(im.width * scale)), max(args.h, round(im.height * scale))
            x0, y0 = round((nw - args.w) * focus[0]), round((nh - args.h) * focus[1])
            note = "" if abs(nh - args.h) < 8 and abs(nw - args.w) < 8 else f"，取的是原图横向 {x0 / nw:.0%} 到 {(x0 + args.w) / nw:.0%}、纵向 {y0 / nh:.0%} 到 {(y0 + args.h) / nh:.0%} 这一段"
            # 默认取的是中间一段。看过裁好的图、发现主体没进来，再用 --focus 换一段（给了 --focus 就不再提示）
            hint = "" if (note == "" or args.focus) else "\n     （这是默认取的中间一段。主体不在这里就加 --focus top / bottom / left / right，或 --focus 0.5,0.2（横向,纵向；0 贴左、上边，1 贴右、下边）再裁一次）"
            print(f"ok  {out_path}  {len(b) // 1024} KB  {out.width}x{out.height}  （原图 {im.width}x{im.height}{note}）{hint}")
        else:
            print(f"ok  {out_path}  {len(b) // 1024} KB  {out.width}x{out.height}  （原图 {im.width}x{im.height}）")


def cmd_embed(args):
    page = os.path.abspath(args.page)
    base = os.path.dirname(page)
    with open(page, "r", encoding="utf-8", newline="") as f:
        html = f.read()
    total = 0
    n = 0
    report = []

    # <img ... src="xxx" ... data-fit="WxH">
    def img_repl(m):
        nonlocal total, n
        attrs_before, src, attrs_after = m.group(1), m.group(2), m.group(3)
        if src.startswith(("data:", "http://", "https://")):
            return m.group(0)
        p = os.path.join(base, src)
        if not os.path.exists(p):
            report.append(f"  ? 找不到图片：{src}")
            return m.group(0)
        w, h = args.max_w, 0
        fm = re.search(r'data-fit="(\d+)x(\d+)"', attrs_before + attrs_after)
        if fm:
            w, h = int(fm.group(1)), int(fm.group(2))
        try:
            im = fit_image(load_image(p), w, h, "cover")
        except Exception as e:  # noqa: BLE001
            report.append(f"  ! 无法处理 {src}：{str(e)[:60]}")
            return m.group(0)
        b = to_jpeg_bytes(im, args.q)
        total += len(b)
        n += 1
        attrs = (attrs_before + attrs_after).replace(f' data-fit="{fm.group(0)[10:]}"' if fm else "@@@", "")
        if fm:
            attrs = attrs.replace(f'data-fit="{fm.group(1)}x{fm.group(2)}"', "").replace(f' data-fit="{fm.group(1)}x{fm.group(2)}"', "")
        if 'width="' not in attrs:
            attrs += f' width="{im.width}" height="{im.height}"'
        report.append(f"  + {src} -> {len(b) // 1024} KB {im.width}x{im.height}")
        # 属性之间补上空格：少一个空格浏览器能容错，但标签会变成不合法的 HTML，后面的检查工具也认不出来
        attrs = re.sub(r'"\s*(?=[a-zA-Z_:-]+\s*=)', '" ', attrs).strip()
        return f'<img {attrs} src="{data_uri(b)}">'

    html2 = re.sub(r'<img([^>]*?)\ssrc="([^"]+)"([^>]*?)(?<!\w)>', lambda m: img_repl(m), html)

    # CSS url(xxx)
    def css_repl(m):
        nonlocal total
        src = m.group(2)
        # # 开头的是页内引用（SVG 箭头的 marker-end="url(#id)"），不是图片
        if src.startswith(("data:", "http://", "https://", "#")):
            return m.group(0)
        p = os.path.join(base, src)
        if not os.path.exists(p):
            report.append(f"  ? 找不到 CSS 背景图：{src}")
            return m.group(0)
        im = fit_image(load_image(p), args.max_w, 0, "cover")
        b = to_jpeg_bytes(im, args.q)
        total += len(b)
        report.append(f"  + css {src} -> {len(b) // 1024} KB {im.width}x{im.height}")
        return f"{m.group(1)}{data_uri(b)}{m.group(3)}"

    html2 = re.sub(r'(url\(["\']?)([^"\')]+)(["\']?\))', css_repl, html2)
    if args.keep:
        print("（--keep：只检查，不内嵌）")
        for r in report:
            print(r)
        return
    with open(page, "w", encoding="utf-8", newline="") as f:
        f.write(html2)
    print(f"[imgtool] {os.path.basename(page)}：内嵌 {n} 张图片，共 {total // 1024} KB；文件现 {os.path.getsize(page) // 1024} KB")
    for r in report:
        print(r)


def cmd_placeholder(args):
    """给骨架里引用、还没下载的图片放占位图（深灰斜纹底，写着 PLACEHOLDER），并把文件大小记在 .placeholders.txt 里。
    之后 look.mjs run 用"文件大小没变"来判断这张图有没有换成真图。"""
    from PIL import Image, ImageDraw, ImageFont
    os.makedirs(args.dir, exist_ok=True)
    made = []
    for item in args.list.split(","):
        name, _, size = item.partition(":")
        name = name.strip()
        if not name or os.path.exists(os.path.join(args.dir, name)):
            continue
        try:
            w, h = (int(x) for x in (size.strip() or "800x1000").lower().split("x"))
        except ValueError:
            w, h = 800, 1000
        im = Image.new("RGB", (w, h), (44, 40, 38))
        d = ImageDraw.Draw(im)
        step = max(28, w // 16)
        for x in range(-h, w, step * 2):
            d.polygon([(x, 0), (x + step, 0), (x + step + h, h), (x + h, h)], fill=(58, 52, 49))
        text = f"PLACEHOLDER {w}x{h}"
        fs = max(20, min(w, h) // 12)
        try:
            font = ImageFont.truetype("arialbd.ttf", fs)
        except Exception:  # noqa: BLE001
            font = ImageFont.load_default()
        box = d.textbbox((0, 0), text, font=font)
        tw, th = box[2] - box[0], box[3] - box[1]
        x0, y0 = (w - tw) // 2, (h - th) // 2
        d.rectangle([x0 - fs, y0 - fs // 2, x0 + tw + fs, y0 + th + fs // 2], fill=(236, 226, 210))
        d.text((x0 - box[0], y0 - box[1]), text, fill=(40, 36, 34), font=font)
        p = os.path.join(args.dir, name)
        if name.lower().endswith((".jpg", ".jpeg")):
            im.save(p, "JPEG", quality=74)
        else:
            im.save(p)
        made.append((name, os.path.getsize(p)))
    if made:
        # 追加而不是覆盖：同一个目录里多次 init 时，以前的记录还要留着
        with open(os.path.join(args.dir, ".placeholders.txt"), "a", encoding="utf-8") as f:
            for name, size_ in made:
                f.write(f"{name}\t{size_}\n")
        print(f"[placeholder] 放了 {len(made)} 张占位图：{"、".join(n for n, _ in made)}")
        print("  这是占位图，不是配图。先把内容写完、跑 run 看版式；第 4 步用真图把它们覆盖掉（文件名不变），机审才会在这一项上通过。")
    else:
        print("[placeholder] 没有需要放的占位图")


def _save_jpeg(im, out_path, q):
    b = to_jpeg_bytes(im, q)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(b)
    return b


def cmd_crop(args):
    """先把图的一边或几边切掉，再交给 fit 裁成卡片的比例。
    fit 只能在"按比例铺满"的前提下选取哪一段：源图比目标比例还宽（或还窄）时，想切掉的那一角怎么选 focus 都还在。
    --right 0.75 表示右边只留到原图横向 75% 的位置（切掉最右边的 25%）；--top 0.1 表示把最上面的 10% 切掉。"""
    src_path, out_path = _fix_ext(args.inp, args.out)
    im = load_image(src_path)
    l, r, t, b = args.left, args.right, args.top, args.bottom
    # --cut-right 0.06 这种写法：传的就是"切掉多少"，不会和 --right 的"留到哪儿"弄反
    if any(x is not None for x in (args.cut_left, args.cut_right, args.cut_top, args.cut_bottom)):
        if (l, r, t, b) != (0.0, 1.0, 0.0, 1.0):
            sys.exit("[imgtool] crop 的 --cut-left/--cut-right/--cut-top/--cut-bottom 不要和 --left/--right/--top/--bottom 混着用")
        l, r, t, b = args.cut_left or 0.0, 1.0 - (args.cut_right or 0.0), args.cut_top or 0.0, 1.0 - (args.cut_bottom or 0.0)
    if not (0 <= l < r <= 1 and 0 <= t < b <= 1):
        sys.exit(f"[imgtool] crop 的范围不对：横向 {l} 到 {r}、纵向 {t} 到 {b}。每个数都在 0 到 1 之间，而且左小于右、上小于下")
    if (l, r, t, b) == (0.0, 1.0, 0.0, 1.0):
        sys.exit("[imgtool] crop 什么都没切：至少给 --left / --right / --top / --bottom 中的一个，比如 --right 0.75")
    box = (round(im.width * l), round(im.height * t), round(im.width * r), round(im.height * b))
    out = im.crop(box)
    bts = _save_jpeg(out, out_path, args.q)
    print(f"ok  {out_path}  {len(bts) // 1024} KB  {out.width}x{out.height}  （原图 {im.width}x{im.height}，取的是横向 {l:.0%} 到 {r:.0%}、纵向 {t:.0%} 到 {b:.0%} 这一块）")
    print("  裁完 Read 一次这张图，确认要切掉的字、logo 确实不在了；然后用 fit 裁成卡片的比例（--w、--h 照卡片给的数）")


def cmd_tone(args):
    """给每张图算三个数，用来看同一排的图摆在一起跳不跳：平均亮度（0 到 100）、暖度（红减蓝，正数偏暖、负数偏冷）、
    平均饱和度（0 到 100）。第 4.5 步的"色调接近吗"以前只能靠眼睛。把同一排的图一起传进来比。"""
    import warnings
    warnings.simplefilter("ignore", DeprecationWarning)   # 新版 Pillow 对 getdata 报弃用提醒，结果不受影响
    rows = []
    for p in args.images:
        im = load_image(p).convert("RGB")
        small = im.resize((48, 48))
        px = list(small.getdata())
        n = len(px)
        r = sum(x[0] for x in px) / n
        g = sum(x[1] for x in px) / n
        bl = sum(x[2] for x in px) / n
        lum = (0.2126 * r + 0.7152 * g + 0.0722 * bl) / 255 * 100
        sat = sum(x[1] for x in small.convert("HSV").getdata()) / n / 255 * 100
        rows.append([p, lum, r - bl, sat])

    def med(i):
        vals = sorted(x[i] for x in rows)
        return vals[len(vals) // 2]
    print("图片                         亮度   暖度   饱和度   （亮度 0 到 100，越大越亮；暖度正数偏暖、负数偏冷）")
    for p, lum, warm, sat in rows:
        print(f"{p[:28]:<28} {lum:5.0f}  {warm:+5.0f}   {sat:4.0f}")
    if len(rows) < 2:
        return
    # 和这排的中位数比：差得多的那张，摆进去会被看成"不是一组"
    lim = (18, 25, 25)
    names = ("亮度", "暖度", "饱和度")
    off = []
    for p, lum, warm, sat in rows:
        for i, v in enumerate((lum, warm, sat)):
            if abs(v - med(i + 1)) > lim[i]:
                off.append(f"{os.path.basename(p)} 的{names[i]}是 {v:.0f}，这排的中位数是 {med(i + 1):.0f}")
    if off:
        print("摆在一起会跳的：")
        for x in off:
            print("  " + x)
        print("  换一张接近的，或者只给这一张加一层淡淡的 CSS 滤镜：太亮的 brightness(.9)，太冷的 sepia(.3)（sepia 只加暖，别的几乎不变），太艳的 saturate(.85)。")
        print("  tone 量的是图片文件，加了 CSS 滤镜之后这个数不会变，看截图确认就行")
    else:
        print("这组图的亮度、暖度、饱和度都接近，可以摆在一起")


def cmd_diffshots(args):
    """比较两个目录里同名的截图，报告哪些变了（look.mjs run 用它列出"和上一轮比，变了哪几张"）。
    每行一张：changed <文件名> <变化的像素百分比> / same <文件名> / new <文件名>（上一轮没有这张）。"""
    from PIL import Image, ImageChops
    a_dir, b_dir = args.a, args.b
    if not os.path.isdir(a_dir) or not os.path.isdir(b_dir):
        sys.exit(f"[imgtool] diffshots：目录不存在（{a_dir} 或 {b_dir}）")
    for n in sorted(x for x in os.listdir(b_dir) if x.lower().endswith(".png")):
        pa, pb = os.path.join(a_dir, n), os.path.join(b_dir, n)
        if not os.path.exists(pa):
            print(f"new {n}")
            continue
        try:
            A, B = Image.open(pa).convert("RGB"), Image.open(pb).convert("RGB")
        except Exception:  # noqa: BLE001
            print(f"err {n}")
            continue
        if A.size != B.size:
            print(f"changed {n} 100.0")
            continue
        w = 360
        h = max(1, round(A.height * w / A.width))
        d = ImageChops.difference(A.resize((w, h), Image.BILINEAR), B.resize((w, h), Image.BILINEAR)).convert("L")
        hist = d.histogram()
        changed = sum(hist[22:]) / max(1, sum(hist)) * 100
        if changed >= 0.15:
            print(f"changed {n} {changed:.1f}")
        else:
            print(f"same {n}")


def _placeholder_target(out_dir, stem):
    """骨架放的占位图（记在 .placeholders.txt 里）里有没有同名的。有就返回它的文件名（story -> story.jpg）"""
    try:
        with open(os.path.join(out_dir, ".placeholders.txt"), encoding="utf-8") as f:
            for line in f:
                name = line.split("\t")[0].strip()
                if name and os.path.splitext(name)[0] == stem:
                    return name
    except OSError:
        pass
    return None


def _fetch_names_first(argv):
    """--names 写在网址前面时（fetch --out assets --names hero,p-1,story u1 u2 u3），argparse 会把后面的网址全当成名字、报"缺 urls"。
    第 10、11 两轮都有人这么写。这里先把 --names 后面"像网址的"挑出来放回网址的位置，--names 挪到最后，两种写法就都能用了"""
    i = argv.index("--names")
    j, names, urls = i + 1, [], []
    while j < len(argv) and not argv[j].startswith("--"):
        (urls if re.match(r"^(https?:)?//|^data:", argv[j], re.I) else names).append(argv[j])
        j += 1
    if not urls:
        return argv
    return argv[:i] + urls + argv[j:] + ["--names"] + names


def _ui_font(size):
    from PIL import ImageFont
    for p in ("msyh.ttc", "msyh.ttf", "simhei.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(p, size)
        except Exception:  # noqa: BLE001
            continue
    return ImageFont.load_default()


def cmd_pair(args):
    """把两张截图左右拼成一张（左边通常是样张 ref.png，右边是自己页面的首屏）。
    Read 工具一次只能好好看一张大图，"和样张并排比"没有这张拼图就只能靠记忆比"""
    from PIL import Image, ImageDraw
    ims = [load_image(p).convert("RGB") for p in (args.left, args.right)]
    h = min(min(im.height for im in ims), args.height)
    ims = [im.resize((max(1, round(im.width * h / im.height)), h), Image.LANCZOS) for im in ims]
    gap, top = 24, 46
    canvas = Image.new("RGB", (ims[0].width + ims[1].width + gap * 3, h + top + gap), (110, 110, 110))
    d = ImageDraw.Draw(canvas)
    labels = [x.strip() for x in args.labels.split(",")] if args.labels else ["样张（完成度的下限）", "我的页面"]
    font = _ui_font(22)
    x = gap
    for im, lab in zip(ims, labels):
        canvas.paste(im, (x, top))
        d.text((x + 6, 10), lab, fill=(255, 255, 255), font=font)
        x += im.width + gap
    canvas.save(args.out)
    print(f"ok  {args.out}  {canvas.width}x{canvas.height}  （左边 {os.path.basename(args.left)}，右边 {os.path.basename(args.right)}）")
    print("  Read 这一张来比：先看整体密度和视觉重心，再看标题的气质、配色克不克制、每个区块是不是都有内容撑着")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("contact", help="把候选图拼成九宫格，一次看完选图"); c.add_argument("urls", nargs="+"); c.add_argument("--out", required=True); c.add_argument("--ratio", default="1:1", help="缩略图先按这个比例裁一遍，比如 16:9、4:5"); c.add_argument("--focus", default="center", help="按比例裁时取哪一段：top / bottom / left / right，或 0.5,0.2")
    c = sub.add_parser("fetch", help="下载图片，文件名是 img1、img2…（接着目录里已有的编号往后排，不覆盖已有的图；--names 可指定名字），输出里打印每个文件对应哪个 URL"); c.add_argument("urls", nargs="+"); c.add_argument("--out", required=True); c.add_argument("--names", nargs="+", help="自定义文件名，逗号或空格分隔都行，个数要和 URL 一样多；例：--names hero,p-1,story")
    c = sub.add_parser("fit", help="裁成目标比例并压缩（默认居中裁，--focus 指定取哪一段）"); c.add_argument("--in", dest="inp", required=True); c.add_argument("--out", required=True); c.add_argument("--w", type=int, default=1600); c.add_argument("--h", type=int, default=0); c.add_argument("--mode", default="cover"); c.add_argument("--q", type=int, default=82); c.add_argument("--focus", default="center", help="裁哪一段：top / bottom / left / right，或 0.5,0.2（横向,纵向；0 贴左、上边，1 贴右、下边，0.5 居中）"); c.add_argument("--data", action="store_true"); c.add_argument("--force", action="store_true", help="长宽比和目标差得很多也照裁")
    c = sub.add_parser("embed", help="把页面里的图片压缩并内嵌成 base64（look.mjs build 会自动调用）"); c.add_argument("--page", required=True); c.add_argument("--max-w", type=int, default=1600); c.add_argument("--q", type=int, default=80); c.add_argument("--keep", action="store_true")
    c = sub.add_parser("placeholder", help="给还没下载的图片放占位图（look.mjs init 会自动调用）"); c.add_argument("--dir", required=True); c.add_argument("--list", required=True, help="文件名:宽x高，逗号分隔")
    c = sub.add_parser("crop", help="先把图的一边或几边切掉（比如一角的机器刻字、顶部的印刷字），再用 fit 裁比例"); c.add_argument("--in", dest="inp", required=True); c.add_argument("--out", required=True); c.add_argument("--left", type=float, default=0.0, help="左边从原图横向的哪儿开始（0 到 1），默认 0"); c.add_argument("--right", type=float, default=1.0, help="右边留到原图横向的哪儿（0 到 1），默认 1。0.75 就是切掉最右边的 25%%；想切掉 6%% 要写 0.94，不是 0.06"); c.add_argument("--top", type=float, default=0.0, help="上边从原图纵向的哪儿开始（0 到 1），默认 0；0.1 就是切掉最上面的 10%%"); c.add_argument("--bottom", type=float, default=1.0); c.add_argument("--cut-left", type=float, default=None, help="切掉左边多少（0 到 1）：0.06 就是切掉最左边的 6%%"); c.add_argument("--cut-right", type=float, default=None, help="切掉右边多少（0 到 1）：0.06 就是切掉最右边的 6%%"); c.add_argument("--cut-top", type=float, default=None, help="切掉上边多少（0 到 1）"); c.add_argument("--cut-bottom", type=float, default=None, help="切掉下边多少（0 到 1）"); c.add_argument("--q", type=int, default=88)
    c = sub.add_parser("tone", help="量每张图的亮度、暖度、饱和度，看同一排的图摆在一起跳不跳"); c.add_argument("images", nargs="+")
    c = sub.add_parser("diffshots", help="比较两个目录里同名的截图，列出变了的（look.mjs run 会自动调用）"); c.add_argument("a", help="上一轮的截图目录"); c.add_argument("b", help="这一轮的截图目录")
    c = sub.add_parser("pair", help="把两张截图左右拼成一张，和样张并排比完成度"); c.add_argument("left"); c.add_argument("right"); c.add_argument("--out", required=True); c.add_argument("--labels", default="", help="两张图上方的标签，逗号分隔；不给就是「样张」「我的页面」"); c.add_argument("--height", type=int, default=900, help="两张图统一缩到这么高")
    argv = sys.argv[1:]
    if "fetch" in argv and "--names" in argv:
        argv = _fetch_names_first(argv)
    args = ap.parse_args(argv)
    try:
        from PIL import Image  # noqa: F401
    except Exception:  # noqa: BLE001
        sys.exit("[imgtool] 缺少 Pillow：python3 -m pip install pillow（Windows 上把 python3 换成 py -3）")
    {"contact": cmd_contact, "fetch": cmd_fetch, "fit": cmd_fit, "embed": cmd_embed, "placeholder": cmd_placeholder, "crop": cmd_crop, "tone": cmd_tone, "pair": cmd_pair, "diffshots": cmd_diffshots}[args.cmd](args)


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    main()
