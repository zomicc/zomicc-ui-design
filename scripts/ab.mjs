#!/usr/bin/env node
// ab.mjs — 改前/改后盲评一条龙：盲化配对 → 生成裁判提示词 → 无状态接口裁判（AB、BA 各一次）→ 揭晓。
//
// 解决的问题："我改了半天，到底有没有更好？" 让生成者自己说不可靠（对自己的作品偏宽容）。
// 这里把新旧两版随机标成 A、B，截图存成中性文件名，交给一个不知情的模型按"先逐屏找差异再裁决"比较，
// 再把 A、B 顺序对调复评一次。两序结论一致才算数。
//
// 用法: node ab.mjs <旧.html> <新.html> [--brief "需求原文"] [--model glm-5.3-flash] [--set compact|std|full] [--out <目录>]
// 环境: 需要 ZAI_API_KEY（和 glm-vision skill 用的同一个）。没有的话会打印"用子 agent 评审"的做法。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const files = argv.filter((a, i) => /\.html?$/i.test(a) && !(i > 0 && argv[i - 1].startsWith('--')));
if (files.length < 2) { console.error('usage: node ab.mjs <旧.html> <新.html> [--brief "..."] [--model glm-5.3-flash]'); process.exit(2); }
const [oldFile, newFile] = files.map((f) => path.resolve(f));
const model = get('model', 'glm-5.3-flash');
const id = 'ab-' + Date.now().toString(36);
const out = path.resolve(get('out', path.join(path.dirname(newFile), '_ab')));
const root = path.join(out, id);
const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
const py = () => (process.platform === 'win32' ? 'py' : 'python3');

console.log(`[ab] 1/4 盲化配对（截图，随机决定谁是 A）…`);
let r = run(process.execPath, [path.join(here, 'pair.mjs'), '--out', out, '--id', id, '--left', oldFile, '--right', newFile, '--brief', get('brief', ''), '--set', get('set', 'compact')]);
if (r.status !== 0) { console.error('[ab] 截图失败：' + (r.stderr || r.stdout).slice(-600)); process.exit(1); }
console.log(r.stdout.trim());

console.log('[ab] 2/4 生成裁判提示词…');
r = run(process.execPath, [path.join(here, 'mkjudge.mjs'), root]);
if (r.status !== 0) { console.error('[ab] 生成提示词失败：' + (r.stderr || r.stdout).slice(-600)); process.exit(1); }

console.log(`[ab] 3/4 裁判（${model}，AB 与 BA 各一次）…`);
if (!process.env.ZAI_API_KEY) {
  console.log('[ab] 没有设置 ZAI_API_KEY，接口裁判跳过。改用子 agent 评审：');
  console.log(`  让两个互不相干的子 agent 分别 Read 并严格执行下面两个文件，各把 JSON 结果写到同目录的 result-agent-AB.json / result-agent-BA.json：`);
  console.log('  ' + path.join(root, 'judge-AB.md'));
  console.log('  ' + path.join(root, 'judge-BA.md'));
  console.log(`  然后揭晓：node "${path.join(here, 'unblind.mjs')}" --dir "${out}" --left 旧版 --right 新版`);
  process.exit(3);
}
for (const order of ['AB', 'BA']) {
  r = run(py(), ['-3', path.join(here, 'vjudge.py'), '--prompt', path.join(root, `judge-${order}.md`), '--out', path.join(root, `vjudge-api-${order}.json`), '--model', model, '--retries', '3', '--timeout', '300']);
  if (r.status !== 0) { console.error(`[ab] ${order} 裁判失败：` + (r.stderr || r.stdout).slice(-400)); process.exit(1); }
}

console.log('[ab] 4/4 揭晓…\n');
const map = fs.readFileSync(path.join(out, '_map.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === id);
const aIsNew = path.resolve(map.A) === newFile;
const norm = (w) => { const s = String(w || '').trim(); return /^A/i.test(s) ? 'A' : /^B/i.test(s) ? 'B' : 'tie'; };
const res = {};
for (const order of ['AB', 'BA']) {
  const d = JSON.parse(fs.readFileSync(path.join(root, `vjudge-api-${order}.json`), 'utf8')).parsed;
  const w = norm(d.verdict && d.verdict.winner);
  // A 在前时选 A 就是选先出现的；换算成"旧 / 新"
  const pickA = (order === 'AB') === (w === 'A');
  const side = w === 'tie' ? 'tie' : (pickA === aIsNew ? 'new' : 'old');
  res[order] = { side, margin: d.verdict.margin || '', conf: d.verdict.confidence || '', reasons: (d.verdict.reasons || []).filter(Boolean), fixes: (d.topFixes || {})[w === 'A' ? 'A' : 'B'] || [], key: d.keyDifference || '' };
}
const name = (s) => (s === 'new' ? '新版' : s === 'old' ? '旧版' : '相当');
const both = (s) => res.AB.side === s && res.BA.side === s;
const verdict = both('new') ? '[通过] 两序一致：新版更好' : both('old') ? '[退回] 两序一致：新版更差' : both('tie') ? '[相当] 两序一致：看不出差别' : (res.AB.side === 'tie' || res.BA.side === 'tie') ? '[弱信号] 一序有高低、一序平局' : '[不可靠] 换序翻转：两版差距在裁判的噪声范围内';
console.log(`${verdict}（AB：${name(res.AB.side)}${res.AB.margin ? '，' + res.AB.margin : ''}；BA：${name(res.BA.side)}${res.BA.margin ? '，' + res.BA.margin : ''}）`);
console.log(`裁判=${model}  截图集=${get('set', 'compact')}  明细目录=${root}\n`);
console.log('关键差异：' + (res.AB.key || res.BA.key));
for (const o of ['AB', 'BA']) for (const x of res[o].reasons) console.log(`  理由（${o}）：${x}`);
// 新版最该改的几处：两序都提到的是硬信号
const all = [...res.AB.fixes, ...res.BA.fixes].filter((f) => f && f.what);
console.log('\n新版最该改的地方（来自裁判）：');
if (!all.length) console.log('  （裁判没有给出修改建议）');
for (const f of all.slice(0, 6)) console.log(`  - ${f.where || ''}：${f.what}${f.fix ? ' → ' + f.fix : ''}`);
console.log('\n怎么用这个结论：[通过] 才算真的变好；[退回] 就别交付，在旧版基础上重改；[不可靠] 和 [弱信号] 说明改动太小或裁判拿不准，自己并排看图定夺。');
if (verdict.startsWith('[退回]')) process.exit(1);
