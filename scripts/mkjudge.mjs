#!/usr/bin/env node
// mkjudge.mjs — 把一个盲化配对（bundle.json）渲染成裁判提示词，一次生成三套：
//   judge-AB.md / judge-BA.md  两两盲评，A 在前与 B 在前各一份（测位置偏差）
//   critic-1.md  / critic-2.md  单页挑刺：只给一侧的截图，不知道另一侧存在（工具闭环里用的就是这种）
// 图片会复制到中性的 view-<order>/1、view-<order>/2 目录，路径里不出现任何来源信息。
//
// 用法: node mkjudge.mjs <bundle目录> [--brief "需求原文"] [--template <两两模板>] [--single <单页模板>] [--no-single]
// 输出: <bundle目录>/judge-AB.md、judge-BA.md、critic-1.md、critic-2.md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const dir = positional.length ? path.resolve(positional[0]) : null;
if (!dir || !fs.existsSync(path.join(dir, 'bundle.json'))) { console.error('usage: node mkjudge.mjs <bundle目录> [--brief ...] [--template ...] [--single ...]'); process.exit(2); }
const bundle = JSON.parse(fs.readFileSync(path.join(dir, 'bundle.json'), 'utf8'));
const PROMPTS = path.join(here, '..', 'prompts');
const tpl = fs.readFileSync(get('template', path.join(PROMPTS, 'pair-v3.md')), 'utf8');
const singleTpl = argv.includes('--no-single') ? null : fs.readFileSync(get('single', path.join(PROMPTS, 'single-v1.md')), 'utf8');
const brief = get('brief', bundle.brief || '（未提供需求原文，按通用网页设计标准评审）');
const pad = (n) => String(n).padStart(2, '0');

// view-AB/1 = A，view-AB/2 = B；view-BA/1 = B，view-BA/2 = A
const views = {};
for (const [order, first, second] of [['AB', 'A', 'B'], ['BA', 'B', 'A']]) {
  const lists = [];
  for (const [slot, side] of [['1', first], ['2', second]]) {
    const vd = path.join(dir, `view-${order}`, slot);
    fs.rmSync(vd, { recursive: true, force: true });
    fs.mkdirSync(vd, { recursive: true });
    const files = [];
    bundle[side].forEach((src, i) => {
      const role = (bundle.roles || [])[i] || '';
      const kind = role === 'ms' ? 'strip' : /fold/.test(src) ? 'fold' : 'scroll';
      const vp = role.startsWith('m') ? 'mobile' : 'desktop';
      const dst = path.join(vd, `${pad(i + 1)}-${vp}-${kind}.png`);
      fs.copyFileSync(src, dst);
      files.push(dst);
    });
    lists.push(files);
  }
  views[order] = lists;
  const text = tpl
    .replace('{{BRIEF}}', brief)
    .replace('{{NA}}', String(lists[0].length)).replace('{{NB}}', String(lists[1].length))
    .replace('{{A_LIST}}', lists[0].map((p) => '- ' + p).join('\n'))
    .replace('{{B_LIST}}', lists[1].map((p) => '- ' + p).join('\n'));
  const out = path.join(dir, `judge-${order}.md`);
  fs.writeFileSync(out, text);
  console.log(out);
}
if (singleTpl) {
  views.AB.forEach((files, i) => {
    const text = singleTpl
      .replace('{{BRIEF}}', brief)
      .replace('{{N}}', String(files.length))
      .replace('{{LIST}}', files.map((p) => '- ' + p).join('\n'));
    const out = path.join(dir, `critic-${i + 1}.md`);
    fs.writeFileSync(out, text);
    console.log(out);
  });
}
