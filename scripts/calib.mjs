#!/usr/bin/env node
// calib.mjs — 裁判校准的数据准备：对每个页面的每个"有效变体"做一次盲化配对（原稿 vs 变体），
// 并生成三套提示词：两两盲评（AB / BA 两种顺序）与单页挑刺（原稿一份、变体一份，彼此独立）。
// 校准回答的问题是：往页面里注入一种已知的"丑"，裁判能不能看出来；原稿没动时它会不会乱报。
//
// 用法: node calib.mjs --pages <pages.json> --deg <perturb 输出根目录> --out <配对根目录> [--only id,id] [--set compact] [--jobs 3]
// pages.json: [{ "id": "raw-t05", "html": "runs/baseline/raw/t05.html", "brief": "需求原文" }]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const pagesFile = get('pages');
const deg = path.resolve(get('deg', 'judge/work/deg'));
const out = path.resolve(get('out', 'judge/calib'));
const only = get('only') ? get('only').split(',').map((s) => s.trim()) : null;
const set = get('set', 'compact');
const jobs = Number(get('jobs', 3));
if (!pagesFile) { console.error('usage: node calib.mjs --pages <pages.json> --deg <dir> --out <dir>'); process.exit(2); }

const pages = JSON.parse(fs.readFileSync(pagesFile, 'utf8')).filter((p) => !only || only.includes(p.id));
const tasks = [];
for (const p of pages) {
  const vf = path.join(deg, p.id, 'validity.json');
  if (!fs.existsSync(vf)) { console.error(`跳过 ${p.id}: 没有 ${vf}`); continue; }
  for (const v of JSON.parse(fs.readFileSync(vf, 'utf8'))) {
    if (!v.valid || !fs.existsSync(v.path)) continue;
    const id = `${p.id}__${v.name}`;
    if (fs.existsSync(path.join(out, id, 'critic-2.md'))) continue;
    tasks.push({ id, p, v });
  }
}
console.log(`${tasks.length} 个配对待生成（${pages.length} 个页面），并发 ${jobs}`);

const run = (args) => new Promise((resolve) => {
  const c = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let o = '';
  c.stdout.on('data', (d) => (o += d));
  c.stderr.on('data', (d) => (o += d));
  c.on('close', (code) => resolve({ code, o }));
});

let next = 0;
async function worker() {
  while (next < tasks.length) {
    const t = tasks[next++];
    const dir = path.join(out, t.id);
    let r = await run([path.join(here, 'pair.mjs'), '--out', out, '--id', t.id, '--left', path.resolve(t.p.html), '--right', t.v.path, '--brief', t.p.brief || '', '--set', set]);
    if (r.code === 0 || fs.existsSync(path.join(dir, 'bundle.json'))) {
      const m = await run([path.join(here, 'mkjudge.mjs'), dir]);
      r = { code: m.code, o: (r.o + m.o) };
    }
    console.log(`[${next}/${tasks.length}] ${t.id} rc=${r.code} ${r.o.trim().split('\n').filter(Boolean).slice(-1)[0] || ''}`);
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, worker));
console.log('配对生成完毕 -> ' + out);
