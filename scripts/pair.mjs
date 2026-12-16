#!/usr/bin/env node
// pair.mjs — 给两个页面做"盲化配对"：随机决定谁当 A 谁当 B，各自截图到中性的 A/ B 目录，映射另存到裁判看不到的地方。
//
// 用法:
//   node pair.mjs --out <dir> --id <pairId> --left <html> --right <html> [--brief "需求原文"] [--set compact|std|full]
//
// --set（每侧看哪些屏；两侧只保留"位置一一对应"的截图，页高不同时取交集）：
//   compact  桌面首屏 + 桌面第 2、3 屏 + 移动首屏            （每侧最多 4 张，校准裁判用，省 token）
//   std      桌面首屏 + 桌面第 2~4 屏 + 移动首屏 + 移动长条    （每侧最多 6 张，日常 A/B 评审用）
//   full     桌面首屏 + 桌面全部切片（最多 9 屏）+ 移动首屏 + 移动长条
//
// 输出: <dir>/<pairId>/shots/page-a|b/*.png、bundle.json（两组图片路径，按"桌面首屏→桌面逐屏→移动首屏→移动长条"排序）
//       <dir>/_map.jsonl 追加一行 {id, A, B, meta}（揭晓时才读）

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = { slices: 5, desk: '1440x900', mob: '390x844', set: 'std' };
for (let i = 0; i < argv.length; i++) {
  const k = argv[i].replace(/^--/, '');
  opt[k] = argv[++i];
}
for (const k of ['out', 'id', 'left', 'right']) if (!opt[k]) { console.error('missing --' + k); process.exit(2); }
const SETS = {
  compact: { desk: 1, slices: 4, mobSlices: 2, strip: false },
  std: { desk: 3, slices: 5, mobSlices: 3, strip: true },
  full: { desk: 8, slices: 9, mobSlices: 3, strip: true },
};
const cfg = SETS[opt.set] || SETS.std;

const flip = (randomBytes(1)[0] & 1) === 1;
const sides = { A: path.resolve(flip ? opt.right : opt.left), B: path.resolve(flip ? opt.left : opt.right) };
const root = path.join(path.resolve(opt.out), opt.id);
if (fs.existsSync(path.join(root, 'bundle.json'))) { console.error(`已存在: ${root}（要重做先删掉这个目录）`); process.exit(3); }
fs.mkdirSync(root, { recursive: true });
const bundle = { id: opt.id, set: opt.set, brief: opt.brief || '', A: [], B: [] };
const meta = {};
// 每张截图的角色：d1=桌面首屏，d2..=桌面往下第 N 屏，m1=移动首屏，ms=移动长条
const byRole = {};
for (const side of ['A', 'B']) {
  const tmpDir = path.join(root, '_src');
  fs.mkdirSync(tmpDir, { recursive: true });
  // 页面复制成中性文件名再截图，避免路径/文件名泄露来源
  const tmp = path.join(tmpDir, `page-${side.toLowerCase()}.html`);
  fs.copyFileSync(sides[side], tmp);
  const out = path.join(root, 'shots');
  execFileSync(process.execPath, [path.join(here, 'shot.mjs'), tmp, '--out', out, '--mode', 'flat', '--viewports', `${opt.desk},${opt.mob}`, '--max-slices', String(cfg.slices), '--mob-slices', String(cfg.mobSlices), ...(cfg.strip ? ['--strip'] : [])], { stdio: 'ignore' });
  const base = path.basename(tmp, '.html');
  const dir = path.join(out, base);
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.png'));
  const roleOf = (n) => {
    const m = n.match(/^(desk|mob)-\d+x\d+-(fold|s\d+|strip)\.png$/);
    if (!m) return null;
    if (m[2] === 'strip') return 'ms';
    if (m[2] === 'fold') return m[1] === 'desk' ? 'd1' : 'm1';
    return m[1] === 'desk' ? `d${Number(m[2].slice(1))}` : null; // 移动端切片已并入长条，不单独给
  };
  const roles = {};
  for (const n of names) {
    const r = roleOf(n);
    if (r && !roles[r]) roles[r] = path.join(dir, n);
  }
  // 第 1 张切片与首屏是同一个位置，丢掉 s01，从第 2 屏开始数
  const ordered = ['d1'];
  for (let i = 2; i <= cfg.slices; i++) ordered.push(`d${i}`);
  if (cfg.desk < cfg.slices) ordered.splice(1 + cfg.desk, cfg.slices - 1 - cfg.desk);
  ordered.push('m1');
  if (cfg.strip) ordered.push('ms');
  byRole[side] = ordered.filter((r) => roles[r]).map((r) => ({ role: r, path: roles[r] }));
  fs.unlinkSync(tmp);
  try { fs.rmdirSync(tmpDir); } catch {}
  let info = null;
  try { info = JSON.parse(fs.readFileSync(path.join(dir, 'shot.json'), 'utf8')); } catch {}
  meta[side] = { desk: info && info.viewports ? info.viewports.filter((v) => v.viewport.startsWith('1')).map((v) => v.scrollHeight) : [], mob: info && info.viewports ? info.viewports.filter((v) => v.viewport.startsWith('3')).map((v) => `${v.scrollHeight}px${v.horizontalOverflow ? ' overflowX' : ''}`) : [], errors: info ? info.pageErrors.length + info.failedRequests.length : null };
}
// 两侧只保留都有的位置，保证"第 i 张对第 i 张"
const common = byRole.A.filter((x) => byRole.B.some((y) => y.role === x.role)).map((x) => x.role);
bundle.A = byRole.A.filter((x) => common.includes(x.role)).map((x) => x.path);
bundle.B = byRole.B.filter((x) => common.includes(x.role)).map((x) => x.path);
bundle.roles = common;
fs.writeFileSync(path.join(root, 'bundle.json'), JSON.stringify(bundle, null, 2));
fs.appendFileSync(path.join(path.resolve(opt.out), '_map.jsonl'), JSON.stringify({ id: opt.id, A: sides.A, B: sides.B, meta }) + '\n');
console.log(`${opt.id}: A=${bundle.A.length} 张, B=${bundle.B.length} 张 [${common.join(',')}] -> ${root}`);
