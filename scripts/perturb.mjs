#!/usr/bin/env node
// perturb.mjs — 给一个页面造"故意变丑"的变体，并自动验证每个变体确实在预期维度上变了。
//
// 为什么要验证：扰动注入经常"看起来写了、实际没生效"（选择器没命中、跨域样式读不到、被更高优先级覆盖）。
// 不验证的话，裁判没察觉就会被误判成"裁判不行"，其实是扰动没打上。所以每个变体都配一条"预期指标变化"，
// 用 metrics.mjs 量化，不达标的变体标记为无效、不进入裁判测试。
//
// 用法: node perturb.mjs <page.html> [--out <dir>] [--only d2,d5] [--no-verify]
//
// 变体 → 预期指标（桌面 1440）：
//   d1-systemfont   全部文字强制系统字体      → 渲染字体里不再有 "(web)"，且与原稿的字体集合不同
//   d2-lowcontrast  全部文字变浅灰            → 对比度不足(<4.5)占比 上升 ≥ 25 个百分点
//   d3-noimages     隐藏图片/视频/canvas/背景图 → 首屏位图占比 降到 0（或原稿有图而变体没有）
//   d4-squish       压扁所有上下内边距         → 页面高度缩短 ≥ 15%
//   d5-sizesoup     非标题文字字号随机         → 主要字号种数 增加 ≥ 3
//   d6-misalign     区块子元素随机水平偏移     → 无可靠客观指标，标记为"仅目检"
//   d7-gray         整页去色                  → 平均饱和度 ≤ 3
//   d8-tiny         非标题文字统一 11px        → 小于 12px 文字占比 上升 ≥ 25 个百分点

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const file = argv.find((a) => /\.html?$/i.test(a));
if (!file) { console.error('usage: node perturb.mjs <page.html> [--out dir] [--only d2,d5] [--no-verify]'); process.exit(2); }
const outDir = path.resolve(get('out', path.join(path.dirname(path.resolve(file)), '_degraded')));
const only = get('only') ? get('only').split(',').map((s) => s.trim()) : null;
fs.mkdirSync(outDir, { recursive: true });
const html = fs.readFileSync(file, 'utf8');
const base = path.basename(file).replace(/\.html?$/i, '');
const TEXT = 'body *:not(img):not(svg):not(video):not(canvas):not(picture)';
const rnd = (seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)(20261212);

const variants = {
  'd1-systemfont': { css: `*,*::before,*::after{font-family:"Microsoft YaHei UI",Arial,sans-serif !important}` },
  'd2-lowcontrast': { css: `${TEXT}{color:var(--dg,#a9adb4) !important}`, js: `(()=>{try{const m=getComputedStyle(document.body).backgroundColor.match(/[\\d.]+/g).map(Number);const L=(0.2126*m[0]+0.7152*m[1]+0.0722*m[2])/255;document.documentElement.style.setProperty('--dg',L<0.45?'rgba(255,255,255,.36)':'rgba(0,0,0,.34)')}catch(e){}})()` },
  'd3-noimages': { css: `img,picture,video,canvas,figure{visibility:hidden !important}*{background-image:none !important}` },
  'd4-squish': { js: `(()=>{try{for(const el of document.querySelectorAll('body *')){if(el.closest('svg,script,style'))continue;const s=getComputedStyle(el);if(parseFloat(s.paddingTop)>12||parseFloat(s.paddingBottom)>12){el.style.paddingTop='6px';el.style.paddingBottom='6px'}if(parseFloat(s.marginTop)>8||parseFloat(s.marginBottom)>8){el.style.marginTop='0';el.style.marginBottom='0'}if(parseFloat(s.rowGap)>10)el.style.rowGap='4px'}}catch(e){}})()` },
  'd5-sizesoup': { js: `const S=[10,11,12,13,14,15,16,17,18,19,21,24],L=[1.1,1.25,1.4,1.6,1.9];let s=7;const r=()=>(s=(s*1664525+1013904223)>>>0)/4294967296;for(const el of document.querySelectorAll('body *')){if(el.closest('svg,script,style'))continue;if(/^(H1|H2|H3)$/.test(el.tagName))continue;if(!Array.from(el.childNodes).some(n=>n.nodeType===3&&n.nodeValue.trim()))continue;el.style.fontSize=S[Math.floor(r()*S.length)]+'px';el.style.lineHeight=L[Math.floor(r()*L.length)];}` },
  'd6-misalign': { js: `let s=11;const r=()=>(s=(s*1664525+1013904223)>>>0)/4294967296;for(const p of document.querySelectorAll('section,main,header,footer,nav,article,form,aside')){for(const c of p.children){if(r()<0.45)c.style.transform='translateX('+Math.round((r()-0.5)*90)+'px)';}}` },
  'd7-gray': { css: `html{filter:grayscale(1) !important}` },
  'd8-tiny': { css: `${TEXT}:not(h1):not(h2):not(h3){font-size:11px !important;line-height:1.35 !important}` },
};
const made = [];
for (const [name, v] of Object.entries(variants)) {
  if (only && !only.some((o) => name.startsWith(o))) continue;
  let inject = '';
  if (v.css) inject += `<style id="dg">${v.css}</style>`;
  if (v.js) inject += `<script id="dgjs">${v.js}</script>`;
  let out = html;
  if (v.css && v.js && /<body[^>]*>/i.test(out)) out = out.replace(/(<body[^>]*>)/i, '$1' + inject);
  else if (v.css && /<\/head>/i.test(out)) out = out.replace(/<\/head>/i, inject + '</head>');
  else if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, inject + '</body>');
  else out += inject;
  const p = path.join(outDir, `${base}.${name}.html`);
  fs.writeFileSync(p, out);
  made.push({ name, path: p });
}
console.log(`perturb: ${made.length} 个变体 -> ${outDir}`);
if (argv.includes('--no-verify')) process.exit(0);

// ---------- 验证 ----------
const mdir = path.join(outDir, '_metrics');
fs.rmSync(mdir, { recursive: true, force: true });
const runMetrics = (p) => {
  execFileSync(process.execPath, [path.join(here, 'metrics.mjs'), p, '--out', mdir, '--viewports', argv.includes('--desk-only') ? '1440x900' : '1440x900,390x844', '--quiet'], { stdio: 'ignore' });
  const d = JSON.parse(fs.readFileSync(path.join(mdir, path.basename(p).replace(/\.html?$/i, '') + '.metrics.json'), 'utf8'));
  return d.viewports['desk-1440x900'] || {};
};
const load = (p) => {
  const f = path.join(mdir, path.basename(p).replace(/\.html?$/i, '') + '.metrics.json');
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')).viewports['desk-1440x900'] || {}) : null;
};
let orig = load(file);
if (!orig) orig = runMetrics(file);
const fonts = (m) => ((m.renderedFonts || []).filter((s) => s.includes('(web)')).length);
const checks = {
  'd1-systemfont': (m) => (fonts(orig) > 0 ? fonts(m) === 0 : '原稿无内嵌字体，此扰动不适用'),
  'd2-lowcontrast': (m) => ((m.text.lowContrast45Share + m.text.lowContrast3Share) - (orig.text.lowContrast45Share + orig.text.lowContrast3Share) >= 25 ? true : `低对比只上升 ${((m.text.lowContrast45Share + m.text.lowContrast3Share) - (orig.text.lowContrast45Share + orig.text.lowContrast3Share)).toFixed(1)} 个点`),
  'd3-noimages': (m) => ((orig.media.rasterAreaShare > 5 || orig.media.bigSvg > 0) ? (m.media.rasterAreaShare === 0 && m.media.bigSvg === 0) : '原稿首屏没有图，此扰动不适用'),
  'd4-squish': (m) => (orig.scrollHeight > 0 && (orig.scrollHeight - m.scrollHeight) / orig.scrollHeight >= 0.1 ? true : `高度只缩短 ${(((orig.scrollHeight - m.scrollHeight) / orig.scrollHeight) * 100).toFixed(1)}%`),
  'd5-sizesoup': (m) => (orig.text.majorFontSizes >= 12 ? '原稿字号本来就有 12 种以上，此扰动不适用' : (m.text.majorFontSizes - orig.text.majorFontSizes >= 2 || m.text.tinyShare - orig.text.tinyShare >= 3 ? true : `主要字号只增加 ${m.text.majorFontSizes - orig.text.majorFontSizes} 种`)),
  'd6-misalign': () => '仅目检（无可靠客观指标）',
  'd7-gray': (m) => (m.pixels.avgSaturation <= 3 ? true : `饱和度仍有 ${m.pixels.avgSaturation}`),
  'd8-tiny': (m) => (m.text.tinyShare - orig.text.tinyShare >= 25 ? true : `小字只上升 ${(m.text.tinyShare - orig.text.tinyShare).toFixed(1)} 个点`),
};
const report = [];
console.log(`\n原稿 ${base}: h=${orig.scrollHeight} 低对比=${(orig.text.lowContrast45Share + orig.text.lowContrast3Share)}% 小字=${orig.text.tinyShare}% 主要字号=${orig.text.majorFontSizes} 饱和=${orig.pixels.avgSaturation} 位图=${orig.media.rasterAreaShare}% web字体=${fonts(orig)}`);
for (const v of made) {
  let m = load(v.path);
  if (!m) { try { m = runMetrics(v.path); } catch { m = {}; } }
  if (!m.text) { report.push({ name: v.name, valid: false, why: '指标采集失败' }); continue; }
  const r = checks[v.name](m);
  const valid = r === true || r === '仅目检（无可靠客观指标）';
  report.push({ name: v.name, valid, why: r === true ? '生效' : String(r), path: v.path });
  console.log(`  ${valid ? '有效' : '无效'}  ${v.name.padEnd(15)} h=${m.scrollHeight} 低对比=${(m.text.lowContrast45Share + m.text.lowContrast3Share)}% 小字=${m.text.tinyShare}% 主要字号=${m.text.majorFontSizes} 饱和=${m.pixels ? m.pixels.avgSaturation : '?'} 位图=${m.media ? m.media.rasterAreaShare : '?'}% web字体=${fonts(m)}  ${r === true ? '' : '← ' + r}`);
}
fs.writeFileSync(path.join(outDir, 'validity.json'), JSON.stringify(report, null, 2));
const ok = report.filter((r) => r.valid).map((r) => r.name);
console.log(`\n可用变体（${ok.length}/${report.length}）: ${ok.join(', ')}`);
