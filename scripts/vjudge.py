# -*- coding: utf-8 -*-
"""vjudge.py — 无状态视觉裁判：把一份裁判提示词（含图片清单）连同截图直接发给视觉模型，拿回 JSON。

和子 agent 裁判的区别：这里是全新上下文、固定提示词、可批量、可换序，适合做大量成对比较。
凭证复用环境变量 ZAI_API_KEY（与本机 glm-vision skill 相同的调用方式），脚本不打印、不保存密钥。

用法:
    python3 vjudge.py --prompt <judge-AB.md> --out <result.json> [--model glm-5.3-flash] [--max-tokens 6000]
"""
import argparse
import base64
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

API_URL = "https://api.z.ai/api/anthropic/v1/messages"


def image_block(path, jpeg=True):
    """截图转成 JPEG(q86) 再上传：体积约为 PNG 的 1/4~1/6，十几张图时上传与推理都快很多。"""
    if jpeg:
        from PIL import Image
        im = Image.open(path).convert("RGB")
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=86, optimize=True)
        return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": base64.b64encode(buf.getvalue()).decode()}}
    with open(path, "rb") as f:
        data = base64.b64encode(f.read()).decode()
    return {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": data}}


def parse_prompt(text):
    """把提示词拆成：开头说明 / A 图清单 / B 图清单 / 评审指令。"""
    lines = text.split("\n")
    # 单页挑刺提示词没有 A、B，只有一段"截图（共 N 张）："清单，此时 b_imgs 为空
    first_idx = next(i for i, l in enumerate(lines) if l.startswith("【第一步"))
    a_idx = next((i for i, l in enumerate(lines) if l.startswith("A（共")), None)
    if a_idx is None:
        a_idx = next(i for i, l in enumerate(lines) if l.startswith("截图（共"))
        b_idx = first_idx
    else:
        b_idx = next(i for i, l in enumerate(lines) if l.startswith("B（共"))

    def is_img(l):
        m = re.match(r"^- (.+\.png)\s*$", l)
        return m.group(1) if m else None

    header = "\n".join(lines[:a_idx]).strip()
    a_imgs = [p for l in lines[a_idx + 1:b_idx] if (p := is_img(l))]
    b_imgs = [p for l in lines[b_idx + 1:first_idx] if (p := is_img(l))]
    rest = "\n".join(lines[first_idx:]).strip()
    return header, a_imgs, b_imgs, rest


def scan(t):
    """扫描 JSON 文本，返回 (未闭合的容器栈, 是否停在字符串内, 最外层完整闭合的位置+1)。"""
    stack, in_str, esc, last_good = [], False, False, 0
    for i, ch in enumerate(t):
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            stack.append(ch)
        elif ch in "}]":
            if stack:
                stack.pop()
                if not stack:
                    last_good = i + 1
    return stack, in_str, last_good


def _clean(t):
    """去掉尾逗号。"""
    return re.sub(r",\s*([}\]])", r"\1", t)


def repair_json(text):
    """修正常见的模型输出小毛病：代码围栏、前后多余文字、尾逗号、输出被截断。"""
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*", "", t)
    t = re.sub(r"\s*```$", "", t)
    s = t.find("{")
    if s < 0:
        raise ValueError("没有找到 JSON 对象")
    t = t[s:]
    stack, in_str, last_good = scan(t)
    if last_good:
        # 最外层有闭合：截到最后一个完整对象
        return json.loads(_clean(t[:last_good]))
    if not stack:
        raise ValueError("JSON 结构不完整")
    # 输出被截断：逐字符走一遍，记下最后一个"完整的值"结束的位置
    stack, in_str, esc, safe = [], False, False, None
    i, n = 0, len(t)
    while i < n:
        ch = t[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
                k = i + 1
                while k < n and t[k] in " \t\r\n":
                    k += 1
                # 后面紧跟冒号说明这是个键，还不能截
                if not (k < n and t[k] == ":"):
                    safe = i + 1
            i += 1
            continue
        if ch == '"':
            in_str = True
            i += 1
            continue
        if ch in "{[":
            stack.append(ch)
            i += 1
            continue
        if ch in "}]":
            if stack:
                stack.pop()
            safe = i + 1
            i += 1
            continue
        j = i
        while j < n and t[j] not in ',}] \t\r\n':
            j += 1
        if j > i:
            lit = t[i:j]
            if re.fullmatch(r"-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null", lit):
                safe = j
            i = j
            continue
        i += 1
    if safe is None:
        raise ValueError("没有可恢复的完整片段")
    body = t[:safe].rstrip().rstrip(",")
    stack, in_str, _ = scan(body)
    if in_str:
        raise ValueError("截断位置落在字符串里")
    closer = {"{": "}", "[": "]"}
    body += "".join(closer[c] for c in reversed(stack))
    return json.loads(_clean(body))
    return json.loads(t)


def extract_json(text):
    try:
        return json.loads(text.strip())
    except Exception:  # noqa: BLE001
        pass
    try:
        return repair_json(text)
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"输出不是合法 JSON（{e}）：" + text[-400:])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", default="glm-5.3-flash")
    ap.add_argument("--max-tokens", type=int, default=6000)
    ap.add_argument("--timeout", type=int, default=900)
    ap.add_argument("--retries", type=int, default=3)
    ap.add_argument("--think", action="store_true", help="开启模型自带的 thinking（默认关闭，直接出结论）")
    ap.add_argument("--png", action="store_true", help="不压缩，原样上传 PNG")
    ap.add_argument("--interleave", dest="interleave", action="store_true", help="两两比较时同一位置的截图交错给出（默认）")
    ap.add_argument("--blocked", dest="interleave", action="store_false", help="两两比较时先给完 A 再给完 B")
    ap.set_defaults(interleave=True)
    args = ap.parse_args()
    key = os.environ.get("ZAI_API_KEY")
    if not key:
        sys.exit("错误: 环境变量 ZAI_API_KEY 未设置")
    with open(args.prompt, "r", encoding="utf-8") as f:
        header, a_imgs, b_imgs, rest = parse_prompt(f.read())
    for p in a_imgs + b_imgs:
        if not os.path.isfile(p):
            sys.exit("错误: 图片不存在 " + p)
    content = [{"type": "text", "text": header}]
    if not b_imgs:
        content.append({"type": "text", "text": "下面依次是这个页面的全部截图（桌面首屏、往下逐屏、移动端首屏）。"})
        content += [image_block(p, not args.png) for p in a_imgs]
        content.append({"type": "text", "text": "以上是全部截图。\n\n" + rest})
    elif args.interleave and len(a_imgs) == len(b_imgs):
        # 成对交错：A 第 1 张、B 第 1 张、A 第 2 张、B 第 2 张……同一位置的两张挨着，方便逐屏对照
        content.append({"type": "text", "text": "下面按位置成对给出截图：A 的第 i 张，然后是 B 的第 i 张。"})
        for i, (pa, pb) in enumerate(zip(a_imgs, b_imgs), 1):
            content.append({"type": "text", "text": f"第 {i} 个位置 —— A："})
            content.append(image_block(pa, not args.png))
            content.append({"type": "text", "text": f"第 {i} 个位置 —— B："})
            content.append(image_block(pb, not args.png))
        content.append({"type": "text", "text": "以上是全部截图。\n\n" + rest})
    else:
        # 分块：先给完 A 再给完 B
        content.append({"type": "text", "text": "下面依次是 A 的全部截图。"})
        content += [image_block(p, not args.png) for p in a_imgs]
        content.append({"type": "text", "text": "以上是 A 的全部截图。下面依次是 B 的全部截图。"})
        content += [image_block(p, not args.png) for p in b_imgs]
        content.append({"type": "text", "text": "以上是 B 的全部截图。\n\n" + rest})
    body = {"model": args.model, "max_tokens": args.max_tokens, "temperature": 0.2, "messages": [{"role": "user", "content": content}]}
    if not args.think:
        body["thinking"] = {"type": "disabled"}
    last = None
    for attempt in range(args.retries):
        t0 = time.time()
        try:
            req = urllib.request.Request(
                API_URL,
                data=json.dumps(body).encode(),
                headers={"content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01"},
            )
            with urllib.request.urlopen(req, timeout=args.timeout) as resp:
                out = json.loads(resp.read().decode())
            text = "".join(b.get("text", "") for b in out.get("content", []) if b.get("type") == "text")
            usage = out.get("usage", {})
            try:
                parsed = extract_json(text)
            except ValueError as e:
                last = e
                with open(args.out + ".raw.txt", "w", encoding="utf-8") as f:
                    f.write(text)
                continue
            result = {"judge": args.model, "prompt": os.path.basename(args.prompt), "images": [len(a_imgs), len(b_imgs)], "latency_s": round(time.time() - t0, 1), "usage": usage, "parsed": parsed, "raw": text}
            with open(args.out, "w", encoding="utf-8") as f:
                json.dump(result, f, ensure_ascii=False, indent=1)
            v = parsed.get("verdict", {}) or {}
            print(f"[vjudge:{args.model}] {os.path.basename(args.prompt)} -> winner={v.get('winner')} margin={v.get('margin')} conf={v.get('confidence')} flaws={parsed.get('flawCount')} {result['latency_s']}s")
            return 0
        except urllib.error.HTTPError as e:
            last = RuntimeError(f"HTTP {e.code}: {e.read().decode('utf-8', 'ignore')[:300]}")
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(2 + attempt * 3)
    sys.exit(f"vjudge 失败: {last}")


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    sys.exit(main())
