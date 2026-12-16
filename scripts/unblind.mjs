#!/usr/bin/env node
// unblind.mjs — 揭晓盲评结果：把各裁判在各顺序下给出的 A/B 结论还原成"左（原稿）/右（对照）"，并统计一致性。
// 裁判只看到中性的 A/B，映射在 _map.jsonl 里；这个脚本只在揭晓时运行。
//
// 用法: node unblind.mjs --dir <配对根目录> [--left 原稿] [--right 对照] [--by <前缀>]
// 识别的结果文件（放在每个配对目录里）：
//   result-<裁判名>-AB.json / result-<裁判名>-BA.json   内容为裁判输出的 JSON 本体（子 agent 写入）
//   vjudge-<模型>-AB.json / vjudge-<模型>-BA.json      vjudge.py 的输出（取 parsed）
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const root = path.resolve(get('dir', 'judge'));
const L = get('left', '原稿');
const R = get('right', '对照');
const by = get('by', '');
if (!fs.existsSync(path.join(root, '_map.jsonl'))) { console.error('no _map.jsonl under ' + root); process.exit(2); }
const map = {};
for (const line of fs.readFileSync(path.join(root, '_map.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  map[m.id] = m;
}
const norm = (w) => {
  const s = String(w || '').trim();
  if (/^A$/i.test(s) || /^A[\s：:]/.test(s)) return 'A';
  if (/^B$/i.test(s) || /^B[\s：:]/.test(s)) return 'B';
  return 'tie';
};
const side = (winner, order) => {
  const w = norm(winner);
  if (w === 'tie') return 'tie';
  const firstIsLeft = order === 'AB';
  return (w === 'A') === firstIsLeft ? 'L' : 'R';
};
const rows = [];
const stats = {}; // judge -> {pairs, L, R, tie, inconsistent, bothL, bothR}
for (const id of Object.keys(map).sort()) {
  const dir = path.join(root, id);
  if (!fs.existsSync(dir)) continue;
  const files = fs.readdirSync(dir).filter((f) => /^(result|vjudge)-.*-(AB|BA)\.json$/.test(f));
  if (!files.length) continue;
  const byJudge = {};
  for (const f of files) {
    const m = f.match(/^(result|vjudge)-(.+)-(AB|BA)\.json$/);
    const judge = (m[1] === 'vjudge' ? 'api:' : '') + m[2];
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const parsed = data.parsed || data;
    const verdict = parsed.verdict || {};
    const s = side(verdict.winner, m[3]);
    const fc = parsed.flawCount || {};
    const flaws = m[3] === 'AB' ? { L: fc.A, R: fc.B } : { L: fc.B, R: fc.A };
    (byJudge[judge] = byJudge[judge] || {})[m[3]] = { s, margin: verdict.margin, conf: verdict.confidence, flaws, key: parsed.keyDifference || '', reasons: (verdict.reasons || []).join(' / ') };
  }
  for (const [judge, o] of Object.entries(byJudge)) {
    const ab = o.AB ? o.AB.s : '-', ba = o.BA ? o.BA.s : '-';
    let final = '-';
    if (ab === '-' || ba === '-') final = ab !== '-' ? ab : ba;
    else if (ab === ba) final = ab;
    else final = 'X'; // 换序后翻转 = 位置偏差
    rows.push({ id, judge, ab, ba, final, key: (o.AB || o.BA).key.slice(0, 70) });
    const st = (stats[judge] = stats[judge] || { pairs: 0, L: 0, R: 0, tie: 0, X: 0, single: 0 });
    st.pairs++;
    if (final === 'X') st.X++; else if (final === 'L') st.L++; else if (final === 'R') st.R++; else if (final === 'tie') st.tie++; else st.single++;
  }
}
const name = (s) => (s === 'L' ? L : s === 'R' ? R : s === 'X' ? '翻转' : s === 'tie' ? '平' : s);
console.log(`\n配对根目录: ${root}   （${L}=左，${R}=右；AB/BA 两列是各顺序下谁赢；翻转=换序后结论相反）\n`);
for (const r of rows) console.log(`${r.id.padEnd(22)} ${r.judge.padEnd(14)} AB:${name(r.ab).padEnd(4)} BA:${name(r.ba).padEnd(4)} => ${name(r.final).padEnd(4)} ${r.key}`);
console.log('\n按裁判汇总（仅统计两种顺序都跑过的配对；有效结论 = 换序一致）');
for (const [judge, st] of Object.entries(stats)) {
  const both = st.pairs - st.single;
  const valid = st.L + st.R + st.tie;
  console.log(`${judge.padEnd(14)} 配对 ${String(st.pairs).padStart(2)}  ${L}胜 ${String(st.L).padStart(2)}  ${R}胜 ${String(st.R).padStart(2)}  平 ${String(st.tie).padStart(2)}  翻转 ${String(st.X).padStart(2)}  → ${L}胜率 ${(valid ? ((st.L / valid) * 100).toFixed(0) : '-')}%  换序一致率 ${(both ? (((valid) / both) * 100).toFixed(0) : '-')}%`);
}
// 按变体类型汇总（任一裁判）
const byType = {};
for (const r of rows) {
  if (r.judge.startsWith('api:') && by && !r.judge.includes(by)) continue;
  const t = r.id.replace(/^[^-]+-/, '');
  const b = (byType[t] = byType[t] || { L: 0, R: 0, tie: 0, X: 0 });
  b[r.final === 'L' ? 'L' : r.final === 'R' ? 'R' : r.final === 'tie' ? 'tie' : r.final === 'X' ? 'X' : 'L']++;
}
console.log('\n按变体类型（所有裁判合计）');
for (const [t, b] of Object.entries(byType)) {
  const valid = b.L + b.R + b.tie;
  console.log(`${t.padEnd(16)} 察觉 ${String(b.L).padStart(2)}  漏判 ${String(b.R).padStart(2)}  平 ${String(b.tie).padStart(2)}  翻转 ${String(b.X).padStart(2)}  → 察觉率 ${(valid ? ((b.L / valid) * 100).toFixed(0) : '-')}%`);
}
