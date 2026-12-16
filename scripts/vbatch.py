#!/usr/bin/env python3
"""vbatch.py — 批量跑视觉裁判：对一组配对目录并发调用 vjudge.py（两两盲评按 AB / BA 两种顺序，单页挑刺按 1 / 2 两个槽位）。
接口有并发限制，撞上限流（1302）会直接失败；所以这里会多跑几遍，直到全部产出或跑满轮数。

用法: python3 vbatch.py --dir <配对根目录> [--orders AB,BA] [--workers 3] [--model glm-5.4] [--tag g5]
                       [--only id前缀,...] [--prompt-suffix judge|critic] [--blocked] [--passes 8]
"""
import argparse
import concurrent.futures as cf
import os
import subprocess
import sys
import time


def collect(args):
    jobs = []
    for pid in sorted(os.listdir(args.dir)):
        pdir = os.path.join(args.dir, pid)
        if not os.path.isdir(pdir) or pid.startswith("_"):
            continue
        if args.only and not any(pid.startswith(o) for o in args.only.split(",")):
            continue
        for order in args.orders.split(","):
            prompt = os.path.join(pdir, f"{args.prompt_suffix}-{order}.md")
            out = os.path.join(pdir, f"vjudge-{args.tag}-{order}.json")
            if not os.path.exists(prompt) or os.path.exists(out):
                continue
            jobs.append((pid, order, prompt, out))
    return jobs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--orders", default="AB,BA")
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--model", default="glm-5.4")
    ap.add_argument("--tag", default="g5")
    ap.add_argument("--only", default="")
    ap.add_argument("--prompt-suffix", default="judge")
    ap.add_argument("--blocked", action="store_true", help="透传给 vjudge.py：两两比较时先给完 A 再给完 B（对照交错给图）")
    ap.add_argument("--passes", type=int, default=8, help="最多跑几遍（每遍只补没产出的）")
    ap.add_argument("--timeout", type=int, default=300, help="单次请求超时（秒）")
    args = ap.parse_args()
    here = os.path.dirname(os.path.abspath(__file__))

    def run(job):
        pid, order, prompt, out = job
        t0 = time.time()
        cmd = [sys.executable, os.path.join(here, "vjudge.py"), "--prompt", prompt, "--out", out, "--model", args.model,
               "--retries", "1", "--timeout", str(args.timeout)]
        if args.blocked:
            cmd.append("--blocked")
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        line = (r.stdout.strip().splitlines() or [""])[-1]
        err = ""
        if r.returncode:
            err = (r.stderr.strip().splitlines() or [""])[-1][:110]
        print(f"[{time.time() - t0:4.0f}s] {pid} {order} rc={r.returncode} {line[:120]}{(' ERR: ' + err) if err else ''}", flush=True)
        return r.returncode

    for n in range(1, args.passes + 1):
        jobs = collect(args)
        if not jobs:
            break
        print(f"第 {n} 遍：{len(jobs)} 个裁判任务，并发 {args.workers}", flush=True)
        with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
            list(ex.map(run, jobs))
        time.sleep(15)
    left = collect(args)
    done = sum(1 for pid in os.listdir(args.dir) if os.path.isdir(os.path.join(args.dir, pid)) and not pid.startswith("_")
               for order in args.orders.split(",") if os.path.exists(os.path.join(args.dir, pid, f"vjudge-{args.tag}-{order}.json")))
    print(f"完成：成功 {done}，未产出 {len(left)}", flush=True)
    sys.exit(1 if left else 0)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
