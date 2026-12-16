#!/usr/bin/env node
// unblind-calib.mjs — 裁判校准揭晓：把盲评结果还原成"原稿 vs 变体"，回答三个问题：
//   1) 两两盲评：往页面里注入一种已知的丑，裁判有没有选原稿？换序后结论稳不稳？偏不偏向先看到的那边？
//   2) 单页挑刺：注入的缺陷，对应的检查项有没有被标"有"？原稿（没注入）时这一项会不会乱报？
//   3) 按缺陷类型、按页面分别统计。
//
// 用法: node unblind-calib.mjs --dir judge/calib2 --pages judge/calib-pages.json [--tags fx,fc] [--verbose]
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const root = path.resolve(get('dir', 'judge/calib2'));
const pages = JSON.parse(fs.readFileSync(get('pages', 'judge/calib-pages.json'), 'utf8'));
const verbose = argv.includes('--verbose');
const onlyTags = get('tags', '') ? get('tags', '').split(',') : null;
const norm = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
const map = {};
for (const line of fs.readFileSync(path.join(root, '_map.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  map[m.id] = m;
}
// 注入的缺陷 → 单页挑刺里应当被标"有"的检查项
const EXPECT = { 'd1-systemfont': ['字体单调'], 'd2-lowcontrast': ['对比度不足'], 'd3-noimages': ['图片问题', '空旷'], 'd4-squish': ['拥挤'], 'd5-sizesoup': ['字号层级混乱'], 'd6-misalign': ['对齐错乱'], 'd7-gray': ['配色问题'], 'd8-tiny': ['文字过小'] };
const TYPES = Object.keys(EXPECT);
const normW = (w) => { const s = String(w || '').trim(); if (/^A/i.test(s)) return 'A'; if (/^B/i.test(s)) return 'B'; return 'tie'; };
const flagScore = (v) => { const s = String(v || '').trim(); return s.startsWith('有') ? 1 : s.startsWith('不确定') ? 0.5 : 0; };
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');
const r1 = (x) => Math.round(x * 10) / 10;

const pair = {}; // tag -> type -> {hit, miss, tie, flip, half, n}
const single = {}; // tag -> type -> {vSum, vN, oSum, oN}
const byPage = {}; // tag -> page -> {hit, n}
const posBias = {}; // tag -> {first, second}
const notes = [];
const overallDist = {}; // tag -> {orig: {}, variant: {}}
for (const id of Object.keys(map).sort()) {
  const dir = path.join(root, id);
  if (!fs.existsSync(dir)) continue;
  const [page, variant] = id.split('__');
  const type = TYPES.find((t) => variant.startsWith(t)) || variant;
  const pg = pages.find((p) => p.id === page);
  const aIsOrig = pg && norm(map[id].A) === norm(pg.html);
  const sideOfSlot = (order, slot) => { // 返回 'orig' | 'variant'。两两：AB 时 A 在前；单页：1 = A，2 = B
    const isA = slot === 'A';
    return isA === aIsOrig ? 'orig' : 'variant';
  };
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^(vjudge|result)-(.+?)-(AB|BA|1|2)\.json$/);
    if (!m) continue;
    const tag = m[2];
    if (onlyTags && !onlyTags.includes(tag)) continue;
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const parsed = data.parsed || data;
    if (m[3] === 'AB' || m[3] === 'BA') {
      if (!parsed.verdict) continue;
      const w = normW(parsed.verdict.winner);
      const isSingle = m[3] === '1' || m[3] === '2';
      void isSingle;
      const b = (pair[tag] = pair[tag] || {})[type] || (pair[tag][type] = { hit: 0, miss: 0, tie: 0, flip: 0, half: 0, n: 0, seen: {} });
      (b.seen[id] = b.seen[id] || {})[m[3]] = w;
      if (w !== 'tie') { const firstWins = (m[3] === 'AB' && w === 'A') || (m[3] === 'BA' && w === 'B'); const pb = (posBias[tag] = posBias[tag] || { first: 0, second: 0 }); if (firstWins) pb.first++; else pb.second++; }
    } else {
      const slot = m[3] === '1' ? 'A' : 'B';
      const which = sideOfSlot(m[3], slot);
      const checks = parsed.checks || {};
      const sc = EXPECT[type] ? Math.max(...EXPECT[type].map((k) => flagScore(checks[k]))) : 0;
      const s = (single[tag] = single[tag] || {})[type] || (single[tag][type] = { vSum: 0, vN: 0, oSum: 0, oN: 0, ov: {} });
      const dist = (overallDist[tag] = overallDist[tag] || { orig: {}, variant: {} });
      dist[which][parsed.overall || '?'] = (dist[which][parsed.overall || '?'] || 0) + 1;
      if (which === 'variant') { s.vSum += sc; s.vN++; } else { s.oSum += sc; s.oN++; }
      if (verbose && which === 'variant' && sc < 1) notes.push(`  漏标 ${tag} ${id}: ${EXPECT[type].map((k) => k + '=' + (checks[k] || '缺')).join('；')}`);
    }
  }
}
// 两两：合并两种顺序
for (const [tag, types] of Object.entries(pair)) {
  for (const [type, b] of Object.entries(types)) {
    for (const [id, o] of Object.entries(b.seen)) {
      if (!o.AB || !o.BA) continue;
      const page = id.split('__')[0];
      const toSide = (order, w) => { const isA = order === 'AB' ? w === 'A' : w === 'B'; const pg = pages.find((p) => p.id === page); const aIsOrig = norm(map[id].A) === norm(pg.html); return isA === aIsOrig ? 'orig' : 'variant'; };
      const x = toSide('AB', o.AB), y = toSide('BA', o.BA);
      b.n++;
      if (x === y && x === 'orig') { b.hit++; const p = (byPage[tag] = byPage[tag] || {})[page] || (byPage[tag][page] = { hit: 0, n: 0 }); p.hit++; p.n++; }
      else if (x === y && x === 'variant') b.miss++;
      else if (x === y && x === 'tie') b.tie++;
      else if (x === 'tie' || y === 'tie') b.half++;
      else b.flip++;
      if (verbose && !(x === y && x === 'orig')) notes.push(`  ${x === y && x === 'variant' ? '选了变体' : x !== y && x !== 'tie' && y !== 'tie' ? '换序翻转' : '没分出'} ${tag} ${id}: AB→${x} BA→${y}`);
    }
  }
}
console.log(`\n校准揭晓  ${root}  （共 ${Object.keys(map).length} 组：原稿 vs 注入缺陷的变体，A/B 随机、文件名中性）\n`);
for (const [tag, types] of Object.entries(pair)) {
  console.log(`【两两盲评】裁判 = ${tag}`);
  let H = 0, N = 0, F = 0, M = 0, T = 0, HF = 0;
  for (const type of TYPES) {
    const b = types[type]; if (!b || !b.n) continue;
    H += b.hit; N += b.n; F += b.flip; M += b.miss; T += b.tie; HF += b.half;
    console.log(`  ${type.padEnd(16)} 察觉 ${String(b.hit).padStart(2)}  选了变体 ${String(b.miss).padStart(2)}  平 ${String(b.tie).padStart(2)}  半 ${String(b.half).padStart(2)}  换序翻转 ${String(b.flip).padStart(2)}  / ${String(b.n).padStart(2)}  → 察觉率 ${pct(b.hit, b.n)}`);
  }
  const pb = posBias[tag] || { first: 0, second: 0 };
  console.log(`  合计：察觉 ${H}/${N}（${pct(H, N)}）  选了变体 ${M}  平 ${T}  换序翻转 ${F}（${pct(F, N)}）  | 位置偏差：选先出现的 ${pb.first} 次，选后出现的 ${pb.second} 次`);
  if (byPage[tag]) console.log('  按页面：' + Object.entries(byPage[tag]).map(([p, b]) => `${p} ${b.hit}/${b.n}`).join('，'));
  console.log('');
}
for (const [tag, types] of Object.entries(single)) {
  console.log(`【单页挑刺】裁判 = ${tag}`);
  let vS = 0, vN = 0, oS = 0, oN = 0;
  for (const type of TYPES) {
    const s = types[type]; if (!s || !s.vN) continue;
    vS += s.vSum; vN += s.vN; oS += s.oSum; oN += s.oN;
    console.log(`  ${type.padEnd(16)} 注入后标"有" ${pct(s.vSum, s.vN).padStart(4)}（n=${String(s.vN).padStart(2)}）   原稿也标"有" ${pct(s.oSum, s.oN).padStart(4)}（n=${s.oN}）   → 净察觉 ${r1(s.vSum / s.vN * 100 - (s.oN ? s.oSum / s.oN * 100 : 0))} 个百分点`);
  }
  console.log(`  合计：注入后标"有" ${pct(vS, vN)}（n=${vN}）  原稿误报 ${pct(oS, oN)}（n=${oN}）`);
  const d = overallDist[tag] || { orig: {}, variant: {} };
  const fmt = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('，');
  console.log(`  总体结论分布 —— 原稿：${fmt(d.orig)}；变体：${fmt(d.variant)}\n`);
}
if (notes.length) { console.log('明细：'); for (const n of notes) console.log(n); }
