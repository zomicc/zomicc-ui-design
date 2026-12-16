#!/usr/bin/env node
// metrics.mjs — 渲染本地 HTML 后，从 DOM / 计算样式 / 像素三个层面量化"观感指纹"，用于诊断与回归。
// 只读：不修改页面，只在 <out>/<名字>.metrics.json 写结果。
//
// 用法:
//   node metrics.mjs <a.html> [b.html ...] [--out <dir>] [--viewports 1440x900,390x844] [--quiet] [--gate]
//
// --gate: 按「硬规则」逐条判定并给出通过/未过（未过时退出码 1），这是交付前的机审门槛。
// --min-accent N: 首屏里强调色实色至少落在 N 个元素上，不够算提醒（默认不查）。给没有照片、也没有大字标题的 look 备用；
//             2026-12-13 实测这条对应的批评（"整页灰白"）只在裁判的一个顺序里出现过，所以没有默认打开。
// 输出: <out>/<文件名去扩展名>.metrics.json，并打印摘要。

import { launchBrowser } from './browser.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const files = [];
const opt = { out: path.join(process.cwd(), '.metrics'), viewports: '1440x900,390x844', quiet: false, gate: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') opt.out = argv[++i];
  else if (a === '--viewports') opt.viewports = argv[++i];
  else if (a === '--quiet') opt.quiet = true;
  else if (a === '--gate') opt.gate = true;
  else if (a === '--min-accent') opt.minAccent = Number(argv[++i]) || 1;
  else if (a === '--no-copy') opt.noCopy = argv[++i];   // 参考文案（一行一段）：页面里出现一模一样的段就提醒"照抄示例"（look.mjs run 会传样张、骨架、零件的文字）
  else if (a === '--img-text') opt.imgText = argv[++i];   // 压图文字的门槛：大字,常规字重的小字（默认 3,5.2；粗体小字固定 4.5）
  else files.push(a);
}
if (!files.length) { console.error('usage: node metrics.mjs <a.html> [...] [--out dir]'); process.exit(2); }
fs.mkdirSync(opt.out, { recursive: true });
const viewports = opt.viewports.split(',').map((s) => { const [w, h] = s.trim().split('x').map(Number); return { w, h, tag: w >= 900 ? 'desk' : 'mob' }; });
const NOCOPY = opt.noCopy && fs.existsSync(opt.noCopy) ? Array.from(new Set(fs.readFileSync(opt.noCopy, 'utf8').split('\n').map((x) => x.trim()).filter((x) => x.length >= 7))) : [];

// 在页面内执行的采集函数（会整体被序列化，内部不能引用外部变量）
async function pageMetrics(arg) {
  // playwright 的 page.evaluate 只接受一个参数，视口和参考文案装在一个对象里传
  const vp = arg ? arg.vp : undefined, noCopy = arg ? arg.noCopy : undefined;
  const out = { viewport: vp };
  // 入场动画（.reveal）没触发时卡片是透明的，下面所有"看不见的元素不量"的逻辑会把它整块跳过：先强制显出来再量。
  // 第 13 轮真实试用：带入场动画的卡片从来没被机审量过，整页截图里还会整块消失（截图脚本里也有一条一样的）
  // CSS 动画一律关掉再量（第 14 轮）：量到的就是动画结束后的样子，不会量到半路上的位移和透明。做页面时动画的"起点"写在 keyframes 里，元素本身的样子就是终点
  try { const st = document.createElement('style'); st.setAttribute('data-mx-reveal', '1'); st.textContent = '.reveal:not(.in){opacity:1!important;transform:none!important}*,*::before,*::after{animation:none!important}'; document.head.appendChild(st); } catch (e) {}
  const de = document.documentElement;
  const vw = de.clientWidth, vh = window.innerHeight;
  out.scrollHeight = de.scrollHeight;
  out.horizontalOverflow = de.scrollWidth > vw + 1;
  out.scrollWidth = de.scrollWidth;
  // 溢出了就当场找出是谁：真元素按盒子算；::before / ::after 量不到盒子，按定位值估
  // （第 13 轮：装饰光晕 .ev-head::before 伸出右边缘，清单是空的，做页面的人全靠手猜）
  if (out.horizontalOverflow) {
    const culprits = [];
    const inScroller = (el) => { for (let q = el.parentElement; q; q = q.parentElement) { if (/^(auto|scroll|hidden|clip)$/.test(getComputedStyle(q).overflowX)) return true; } return false; };
    const px = (v) => (/^-?[\d.]+px$/.test(v) ? parseFloat(v) : null);
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      const name = el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
      if (r.width > 0 && r.height > 0 && r.right > vw + 1 && Number(cs.opacity) >= 0.05 && !inScroller(el)) culprits.push({ el: name, right: Math.round(r.right) });
      for (const ps of ['::before', '::after']) {
        const pcs = getComputedStyle(el, ps);
        if (pcs.content === 'none' || pcs.display === 'none' || pcs.visibility === 'hidden' || Number(pcs.opacity) < 0.05) continue;
        let cbLeft = 0, cbRight = vw;
        if (pcs.position === 'absolute') {
          const cb = cs.position === 'static' ? el.offsetParent : el;
          if (!cb) continue;
          const cr = cb.getBoundingClientRect(), ccs = getComputedStyle(cb);
          cbLeft = cr.left + (parseFloat(ccs.borderLeftWidth) || 0); cbRight = cr.right - (parseFloat(ccs.borderRightWidth) || 0);
        } else if (pcs.position !== 'fixed') continue;
        if (inScroller(el)) continue;
        const left = px(pcs.left), right = px(pcs.right), width = px(pcs.width);
        // 盒子的右缘：给了 left 就从左边算（left 加宽度）；只给了 right 就从右边算（包含块的右缘减 right）。
        // 第 14 轮以前写成"右缘减 right 再加宽度"：inset:0 的全尺寸伪元素（.kpi::before 这种）被算成伸出一个卡片的宽度，页面真溢出时清单里全是它
        let edge = null;
        if (left !== null && width !== null) edge = cbLeft + left + width;
        else if (right !== null) edge = cbRight - right;
        else if (left !== null) edge = cbLeft + left;
        if (edge !== null && edge > vw + 1) culprits.push({ el: name + ps, right: Math.round(edge) });
      }
    }
    out.overflowCulprits = culprits.sort((a, b) => b.right - a.right).slice(0, 6);
  }
  // ---------- 照抄样张、骨架、零件里的示例 ----------
  // 示例是示意写法的，不是给页面用的文案。第 14 轮：零件的示例和题目撞了题材，7 条卖点被原样抄进页面，一条都没报出来。
  // 两边都按"文字节点"取、按标点和空白切段（参考文案那一侧在每个标签处断开），7 个字以上的段完全一样才算。
  // 标签、按钮上的通用短词（总资产、导出报表）不到 7 个字，不会算进去
  try {
    if (noCopy && noCopy.length) {
      const ref = new Set(noCopy);
      const split = (s) => s.split(/[\s，。、；：？！,.!?;:·—–|「」『』“”"‘’()（）[\]【】《》<>…\/]+/).filter((x) => x.length >= 7);
      const hit = new Map();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const raw = node.nodeValue || '';
        if (!raw.trim()) continue;
        const el = node.parentElement;
        if (!el || el.closest('script,style,noscript,template,svg,title,[hidden],details:not([open])')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 && r.height < 1) continue;
        for (const seg of split(raw)) if (ref.has(seg)) hit.set(seg, el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : ''));
      }
      const segs = Array.from(hit.keys());
      out.copied = { count: segs.length, chars: segs.reduce((n, s) => n + s.length, 0), samples: segs.slice(0, 8).map((s) => s + '（' + hit.get(s) + '）'), refN: ref.size };
    }
  } catch (e) { out.copied = { error: String(e) }; }
  const parseColor = (c) => {
    if (!c) return null;
    const s = String(c).trim();
    let m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    m = s.match(/^color\(srgb\s+([\d.]+|%+)\s+([\d.]+|%+)\s+([\d.]+|%+)(?:\s*\/\s*([\d.]+|%+))?\s*\)$/);
    if (m) {
      const cv = (x) => (x.endsWith('%') ? (Number(x.slice(0, -1)) * 255) / 100 : Number(x) <= 1 ? Number(x) * 255 : Number(x));
      const ca = (x) => (x === undefined ? 1 : x.endsWith('%') ? Number(x.slice(0, -1)) / 100 : Number(x));
      return [cv(m[1]), cv(m[2]), cv(m[3]), ca(m[5])];
    }
    return null;
  };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const contrast = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const toHsl = ([r, g, b]) => { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2; if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60; else if (mx === g) h = ((b - r) / d + 2) * 60; else h = ((r - g) / d + 4) * 60; } return [Math.round(h), Math.round(s * 100), Math.round(l * 100)]; };
  const round05 = (x) => Math.round(x * 2) / 2;
  const isCJK = (ch) => /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(ch);
  const SKIP_TAG_RE = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|PATH|LINE|CIRCLE|RECT|G|DEFS|CLIPPATH|LINEARGRADIENT|STOP|POLYGON|ELLIPSE|TEXT|TSPAN|SYMBOL|USE)$/;
  const isVisible = (el, r) => { if (!r || r.width < 1 || r.height < 1) return false; const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return false; return true; };
  const histTop = (h, n = 6) => Object.entries(h).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v)]);

  // ---------- 文本 ----------
  try {
    const texts = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let node;
    while ((node = walker.nextNode())) {
      const raw = node.nodeValue || '';
      if (!raw.trim()) continue;
      const el = node.parentElement;
      if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(el.tagName)) continue;
      // 折叠起来的 <details>：浏览器用 content-visibility 把内容藏起来，盒子还在，按看不见处理
      if (el.closest('details:not([open])') && !el.closest('summary')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom < -vh * 3 || r.top > de.scrollHeight) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
      const fs = parseFloat(cs.fontSize);
      const text = raw.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
      const latin = (text.match(/[A-Za-z0-9]/g) || []).length;
      const weight = text.length;
      let bg = null, bgKnown = false, anc = el;
      while (anc && anc !== document.documentElement) {
        const c = parseColor(getComputedStyle(anc).backgroundColor);
        if (c && c[3] >= 0.5) { bg = c; bgKnown = true; break; }
        anc = anc.parentElement;
      }
      if (!bgKnown) { const bc = parseColor(getComputedStyle(document.body).backgroundColor); bg = bc && bc[3] >= 0.5 ? bc : [255, 255, 255, 1]; }
      const fg = parseColor(cs.color) || [0, 0, 0, 1];
      const fga = fg[3];
      const fgEff = [fg[0] * fga + bg[0] * (1 - fga), fg[1] * fga + bg[1] * (1 - fga), fg[2] * fga + bg[2] * (1 - fga)];
      texts.push({ text, el, fs, lh: parseFloat(cs.lineHeight) || fs * 1.2, fam: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), weightN: Number(cs.fontWeight), color: cs.color, fgRaw: fg, fgEff, bg, bgIsImage: (() => { let a = el, img = false; while (a && a !== document.documentElement) { const bi = getComputedStyle(a).backgroundImage; if (bi && bi !== 'none') { img = true; break; } a = a.parentElement; } return img; })(), ls: parseFloat(cs.letterSpacing) || 0, tt: cs.textTransform, ta: cs.textAlign, cjk, latin, weight, upper: cs.textTransform === 'uppercase' || (text === text.toUpperCase() && /[A-Z]{3}/.test(text) && latin > 3) });
    }
    const total = texts.reduce((s, t) => s + t.weight, 0) || 1;
    const sizeH = {}, famH = {}, weightH = {}, colorH = {}, lsDisplay = [];
    let small = 0, tiny = 0, cjkChars = 0, latinChars = 0, low45 = 0, low3 = 0, low3Chars = 0, washed = 0, justify = 0;
    const lowSamples = {}, clickLow = {};
    // 元素的选择器路径（最多 5 层，有 class 就用 class，遇到 id 停）：只给色值的话，写页面的人得自己反推是哪个元素
    const pathOf = (el) => { const parts = []; let a = el; for (let i = 0; a && a !== document.body && i < 5; i++, a = a.parentElement) { let s = a.tagName.toLowerCase(); const id = a.getAttribute('id'); if (id && !/^mx-/.test(id)) { parts.unshift('#' + id); break; } const cls = (a.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean); if (cls.length) s += '.' + cls.slice(0, 2).join('.'); parts.unshift(s); } return parts.join(' > '); };
    const lhBySize = {};
    for (const t of texts) {
      const k = String(Math.round(t.fs));
      sizeH[k] = (sizeH[k] || 0) + t.weight;
      famH[t.fam] = (famH[t.fam] || 0) + t.weight;
      weightH[t.weightN] = (weightH[t.weightN] || 0) + t.weight;
      if (t.color.length < 40) colorH[t.color] = (colorH[t.color] || 0) + t.weight;
      if (t.fs < 12) tiny += t.weight; else if (t.fs < 13) small += t.weight;
      cjkChars += t.cjk; latinChars += t.latin;
      if (t.ta === 'justify') justify += t.weight;
      if (!t.bgIsImage) { const cr = contrast(t.fgEff, t.bg); if (cr < 3) { low3 += t.weight; low3Chars += t.weight; } else if (cr < 4.5) low45 += t.weight;
        if (cr < 4.5) { const k = `${t.color} on rgb(${t.bg.slice(0, 3).map(Math.round).join(',')}) ratio ${cr.toFixed(1)} @ ${pathOf(t.el)}${t.el.closest('button,a,summary,select,[role=button]') && !t.el.closest(':disabled,[aria-disabled=true],.disabled,[disabled]') ? ' !CLICK! ' : ''}「${t.text.slice(0, 12)}」`; lowSamples[k] = (lowSamples[k] || 0) + t.weight; }
        // 可点元素上的小字（按钮、链接、开关、标签页）在 3:1 到 4.5:1 之间的单独记：这是硬规则，不在"不超过 3%"的宽限里。
        // 第 10 轮的仪表盘把选中态的文字做成 4.3:1，机审判"通过"，只在括号里提了一句
        if (cr >= 3 && cr < 4.5 && !(t.fs >= 24 || (t.fs >= 18.66 && t.weightN >= 700)) && t.el.closest('button,a,summary,select,[role=button],[role=switch],[role=tab],[onclick]') && !t.el.closest(':disabled,[aria-disabled=true],.disabled,[disabled]')) { const k = `${t.color} on rgb(${t.bg.slice(0, 3).map(Math.round).join(',')}) ratio ${cr.toFixed(1)} @ ${pathOf(t.el)}「${t.text.slice(0, 12)}」`; clickLow[k] = (clickLow[k] || 0) + t.weight; } }
      if (t.fgRaw[3] < 0.6) washed += t.weight;
      const key = k;
      if (t.weight > 20) { (lhBySize[key] = lhBySize[key] || []).push(t.lh / t.fs); }
      if (t.fs >= 32 && t.weight > 4) lsDisplay.push(t.ls / t.fs);
    }
    const distinct = Object.keys(sizeH).length;
    const major = Object.values(sizeH).filter((v) => v / total >= 0.015).length;
    out.text = {
      chars: Math.round(total), cjkShare: Math.round((cjkChars / Math.max(1, cjkChars + latinChars)) * 100),
      distinctFontSizes: distinct, majorFontSizes: major,
      // 正文档字号：24px 以下、占比 ≥1.5% 的整数字号种数（字号汤 = 同一个层级冒出 17/15.5/13.5 这种）
      bodySizeCount: Object.keys(sizeH).filter((k) => Number(k) < 24 && sizeH[k] / total >= 0.015).length,
      bodySizes: Object.keys(sizeH).filter((k) => Number(k) < 24 && sizeH[k] / total >= 0.015).sort((a, b) => Number(a) - Number(b)).join(','),
      fractionalShare: Math.round((texts.filter((t) => Math.abs(t.fs - Math.round(t.fs)) > 0.05).reduce((s, t) => s + t.weight, 0) / total) * 1000) / 10,
      externalImages: document.querySelectorAll('img[src^="http"],img[src^="//"],source[src^="http"]').length,
      // 相对路径的图片：在原地能显示，但页面一挪位置就缺图，所以成品页里也应当是内嵌的
      relativeImages: Array.from(document.querySelectorAll('img[src]')).filter((i) => !/^(data:|https?:|\/\/)/i.test(i.getAttribute('src') || '')).length,
      fontSizes: histTop(sizeH, 10).map(([k, v]) => `${k}px:${Math.round((v / total) * 100)}%`),
      declaredFamilies: histTop(famH, 6).map(([k, v]) => `${k}:${Math.round((v / total) * 100)}%`),
      weights: Object.keys(weightH).sort().join(','),
      textColors: histTop(colorH, 8).map(([k, v]) => `${k}:${Math.round((v / total) * 100)}%`),
      distinctTextColors: Object.keys(colorH).length,
      tinyShare: Math.round((tiny / total) * 1000) / 10, smallShare: Math.round((small / total) * 1000) / 10,
      lowContrast45Share: Math.round((low45 / total) * 1000) / 10, lowContrast3Share: Math.round((low3 / total) * 1000) / 10,
      washedShare: Math.round((washed / total) * 1000) / 10, justifyShare: Math.round((justify / total) * 1000) / 10,
      lowContrastSamples: Object.entries(lowSamples).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${(v / total * 100).toFixed(v / total * 100 < 1 ? 1 : 0)}% ${k}`),
      lowContrast3Samples: Object.entries(lowSamples).filter(([k]) => / ratio [0-2]\./.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k.replace(/ ratio /, '，对比度 ').replace(/ @ /, '，元素 ')),
      lowContrast3Chars: low3Chars, clickLowCount: Object.values(clickLow).reduce((a, b) => a + b, 0),
      clickLowSamples: Object.entries(clickLow).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k.replace(/ ratio /, '，对比度 ').replace(/ @ /, '，元素 ')),
      bodyLineHeight: (() => { const bk = Object.keys(sizeH).sort((a, b) => sizeH[b] - sizeH[a])[0]; const a = (lhBySize[bk] || []).sort((x, y) => x - y); return a.length ? Math.round(a[Math.floor(a.length / 2)] * 100) / 100 : null; })(),
      displayTrackingEm: lsDisplay.length ? Math.round(lsDisplay.reduce((s, x) => s + x, 0) / lsDisplay.length * 1000) / 1000 : null,
    };
    // 标题
    const hs = {};
    for (const tag of ['h1', 'h2', 'h3', 'h4']) {
      const el = Array.from(document.querySelectorAll(tag)).find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      if (el) { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); hs[tag] = { size: Math.round(parseFloat(cs.fontSize) * 10) / 10, weight: Number(cs.fontWeight), lineHeight: Math.round((parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)) * 100) / 100, trackingEm: Math.round((parseFloat(cs.letterSpacing) / parseFloat(cs.fontSize)) * 1000) / 1000, widthShare: Math.round((r.width / vw) * 100), fam: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), text: (el.textContent || '').trim().slice(0, 40) }; }
    }
    out.headings = hs;
    // 中文段落行长：按真实的行来量（每一行的宽度 ÷ 字号），不按容器宽度。
    // 一个 li 里嵌着标题和段落时，量 li 自己会得到整列的宽度，所以只收它自己的行，不进块级子元素。
    const lineLens = [], longParas = [];
    const isBlockish = (el) => el.tagName === 'BR' || !/^(inline|contents)/.test(getComputedStyle(el).display);
    for (const p of document.querySelectorAll('p, li, dd, blockquote, figcaption, td, .lead')) {
      const txt = (p.textContent || '').trim();
      if ((txt.match(/[\u3400-\u9fff]/g) || []).length < 30) continue;
      const r = p.getBoundingClientRect(); if (r.width < 50 || r.height < 10) continue;
      const fs = parseFloat(getComputedStyle(p).fontSize); if (!(fs > 0)) continue;
      const rects = [];
      const collect = (node) => { for (const n of node.childNodes) { if (n.nodeType === 3) { if (!(n.nodeValue || '').trim()) continue; range.selectNodeContents(n); for (const rc of range.getClientRects()) if (rc.width > 2 && rc.height > 2) rects.push(rc); } else if (n.nodeType === 1 && !isBlockish(n)) collect(n); } };
      collect(p);
      if (!rects.length) continue;
      rects.sort((a, b) => a.top - b.top || a.left - b.left);
      const rows = [];
      for (const rc of rects) {
        const last = rows[rows.length - 1];
        // 和上一段上下有交叠、并且接在它右边，就算同一行（行内的小号 code 会让顶边错开一点）
        if (last && rc.top < last.bottom - 3 && rc.left >= last.right - 4) { last.right = Math.max(last.right, rc.right); last.bottom = Math.max(last.bottom, rc.bottom); }
        else rows.push({ left: rc.left, right: rc.right, top: rc.top, bottom: rc.bottom });
      }
      if (rows.length < 2) continue; // 只有一行的短句不算段落
      const lens = rows.slice(0, -1).map((x) => x.right - x.left).sort((a, b) => a - b); // 最后一行多半是残行，去掉
      const nCh = Math.round(lens[Math.floor(lens.length / 2)] / fs);
      lineLens.push(nCh);
      if (nCh > 42) longParas.push(`${p.tagName.toLowerCase()}${p.classList && p.classList.length ? '.' + p.classList[0] : ''}“${(p.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 14)}…”每行约 ${nCh} 个字`);
    }
    lineLens.sort((a, b) => a - b);
    // 正文列表没有序号或圆点：FOUNDATION 为了做导航会把全局的列表标记去掉，正文里的有序、无序列表要自己恢复。
    // 这一条机审以前量不到，只能靠看图；这里直接看计算样式。
    try {
      const unmarked = [];
      for (const list of document.querySelectorAll('ol, ul')) {
        const items = Array.from(list.children).filter((k) => k.tagName === 'LI');
        if (items.length < 2) continue;
        // 只看像正文的列表项：项里直接写着 10 个字以上的连续文字。任务行、标签墙、商品卡这种组件列表不算
        // 像正文的列表项：没有块级子元素，并且自己的行内文字不少于 14 个字或带句读。
        // 商品卡的描述在里层的 <p> 里，购物袋摘要、价格行这种短条目没有句读，都不算。
        const longest = (k) => { let m = 0; const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) m = Math.max(m, (c.nodeValue || '').trim().length); else if (c.nodeType === 1 && !isBlockish(c)) walk(c); } }; walk(k); return m; };
        const proseItem = (k) => !Array.from(k.children).some((c) => c.tagName !== 'BR' && isBlockish(c)) && (longest(k) >= 14 || /[，。；：？！、]/.test((k.textContent || '').trim()));
        const long = items.filter(proseItem);
        if (long.length < 2) continue;
        const r = list.getBoundingClientRect();
        if (r.width < 40 || r.height < 20) continue;
        const li = long[0];
        const cs = getComputedStyle(li);
        const before = getComputedStyle(li, '::before');
        // 开头自带图标的列表项，图标就是它的标记
        const iconBullet = Array.from(li.children).some((c) => c.tagName.toLowerCase() === 'svg') || getComputedStyle(li, '::after').content.match(/url\(/);
        const hasBullet = iconBullet || cs.listStyleType !== 'none' || (before.content && before.content !== 'none' && before.content !== 'normal');
        if (!hasBullet) unmarked.push(((li.textContent || '').trim().slice(0, 18)));
      }
      out.unmarkedLists = { count: unmarked.length, samples: unmarked.slice(0, 4) };
    } catch (e) { out.unmarkedLists = { error: String(e) }; }
    out.cjkLineLength = lineLens.length ? { median: lineLens[Math.floor(lineLens.length / 2)], max: lineLens[lineLens.length - 1], over42: lineLens.filter((x) => x > 42).length, samples: lineLens.length, worst: longParas.slice(0, 4) } : null;
    // 文本行碰撞（不同元素的行盒相交）
    try {
      const lines = [];
      for (const t of texts) {
        if (t.el.closest('svg')) continue;
        range.selectNodeContents(t.el);
        const rects = Array.from(range.getClientRects());
        for (const rc of rects) { if (rc.width > 2 && rc.height > 2) lines.push([rc.left, rc.top, rc.right, rc.bottom, t.el]); }
      }
      lines.sort((a, b) => a[1] - b[1]);
      let collisions = 0; const samples = [];
      for (let i = 0; i < lines.length; i++) {
        for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
          const a = lines[i], b = lines[j];
          if (b[1] >= a[3]) break;
          if (a[4] === b[4] || a[4].contains(b[4]) || b[4].contains(a[4])) continue;
          const ix = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), iy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
          if (ix > 6 && iy > 6) { collisions++; if (samples.length < 5) { const cy = (Math.max(a[1], b[1]) + Math.min(a[3], b[3])) / 2; samples.push(((a[4].textContent || '').trim().slice(0, 16)) + ' × ' + ((b[4].textContent || '').trim().slice(0, 16)) + '（在第 ' + (Math.floor(cy / vh) + 1) + ' 屏、离屏顶约 ' + Math.round(((cy % vh) / vh) * 100) + '%、离左边约 ' + Math.round((Math.max(a[0], b[0]) / vw) * 100) + '% 的地方）'); } }
        }
      }
      out.textCollisions = { count: collisions, samples };
    } catch (e) { out.textCollisions = { error: String(e) }; }
    // 压在图片上的文字：记下落在图片（img、视频、背景图）上的每一行文字的位置和颜色。
    // 对比度在 Node 侧算：把这些文字设成透明色再截一次，拿到没有文字的背景，逐段量背景对文字最不利的一处。
    try {
      const imgRects = [];
      for (const el of document.querySelectorAll('body *')) {
        if (SKIP_TAG_RE.test(el.tagName) || el.closest('svg')) continue;
        const cs = getComputedStyle(el);
        const isImg = /^(IMG|VIDEO|PICTURE)$/.test(el.tagName) || (/url\(/.test(cs.backgroundImage || '') && cs.backgroundImage !== 'none');
        if (!isImg) continue;
        const r = el.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
        if (r.width < 100 || r.height < 60) continue;   // 小图标、头像不算
        imgRects.push({ l: r.left, t: r.top + window.scrollY, r: r.right, b: r.bottom + window.scrollY });
      }
      const over = [];
      if (imgRects.length) {
        let budget = 90;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => { const p = n.parentElement; return ((n.nodeValue || '').trim() && p && !/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|OPTION)$/.test(p.tagName) && !p.closest('svg, details:not([open])')) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT; } });
        for (let n = walker.nextNode(); n && budget > 0; n = walker.nextNode()) {
          const p = n.parentElement;
          const cs = getComputedStyle(p);
          if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
          range.selectNodeContents(n);
          for (const rc of range.getClientRects()) {
            if (rc.width < 12 || rc.height < 6) continue;
            const area = rc.width * rc.height, top = rc.top + window.scrollY;
            const hit = imgRects.some((im) => { const iw = Math.min(rc.right, im.r) - Math.max(rc.left, im.l), ih = Math.min(rc.bottom + window.scrollY, im.b) - Math.max(top, im.t); return iw > 0 && ih > 0 && iw * ih >= area * 0.4; });
            if (!hit) continue;
            if (!p.hasAttribute('data-mx-t')) p.setAttribute('data-mx-t', '1');   // Node 侧靠它把这些文字设成透明色
            budget--;
            over.push({ x: Math.round(rc.left), y: Math.round(top), w: Math.round(rc.width), h: Math.round(rc.height), color: cs.color, opacity: Number(cs.opacity), size: parseFloat(cs.fontSize) || 14, weight: parseFloat(cs.fontWeight) || 400, text: (n.nodeValue || '').replace(/\s+/g, ' ').trim().slice(0, 18), where: (() => { const nm = (e) => e.tagName.toLowerCase() + (e.classList && e.classList.length ? '.' + e.classList[0] : ''); const host = p.closest('section, article, nav, header, footer, figure'); return nm(p) + (host && host !== p ? '（在 ' + nm(host) + ' 里）' : ''); })() });
          }
        }
      }
      out.overImage = over;
    } catch (e) { out.overImage = { error: String(e) }; }
    // 孤字、孤行：标题或一段文字的最后一行只剩一两个字。看图时最常挑出来的排版毛病，这里直接量：
    // 取每个文字块自己的行内文字（不含块级子元素里的），按行盒归行，数最后一行里有几个"字"（汉字一个算一个，西文一个词算一个）。
    try {
      const NOT_WORD = /[\s\u0000-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E\u00A0-\u00BF\u2000-\u206F\u3000-\u303F\uFF00-\uFFEF]/;
      const isCjk = (ch) => /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch);
      const isAlnum = (ch) => /[A-Za-z0-9]/.test(ch);
      const BOXISH = /^(flex|inline-flex|grid|inline-grid|table|table-row|table-row-group|table-header-group|table-footer-group|table-caption|inline-table|contents|inline)$/;
      const nmOf = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
      const headHard = [], headShort = [], body = [], punctHeads = [];
      let heads = 0, paras = 0;
      for (const el of document.querySelectorAll('body *')) {
        if (SKIP_TAG_RE.test(el.tagName) || el.closest('svg') || el.closest('details:not([open])') || el.closest('pre, code, kbd, samp')) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
        if (BOXISH.test(cs.display) || (cs.writingMode && !/horizontal-tb/.test(cs.writingMode))) continue;
        let own = false;
        for (const n of el.childNodes) {
          if (n.nodeType === 3 && (n.nodeValue || '').trim()) { own = true; break; }
          if (n.nodeType === 1 && n.tagName !== 'BR' && !isBlockish(n) && !SKIP_TAG_RE.test(n.tagName) && (n.textContent || '').trim()) { own = true; break; }
        }
        if (!own) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 24 || r.height < 8) continue;
        const fs = parseFloat(cs.fontSize) || 14;
        const head = /^(H[1-4])$/.test(el.tagName) || fs >= 24;
        const chars = [];
        let br = 0, raw = '';
        const walk = (node) => {
          for (const n of node.childNodes) {
            if (n.nodeType === 3) {
              const s = n.nodeValue || '';
              raw += s;
              for (let i = 0; i < s.length; i++) {
                if (NOT_WORD.test(s[i])) continue;
                range.setStart(n, i); range.setEnd(n, i + 1);
                const rc = range.getClientRects()[0];
                if (rc && rc.width > 0) chars.push({ x: rc.left, y: rc.top + rc.height / 2, ch: s[i], br, w: rc.width });
              }
            } else if (n.nodeType === 1) {
              // 藏起来的 <br>（.br-d 在手机上、.br-m 在桌面上是 display:none）不算断行
              if (n.tagName === 'BR') { if (getComputedStyle(n).display !== 'none') { br++; raw += ' / '; } continue; }
              if (!isBlockish(n) && !SKIP_TAG_RE.test(n.tagName)) walk(n);
            }
          }
        };
        walk(el);
        if (chars.length < 3) continue;
        chars.sort((a, b) => a.y - b.y || a.x - b.x);
        const lines = [];
        let cur = null, lastBr = chars[0].br;
        for (const c of chars) {
          const forced = c.br !== lastBr;
          lastBr = c.br;
          if (!cur || forced || c.y - cur.y > fs * 0.55) { cur = { y: c.y, x0: c.x, x1: c.x + c.w, s: '' }; lines.push(cur); }
          cur.x0 = Math.min(cur.x0, c.x); cur.x1 = Math.max(cur.x1, c.x + c.w); cur.s += c.ch;
        }
        if (head) {
          heads++;
          if (fs >= 28 && /[，。；：！？、]/.test(raw)) punctHeads.push(`${nmOf(el)}“${raw.replace(/\s+/g, ' ').trim().slice(0, 16)}”`);
        } else paras++;
        if (lines.length < 2 || lines.length > 12) continue;
        // 最后一行里有几个"字"
        const lastS = lines[lines.length - 1].s;
        let units = 0, prev = '';
        for (const ch of lastS) { if (isCjk(ch) || !isAlnum(ch) || !isAlnum(prev)) units++; prev = ch; }
        // 3 行以内的短段落：最后一行只剩两个字也算（卡片说明、表单提示这类短文字，两个字掉在最后一行和孤字一样难看）
        if (units > 2 || (units === 2 && lines.length > 3)) continue;
        // 一整块不能断开的内容（电话号码、邮箱、长单词、长数字）单独落在最后一行，宽度超过 3 个字，读起来是一整块，不算孤字
        if (units <= 1 && lines[lines.length - 1].x1 - lines[lines.length - 1].x0 > fs * 3) continue;
        const all = raw.replace(/\s+/g, ' ').trim();
        const what = `${nmOf(el)}“${all.slice(0, 16)}${all.length > 16 ? '…' : ''}”的最后一行只剩「${lastS}」`;
        if (head) { if (units <= 1) headHard.push(what); else headShort.push(what); }
        else if (units <= 2) body.push(what);
      }
      out.orphans = { heads, paras, headHard, headShort, body, punctHeads, auto: document.querySelectorAll('[data-mx-orphan]').length, autoNames: Array.from(document.querySelectorAll('[data-mx-orphan]')).slice(0, 5).map(nmOf), hasScript: Array.from(document.scripts).some((sc) => /__mxOrphans/.test(sc.textContent || '')), imgs: document.querySelectorAll('img[src]').length,
        used: (() => { const set = new Set(); for (const el of document.querySelectorAll('body [class]')) for (const c of el.classList) set.add(c); return Array.from(set); })(),
        mediaC: (() => { const set = new Set(); const walk = (rules, inMedia) => { for (const r of rules) { if (r.type === 4 || r.type === 12) { try { walk(r.cssRules, inMedia || r.type === 4); } catch {} } else if (inMedia && r.selectorText) for (const m of r.selectorText.matchAll(/\.([A-Za-z_][\w-]*)/g)) set.add(m[1]); } }; for (const sh of document.styleSheets) { try { walk(sh.cssRules, false); } catch {} } return Array.from(set); })() };
    } catch (e) { out.orphans = { error: String(e) }; }
  } catch (e) { out.text = { error: String(e) }; }

  // ---------- 颜色 / 形状 / 装饰 ----------
  try {
    const bgH = {}, radiusH = {}, shadowH = {}, borderH = {};
    let gradients = 0, largeGradients = 0, glows = 0, coloredGlows = 0, hairlineBorders = 0, cards = 0, nestedCards = 0;
    const all = Array.from(document.querySelectorAll('body *'));
    const isCardLike = (el, cs, r) => { const rad = parseFloat(cs.borderTopLeftRadius) || 0; const hasBg = (() => { const c = parseColor(cs.backgroundColor); return c && c[3] > 0.25; })(); const hasShadow = cs.boxShadow && cs.boxShadow !== 'none'; const hasBorder = parseFloat(cs.borderTopWidth) > 0 && (() => { const c = parseColor(cs.borderTopColor); return c && c[3] > 0.25; })(); return (hasBg || hasShadow || hasBorder) && rad >= 6 && r.width * r.height > 6000; };
    const rows = [], largeSamples = [];
    let purpleArea = 0, totalBgArea = 0;
    for (const el of all) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|PATH|LINE|CIRCLE|RECT|G|DEFS|CLIPPATH|LINEARGRADIENT|STOP|POLYGON|ELLIPSE|TEXT|TSPAN|SYMBOL|USE)$/.test(el.tagName)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
      const area = r.width * r.height;
      const bg = parseColor(cs.backgroundColor);
      if (bg && bg[3] >= 0.5 && !cs.backgroundColor.includes(' 0)')) {
        const key = `rgb(${Math.round(bg[0])},${Math.round(bg[1])},${Math.round(bg[2])})`;
        bgH[key] = (bgH[key] || 0) + Math.min(area, vw * vh);
        if (el.children.length === 0 || area > vw * vh * 0.2) { totalBgArea += Math.min(area, vw * vh); const [h, s, l] = toHsl(bg); if (h >= 225 && h <= 300 && s >= 35 && l >= 25 && l <= 75) purpleArea += Math.min(area, vw * vh); }
      }
      const bi = cs.backgroundImage;
      if (bi && bi.includes('gradient')) { gradients++; if (area > vw * vh * 0.12) { largeGradients++; if (largeSamples.length < 4) largeSamples.push(el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '') + '（' + Math.round(r.width) + '×' + Math.round(r.height) + '）'); } }
      const sh = cs.boxShadow;
      if (sh && sh !== 'none') { shadowH[sh.replace(/rgba?\([^)]*\)/, 'C').slice(0, 48)] = 1; const blurs = Array.from(sh.matchAll(/-?\d+px\s+-?\d+px\s+(\d+)px/g)).map((m) => Number(m[1])); const sc = parseColor((sh.match(/rgba?\([^)]*\)/) || [])[0]); const colored = !!(sc && sc[3] > 0.05 && Math.max(sc[0], sc[1], sc[2]) - Math.min(sc[0], sc[1], sc[2]) > 30); if (blurs.some((x) => x >= 24)) { glows++; if (colored) coloredGlows++; } }
      const bw = parseFloat(cs.borderTopWidth) || 0;
      if (bw > 0) { borderH[bw] = (borderH[bw] || 0) + 1; const bc = parseColor(cs.borderTopColor); if (bw <= 1 && bc && bc[3] < 0.5 && bc[3] > 0) hairlineBorders++; }
      const rad = round05(parseFloat(cs.borderTopLeftRadius) || 0);
      if (rad > 0) radiusH[rad] = (radiusH[rad] || 0) + 1;
      if (isCardLike(el, cs, r)) { cards++; if (el.parentElement && el.parentElement.closest('*') && (() => { let p = el.parentElement; while (p && p !== document.body) { const pcs = getComputedStyle(p); if (isCardLike(p, pcs, p.getBoundingClientRect())) return true; p = p.parentElement; } return false; })()) nestedCards++; }
    }
    // 等宽卡片行：同一父元素下 ≥3 个同排、同宽（±2%）的卡片
    // 这条要抓的是"清一色三等分的文字功能卡"。照片墙、商品卡、领养卡这类以图为主的卡片，等宽并排是常态，不算：
    // 卡片里最大的一块位图（img / picture / video / canvas / 带位图的 svg / 背景图）盖住卡片一半以上，就不计。
    // 第 13 轮：猫咪站的猫卡墙（图占 79% 到 84%）、活动卡（64%）、领养卡（69%）都被点了名；真正的功能卡、价格卡图占都在 10% 以下
    const imgShare = (k, kr) => {
      const area = Math.max(1, kr.width * kr.height);
      const inter = (r) => Math.max(0, Math.min(kr.right, r.right) - Math.max(kr.left, r.left)) * Math.max(0, Math.min(kr.bottom, r.bottom) - Math.max(kr.top, r.top));
      let s = 0;
      for (const im of k.querySelectorAll('img, picture, video, canvas, svg')) {
        if (im.tagName === 'SVG' && !im.querySelector('image')) continue;   // 纯矢量的图标、插画不算图
        const r = im.getBoundingClientRect();
        if (r.width < 24 || r.height < 24 || !isVisible(im, r)) continue;
        if (im.tagName === 'IMG' && !(im.complete && im.naturalWidth > 0)) continue;
        s = Math.max(s, inter(r) / area);
      }
      for (const e of [k, ...Array.from(k.children), ...Array.from(k.children).flatMap((c) => Array.from(c.children))]) { const bi = getComputedStyle(e).backgroundImage; if (bi && bi.includes('url(')) s = Math.max(s, inter(e.getBoundingClientRect()) / area); }
      return s;
    };
    let uniformRows = 0, uniformRowSamples = [];
    for (const parent of all) {
      const kids = Array.from(parent.children).filter((k) => { const r = k.getBoundingClientRect(); if (!(r.width > 80 && r.height > 60 && isVisible(k, r) && isCardLike(k, getComputedStyle(k), r))) return false; return imgShare(k, r) < 0.5; });
      if (kids.length < 3) continue;
      const byTop = {};
      for (const k of kids) { const t = Math.round(k.getBoundingClientRect().top / 12); (byTop[t] = byTop[t] || []).push(k); }
      for (const t of Object.keys(byTop)) {
        const row = byTop[t];
        if (row.length >= 3) { const ws = row.map((k) => k.getBoundingClientRect().width); const avg = ws.reduce((s, x) => s + x, 0) / ws.length; if (ws.every((w) => Math.abs(w - avg) / avg < 0.02)) { uniformRows++; if (uniformRowSamples.length < 4) uniformRowSamples.push(`${row.length}×${Math.round(avg)}px`); } }
      }
    }
    const bgTop = histTop(bgH, 8);
    out.visual = {
      bgColors: Object.keys(bgH).length, bgTop: bgTop.map(([k, v]) => `${k}:${Math.round((v / Math.max(1, totalBgArea || 1)) * 100)}%`),
      purpleBgShare: totalBgArea ? Math.round((purpleArea / totalBgArea) * 100) : 0,
      gradients, largeGradients, largeGradientSamples: largeSamples, glows, coloredGlows, hairlineBorders,
      distinctRadii: Object.keys(radiusH).length, radii: histTop(radiusH, 6).map(([k]) => `${k}`), distinctShadows: Object.keys(shadowH).length, borderWidths: Object.keys(borderH).sort((a, b) => a - b).join(','),
      cards, nestedCards, uniformCardRows: uniformRows, uniformRowSamples,
    };
    // 区块节奏：body/main 直接子区块的上下内边距
    const pads = [];
    const roots = Array.from(document.querySelectorAll('body > main > *, body > div > main > *, main > section, body > section, body > div > section'));
    for (const s of roots) { const cs = getComputedStyle(s); const pt = parseFloat(cs.paddingTop) || 0, pb = parseFloat(cs.paddingBottom) || 0; const r = s.getBoundingClientRect(); if (r.height > 120) pads.push(`${Math.round(pt)}/${Math.round(pb)}`); }
    out.sections = { count: pads.length, paddings: pads.slice(0, 14).join(' ') };
    // 首屏
    try {
      const h1 = Array.from(document.querySelectorAll('h1, [role="heading"][aria-level="1"]')).find((e) => e.getBoundingClientRect().width > 0);
      const hero = h1 ? h1.closest('section, header, main, div') : null;
      let imgArea = 0, svgBig = 0, svgIcons = 0;
      const shown = (el) => { for (let e = el; e && e !== document.documentElement; e = e.parentElement) { const s = getComputedStyle(e); if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) < 0.05) return false; } return true; };
      let broken = 0;
      for (const im of document.querySelectorAll('img, picture, video, canvas')) {
        const r = im.getBoundingClientRect();
        if (r.width <= 20 || r.height <= 20 || !shown(im)) continue;
        // 只统计真正渲染出来的图：隐藏的不算，加载失败的也不算（并单独计数）
        if (im.tagName === 'IMG' && !(im.complete && im.naturalWidth > 0)) { broken++; continue; }
        imgArea += Math.min(r.width * r.height, vw * vh);
      }
      // 图片被拉伸变形：显示出来的宽高比和原图差 4% 以上，而且没用 object-fit: cover / contain。
      // 第 13 轮真实试用：构建时写进 img 的 width/height 属性把页面自己写的 aspect-ratio 压住，照片被拉成细高条，别的规则都没报
      const distort = [];
      for (const im of document.querySelectorAll('img')) {
        if (!(im.complete && im.naturalWidth > 0)) continue;
        const r = im.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) continue;
        if (/^(cover|contain|scale-down)$/.test(getComputedStyle(im).objectFit)) continue;
        const nat = im.naturalWidth / im.naturalHeight;
        if (Math.abs(r.width / r.height / nat - 1) > 0.04) distort.push('img' + (im.classList && im.classList.length ? '.' + im.classList[0] : '') + '（' + (im.alt || '').replace(/\s+/g, ' ').trim().slice(0, 12) + '）显示 ' + Math.round(r.width) + '×' + Math.round(r.height) + '，原图 ' + im.naturalWidth + '×' + im.naturalHeight);
      }
      for (const sv of document.querySelectorAll('svg')) { const r = sv.getBoundingClientRect(); if (r.width * r.height > 9000) svgBig++; else if (r.width > 6) svgIcons++; }
      out.media = { rasterAreaShare: Math.round((imgArea / (vw * vh)) * 100), bigSvg: svgBig, svgIcons, imgCount: document.querySelectorAll('img').length, brokenImages: broken, imgSrcs: Array.from(document.querySelectorAll('img')).slice(0, 8).map((i) => (i.getAttribute('src') || '').slice(0, 48)), imgDistort: { count: distort.length, samples: distort.slice(0, 4) } };
      out.hero = h1 ? { top: Math.round(h1.getBoundingClientRect().top), h1WidthShare: Math.round((h1.getBoundingClientRect().width / vw) * 100) } : null;
    } catch (e) { out.media = { error: String(e) }; }
  } catch (e) { out.visual = { error: String(e) }; }

  // ---------- 首屏强调色计数 ----------
  // 强调色实色出现在哪些元素上：底色等于强调色，或文字颜色等于强调色。嵌套的只算最外层一个。
  try {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
    document.body.appendChild(probe);
    const toRGB = (v) => { probe.style.color = ''; probe.style.color = v || ''; const c = getComputedStyle(probe).color; return /^rgba?\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(c) ? null : c; };
    const accent = toRGB(getComputedStyle(document.documentElement).getPropertyValue('--accent'));
    // 浅底（--accent-soft 一类的底色）上的强调色字是"浅底标签"，LOOK.md 和硬规则 4 都说它不算。求出每个元素实际的底色来排除
    const soft = toRGB(getComputedStyle(document.documentElement).getPropertyValue('--accent-soft'));
    const bgOf = (el) => { let a = el; while (a && a !== document.documentElement) { const c = getComputedStyle(a).backgroundColor; const m = c && c.match(/[\d.]+\)$/); if (c && c !== 'transparent' && m && Number(m[0].replace(')', '')) >= 0.5) return c; a = a.parentElement; } return null; };
    probe.remove();
    let hits = 0; const hitSamples = [];
    if (accent) {
      for (const el of document.querySelectorAll('body *')) {
        if (SKIP_TAG_RE.test(el.tagName)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.top >= vh || r.width * r.height > vw * vh * 0.5) continue;
        // 头像、圆点这类小装饰不算，进度条、下划线这类细条也不算
        if ((r.width < 28 && r.height < 28) || r.width < 14 || r.height < 14) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
        // 导航、标签页、分段切换、分页里的链接（"你在这里"这类指路的当前项）不算：它们是页面的结构，不是内容里的强调。
        // 第 14 轮：后台页光侧栏当前项、分段切换、标签页当前项、主按钮就占满 4 处，内容区一点余地没有
        if (el.tagName === 'A' && el.closest('nav,[role=tablist],[role=tabgroup],[class*="tabs"],[class*="seg"],[class*="pager"],[class*="pagination"],[class*="tabbar"]')) continue;
        const isFill = cs.backgroundColor === accent;
        const isText = !isFill && cs.color === accent && Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.nodeValue || '').trim());
        if (!isFill && !isText) continue;
        if (isText && soft && bgOf(el) === soft) continue;   // 浅底上的字不算实色强调
        // 底色是强调色、里面只有一个字的，是头像
        if (isFill && (el.textContent || '').trim().length <= 1 && r.width < 44) continue;
        let anc = el.parentElement, nested = false;
        for (let k = 0; k < 4 && anc && anc !== document.body; k++, anc = anc.parentElement) { const acs = getComputedStyle(anc); if (acs.backgroundColor === accent || acs.color === accent) { nested = true; break; } }
        if (nested) continue;
        hits++;
        if (hitSamples.length < 8) hitSamples.push((isFill ? '底色 ' : '文字 ') + ((el.textContent || '').trim().slice(0, 12) || el.tagName.toLowerCase()) + '（' + el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '') + '）');
      }
    }
    out.accent = { color: accent, foldHits: hits, samples: hitSamples };
  } catch (e) { out.accent = { error: String(e) }; }

  // ---------- 版式几何：对齐 / 留白 / 平衡 ----------
  // 只用 getBoundingClientRect 的结果计算，对应经典版面美学度量里的 alignment / whitespace / balance
  try {
    const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|PATH|LINE|CIRCLE|RECT|G|DEFS|CLIPPATH|LINEARGRADIENT|STOP|POLYGON|ELLIPSE|TEXT|TSPAN|SYMBOL|USE)$/;
    const MEDIA = /^(IMG|VIDEO|CANVAS|PICTURE|SVG)$/;
    const hidden = (cs) => cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05;
    const ink = [];   // 文字行、图片、图形：算"墨"用
    const face = [];  // 带边框或投影的面（卡片、面板）：算留白用
    const els = [];   // 够大的块：算对齐用
    const inner = []; // 通栏区块里直接放的内容容器：算各区块的容器是否一致
    const rails = []; // 又窄又高的吸顶/固定侧栏：算空洞时按整页都有它来算
    for (const el of document.querySelectorAll('body *')) {
      if (SKIP.test(el.tagName)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > out.scrollHeight) continue;
      const cs = getComputedStyle(el);
      if (hidden(cs)) continue;
      const area = r.width * r.height;
      if (MEDIA.test(el.tagName)) { if (area > 400 && !(el.tagName === 'IMG' && !(el.complete && el.naturalWidth > 0))) ink.push(r); }
      else if (Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.nodeValue || '').trim())) ink.push(r);
      const bc = parseColor(cs.borderTopColor);
      if ((((parseFloat(cs.borderTopWidth) || 0) > 0 && bc && bc[3] > 0.3) || (cs.boxShadow && cs.boxShadow !== 'none')) && area > 2400) face.push(r);
      if (r.width >= vw * 0.2 && r.height >= 24) els.push({ el, r, cs });
      // 跟随的面板（侧栏、目录）：只要它所在的容器还在视口里，它就一直在用户眼前。按整列高度铺上，
      // 不然容器比它长的下半截会被量成"两侧有内容、中间空着"的洞（设置页的 sticky 右栏就是这样被误报的）
      if (cs.position === 'sticky' && r.width < vw * 0.5 && r.height >= 160) {
        const pe = el.parentElement, pcs = pe ? getComputedStyle(pe) : null, pr = pe ? pe.getBoundingClientRect() : r;
        if (cs.top !== 'auto' && cs.top !== '') rails.push({ left: r.left, right: r.right, top: r.top, bottom: Math.max(r.bottom, pr.bottom - (parseFloat(pcs.paddingBottom) || 0)) });
        else if (cs.bottom !== 'auto' && cs.bottom !== '') rails.push({ left: r.left, right: r.right, top: Math.min(r.top, pr.top + (parseFloat(pcs.paddingTop) || 0)), bottom: r.bottom });
        else rails.push(r);
      }
      // 固定定位的侧栏一直在视口里，才按整页高度铺；其它的按它实际占的那一段铺
      else if (cs.position === 'fixed' && r.width < vw * 0.5 && r.height >= vh * 0.6) rails.push({ left: r.left, right: r.right, top: 0, bottom: out.scrollHeight });
      else if (r.top <= 1 && r.width < vw * 0.5 && r.height >= out.scrollHeight * 0.6 && (parseFloat(cs.borderRightWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0 || (parseColor(cs.backgroundColor) || [0, 0, 0, 0])[3] > 0.5)) rails.push(r);
      if (r.width >= vw * 0.98 && r.height >= 40 && el.children.length) {
        const pl = r.left + (parseFloat(cs.paddingLeft) || 0), prm = r.right - (parseFloat(cs.paddingRight) || 0);
        const cw = prm - pl;
        for (const k of el.children) {
          const kr = k.getBoundingClientRect();
          if (kr.width >= cw * 0.5 && kr.width <= cw * 0.99 && kr.height >= 24) inner.push({ left: kr.left, right: kr.right });
        }
      }
    }
    // 留白：把页面切成 8px × 12px 的格子，标出有内容的格子，找最长的整行空白
    const RH = 8, CW = 12;
    const rows = Math.ceil(out.scrollHeight / RH), cols = Math.ceil(vw / CW);
    const grid = new Uint8Array(rows * cols);
    for (const r of ink.concat(face)) {
      const x0 = Math.max(0, Math.floor(r.left / CW)), x1 = Math.min(cols - 1, Math.floor((r.right - 1) / CW));
      const y0 = Math.max(0, Math.floor(r.top / RH)), y1 = Math.min(rows - 1, Math.floor((r.bottom - 1) / RH));
      for (let y = y0; y <= y1; y++) { const base = y * cols; for (let x = x0; x <= x1; x++) grid[base + x] = 1; }
    }
    const rowFilled = new Uint8Array(rows);
    for (let y = 0; y < rows; y++) { const base = y * cols; for (let x = 0; x < cols; x++) if (grid[base + x]) { rowFilled[y] = 1; break; } }
    let run = 0, maxRun = 0, bands60 = 0;
    for (let y = 0; y <= rows; y++) {
      if (y < rows && rowFilled[y]) { if (run * RH > vh * 0.6) bands60++; if (run > maxRun) maxRun = run; run = 0; } else run++;
    }
    out.whitespace = { maxEmptyBandPx: maxRun * RH, maxEmptyBandVh: Math.round((maxRun * RH / vh) * 100) / 100, emptyBandsOver60vh: bands60, pageVh: Math.round((out.scrollHeight / vh) * 100) / 100 };
    // 空洞：另建一张格子，把侧栏按整页高度铺上。再看每一行里"第一个有内容的格子到最后一个之间"空着的格子，
    // 这些格子里最大的全空矩形就是洞。两侧贴着页面边缘的留白不算（那是版心外的边距，或者区块之间的间距）。
    try {
      const grid2 = grid.slice();
      for (const r of rails) {
        const x0 = Math.max(0, Math.floor(r.left / CW)), x1 = Math.min(cols - 1, Math.floor((r.right - 1) / CW));
        // 只铺它实际占的那一段行。以前不分位置、从页面最顶端铺到最底端：跟随的右栏从 161px 才开始，
        // 却被铺到了上面的页头那一行，页头右侧就被量成了"两边有内容、中间空着"的洞
        const y0 = Math.max(0, Math.floor((r.top == null ? 0 : r.top) / RH)), y1 = Math.min(rows - 1, Math.floor(((r.bottom == null ? out.scrollHeight : r.bottom) - 1) / RH));
        for (let y = y0; y <= y1; y++) { const base = y * cols; for (let x = x0; x <= x1; x++) grid2[base + x] = 1; }
      }
      const innerEmpty = new Uint8Array(rows * cols);
      for (let y = 0; y < rows; y++) {
        const base = y * cols;
        let first = -1, last = -1;
        for (let x = 0; x < cols; x++) if (grid2[base + x]) { if (first < 0) first = x; last = x; }
        if (first < 0 || last - first < 8) continue;
        for (let x = first + 1; x < last; x++) if (!grid2[base + x]) innerEmpty[base + x] = 1;
      }
      const hts = new Int32Array(cols), st = [];
      let best = { area: 0, w: 0, h: 0, top: 0 };
      for (let y = 0; y < rows; y++) {
        const base = y * cols;
        for (let x = 0; x < cols; x++) hts[x] = innerEmpty[base + x] ? hts[x] + 1 : 0;
        st.length = 0;
        for (let x = 0; x <= cols; x++) {
          const h = x === cols ? 0 : hts[x];
          let start = x;
          while (st.length && st[st.length - 1][1] >= h) {
            const [sx, sh] = st.pop();
            const a2 = sh * (x - sx);
            if (a2 > best.area) best = { area: a2, w: (x - sx) * CW, h: sh * RH, top: (y + 1 - sh) * RH, left: sx * CW };
            start = sx;
          }
          st.push([start, h]);
        }
      }
      // 卡片之间 20px 左右的缝也算"中间空着"，但只有又宽（超过 1/4 屏）又高（超过 96px）的才算洞
      out.holes = null;
      if (best.w >= vw * 0.25 && best.h >= 96) {
        // 这块洞两边各是什么（点名用）：和它在同一段高度上、紧贴左右两边、自己带文字或图片的元素
        const box = { l: best.left, r: best.left + best.w, t: best.top, b: best.top + best.h };
        const nameOf = (el) => { const tx = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 10); return el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '') + (tx ? '“' + tx + '”' : ''); };
        let dl = 1e9, dr = 1e9, sideL = '', sideR = '';
        for (const el of document.querySelectorAll('body *')) {
          if (SKIP.test(el.tagName)) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 12 || r.height < 12) continue;
          if (r.bottom < box.t + 8 || r.top > box.b - 8) continue;
          if (!MEDIA.test(el.tagName) && !Array.from(el.childNodes).some((c) => c.nodeType === 3 && (c.nodeValue || '').trim())) continue;
          if (r.right <= box.l + 4 && box.l - r.right < dl) { dl = box.l - r.right; sideL = nameOf(el); }
          if (r.left >= box.r - 4 && r.left - box.r < dr) { dr = r.left - box.r; sideR = nameOf(el); }
        }
        out.holes = { w: best.w, h: best.h, top: best.top, left: best.left, sideL, sideR };
      }
    } catch (e) { out.holes = { error: String(e) }; }
    // 并排的两块高度差：同一容器里肩并肩的两块，短的那块比长的那块矮 100px 以上，下面就空出一块
    try {
      const gaps = [];
      const nm = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
      for (const el of document.querySelectorAll('body *')) {
        if (SKIP.test(el.tagName)) continue;
        const kids = Array.from(el.children).filter((k) => {
          const r = k.getBoundingClientRect(), cs = getComputedStyle(k);
          return r.width >= 200 && r.height >= 60 && r.bottom > 0 && r.top < out.scrollHeight && !hidden(cs) && cs.position !== 'absolute' && cs.position !== 'fixed' && cs.position !== 'sticky';
        });
        if (kids.length < 2 || kids.length > 6) continue;
        for (let i = 0; i < kids.length - 1; i++) {
          const a = kids[i].getBoundingClientRect(), b = kids[i + 1].getBoundingClientRect();
          const ov = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (b.left < a.right - 4 || ov < Math.min(a.height, b.height) * 0.4) continue; // 不算肩并肩
          // 只看两块都是卡片或面板的：有描边、投影，或者底色和父元素不一样。文字列旁边放一张小卡不算
          const isFace = (el) => { const cs = getComputedStyle(el); const bg = parseColor(cs.backgroundColor); const pb = parseColor(getComputedStyle(el.parentElement).backgroundColor); return (parseFloat(cs.borderTopWidth) > 0 && (parseColor(cs.borderTopColor) || [0, 0, 0, 0])[3] > 0.3) || (cs.boxShadow && cs.boxShadow !== 'none') || !!(bg && bg[3] > 0.5 && !(pb && pb[3] > 0.5 && bg.join() === pb.join())); };
          if (!isFace(kids[i]) || !isFace(kids[i + 1])) continue;
          const shorter = Math.min(a.height, b.height), taller = Math.max(a.height, b.height);
          const diff = Math.round(taller - shorter);
          // 带上两块各自的标题，看提醒的人不用再猜是哪两块
          const tt = (el) => { const h = el.querySelector('h1,h2,h3,.h2,.panel-head,label'); const s = h ? (h.textContent || '').trim().slice(0, 12) : ''; return s ? '“' + s + '”' : ''; };
          if (diff >= 100 && shorter >= taller * 0.25) gaps.push({ diff, top: Math.round(Math.min(a.top, b.top)), text: `${tt(kids[i]) || nm(kids[i])}(${Math.round(a.height)}px) 与 ${tt(kids[i + 1]) || nm(kids[i + 1])}(${Math.round(b.height)}px)` });
        }
      }
      gaps.sort((x, y) => y.diff - x.diff);
      out.sideGaps = { count: gaps.length, samples: gaps.slice(0, 3).map((g) => `第 ${Math.floor(g.top / vh) + 1} 屏：${g.text} 差 ${g.diff}px`) };
    } catch (e) { out.sideGaps = { error: String(e) }; }
    // 平衡：首屏内的"墨"以页面中线切开后，左右各占多少（%），以及面积重心偏离中线多少（%）
    let area = 0, mx = 0, left = 0, right = 0;
    for (const r of ink) {
      const y0 = Math.max(r.top, 0), y1 = Math.min(r.bottom, vh); if (y1 <= y0) continue;
      const h = y1 - y0, l = Math.max(r.left, 0), rr = Math.min(r.right, vw); if (rr <= l) continue;
      const wl = Math.max(0, Math.min(rr, vw / 2) - l), wr = Math.max(0, rr - Math.max(l, vw / 2));
      const a = (wl + wr) * h; if (a <= 0) continue;
      area += a; left += wl * h; right += wr * h;
      mx += (wl * (l + Math.min(rr, vw / 2)) / 2 + wr * (Math.max(l, vw / 2) + rr) / 2) * h;
    }
    out.balance = area ? { foldComX: Math.round((mx / area / vw - 0.5) * 100), foldLeftShare: Math.round((left / area) * 100), foldRightShare: Math.round((right / area) * 100) } : null;
    // 对齐（局部规则）：每个够大的块，相对父元素的内容框应当是"贴左 / 贴右 / 占满 / 居中"之一；
    // 同一排有三个以上兄弟时（flex、grid、表格都算），改成看相邻间隙是否一致。
    // 随手写的 margin-left: 37px、translate、宽度差几个像素，都会在这里现形。
    let total = 0, off = 0; const offSamples = [];
    const near = (x, y) => Math.abs(x - y) <= 3;
    for (const { el, r, cs } of els) {
      if (cs.position === 'absolute' || cs.position === 'fixed') continue; // 浮层与装饰性定位不参与
      if (el.parentElement && el.parentElement.closest('svg')) continue; // 图形内部的部分（图表的绘图区、坐标轴组）不是版面块
      const par = el.parentElement;
      if (!par || par === document.body || /^(HTML|BODY|MAIN)$/.test(par.tagName)) continue;
      const pr = par.getBoundingClientRect();
      if (pr.width < r.width * 0.9) continue; // 父元素比子元素还窄（溢出式布局），不评判
      const pcs = getComputedStyle(par);
      const pl = pr.left + (parseFloat(pcs.paddingLeft) || 0) + (parseFloat(pcs.borderLeftWidth) || 0);
      const prm = pr.right - (parseFloat(pcs.paddingRight) || 0) - (parseFloat(pcs.borderRightWidth) || 0);
      total++;
      let ok = near(r.left, pl) || near(r.right, prm) || near((r.left + r.right) / 2, (pl + prm) / 2);
      if (!ok) {
        const sibs = Array.from(par.children).map((k) => k.getBoundingClientRect()).filter((kr) => kr.width > 8 && Math.min(kr.bottom, r.bottom) - Math.max(kr.top, r.top) > 0).sort((x, y) => x.left - y.left);
        if (sibs.length >= 3) {
          const gaps = []; for (let i = 1; i < sibs.length; i++) gaps.push(sibs[i].left - sibs[i - 1].right);
          const mean = gaps.reduce((x, g) => x + g, 0) / gaps.length;
          if (gaps.every((g) => Math.abs(g - mean) <= 2)) ok = true;
        }
      }
      if (!ok) { off++; if (offSamples.length < 6) offSamples.push(`${el.tagName.toLowerCase()}${el.classList && el.classList.length ? '.' + Array.from(el.classList).slice(0, 2).join('.') : ''}（位置 ${Math.round(r.left)},${Math.round(r.top)}，大小 ${Math.round(r.width)}×${Math.round(r.height)}）`); }
    }
    // 容器漂移：各通栏区块的内容容器，左边缘（或右边缘）在区块之间最大相差多少像素。
    // 1180 / 1200 / 1140 混用、某个区块多写了 16px 内边距，都会在这里现形。
    const lefts = inner.filter((x) => (x.left + x.right) / 2 < vw / 2).map((x) => x.left);
    const rights = inner.filter((x) => (x.left + x.right) / 2 >= vw / 2).map((x) => x.right);
    const spread = (xs) => (xs.length > 1 ? Math.round((Math.max(...xs) - Math.min(...xs)) * 10) / 10 : 0);
    out.alignment = { blocks: total, offgridShare: total ? Math.round((off / total) * 100) : null, offgrid: offSamples, containers: inner.length, containerDriftPx: Math.max(spread(lefts), spread(rights)) };
  } catch (e) { out.layoutError = String(e); }

  // ---------- 内容 slop 信号 ----------
  try {
    const bodyText = document.body.innerText || '';
    const html = document.documentElement.outerHTML;
    const count = (re) => ((bodyText.match(re) || []).length);
    const STOCK_RE = /一站式|全方位|赋能|助力|无缝|重塑(?!形)|颠覆|开启.{0,6}之旅|让.{1,12}更简单|智能化解决方案|降本增效|卓越|匠心|极致|引领未来|重新定义/g;
    const LOREM_RE = /lorem ipsum|placeholder text|示例文本|占位(符|图|文本|内容|段落)|待补充|此处(填|放|插入)/gi;
    const words = (re) => { const m = {}; for (const w of bodyText.match(re) || []) m[w] = (m[w] || 0) + 1; return Object.keys(m).sort((x, y) => m[y] - m[x]).slice(0, 4).map((w) => w + '×' + m[w]); };
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/gu;
    let emojiInUi = 0;
    for (const el of document.querySelectorAll('h1,h2,h3,h4,button,a,nav *,li,[class*="icon"],[class*="logo"]')) { const t = el.textContent || ''; if (!el.querySelector('h1,h2,h3,h4,p')) emojiInUi += (t.match(emojiRe) || []).length; }
    out.content = {
      zhStock: count(STOCK_RE),
      stockWords: words(STOCK_RE),
      enStock: count(/seamless|elevate|unleash|unlock|supercharge|revolutioniz|next-level|cutting-edge|empower|transform(?:ing)? your|effortless|redefin/gi),
      inventedStats: count(/\b(?:10|100)\s?[x×]|99\.9%\|\b\d{2,}\+%\s+(?:faster|more)/g),
      // 骨架自带的占位词（"区块标题""一句话说明"这种）漏改了，以前机审抓不到，只能靠看图（第 9 轮电商页）。
      // 标题里出现、或者某个段落和按钮整个就是这一句，都算。只收不可能出现在真页面里的说法，"品牌故事"这种像真内容的没收
      lorem: (() => {
        const SKEL_HEAD = /区块标题|一句话说明|卡片标题|卡的标题|小节标题|小节[一二三](?!步)|分组标题|侧栏小标题|界面标题|看板标题|副线产品标题|说明卡标题|提示标题|条目标题|开关标题|页面标题|页面名|产品名(?!称)|功能名|品牌名|站点名|字段名(?!称)|步骤名|客户名[一二三四五]|栏目[一二三]|两行大标题|两行标题|文章标题/g;
        const SKEL_EXACT = /^(一句话说明|一句话。?|一句主张|一句号召|一行说明|一行小字说明|一行数据|一行明细|一个结果|一个具体的参数|这个数字的含义|这个看板|这个页面|主按钮|次按钮|短字段|多行字段|下拉字段|中文名|具体信息|具体号码|具体地址|具体时间|客户名[一二三四五]|方案[一二三]|选项[一二三]|步骤[一二三]|两行大标题|第二行.*|产品名 · 使用场景.*)$/;
        const headText = Array.from(document.querySelectorAll('h1,h2,h3,h4')).map((e) => e.textContent || '').join('\n');
        const skel = (headText.match(SKEL_HEAD) || []).concat(Array.from(document.querySelectorAll('p, small, label, figcaption, dd, dt, summary, button, a, td, th')).map((e) => (e.textContent || '').trim()).filter((t) => SKEL_EXACT.test(t)));
        if (/页面标题|站点名|产品名/.test(document.title || '')) skel.push('浏览器标签标题（<title>）还写着「' + document.title + '」');
        window.__mxSkel = skel;
        return count(LOREM_RE) + skel.length;
      })(),
      loremWords: (() => {
        const m = {}; for (const w of (bodyText.match(LOREM_RE) || []).concat(window.__mxSkel || [])) m[w] = (m[w] || 0) + 1;
        return Object.keys(m).sort((x, y) => m[y] - m[x]).slice(0, 6).map((w) => w + '×' + m[w]);
      })(),
      emojiInUi,
      placeholderImgHosts: (html.match(/placehold\.co|picsum\.photos|placekitten\.com|via\.placeholder|unsplash\.com/gi) || []).length,
      capsLabels: Array.from(document.querySelectorAll('span,div,p,small,em,b,strong')).filter((e) => { const cs = getComputedStyle(e); return cs.textTransform === 'uppercase' && e.children.length === 0; }).length,
      numberedHeads: Array.from(document.querySelectorAll('h2,h3')).filter((e) => /^\s*(?:0?\d[\.、\s]|第[一二三四五六七八九十]+步|[①②③④⑤⑥⑦⑧⑨])/.test(e.textContent || '')).length,
    };
  } catch (e) { out.content = { error: String(e) }; }

  // ---------- 动效 / 可访问性 ----------
  try {
    let anims = 0, reduced = false;
    for (const sh of Array.from(document.styleSheets)) {
      let rules; try { rules = sh.cssRules; } catch { continue; }
      const walk = (rs) => { for (const r of Array.from(rs || [])) { if (r.type === CSSRule.MEDIA_RULE) { if (/prefers-reduced-motion/.test(r.conditionText || r.media?.mediaText || '')) reduced = true; walk(r.cssRules); } else if (r.type === CSSRule.KEYFRAMES_RULE) anims++; } };
      walk(rules);
    }
    out.motion = { keyframes: anims, reducedMotion: reduced, inlineTransition: (document.documentElement.outerHTML.match(/transition\s*:/g) || []).length };
    const inter = Array.from(document.querySelectorAll('a[href],button,input,select,summary,[role="button"]')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    // 小点击目标：高或宽不到 20px 的可点元素。正文里的行内文字链接不算（它们天然只有一行字高）。
    const smallTargets = inter.filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); if (e.tagName === 'A' && cs.display === 'inline' && cs.borderTopWidth === '0px' && cs.backgroundColor === 'rgba(0, 0, 0, 0)') return false; return r.height < 20 || r.width < 20; });
    const smallTargetSamples = smallTargets.slice(0, 4).map((e) => ((e.textContent || '').trim().slice(0, 8) || e.tagName.toLowerCase()) + ' ' + Math.round(e.getBoundingClientRect().width) + '×' + Math.round(e.getBoundingClientRect().height));
    const smallN = smallTargets.length;
    out.a11y = { lang: de.lang || '', title: document.title || '', interactive: inter.length, smallTargets: smallN, smallTargetSamples, imgNoAlt: Array.from(document.querySelectorAll('img')).filter((i) => !i.alt && i.getAttribute('alt') !== '').length, h1Count: document.querySelectorAll('h1').length };
  } catch (e) { out.motion = { error: String(e) }; }
  // ---------- 粗体的字重有没有字体可用 ----------
  // 元素写了 font-weight: 800，但它用的内嵌字体只到 600 时，浏览器会不声不响地画成 600，不报错，页面上就是"标题不够重"。
  // 字体文件自身的字重是否属实由 fontfit 在构建时核对（那里能读字体表）；这里只查页面的用法和内嵌的字重对不对得上。
  try {
    const faces = [];
    for (const sh of Array.from(document.styleSheets)) {
      let rules; try { rules = sh.cssRules; } catch { continue; }
      for (const r of Array.from(rules)) {
        if (r.type !== CSSRule.FONT_FACE_RULE) continue;
        const fam = r.style.getPropertyValue('font-family').replace(/["']/g, '').trim().split(',')[0];
        const w = (r.style.getPropertyValue('font-weight') || '400').trim();
        const mm = w.match(/^(\d+)\s+(\d+)$/);
        const single = parseInt(w, 10) || 400;
        faces.push({ family: fam, lo: mm ? +mm[1] : single, hi: mm ? +mm[2] : single });
      }
    }
    const gaps = {}; let checked = 0;
    if (faces.length) {
      for (const el of document.querySelectorAll('body *')) {
        if (SKIP_TAG_RE.test(el.tagName)) continue;
        if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.nodeValue || '').trim())) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none') continue;
        const w = parseFloat(cs.fontWeight);
        if (!(w >= 600)) continue;
        const fams = cs.fontFamily.split(',').map((f) => f.replace(/["']/g, '').trim());
        const own = faces.filter((f) => fams.includes(f.family));
        if (!own.length) continue; // 用的是系统字体，无从核对
        checked++;
        // 差 100 以内浏览器会自己选最近的一档，画出来是对的，不算问题（写了 700、内嵌到 600，画出来就是 600）
        if (own.some((f) => w >= f.lo - 100 && w <= f.hi + 100)) continue;
        const have = own.map((f) => (f.lo === f.hi ? String(f.lo) : f.lo + '-' + f.hi)).join('/');
        const k = `${fams[fams.findIndex((x) => own.some((f) => f.family === x))]} 写了 ${w}，内嵌的只有 ${have}`;
        gaps[k] = (gaps[k] || 0) + 1;
      }
    }
    out.weightGaps = { faces: faces.length, checked, count: Object.values(gaps).reduce((a, b) => a + b, 0), samples: Object.keys(gaps).sort((a, b) => gaps[b] - gaps[a]).slice(0, 3) };
  } catch (e) { out.weightGaps = { error: String(e) }; }
  // ---------- hidden 属性没生效 / 胶囊被拉成通栏 ----------
  // 给元素写了 hidden，又给它写了 display:grid 或 flex：hidden 被盖掉，本该藏起来的那一组（上个月的数据、没选中的标签页）照样显示。
  // 第 10 轮的手机记账页就这样两组数据卡同时显示，机审判"通过"，靠看图才发现。
  try {
    const nmW = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const badHidden = [];
    const hiddenEls = Array.from(document.querySelectorAll('body [hidden]')).filter((el) => !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(el.tagName));
    for (const el of hiddenEls) {
      if (el.closest('details:not([open])') && !el.closest('summary')) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05 || r.width < 4 || r.height < 4) continue;
      badHidden.push(nmW(el) + '「' + (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 14) + '」');
    }
    // 胶囊、小标签本来只有几个字宽。自己的断点规则给它写了 width:100%（元素同时挂着 .pill），就被拉成一条通栏色带。
    // 和它所在的"一行"比：往上找到第一个宽度够 240px 的块容器（表格里的胶囊和整张表比，不会误报）
    const PSEL = '[class*="pill"], [class*="chip"], [class*="badge"]';
    const stretched = [];
    for (const el of document.querySelectorAll(PSEL)) {
      if (el.closest('svg') || el.closest('details:not([open])') || el.querySelector(PSEL)) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 40) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || Array.from(txt).length > 10) continue;
      let line = el.parentElement;
      while (line && line !== document.body && line.clientWidth < 240) line = line.parentElement;
      if (line && line !== document.body && line.clientWidth && r.width >= line.clientWidth * 0.7) stretched.push(nmW(el) + '「' + txt.slice(0, 10) + '」宽 ' + Math.round(r.width) + 'px（所在的一行 ' + line.clientWidth + 'px）');
    }
    out.widgets = { hiddenTotal: hiddenEls.length, badHidden: badHidden.slice(0, 4), stretched: stretched.slice(0, 4) };
  } catch (e) { out.widgets = { error: String(e) }; }

  // ---------- 并排的两栏，短的一栏下面空出多少 ----------
  // 以前只靠看图。这里量：多栏容器里每一栏的内容到哪儿为止，离容器底部还差多少。
  // 吸顶的目录、作者已经让各栏各自高度的（align-items:start、align-self:start）不算，那是设计。
  try {
    const SKIPC = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH|LINE|CIRCLE|RECT|G|POLYGON|DEFS|CLIPPATH|LINEARGRADIENT|STOP|USE)$/;
    const hid = (cs) => cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05;
    const nmC = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const inkEls = [];
    for (const k of document.querySelectorAll('body *')) {
      if (SKIPC.test(k.tagName)) continue;
      const kcs = getComputedStyle(k);
      if (hid(kcs) || kcs.position === 'absolute' || kcs.position === 'fixed') continue;
      const kr = k.getBoundingClientRect();
      if (kr.width < 3 || kr.height < 3) continue;
      const hasText = Array.from(k.childNodes).some((n) => n.nodeType === 3 && n.nodeValue.trim());
      const isMedia = /^(IMG|VIDEO|CANVAS|INPUT|BUTTON|SELECT|TEXTAREA)$/.test(k.tagName);
      const bgc = parseColor(kcs.backgroundColor);
      const hasFace = (parseFloat(kcs.borderTopWidth) > 0 && parseFloat(kcs.borderBottomWidth) > 0) || !!(bgc && bgc[3] >= 0.5) || kcs.boxShadow !== 'none';
      if (hasText || isMedia || hasFace) inkEls.push({ el: k, l: kr.left, r: kr.right, t: kr.top, b: kr.bottom, w: kr.width });
    }
    const colGaps = [];
    for (const el of document.querySelectorAll('body *')) {
      if (SKIPC.test(el.tagName)) continue;
      const cs = getComputedStyle(el);
      let cols = 0;
      if (cs.display === 'grid') cols = cs.gridTemplateColumns.split(' ').filter(Boolean).length;
      else if (cs.display.indexOf('flex') === 0 && cs.flexDirection.indexOf('row') === 0 && cs.flexWrap === 'nowrap') cols = el.children.length;
      if (cols < 2 || cols > 6 || hid(cs)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 480 || r.height < 260) continue;   // 只看桌面宽度下真的并排的多栏（手机上是一栏）
      // 作者让各栏垂直居中、底对齐：不量（居中的短栏上下各空一半，不是"下面空一块"）。页脚、导航、首屏也不量。
      // align-items:start 不跳过：后台表单的两栏骨架就是它，右栏短一截时空在下面，正是要量的（第 11 轮的设置页）
      if (/^(center|baseline|end|flex-end)$/.test(cs.alignItems)) continue;
      if (/^(FOOTER|HEADER|NAV)$/.test(el.tagName) || /foot|nav|hero|menu|toc/i.test(String(el.className || ''))) continue;
      // 按左边缘把直接子元素分栏
      const groups = [];
      for (const c of el.children) {
        const cr = c.getBoundingClientRect();
        if (cr.width < 60 || cr.height < 20 || hid(getComputedStyle(c))) continue;
        const g = groups.find((x) => Math.abs(x.left - cr.left) < 12);
        if (g) { g.left = Math.min(g.left, cr.left); g.right = Math.max(g.right, cr.right); g.top = Math.min(g.top, cr.top); g.bottom = Math.max(g.bottom, cr.bottom); g.els.push(c); }
        else groups.push({ left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, els: [c] });
      }
      if (groups.length < 2) continue;
      const boxBottom = Math.max(...groups.map((g) => g.bottom)), boxTop = Math.min(...groups.map((g) => g.top));
      if (boxBottom - boxTop < 260) continue;
      // 很长的一段（两屏半以上，帖子流、长列表这种）：旁边一栏短是这种页面的常态，不量
      if (boxBottom - boxTop > window.innerHeight * 2.5) continue;
      // 同一排里被拉成等高的两张卡，内容到底还差多少：差得多的那张，卡片底部空着一条（主图卡比侧卡矮 90px 那种）。
      // "卡片空白"那条要空到 120px 以上才报，这里 80px 就提醒（第 11 轮的数据报告页为了这 90px 改了三轮）
      if (/^(normal|stretch)$/.test(cs.alignItems)) {
        const faces = groups.filter((g) => g.els.length === 1).map((g) => g.els[0]).filter((c) => {
          const ccs = getComputedStyle(c), cr = c.getBoundingClientRect();
          return (ccs.boxShadow !== 'none' || parseFloat(ccs.borderTopWidth) > 0 || (parseColor(ccs.backgroundColor) || [0, 0, 0, 0])[3] >= 0.5) && cr.height > 200 && cr.width < r.width / 2 + 1;
        });
        const innerBottom = (c) => { let mm = 0; for (const k of inkEls) { if (k.el !== c && c.contains(k.el)) mm = Math.max(mm, k.b); } return mm; };
        for (let a = 0; a < faces.length; a++) for (let b = a + 1; b < faces.length; b++) {
          const ra = faces[a].getBoundingClientRect(), rb = faces[b].getBoundingClientRect();
          if (Math.abs(ra.top - rb.top) > 12) continue;
          const ia = innerBottom(faces[a]), ib = innerBottom(faces[b]);
          if (!ia || !ib) continue;
          const diff = Math.abs(ia - ib);
          if (diff >= 80) colGaps.push(nmC(ia < ib ? faces[a] : faces[b]) + '：和旁边等高的卡片比，内容到底还差 ' + Math.round(diff) + 'px（卡片底部空着一条；在第 '
            + (Math.floor(ra.top / Math.max(1, window.innerHeight)) + 1) + ' 屏）');
        }
      }
      let worst = null;
      groups.forEach((g, gi) => {
        // 这一栏自己不拉通（吸顶、align-self:start）：是设计，不量。
        // 最常见的写法也要量到：左右两栏各自是网格里的几块，右栏只有第一行有东西——这一栏本身就到不了底，下面自然空着
        // （第 11 轮的设置页空了 190px，第一版规则只认"整栏被拉通、里面的内容短"，把它当成了设计）
        // 这一栏不拉通是因为吸顶、绝对定位：是设计，不量。（不看 align-self：它的计算值是从 align-items 继承来的，
        // 后台表单的两栏骨架就是 align-items:start，看了就永远不量）
        const isDesign = g.els.some((c) => { const ccs = getComputedStyle(c); return ccs.position === 'sticky' || ccs.position === 'absolute'; })
          || g.els.some((c) => Array.from(c.querySelectorAll('*')).some((d) => getComputedStyle(d).position === 'sticky'));
        if (isDesign) return;
        // 图文两栏（文字配一张大图或大图示）：两栏高度本来就不一样，不量
        if (g.els.some((c) => Array.from(c.querySelectorAll('img,svg,video,canvas,picture')).some((m) => { const mr = m.getBoundingClientRect(); return mr.width > 160 && mr.height > 160; }))) return;
        let inkBottom = 0;
        for (const k of inkEls) {
          if (k.el === el || !el.contains(k.el)) continue;
          const cx = (k.l + k.r) / 2;
          if (cx < g.left - 2 || cx > g.right + 2 || k.w > (g.right - g.left) + 4) continue;
          if (k.t < g.top - 2 || k.b > g.bottom + 2) continue;
          inkBottom = Math.max(inkBottom, k.b);
        }
        if (!inkBottom) inkBottom = g.bottom;
        // 这一栏下面那一块，如果被别的跨栏卡片占着（bento 的写法：大卡横跨两栏），就不是空的
        if (boxBottom - inkBottom >= 150) {
          const region = { l: g.left, r: g.right, t: inkBottom, b: boxBottom };
          let covered = 0;
          for (const o of el.children) {
            if (g.els.includes(o) || hid(getComputedStyle(o))) continue;
            const orr = o.getBoundingClientRect();
            const w = Math.min(region.r, orr.right) - Math.max(region.l, orr.left), hh = Math.min(region.b, orr.bottom) - Math.max(region.t, orr.top);
            if (w > 0 && hh > 0) covered += w * hh;
          }
          const area = (region.r - region.l) * (region.b - region.t);
          if (area > 0 && covered / area >= 0.8) return;
        }
        const gap = boxBottom - inkBottom, h = boxBottom - g.top;
        // 门槛：空 150px 以上，并且占这一段高度的 10% 以上（整段很长时，20% 的比例门槛会让 235px 的空白漏过去）
        if (gap >= 150 && gap >= h * 0.1 && (!worst || gap > worst.gap)) worst = { gap, h, side: gi === 0 ? '左' : gi === groups.length - 1 ? '右' : '中间' };
      });
      if (worst) {
        // 带上位置：这一段的标题、在第几屏。页面常常有七八屏，只说 div.wrap 要满页找
        const hd = el.querySelector('h1,h2,h3,h4');
        const hdTx = hd ? (hd.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 14) : '';
        const where = (hdTx ? '（标题「' + hdTx + '」那一段，在第 ' : '（在第 ') + (Math.floor(boxTop / Math.max(1, window.innerHeight)) + 1) + ' 屏）';
        colGaps.push(nmC(el) + where + '：' + worst.side + '边一栏下面空出 ' + Math.round(worst.gap) + 'px（这一段高 ' + Math.round(worst.h) + 'px）');
      }
    }
    out.colGaps = { count: colGaps.length, samples: colGaps.slice(0, 5) };
  } catch (e) { out.colGaps = { error: String(e) }; }

  // ---------- 文字被裁掉 / 固定高度裁内容 / 代码块横向滚动 / 图里的文字太小 ----------
  try {
    const nm = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const clipped = [], scrolled = [];
    for (const el of document.querySelectorAll('pre, code, td, th, p, li, a, button, span, b, strong, h1, h2, h3, h4, h5, h6, label, summary')) {
      if (el.closest('details:not([open])') && !el.closest('summary')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if (el.scrollWidth <= el.clientWidth + 3) continue;
      const hasText = Array.from(el.querySelectorAll('*')).some((k) => k.nodeType === 1 && Array.from(k.childNodes).some((n) => n.nodeType === 3 && n.nodeValue.trim())) || Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.nodeValue.trim());
      if (!hasText) continue;
      const what = nm(el) + ' 内容宽 ' + el.scrollWidth + 'px，放得下 ' + el.clientWidth + 'px';
      // 裁掉：overflow 是 hidden 或 clip，又没有用省略号，后半截就看不见了
      if (/^(hidden|clip)$/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis') clipped.push(what);
      // 横向滚动：代码块、表格在桌面上应该一行放得下；手机上可以滑
      else if (/^(auto|scroll)$/.test(cs.overflowX) && /^(PRE|CODE|TABLE)$/.test(el.tagName) && !(el.tagName === 'CODE' && el.closest('table'))) scrolled.push(what);   // 表格单元里的行内 code 跟着表格滑动，不算代码块横滑
    }
    // 代码块外面那层能横向滑动的容器（标签不固定，常见的是 div.snippet 这种）：手机上要滑动才看得全的代码块都记在这里
    const codeScroll = [];
    for (const el of document.querySelectorAll('body *')) {
      if (/^(PRE|CODE|TABLE)$/.test(el.tagName) || el.scrollWidth <= el.clientWidth + 3) continue;
      const cs = getComputedStyle(el);
      if (!/^(auto|scroll)$/.test(cs.overflowX) || cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (!el.querySelector('pre, code')) continue;
      // 外面这层是表格的滑动容器（.table-wrap）时不算：表格在手机上横向滑动是设计（playbook 明文写了），里面的行内 code 只是沾了光
      if (el.querySelector('table') && !el.querySelector('pre')) continue;
      codeScroll.push(nm(el) + ' 内容宽 ' + el.scrollWidth + 'px，放得下 ' + el.clientWidth + 'px');
    }
    // 固定高度的卡片、面板装不下内容：overflow:hidden 把最下面一行文字、图示的最后一行直接切掉，不报错、不滚动。
    // 上面那条只量文字的横向溢出；第 10 轮的英文落地页里 bento 大卡的甘特图第 4 行被切掉半截，靠看图才发现。
    const cut = [];
    for (const el of document.querySelectorAll('body *')) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH|LINE|CIRCLE|RECT|G|POLYGON|TABLE|THEAD|TBODY|TR|TD|TH|TEXTAREA)$/.test(el.tagName)) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowY !== 'hidden' || cs.display === 'inline' || cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none') continue;
      if (el.scrollHeight - el.clientHeight < 8) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 60 || r.height < 40 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
      if (el.closest('details:not([open])')) continue;
      const bottom = r.top + el.clientTop + el.clientHeight;
      let first = null;
      for (const d of el.querySelectorAll('*')) {
        if (/^(SCRIPT|STYLE|TEMPLATE|PATH|LINE|CIRCLE|RECT|G|POLYGON|LINEARGRADIENT|STOP|DEFS|CLIPPATH|TEXT|TSPAN)$/.test(d.tagName)) continue;
        const dcs = getComputedStyle(d);
        if (dcs.display === 'none' || dcs.visibility === 'hidden' || Number(dcs.opacity) < 0.05 || dcs.textOverflow === 'ellipsis' || dcs.webkitLineClamp !== 'none') continue;
        const dr = d.getBoundingClientRect();
        if (dr.width < 3 || dr.height < 3) continue;
        const hasText = Array.from(d.childNodes).some((n) => n.nodeType === 3 && n.nodeValue.trim());
        if (!hasText && !/^(IMG|SVG|CANVAS|VIDEO|INPUT|BUTTON|SELECT|HR)$/.test(d.tagName)) continue;
        const over = dr.bottom - bottom;   // 超出底边的高度
        // 整个在底边以下、而且离底边超过一行的，多半是别的标签页、轮播的下一张，不算
        if (over < 3 || (dr.top >= bottom - 1 && dr.top - bottom > 60)) continue;
        first = d; break;
      }
      if (first) cut.push(nm(el) + '（高 ' + Math.round(r.height) + 'px）把 ' + nm(first) + '「' + (first.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 14) + '」切掉了 ' + Math.round(first.getBoundingClientRect().bottom - bottom) + 'px');
    }
    // 手机上要滑动才看得全的代码块：报出最长的一行（第几个代码块、第几行、多少个字符、多宽），不然得自己一行行数
    const codeLines = [];
    try {
      const ctx = document.createElement('canvas').getContext('2d');
      let idx = 0;
      // 一个代码块可能自己不滚动、里面那层 code 才滚动（pre 是 overflow:hidden，code 是 overflow-x:auto）：哪一层真的超宽，就按哪一层的字和宽度量
      const blocks = Array.from(document.querySelectorAll('pre, code')).filter((el) => el.tagName !== 'CODE' || !el.closest('pre'));
      for (const block of blocks) {
        if (block.tagName !== 'PRE' && !/\n/.test(block.textContent || '')) continue;   // 正文里的行内 code 不算代码块，也不占编号
        if (block.closest('details:not([open])') && !block.closest('summary')) continue;
        idx++;
        const el = [block].concat(Array.from(block.querySelectorAll('code'))).find((x) => x.scrollWidth > x.clientWidth + 3);
        if (!el) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        try { ctx.letterSpacing = cs.letterSpacing; } catch (e) {}
        const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        const over = [];
        String(el.textContent || '').split('\n').forEach((ln, i) => { const w = ctx.measureText(ln.replace(/\t/g, '    ')).width; if (w > avail) over.push({ w, i, ln }); });
        over.sort((a, b) => b.w - a.w);
        if (over.length) {
          const per = over[0].w / Math.max(1, Array.from(over[0].ln).length);
          codeLines.push('第 ' + idx + ' 个代码块有 ' + over.length + ' 行放不下（照这个字号，一行最多约 ' + Math.floor(avail / per) + ' 个半角字符）：' + over.slice(0, 3).map((x) => '第 ' + (x.i + 1) + ' 行「' + x.ln.trim().slice(0, 24) + '」' + Array.from(x.ln).length + ' 个字符、约 ' + Math.round(x.w) + 'px').join('；') + '（放得下 ' + Math.round(avail) + 'px）');
        }
      }
    } catch (e) {}
    // 手机上要横向滑动才看得全的示意图：截图里右边是被截断的，看图的人（和盲评的裁判）都当成版式坏了。
    // 代码块、表格另有规则，这里只管图
    const wideFigs = [];
    for (const el of document.querySelectorAll('body *')) {
      if (/^(PRE|CODE|TABLE|THEAD|TBODY|TR|TD|TH|SVG)$/.test(el.tagName) || el.closest('pre, code, table') || el.closest('details:not([open])')) continue;
      const cs = getComputedStyle(el);
      if (!/^(auto|scroll)$/.test(cs.overflowX) || cs.display === 'none' || cs.visibility === 'hidden' || el.scrollWidth <= el.clientWidth + 3) continue;
      const svg = el.querySelector('svg');
      if (!svg || svg.getBoundingClientRect().width < 240) continue;
      wideFigs.push(nm(el) + '（里面的图宽 ' + Math.round(svg.getBoundingClientRect().width) + 'px，屏幕只有 ' + document.documentElement.clientWidth + 'px）');
    }
    out.clipping = { clipped: clipped.length, clipSamples: clipped.slice(0, 3), scrolled: scrolled.length, scrollSamples: scrolled.slice(0, 3), codeScroll: codeScroll.length, codeScrollSamples: codeScroll.slice(0, 4), cut: cut.length, cutSamples: cut.slice(0, 4), codeLineSamples: codeLines.slice(0, 4), wideFigs: wideFigs.slice(0, 3) };
    // SVG 里的文字跟着整张图缩放：13px 的字缩到手机宽度上可能只剩 7px
    const tiny = [];
    let minEff = 99;
    for (const t of document.querySelectorAll('svg text')) {
      const r = t.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || !(t.textContent || '').trim()) continue;
      const m = t.getScreenCTM ? t.getScreenCTM() : null;
      const fsSvg = parseFloat(getComputedStyle(t).fontSize), scale = m ? Math.min(Math.abs(m.a), Math.abs(m.d)) : 1;
      const eff = fsSvg * scale;
      if (!(eff > 0)) continue;
      minEff = Math.min(minEff, eff);
      // 图会整体缩放：viewBox 里写 13px，缩到手机宽度上可能只剩 7px。要写到 12px 以上，viewBox 里得写到 12 ÷ 缩放倍数
      if (eff < 12) tiny.push(`“${(t.textContent || '').trim().slice(0, 8)}”约 ${eff.toFixed(1)}px（图里写的是 ${Math.round(fsSvg)}px，缩放了 ${scale.toFixed(2)} 倍，要写到 ${Math.ceil(12 / scale)}px 以上；缩得厉害的图，手机上换成简化版或竖排）`);
    }
    out.svgText = { tiny: tiny.length, min: minEff === 99 ? null : Math.round(minEff * 10) / 10, samples: tiny.slice(0, 3) };
  } catch (e) { out.clipping = { error: String(e) }; }

  // ---------- 按钮、标签、导航项折了行 ----------
  // 这类小部件设计上都是一行。文字一长就折成两行：按钮变成两层楼、导航被挤碎。不报错，也谈不上溢出，以前只有看图能发现。
  try {
    const nm = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const range = document.createRange();
    const SEL = 'button, summary, th, label, [class*="btn"], [class*="button"], [class*="tag"], [class*="pill"], [class*="chip"], [class*="tab"], [class*="badge"], [class*="brand"], [class*="logo"], nav a, nav span, header a, [class*="crumb"] *, [class*="pager"] a, td a, td button';
    const wrapped = [];
    for (const el of document.querySelectorAll(SEL)) {
      if (el.closest('svg') || el.closest('details:not([open])') || el.closest('pre, code')) continue;
      if (el.querySelector(SEL)) continue;   // 外层容器不算，只看最小的那个
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
      if (/^column/.test(cs.flexDirection) || /^column/.test(cs.gridAutoFlow)) continue;   // 图标在上、文字在下的，本来就有两层
      if (cs.display === 'inline' && el.tagName === 'A' && !el.closest('td,th') && !el.closest('nav, header')) continue;   // 正文里的行内链接可以折行；表格里的操作链接、导航里的链接不行（"详情""View source"拆成两行）
      if (r.width < 6 || r.height < 10 || r.bottom < 0 || r.top > out.scrollHeight) continue;   // 宽度门槛放低：表格里被挤成两行的"详情"只有十几像素宽
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 16) continue;
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects()).filter((rc) => rc.width > 1 && rc.height > 2).sort((a, b) => a.top - b.top);
      let lines = 0, bottom = -1e9;
      for (const rc of rects) { if (rc.top >= bottom - 2) { lines++; bottom = rc.bottom; } else bottom = Math.max(bottom, rc.bottom); }
      if (lines >= 2) wrapped.push(`${nm(el)}“${txt.slice(0, 12)}”折成了 ${lines} 行`);
    }
    out.wrappedControls = { count: wrapped.length, samples: wrapped.slice(0, 4) };
  } catch (e) { out.wrappedControls = { error: String(e) }; }

  // ---------- 数字、英文和紧跟它的中文字被拆到两行 ----------
  // "4000 / 台""200 / 行日志""Spring Boot / 3"：断行落在数字（或英文）和它后面的中文字之间。孤字脚本只管最后一行剩几个字，不管这个；
  // 第 14 轮两份报告都说拆词是最花时间的地方。只认认得出来的这一种，只看短文字（标题、表格单元、按钮、标签、导航项、卡片标题）。
  // 中文词被从中间拆开（"两份工 / 作"）认不出来，只能靠看图。
  try {
    const nm = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const SEL = 'h1, h2, h3, h4, th, td, button, label, dt, figcaption, nav a, header a, [class*="btn"], [class*="tag"], [class*="pill"], [class*="chip"], [class*="tab"], [class*="badge"], [class*="title"], [class*="name"], li b, p b';
    const isNum = (ch) => /[0-9A-Za-z%]/.test(ch), isHan = (ch) => /[\u4e00-\u9fff]/.test(ch), isEn = (ch) => /[A-Za-z]/.test(ch), isDigit = (ch) => /[0-9]/.test(ch);
    const splits = [];
    const range2 = document.createRange();
    const seen = new Set();
    for (const el of document.querySelectorAll(SEL)) {
      if (el.closest('svg, pre, code, script, style') || el.querySelector(SEL)) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05 || r.width < 10 || r.bottom < 0 || r.top > out.scrollHeight) continue;
      const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!raw || raw.length > 48) continue;
      const chars = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const sv = node.nodeValue || '';
        for (let i = 0; i < sv.length; i++) {
          const ch = sv.charAt(i);
          if (!ch || /\s/.test(ch)) continue;
          range2.setStart(node, i); range2.setEnd(node, i + 1);
          const rc = range2.getBoundingClientRect();
          if (rc.width > 0 && rc.height > 0) chars.push({ ch, top: rc.top, bottom: rc.bottom, node, i });
        }
      }
      let a = null;
      for (let k = 0; k < chars.length; k++) {
        const c = chars[k];
        // 换行了：a 是上一行最后一个字，c 是这一行第一个字。只看同一段文字里的软换行：
        // 基金名一行、代码一行那种是写法故意分行的（落在两个元素之间），不算
        if (a && c.top >= a.bottom - 2 && a.node === c.node) {
          // 断点前面那一个词（往左取到最近的非字母数字）
          const sv = a.node.nodeValue || '';
          let s0 = a.i;
          while (s0 > 0 && /[0-9A-Za-z.,%]/.test(sv.charAt(s0 - 1))) s0--;
          const tok = sv.slice(s0, a.i + 1);
          const numThenHan = /^[0-9]+([.,][0-9]+)*%?$/.test(tok) && isHan(c.ch);             // "4000 / 台""200 / 行日志""3.5 / 万"
          const wordThenDigit = /^[A-Za-z][A-Za-z0-9-]{0,11}$/.test(tok) && isDigit(c.ch);   // "Spring Boot / 3"（邮箱、网址里有点号，不算）
          if (numThenHan || wordThenDigit) {
            const key = nm(el) + tok + c.ch;
            if (!seen.has(key)) { seen.add(key); splits.push(`${nm(el)}“${raw.slice(0, 16)}”：“${tok}”后面断了行，下一行以“${c.ch}”开头`); }
          }
        }
        a = c;
      }
    }
    out.wordSplits = { count: splits.length, samples: splits.slice(0, 5) };
  } catch (e) { out.wordSplits = { error: String(e) }; }

  // ---------- 卡片里面的空洞 ----------
  // 一排等高的卡片里，内容少的那张下面（或者中间）会空出一大块。外框是等高的，所以"高度相近"那条看不出来。
  // 做法：卡片里所有内容（文字、图、按钮、子卡片）在纵向占的区间并起来，找并集之外最长的一段。
  try {
    const nm = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const range = document.createRange();
    const ATOM = /^(IMG|SVG|CANVAS|VIDEO|IFRAME|HR|INPUT|TEXTAREA|SELECT|BUTTON|PICTURE)$/;
    const voids = [];
    for (const el of document.querySelectorAll('body *')) {
      if (SKIP_TAG_RE.test(el.tagName) || el.closest('svg') || el.closest('details:not([open])') || el.closest('pre, code')) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
      if (r.width < 150 || r.height < 180 || r.height > vh * 0.8 || r.bottom < 0 || r.top > out.scrollHeight) continue;
      // 只看卡片和面板：有描边、投影，或者圆角底色和父元素不一样
      const bg = parseColor(cs.backgroundColor), pbg = parseColor(getComputedStyle(el.parentElement).backgroundColor);
      const face = (parseFloat(cs.borderTopWidth) > 0 && (parseColor(cs.borderTopColor) || [0, 0, 0, 0])[3] > 0.3) || (cs.boxShadow && cs.boxShadow !== 'none') || !!(bg && bg[3] > 0.5 && parseFloat(cs.borderTopLeftRadius) >= 6 && !(pbg && pbg[3] > 0.5 && bg.join() === pbg.join()));
      if (!face || cs.backgroundImage !== 'none') continue;
      const inner = { top: r.top + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0), bottom: r.bottom - (parseFloat(cs.borderBottomWidth) || 0) - (parseFloat(cs.paddingBottom) || 0) };
      const innerH = inner.bottom - inner.top;
      if (innerH < 150) continue;
      const spans = [];
      // 卡片自己的文字（直接是文本节点，没有包在子元素里，比如一段引文）：按文本节点的行盒算。
      // 第 14 轮：read-doc 改成白卡引文之后，手机上一段五行字的引文被报成"100% 空白"——下面那个循环只看子元素，引文里没有子元素
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !(n.nodeValue || '').trim()) continue;
        range.selectNodeContents(n);
        for (const rc of range.getClientRects()) if (rc.width > 1 && rc.height > 2) spans.push([Math.max(rc.top, inner.top), Math.min(rc.bottom, inner.bottom)]);
      }
      for (const k of el.querySelectorAll('*')) {
        if (SKIP_TAG_RE.test(k.tagName)) continue;
        const kr = k.getBoundingClientRect();
        if (kr.width < 4 || kr.height < 3 || kr.bottom <= inner.top || kr.top >= inner.bottom) continue;
        const kcs = getComputedStyle(k);
        if (kcs.visibility === 'hidden' || kcs.display === 'none' || Number(kcs.opacity) < 0.05) continue;
        let isAtom = ATOM.test(k.tagName);
        if (!isAtom && Array.from(k.childNodes).some((n) => n.nodeType === 3 && (n.nodeValue || '').trim())) {
          // 自己有文字：取文字的行盒，而不是整个盒子（盒子被 flex 拉伸了不代表有内容）
          range.selectNodeContents(k);
          for (const rc of range.getClientRects()) if (rc.width > 1 && rc.height > 2) spans.push([Math.max(rc.top, inner.top), Math.min(rc.bottom, inner.bottom)]);
          continue;
        }
        if (isAtom || (kcs.backgroundImage && kcs.backgroundImage !== 'none')) spans.push([Math.max(kr.top, inner.top), Math.min(kr.bottom, inner.bottom)]);
      }
      spans.sort((a, b) => a[0] - b[0]);
      let cover = inner.top, gap = 0, at = inner.top;
      for (const [a, b] of spans) { if (a - cover > gap) { gap = a - cover; at = cover; } cover = Math.max(cover, b); }
      if (inner.bottom - cover > gap) { gap = inner.bottom - cover; at = cover; }
      if (gap >= 110 && gap >= innerH * 0.3) {
        const h = el.querySelector('h1,h2,h3,h4,.h2,.name,label');
        const label = h ? (h.textContent || '').trim() : (el.textContent || '');
        voids.push(`${nm(el)}“${label.replace(/\s+/g, ' ').trim().slice(0, 12)}”里有 ${Math.round(gap)}px 的空白（占卡片高度的 ${Math.round((gap / innerH) * 100)}%，在第 ${Math.floor(at / vh) + 1} 屏）`);
      }
    }
    out.cardVoids = { count: voids.length, samples: voids.slice(0, 4) };
  } catch (e) { out.cardVoids = { error: String(e) }; }

  // ---------- 中文里的直引号 ----------
  // 中文正文应该用弯引号（“ ” ‘ ’）。写文案时很容易敲成英文直引号 " '，在衬线字体里尤其突兀。
  try {
    const straight = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const reS = /["'](?=[\u3400-\u9fff])|(?<=[\u3400-\u9fff])["']/g;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || /^(SCRIPT|STYLE|NOSCRIPT|PRE|CODE|KBD|SAMP|TEXTAREA|OPTION)$/.test(p.tagName) || p.closest('pre, code, svg, [contenteditable]')) continue;
      const s = n.nodeValue || '';
      for (const m of s.matchAll(reS)) { if (straight.length >= 8) break; straight.push(s.slice(Math.max(0, m.index - 6), m.index + 7).replace(/\s+/g, ' ')); }
    }
    out.straightQuotes = { count: straight.length, samples: straight.slice(0, 3) };
  } catch (e) { out.straightQuotes = { error: String(e) }; }

  // ---------- 同一个区块里重复的文案 ----------
  // 同一个面板、卡片里同一句话出现两次，多半是图例、单位这类东西手写了一遍、组件又自带一遍。
  try {
    const nm = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const seen = {}, dup = [];
    let boxSeq = 0;
    for (const el of document.querySelectorAll('body *')) {
      const inSvg = el.tagName === 'TEXT' || el.tagName === 'TSPAN';
      if (!inSvg && (SKIP_TAG_RE.test(el.tagName) || el.closest('svg') || el.closest('pre, code'))) continue;
      if (el.closest('details:not([open])') || el.closest('nav') || el.closest('table') || el.closest('select')) continue;
      // 只看叶子上的短文字（里面只有行内子元素或图标）
      if (Array.from(el.children).some((c) => !/^(BR|SVG|I|B|EM|STRONG|SPAN|SUP|SUB|TSPAN)$/.test(c.tagName))) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05 || r.width < 10 || r.height < 6) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length < 2 || txt.length > 16 || /^[\d\s.,%+\-:：/年月日]+$/.test(txt)) continue;
      // 只管说明性的短句（单位、图例、口径、数据来源）。每一行都有的状态标签、操作链接重复是正常的，不算
      if (!/单位|图例|口径|数据来源|数据截至|统计范围/.test(txt)) continue;
      const box = el.closest('section, article, .panel, .card, .kpi, figure, header, footer, aside, form, .hero, .window') || document.body;
      if (!box.dataset.mxBox) box.dataset.mxBox = 'b' + (boxSeq++);
      const k = box.dataset.mxBox + '|' + txt;
      seen[k] = (seen[k] || 0) + 1;
      if (seen[k] === 2 && dup.length < 6) dup.push(`${nm(box)}里“${txt}”出现了两次`);
    }
    out.dupeText = { count: Object.keys(seen).filter((k) => seen[k] >= 2).length, samples: dup.slice(0, 3) };
  } catch (e) { out.dupeText = { error: String(e) }; }

  // ---------- 空的进度条 ----------
  // 组件库里的 .bar 是"轨道，里面放一个 <i> 当填充"。只写了轨道、没写填充，页面上就是一根永远空着的灰条，而且不报错。
  try {
    const nm = (el) => el.tagName.toLowerCase() + (el.classList && el.classList.length ? '.' + el.classList[0] : '');
    const empties = [];
    for (const el of document.querySelectorAll('.bar, [class*="progress"], [role="progressbar"]')) {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
      if (el.closest('details:not([open])')) continue;
      if (r.height < 3 || r.height > 28 || r.width < 40 || r.bottom < 0 || r.top > out.scrollHeight) continue;
      if (el.children.length) continue;
      if (cs.backgroundImage && cs.backgroundImage !== 'none') continue;   // 用渐变画的进度
      if (el.getAttribute('aria-valuenow') === '0') continue;
      empties.push(nm(el) + ' ' + Math.round(r.width) + '×' + Math.round(r.height) + '，里面没有填充');
    }
    out.emptyBars = { count: empties.length, samples: empties.slice(0, 3) };
  } catch (e) { out.emptyBars = { error: String(e) }; }

  // ---------- 写了但没生效的样式规则 ----------
  // 源码里的顶层规则和浏览器解析出来的逐条按顺序对齐。对不上的那一条，就是被浏览器悄悄丢掉的：
  // 选择器写错、注释残渣粘在选择器前面、字面的反斜杠转义。浏览器对这些都不报错。
  try {
    const AT = { fontface: 'fontface', media: 'media', keyframes: 'keyframes', supports: 'supports', layer: 'layer', property: 'property', scope: 'scope', container: 'container' };
    // 两边都化成同一种写法再去比：去空白、去引号、去掉伪元素前多余的 *、at 规则只留关键字和条件
    const norm = (t) => t.replace(/\s+/g, '').replace(/["']/g, '').replace(/\*::/g, '::').replace(/\*\|/g, '').toLowerCase();
    const srcKey = (pre) => { const m = pre.match(/^@([a-z-]+)([\s\S]*)$/i); return m ? '@' + (AT[m[1].replace(/-/g, '').toLowerCase()] || m[1].toLowerCase()) + norm(m[2]) : norm(pre); };
    const liveKey = (r) => {
      if (r.selectorText) return norm(r.selectorText);
      const kind = (r.constructor.name || '').replace(/^CSS/, '').replace(/Rule$/, '').toLowerCase();
      const extra = r.conditionText || (r.name ? ' ' + r.name : '') || '';
      return '@' + (kind === 'fontface' ? 'fontface' : kind) + norm(String(extra));
    };
    const missing = [];
    let srcN = 0, liveN = 0;
    for (const st of Array.from(document.querySelectorAll('style'))) {
      const text = (st.textContent || '').replace(/\/\*[\s\S]*?\*\//g, '');
      const preludes = [];
      let depth = 0, buf = '';
      for (const ch of text) {
        if (ch === '{') { if (depth === 0) { preludes.push(buf.trim().replace(/\s+/g, ' ')); buf = ''; } depth++; }
        else if (ch === '}') depth = Math.max(0, depth - 1);
        else if (depth === 0) buf += ch;
      }
      const rules = st.sheet ? Array.from(st.sheet.cssRules) : [];
      srcN += preludes.length; liveN += rules.length;
      let a = 0, b = 0;
      while (a < preludes.length && b < rules.length) {
        const sk = srcKey(preludes[a]), lk = liveKey(rules[b]);
        if (sk === lk) { a++; b++; continue; }
        // 源码的下一条和当前这条解析结果对得上：丢掉的是源码这一条
        if (a + 1 < preludes.length && srcKey(preludes[a + 1]) === lk) { missing.push(preludes[a].slice(-70) + `（第 ${a + 1} 条）`); a++; continue; }
        // 解析结果的下一条和源码这一条对得上：解析结果多出一条（按理不会），跳过它
        if (b + 1 < rules.length && liveKey(rules[b + 1]) === sk) { b++; continue; }
        // 再多看两条
        if (rules.slice(b + 1, b + 3).some((r) => liveKey(r) === sk)) { b++; continue; }
        if (preludes.slice(a + 1, a + 3).some((pp) => srcKey(pp) === lk)) { missing.push(preludes[a].slice(-70) + `（第 ${a + 1} 条）`); a++; continue; }
        // 两边写法差太多、比不出来：当作对上了，不冤枉
        a++; b++;
      }
    }
    out.deadRules = { source: srcN, live: liveN, missing: Math.max(srcN - liveN, 0), samples: missing.slice(0, 3) };
  } catch (e) { out.deadRules = { error: String(e) }; }
  return out;
}

// 像素层：把首屏截图丢进 canvas 统计留白 / 墨量 / 色彩
// 样式表里的字面转义残留（\n、\t）：用脚本改写文件时容易留下。CSS 把反斜杠当成转义字符，
// 紧跟其后的选择器会整条失效，页面照常显示、不报错，只有对着源码才看得出来。
function cssArtifacts(html) {
  const out = [];
  const scan = (css, where) => {
    const clean = css.replace(/url\((["']?)data:[\s\S]*?\1\)/g, 'url(data:)');
    for (const m of clean.matchAll(/\\[ntr](?![a-fA-F0-9])/g)) {
      const before = clean.slice(Math.max(0, m.index - 34), m.index).replace(/\s+/g, ' ');
      const after = clean.slice(m.index + 2, m.index + 26).replace(/\s+/g, ' ');
      out.push(`${where}：…${before}\\${m[0][1]}${after}…`);
    }
  };
  for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) scan(m[1], '样式表');
  for (const m of html.matchAll(/\sstyle=(["'])([\s\S]*?)\1/gi)) scan(m[2], '行内样式');
  return out.slice(0, 4);
}

// 在页面里跑：拿一小块截图（一行压在图上的文字），把像素分成"文字"和"背景"，算背景里对文字最不利的那一处的对比度。
// 一整行里往往只有几个字压在亮处，所以按几个字一段分开算，取最差的一段。
// 在页面里跑：拿一小块截图（一行压在图上的文字），算背景对文字最不利的那一处的对比度。
// 文字笔画是细的：按字号取一个窗口做中值滤波，笔画被周围的背景盖掉，得到"没有文字的背景亮度图"。
// 一整行里往往只有几个字压在亮处，所以按几个字一段分开算，取最差的一段。
// 在页面里跑：拿一小块"没有文字的背景"截图（文字被设成透明色后截的），算背景对文字最不利的那一处的对比度。
// 一整行里往往只有几个字压在亮处，所以按几个字一段分开算，取最差的一段。
async function analyzeImageText({ b64, color, opacity, w, h, pad, size, text }) {
  const img = new Image();
  img.src = 'data:image/png;base64,' + b64;
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
  const W = img.naturalWidth, H = img.naturalHeight;
  if (!W || !H) return null;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  let d;
  try { d = g.getImageData(0, 0, W, H).data; } catch { return null; }
  const m = String(color).match(/[\d.]+/g).map(Number);
  const ta = Math.max(0, Math.min(1, (m.length > 3 ? m[3] : 1) * (opacity === undefined ? 1 : opacity)));
  const x0 = Math.min(pad, W), y0 = Math.min(pad, H), x1 = Math.min(W, pad + w), y1 = Math.min(H, pad + h);
  const iw = x1 - x0, ih = y1 - y0;
  if (iw < 8 || ih < 4) return null;
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (r, gg, b) => 0.2126 * lin(r) + 0.7152 * lin(gg) + 0.0722 * lin(b);
  const L = new Float32Array(iw * ih);
  const rs = [], gs = [], bs = [];
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) { const i = ((y + y0) * W + (x + x0)) * 4; L[y * iw + x] = lum(d[i], d[i + 1], d[i + 2]); rs.push(d[i]); gs.push(d[i + 1]); bs.push(d[i + 2]); }
  rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
  const mid = rs.length >> 1;
  // 文字颜色带透明度时，实际落笔的颜色是它和背景混出来的
  const te = [m[0] * ta + rs[mid] * (1 - ta), m[1] * ta + gs[mid] * (1 - ta), m[2] * ta + bs[mid] * (1 - ta)];
  const lt = lum(te[0], te[1], te[2]);
  const contrastAt = (ax, bx) => {
    const ls = [];
    for (let y = 0; y < ih; y++) for (let x = ax; x < bx; x++) ls.push(L[y * iw + x]);
    if (ls.length < 24) return null;
    ls.sort((a, b) => a - b);
    const light = lt > ls[ls.length >> 1];
    const worst = light ? ls[Math.min(ls.length - 1, Math.floor(ls.length * 0.96))] : ls[Math.floor(ls.length * 0.04)];
    return Math.round((light ? (lt + 0.05) / (worst + 0.05) : (worst + 0.05) / (lt + 0.05)) * 100) / 100;
  };
  const whole = contrastAt(0, iw);
  const segW = Math.max(36, Math.round(size * 3));
  let segMin = null, segA = 0, segB = 0;
  for (let ax = 0; ax < iw; ax += segW) {
    const bx = Math.min(iw, ax + segW);
    const cr = contrastAt(ax, bx);
    if (cr === null) continue;
    if (segMin === null || cr < segMin) { segMin = cr; segA = ax; segB = bx; }
  }
  const charsPerPx = 1 / Math.max(10, size);
  const s = Math.max(0, Math.floor(segA * charsPerPx)), e = Math.min(text.length, Math.ceil(segB * charsPerPx));
  return { whole, segMin, segText: text.slice(s, e) || text.slice(0, 6) };
}

async function pixelStats(browser, buf) {
  const ctx = await browser.newContext({ viewport: { width: 400, height: 300 } });
  const page = await ctx.newPage();
  const stats = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    const W = 360, H = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * 360));
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H).data;
    const q = {}; let satSum = 0, lumSum = 0; const satH = {};
    const px = [];
    for (let i = 0; i < d.length; i += 4) { const r = d[i], gg = d[i + 1], b = d[i + 2]; const k = (r >> 4) << 8 | (gg >> 4) << 4 | (b >> 4); q[k] = (q[k] || 0) + 1; const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b); const l = (mx + mn) / 510; const s = mx === mn ? 0 : (mx - mn) / (mx + mn + 1 || 1) / (1 + (1 - Math.abs(2 * l - 1))) ; lumSum += l; px.push(r, gg, b); void s; }
    const n = W * H;
    const top = Object.entries(q).sort((a, b) => b[1] - a[1]);
    let ink = 0, edges = 0;
    const [dk] = top[0]; const dr = (dk >> 8) << 4, dg = ((dk >> 4) & 15) << 4, db = (dk & 15) << 4;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3; const diff = Math.abs(px[i] - dr) + Math.abs(px[i + 1] - dg) + Math.abs(px[i + 2] - db); if (diff > 48) ink++; if (x + 1 < W && y + 1 < H) { const j = ((y + 1) * W + x + 1) * 3; const e = Math.abs(px[i] - px[j]) + Math.abs(px[i + 1] - px[j + 1]) + Math.abs(px[i + 2] - px[j + 2]); if (e > 90) edges++; } }
    // 饱和度直方图（HSV）
    let satAvg = 0, colorful = 0;
    for (let i = 0; i < px.length; i += 3) { const mx = Math.max(px[i], px[i + 1], px[i + 2]), mn = Math.min(px[i], px[i + 1], px[i + 2]); const s = mx ? (mx - mn) / mx : 0; satAvg += s; if (s > 0.35 && mx > 70) colorful++; void mn; }
    return {
      dominantShare: Math.round((top[0][1] / n) * 100),
      top5Share: Math.round((top.slice(0, 5).reduce((s, x) => s + x[1], 0) / n) * 100),
      inkShare: Math.round((ink / n) * 1000) / 10,
      edgeShare: Math.round((edges / n) * 1000) / 10,
      distinctColors16: Object.keys(q).length,
      avgLightness: Math.round((lumSum / n) * 100),
      avgSaturation: Math.round((satAvg / n) * 100),
      colorfulShare: Math.round((colorful / n) * 100),
      dominant: `rgb(${dr},${dg},${db})`,
    };
  }, buf.toString('base64'));
  await ctx.close();
  return stats;
}

// 浏览器怎么挑、起不来怎么办，都在 browser.mjs（默认本机的 Edge；设了 MX_BROWSER 就用它指定的）
const browser = await launchBrowser();
const rows = [];
for (const file of files) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) { console.log(`${file}: not found`); continue; }
  const base = path.basename(abs).replace(/\.html?$/i, '');
  const rec = { file: abs, consoleErrors: [], pageErrors: [], failedRequests: [], requests: new Set(), viewports: {} };
  rec.cssArtifacts = cssArtifacts(fs.readFileSync(abs, 'utf8'));
  const ctx = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => rec.pageErrors.push(String(e && e.message ? e.message : e).slice(0, 200)));
  page.on('requestfailed', (r) => rec.failedRequests.push(r.url().slice(0, 160)));
  page.on('response', (r) => { if (r.status() >= 400) rec.failedRequests.push(r.status() + ' ' + r.url().slice(0, 160)); });
  page.on('request', (r) => { try { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol)) rec.requests.add(u.host); } catch {} });
  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    try { await page.goto(pathToFileURL(abs).href, { waitUntil: 'load', timeout: 45000 }); } catch (e) { rec.pageErrors.push('goto: ' + String(e.message).slice(0, 200)); }
    try { await page.evaluate(() => (document.fonts ? document.fonts.ready.then(() => true) : true)); } catch {}
    try { await page.evaluate(() => Promise.race([Promise.all(Array.from(document.images).filter((i) => i.naturalWidth > 0).map((i) => i.decode().catch(() => null))), new Promise((r) => setTimeout(r, 8000))])); } catch {}
    await page.waitForTimeout(400);
    const key = `${vp.tag}-${vp.w}x${vp.h}`;
    let m = {};
    try { m = await page.evaluate(pageMetrics, { vp: `${vp.w}x${vp.h}`, noCopy: NOCOPY }); } catch (e) { m = { error: String(e) }; }
    // 压在图片上的文字：滚到那一行、截一小块图、用像素算对比度
    try {
      m.imageText = [];
      if (Array.isArray(m.overImage) && m.overImage.length) {
        const client = await page.context().newCDPSession(page);
        // 把压在图上的文字设成透明色（版式和背景都不变）：这样截出来的是没有文字的背景
        // 按钮的颜色多半带 transition：不关掉的话，截图时颜色还在半路上，文字没透明干净
        await page.evaluate(() => {
          const st = document.createElement('style'); st.id = 'mx-no-trans'; st.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}html{scroll-behavior:auto!important}'; document.head.appendChild(st);
          for (const p of document.querySelectorAll('[data-mx-t]')) { p.setAttribute('data-mx-c', p.style.color || ''); p.setAttribute('data-mx-s', p.style.textShadow || ''); p.style.color = 'transparent'; p.style.textShadow = 'none'; }
        });
        await page.waitForTimeout(120);
        let di = 0;
        for (const ln of m.overImage.slice(0, 60)) {
          await page.evaluate((y) => window.scrollTo(0, y), Math.max(0, ln.y - 140));
          await page.waitForTimeout(60);
          const sy = await page.evaluate(() => window.scrollY);
          const pad = 3;
          // CDP 的 clip 用的是页面坐标（不是视口坐标），所以不减滚动位置
          const clip = { x: Math.max(0, ln.x - pad), y: Math.max(0, ln.y - pad), width: ln.w + pad * 2, height: ln.h + pad * 2, scale: 1 };
          if (clip.x + clip.width > vp.w + 1 || clip.y + clip.height > vp.h + 1) continue;
          const shot = await client.send('Page.captureScreenshot', { clip, format: 'png' });
          const r = await page.evaluate(analyzeImageText, { b64: shot.data, color: ln.color, opacity: ln.opacity, w: ln.w, h: ln.h, pad, size: ln.size, text: ln.text });
          if (r && r.segMin !== null) {
            m.imageText.push({ text: ln.text, segText: r.segText, size: ln.size, weight: ln.weight, whole: r.whole, segMin: r.segMin, color: ln.color, where: ln.where, top: ln.y });
            // 调试：MX_DUMP=<目录> 时把每一小块截图存下来，方便对着看量得对不对
            if (process.env.MX_DUMP) { try { fs.mkdirSync(process.env.MX_DUMP, { recursive: true }); fs.writeFileSync(path.join(process.env.MX_DUMP, `${vp.tag}-${String(di++).padStart(2, '0')}.png`), Buffer.from(shot.data, 'base64')); } catch {} }
          }
        }
        await page.evaluate(() => { for (const p of document.querySelectorAll('[data-mx-t]')) { p.style.color = p.getAttribute('data-mx-c') || ''; p.style.textShadow = p.getAttribute('data-mx-s') || ''; p.removeAttribute('data-mx-c'); p.removeAttribute('data-mx-s'); } const st = document.getElementById('mx-no-trans'); if (st) st.remove(); window.scrollTo(0, 0); });
        await page.waitForTimeout(80);
        await client.detach();
      }
    } catch (e) { m.imageTextError = String(e && e.message ? e.message : e).slice(0, 120); }
    // 实际渲染字体（CDP）：按字形数统计
    try {
      const client = await page.context().newCDPSession(page);
      await client.send('DOM.enable'); await client.send('CSS.enable');
      const { root } = await client.send('DOM.getDocument', { depth: -1 });
      const fams = {};
      // 给直接含文本的元素打临时标记，再用 querySelector 逐个取 nodeId，统计真正落笔的字体
      const sels = await page.evaluate(() => {
        const els = Array.from(document.querySelectorAll('body *')).filter((e) => Array.from(e.childNodes).some((n) => n.nodeType === 3 && (n.nodeValue || '').trim()));
        const step = Math.max(1, Math.floor(els.length / 160));
        const out = [];
        els.forEach((e, i) => { if (i % step) return; const id = 'mx' + i; e.setAttribute('data-mx-id', id); out.push('[data-mx-id="' + id + '"]'); });
        return out;
      });
      for (const sel of sels) {
        try {
          const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
          if (!nodeId) continue;
          const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId });
          for (const f of fonts) fams[`${f.familyName}${f.isCustomFont ? ' (web)' : ''}`] = (fams[`${f.familyName}${f.isCustomFont ? ' (web)' : ''}`] || 0) + f.glyphCount;
        } catch {}
      }
      const tot = Object.values(fams).reduce((s, x) => s + x, 0) || 1;
      m.renderedFonts = Object.entries(fams).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k}:${Math.round((v / tot) * 100)}%`);
      // 标题真正落笔的字体：是不是内嵌的 web 字体（isCustomFont）
      try {
        const hf = {};
        for (const tag of ['h1', 'h2']) {
          const sel = tag === 'h1' ? 'h1, [role="heading"][aria-level="1"]' : 'h2';
          const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
          if (!nodeId) continue;
          const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId });
          const tot = fonts.reduce((s, f) => s + f.glyphCount, 0) || 1;
          if (tot > 1) hf[tag] = fonts.sort((a, b) => b.glyphCount - a.glyphCount).slice(0, 3).map((f) => `${f.familyName}${f.isCustomFont ? ' (web)' : ''}:${Math.round((f.glyphCount / tot) * 100)}%`);
        }
        m.headingFonts = hf;
      } catch {}
      await client.detach();
    } catch (e) { m.renderedFonts = ['(unavailable: ' + String(e.message).slice(0, 60) + ')']; }
    // 显示字体有没有掉字：内嵌的中文字体在画的文字里，汉字都应该由内嵌字体自己画；掉回系统字体的字，和旁边的字不是一套。
    // 卡片标题、名字、引用也会用显示字体，只看 h1、h2 抓不到。
    // 做法：样式里带着内嵌字体的每段文字（藏在弹窗、没切到的标签页、另一个断点才显示的块里的也算），每个字用 canvas 画两遍——
    // 带着整条字体栈画一遍、去掉内嵌字体再画一遍，一模一样就是这个字不是内嵌字体画的。
    // 先拿最常见的 100 个汉字试出这套内嵌字体会不会画汉字：拉丁字体里没有汉字，样式里带着它的正文不用查。
    // 第 14 轮改的：以前靠 CDP 只查"内嵌字体和系统字体都在画"的元素，一段文字的字全都掉了时反而漏掉（校准时在页面上摆了一个整段掉字的标题，没报），
    // 藏在弹窗里的文字也查不到。现在渲染没渲染都查，整段掉的也报。
    const cfPass = async () => page.evaluate(() => {
      const WEB = new Set(Array.from(document.fonts).map((f) => f.family.replace(/^["']+|["']+$/g, '')));
      const cache = new Map();
      const cv = document.createElement('canvas'); cv.width = 48; cv.height = 48;
      const x = cv.getContext('2d', { willReadFrequently: true });
      const draw = (fnt, ch) => {
        const key = fnt + '|' + ch;
        if (cache.has(key)) return cache.get(key);
        x.clearRect(0, 0, 48, 48);
        x.font = fnt; x.fillStyle = '#000'; x.textBaseline = 'alphabetic'; x.fillText(ch, 4, 40);   // 基线按字母基线定位：按"顶边"定位的话，位置取决于字体栈里第一个字体的高度，去掉内嵌字体后同一个字会上下错开
        const d = x.getImageData(0, 0, 48, 48).data;
        const a = new Uint8Array(d.length / 4);
        for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
        cache.set(key, a);
        return a;
      };
      const blank = (a) => !a.some((v) => v);
      const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
      const PROBE = '的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小二无同么经法当起与好看学进种将还分此心前面又定见只主没公从';
      const cjk = new Map();
      const isCjkFont = (f) => { if (!cjk.has(f)) cjk.set(f, Array.from(PROBE).some((ch) => !same(draw('normal 32px "' + f + '", sans-serif', ch), draw('normal 32px sans-serif', ch)))); return cjk.get(f); };
      const fallen = []; let checked = 0, hidden = 0;
      for (const el of document.querySelectorAll('body *')) {
        if (/^(script|style|noscript|template)$/i.test(el.tagName)) continue;
        const text = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue || '').join('');
        if (!/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/.test(text)) continue;
        const cs = getComputedStyle(el);
        const fams = cs.fontFamily.split(',').map((s) => s.trim().replace(/^["']+|["']+$/g, ''));
        if (!fams.some((f) => WEB.has(f) && isCjkFont(f))) continue;
        checked++;
        if (!el.getClientRects().length) hidden++;
        const noweb = fams.filter((s) => !WEB.has(s)).join(', ');
        const miss = [];
        const f1 = cs.fontStyle + ' ' + cs.fontWeight + ' 32px ' + cs.fontFamily, f2 = cs.fontStyle + ' ' + cs.fontWeight + ' 32px ' + (noweb || 'sans-serif');
        for (const ch of new Set(Array.from(text))) {
          if (!/[\u2014\u2018-\u201D\u2026\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/.test(ch)) continue;
          const a = draw(f1, ch); if (blank(a)) continue;
          // 两遍一模一样 = 这个字不是内嵌字体画的
          if (same(a, draw(f2, ch))) miss.push(ch);
        }
        if (miss.length) fallen.push({ text: text.replace(/\s+/g, ' ').trim().slice(0, 24), chars: miss.join('') });
      }
      return { fallen, checked, hidden, error: undefined };
    });
    if (vp.tag === 'desk') { try { const buf = await page.screenshot({ animations: 'disabled', caret: 'hide' }); m.pixels = await pixelStats(browser, buf); } catch (e) { m.pixels = { error: String(e.message).slice(0, 80) }; } }
    // 点一遍按钮、标签页（只点一次，桌面这一遍）：点了才出现的弹窗、切出来的面板里的文字也要过掉字核对；
    // 点的过程中新冒出来的报错单独记下来，不混进上面"加载时没有报错"那一条
    const sweep = { clicked: 0 };
    if (vp.tag === 'desk') {
      const n0 = { c: rec.consoleErrors.length, p: rec.pageErrors.length, f: rec.failedRequests.length };
      try { const mod = await import(fs.existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'sweep.mjs')) ? './sweep.mjs' : '../skill/scripts/sweep.mjs'); const r = await page.evaluate(mod.sweepClicks, { max: 40, wait: 60 }); Object.assign(sweep, r); } catch (e) { sweep.error = String(e && e.message ? e.message : e).slice(0, 120); }
      sweep.newConsole = rec.consoleErrors.splice(n0.c); sweep.newPage = rec.pageErrors.splice(n0.p); sweep.newFailed = rec.failedRequests.splice(n0.f);
    }
    m.sweep = sweep;
    try {
      const cf = await cfPass();
      m.cjkFallback = cf.fallen.slice(0, 8);
      m.cjkFallbackChecked = cf.checked;
      m.cjkHiddenChecked = cf.hidden;
      if (cf.error) m.cjkFallbackError = cf.error;
    } catch (e) { m.cjkFallbackError = String(e && e.message ? e.message : e).slice(0, 120); }
    rec.viewports[key] = m;
  }
  await ctx.close();
  rec.requests = Array.from(rec.requests);
  fs.writeFileSync(path.join(opt.out, `${base}.metrics.json`), JSON.stringify(rec, null, 2));
  rows.push({ base, rec });
}
await browser.close();
let failed = false;
if (!opt.quiet) for (const { base, rec } of rows) {
  const d = rec.viewports['desk-1440x900'] || Object.values(rec.viewports)[0];
  const mo = Object.values(rec.viewports).find((v) => v.viewport && v.viewport.startsWith('3'));
  const t = d && d.text ? d.text : {};
  console.log(`■ ${base}`);
  console.log(`  fonts: ${(d.renderedFonts || []).join(' | ')}`);
  console.log(`  sizes: distinct=${t.distinctFontSizes} major=${t.majorFontSizes} [${(t.fontSizes || []).join(' ')}] bodyLH=${t.bodyLineHeight} h1=${d.headings && d.headings.h1 ? d.headings.h1.size + 'px/' + d.headings.h1.weight : '-'} h2=${d.headings && d.headings.h2 ? d.headings.h2.size + 'px' : '-'}`);
  console.log(`  color: textColors=${t.distinctTextColors} bg=${d.visual ? d.visual.bgColors : '?'} purpleBg=${d.visual ? d.visual.purpleBgShare : '?'}% gradients=${d.visual ? d.visual.gradients : '?'} glows=${d.visual ? d.visual.coloredGlows : '?'} lowContrast<4.5=${t.lowContrast45Share}% washed=${t.washedShare}% tiny=${t.tinyShare}%`);
  console.log(`  shape: cards=${d.visual ? d.visual.cards : '?'} uniformRows=${d.visual ? d.visual.uniformCardRows : '?'} radii=${d.visual ? d.visual.distinctRadii : '?'} shadows=${d.visual ? d.visual.distinctShadows : '?'} | media: raster=${d.media ? d.media.rasterAreaShare : '?'}% bigSvg=${d.media ? d.media.bigSvg : '?'} | pixels: dom=${d.pixels ? d.pixels.dominantShare : '?'}% ink=${d.pixels ? d.pixels.inkShare : '?'}% sat=${d.pixels ? d.pixels.avgSaturation : '?'} lum=${d.pixels ? d.pixels.avgLightness : '?'} colors=${d.pixels ? d.pixels.distinctColors16 : '?'}`);
  console.log(`  content: zhStock=${d.content ? d.content.zhStock : '?'} emojiUI=${d.content ? d.content.emojiInUi : '?'} caps=${d.content ? d.content.capsLabels : '?'} numbered=${d.content ? d.content.numberedHeads : '?'} cjkLine=${d.cjkLineLength ? d.cjkLineLength.median + ' (max ' + d.cjkLineLength.max + ', >42: ' + d.cjkLineLength.over42 + ')' : '-'} collisions=${d.textCollisions ? d.textCollisions.count : '?'}`);
  console.log(`  mobile: overflowX=${mo ? mo.horizontalOverflow : '-'} smallTargets=${mo && mo.a11y ? mo.a11y.smallTargets : '-'} | net: hosts=${rec.requests.length} failed=${rec.failedRequests.length} pageErr=${rec.pageErrors.length} consoleErr=${rec.consoleErrors.length}`);
  console.log(`  layout: offgrid=${d.alignment ? (d.alignment.offgridShare === null ? '-' : d.alignment.offgridShare + '%') : '?'} drift=${d.alignment ? d.alignment.containerDriftPx + 'px' : '?'} emptyBand=${d.whitespace ? d.whitespace.maxEmptyBandVh + 'vh' : '?'} comX=${d.balance ? d.balance.foldComX + '%' : '?'} L/R=${d.balance ? d.balance.foldLeftShare + '/' + d.balance.foldRightShare : '?'} | headingFonts: ${d.headingFonts && d.headingFonts.h1 ? d.headingFonts.h1.join(' + ') : '-'}`);
}
if (opt.gate) {
  for (const { base, rec } of rows) {
    const g = gate(rec); rec.gate = g;
    if (opt.quiet) console.log(`■ ${base}`);
    console.log(g.lines.join('\n'));
    failed = failed || !g.pass;
  }
  fs.mkdirSync(opt.out, { recursive: true });
  for (const { base, rec } of rows) fs.writeFileSync(path.join(opt.out, `${base}.metrics.json`), JSON.stringify(rec, null, 2));
  if (failed) process.exit(1);
}

// 机审门槛：规则来自 SKILL.md 的「硬规则」，这里逐条给出结论。能量的写"量"，量不了的写"看图"，
// 这样看输出的人知道哪些已经量过、哪些还得自己看图。阈值是用样张和基线页校准出来的，改规则要同时改两处。
function gate(rec) {
  // 先查页面数据采到没有。采集函数自己抛了错时，每个视口只剩一个 error 字段，下面各条规则拿到的全是 undefined，
  // 比较结果一律是"通过"——第 14 轮撞到过：新加的检查多传了一个参数，page.evaluate 直接抛错，机审照样打印"通过"。
  // 所以这里见到 error 就整轮判不过，不再往下量
  const broken = Object.entries(rec.viewports || {}).filter(([, x]) => x && x.error);
  if (broken.length) {
    const detail = broken.map(([k, x]) => `${k}：${String(x.error).slice(0, 400)}`).join('；');
    const title = '机审采集到了页面的数据';
    rec.gate = { pass: false, hard: [title + '：核对失败：' + detail], warn: [], rules: [{ kind: '硬', title, ok: false, detail: '核对失败：' + detail }], broken: true };
    return { pass: false, hard: [{ kind: '硬', title, ok: false, detail: '核对失败：' + detail }], warn: [], lines: ['  机审: 未通过（页面的数据没采到，这一轮其余规则的结论都不可信，先把它修好再重跑）', `    [未过] ${title} —— 核对失败：${detail}`] };
  }
  const d = rec.viewports['desk-1440x900'] || Object.values(rec.viewports)[0] || {};
  const mo = Object.values(rec.viewports).find((v) => v && v.viewport && v.viewport.startsWith('3')) || {};
  const t = d.text || {}, v = d.visual || {}, m = d.media || {}, al = d.alignment || {}, ws = d.whitespace || {}, c = d.content || {}, ac = d.accent || {};
  const R = [];
  const rule = (kind, title, ok, detail) => R.push({ kind, title, ok, detail });
  const num = (x) => (x === undefined || x === null ? '?' : x);
  // 1 标题字体
  const h1 = d.headingFonts && d.headingFonts.h1;
  rule('硬', '标题用 look 指定的内嵌显示字体', !!(h1 && h1.some((f) => f.includes('(web)'))), h1 ? h1.join(' + ') : '页面上没有 h1：页面的主标题要用 <h1> 标签（骨架里带主标题的那一行就是），把字放大不算');
  const wg = d.weightGaps || {};
  rule('提醒', '粗体和标题的字重有对应的内嵌字体（写了 800 就画成 800）', !(wg.count > 0), wg.error ? '核对失败：' + wg.error : (wg.count > 0 ? `${wg.count} 处：${(wg.samples || []).join('；')}。修法：把这里的 font-weight 改成内嵌有的档位（比如 600）` : `内嵌 ${num(wg.faces)} 个字体面，核对了 ${num(wg.checked)} 处粗体`));
  // 内嵌的显示字体没有掉字：用了显示字体的文字（标题、卡片标题、名字、引用），每个汉字都由它自己画
  const cfErr = d.cjkFallbackError || mo.cjkFallbackError;
  // 藏着的文字在桌面、手机两遍里是同一段，按文字和掉的字合并，不重复报
  const cfAll = Array.from(new Map([...(d.cjkFallback || []), ...(mo.cjkFallback || [])].map((x) => [x.text + '|' + x.chars, x])).values());
  const cfH = (d.cjkHiddenChecked || 0) + (mo.cjkHiddenChecked || 0);
  rule('硬', '内嵌的显示字体没有掉字（一段文字里不混两种字体）', !cfErr && !cfAll.length, cfErr ? '核对失败：' + cfErr : cfAll.length ? `${cfAll.length} 处：${cfAll.slice(0, 3).map((x) => `「${x.text}」里的「${x.chars}」`).join('；')}。修法：先重新构建（构建时会把显示字体要画的字都裁进字体）；构建时提示"该字体没有"的字，换个说法，或者把那一个字单独指定成系统字体` : ((d.cjkFallbackChecked || 0) + (mo.cjkFallbackChecked || 0)) ? `核对了 ${(d.cjkFallbackChecked || 0) + (mo.cjkFallbackChecked || 0)} 段用到内嵌中文字体的文字${cfH ? `（其中 ${cfH} 段是默认藏着的、点了才出现的）` : ''}` : '不适用：页面上没有用到内嵌中文字体的文字');
  // 2 字号
  rule('硬', '没有小于 12px 的文字', !(t.tinyShare > 0.5), `小于 12px 占 ${num(t.tinyShare)}%`);
  rule('提醒', '辅助文字不小于 13px', !(t.smallShare > 5), `12px 的文字占 ${num(t.smallShare)}%`);
  rule('硬', '24px 以下的主要字号不超过 8 种', !((t.bodySizeCount || 0) > 8), `${num(t.bodySizeCount)} 种：${t.bodySizes || ''}（只数 24px 以下、占全页文字 1.5% 以上的字号）`);
  rule('提醒', '字号取整数', !(t.fractionalShare > 2), `非整数字号的文字占 ${num(t.fractionalShare)}%`);
  // 3 对比度（纯色底上的文字；压在图片上的文字量不了，归到看图）
  rule('硬', '没有对比度低于 3:1 的文字', !((t.lowContrast3Chars || 0) >= 3), `低于 3:1 的文字 ${num(t.lowContrast3Chars || 0)} 个字符${(t.lowContrast3Samples || []).length ? '，是这些元素（改它的颜色，或者改它所在容器的底色）：' + t.lowContrast3Samples.join('；') : ''}`);
  rule('提醒', '对比度低于 4.5:1 的文字不超过 3%', !((t.lowContrast45Share || 0) > 3), `${num(t.lowContrast45Share)}%${(t.lowContrastSamples || [])[0] ? '，最多的一类：' + t.lowContrastSamples[0].replace(/ ratio /, '，对比度 ').replace(/ @ /, '，元素 ').replace(' !CLICK! ', '') : ''}${t.lowContrastSamples && t.lowContrastSamples[0] && t.lowContrastSamples[0].includes('!CLICK!') ? '。这一类落在可点元素（按钮、链接）上：小字要读得清，改到 4.5:1 以上' : ((t.lowContrast45Share || 0) <= 3 && (t.lowContrastSamples || []).length ? '。占比不超过 3% 就可以留：24px 以上的大字（或 18.7px 以上的粗体）对比度 3:1 以上就够；可点元素上的小字另有硬规则' : '')}`);
  const clD = (t.clickLowSamples || []), clM = (((mo.text || {}).clickLowSamples) || []).map((x) => x + '（手机）');
  const clAll = clD.concat(clM);
  rule('硬', '可点元素上的小字对比度不低于 4.5:1', !clAll.length, clAll.length ? `${num((t.clickLowCount || 0) + (((mo.text || {}).clickLowCount) || 0))} 个字符：${clAll.slice(0, 5).join('；')}。修法：把字色加深，或者把底色换深一点，量到 4.5:1 以上（24px 以上的大字、18.7px 以上的粗体不算）` : '正常');
  // 压在图片上的文字：逐行截图量过对比度。大字（24px 以上，或 18.7px 以上的粗体）要求 3:1；粗体小字 4.5:1；
  // 常规字重的小字要求 5.2:1：第 8、9 两轮盲评里，裁判在两个顺序下都点了"灰字压在照片上发虚"，而那些字都量过了 4.5:1
  const itBig = Number(String(opt.imgText || '3,5.2').split(',')[0]) || 3, itSmall = Number(String(opt.imgText || '3,5.2').split(',')[1]) || 5.2;
  const itOf = (v) => (Array.isArray(v.imageText) ? v.imageText : []).map((x) => ({ ...x, need: x.size >= 24 || (x.size >= 18.7 && x.weight >= 700) ? itBig : x.weight >= 600 || /^(a|button|summary)\b/.test(String(x.where || '')) ? 4.5 : itSmall }));
  const itD = itOf(d), itM = itOf(mo).map((x) => ({ ...x, mob: true }));
  const itAll = itD.concat(itM);
  const itBad = itAll.filter((x) => x.segMin < x.need);
  const itLow = itAll.length ? itAll.reduce((a, x) => (x.segMin < a.segMin ? x : a)) : null;
  // 修法提示：浅色的字压在照片上，按对比度公式反推这一段的背景亮度要压到现在的百分之几（加深遮罩，或者换暗部更多的图）
  const lumOf = (c) => { const m = String(c || '').match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,\/]+/).map(Number); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(p[0]) + 0.7152 * f(p[1]) + 0.0722 * f(p[2]); };
  const darkenHint = (x) => {
    const lt = lumOf(x.color); if (lt == null) return '';
    const lb = (lt + 0.05) / x.segMin - 0.05, need = (lt + 0.05) / x.need - 0.05;
    if (need < 0) return '，这个字色不够亮，背景全黑也到不了，换成更亮的字';
    if (!(lb > 0.004)) return '';
    const pct = Math.round((need / lb) * 100);
    return pct < 100 ? `，这一段的背景亮度要压到现在的 ${Math.max(pct, 1)}%` : '';
  };
  rule('提醒', '压在图片上的文字看得清（逐行量了对比度）', !itBad.length, d.imageTextError ? '核对失败：' + d.imageTextError : (!itAll.length ? '不适用：页面里没有压在图片上的文字' : (itBad.length ? `${itBad.length} 处最差的一段不够：${itBad.slice(0, 4).map((x) => `${x.mob ? '手机 ' : ''}${x.where || ''} 的“${x.text}”，其中“${x.segText}”这一段约 ${x.segMin}:1（要 ${x.need}:1；在第 ${Math.floor((x.top || 0) / Number((x.mob ? mo.viewport : d.viewport || '1440x900').split('x')[1]) + 1)} 屏${darkenHint(x)}）`).join('；')}。修法：找到压着这块底图的遮罩（.hero-shade、卡片照片上的 ::after 这一层），把它压暗那一段的不透明度调高一档，重跑再量；手机上照 commerce 手册，把 620px 断点的遮罩换成上下方向的；调不上去就换一张暗部更多的图` : `量了 ${itAll.length} 行，最低 ${itLow.segMin}:1（“${itLow.segText}”）`)));
  // 4 颜色与强调色
  rule('提醒', '只用 token，强调色一屏不超过 4 处', !(d.accent && d.accent.foldHits > 4), `首屏里强调色实色落在 ${num(ac.foldHits)} 个元素上${(ac.samples || []).length ? '：' + ac.samples.slice(0, 8).join('、') + (Number(ac.foldHits) > 8 ? '（一共 ' + ac.foldHits + ' 个，只列前 8 个）' : '') + '。导航、标签页、分段切换里的当前项不算' : ''}`);
  // 没有照片、也没有大字标题撑场面的 look（后台页面）：首屏一点强调色都没有的话，整页读起来是一片灰白
  if (Number(opt.minAccent) > 1) rule('提醒', `首屏里看得到强调色（落在至少 ${Number(opt.minAccent)} 个元素上）`, !(ac.foldHits < Number(opt.minAccent)), `首屏里强调色实色落在 ${num(ac.foldHits)} 个元素上${(ac.samples || []).length ? '：' + ac.samples.slice(0, 8).join('、') + (Number(ac.foldHits) > 8 ? '（一共 ' + ac.foldHits + ' 个，只列前 8 个）' : '') + '。导航、标签页、分段切换里的当前项不算' : ''}`);
  rule('提醒', '没有蓝紫底、彩色光晕、大面积渐变', !((v.purpleBgShare || 0) > 10 || (v.coloredGlows || 0) > 2 || (v.largeGradients || 0) > 1), `紫色底 ${num(v.purpleBgShare)}%，彩色光晕 ${num(v.coloredGlows)}，大面积渐变 ${num(v.largeGradients)}${(v.largeGradientSamples || []).length ? '：' + v.largeGradientSamples.join('、') + '（压在照片上的渐变遮罩不算问题）' : ''}`);
  // 5 移动端
  const ov = ((mo.overflowCulprits || []).length ? mo.overflowCulprits : (mo.overflowEls || [])).slice(0, 3).map((e) => (e.el || e.tag + (e.cls ? '.' + String(e.cls).split(' ')[0] : '')) + ' 右缘 ' + e.right).join('；');
  rule('硬', '移动端不横向溢出', !mo.horizontalOverflow, mo.horizontalOverflow ? '溢出元素：' + (ov || '见 shot.json') : `页高 ${Math.round((mo.scrollHeight || 0) / ((mo.viewport || '390x844').split('x')[1] || 844))} 屏`);
  const stN = mo.a11y ? mo.a11y.smallTargets : 0, stS = (mo.a11y && mo.a11y.smallTargetSamples) || [];
  rule('提醒', '移动端可点元素不小于 20px', !(stN > 8), `${stN} 个可点元素高或宽不到 20px${stN ? `（不超过 8 个可以不管）${stS.length ? '：' + stS.slice(0, 6).join('；') : ''}` : ''}`);
  // 6 图片
  rule('硬', '图片全部内嵌且能加载', !(m.brokenImages > 0) && !((t.relativeImages || 0) > 0) && !((t.externalImages || 0) > 0), `加载失败 ${num(m.brokenImages)}，相对路径 ${num(t.relativeImages)}，外链 ${num(t.externalImages)}`);
  {
    // 图片被拉伸变形（桌面和手机都量）
    const dd = (d.media && d.media.imgDistort) || {}, dm = (mo.media && mo.media.imgDistort) || {};
    const allD = (dd.samples || []).concat((dm.samples || []).map((x) => '手机 ' + x));
    rule('硬', '图片没有被拉伸变形', !allD.length, allD.length ? `${allD.length} 处：${allD.slice(0, 3).join('；')}。修法：给这张图写 height:auto（构建时会给每张 img 写上原始的 width 和 height，不写 height:auto 的话页面里的 aspect-ratio 会被它压住）；要填满固定比例的格子就用 object-fit:cover` : '正常');
  }
  // 7 重叠与脚本
  rule('硬', '没有文字行互相重叠', !((d.textCollisions && d.textCollisions.count) > 0), (d.textCollisions && d.textCollisions.count > 0) ? `${d.textCollisions.count} 处：${(d.textCollisions.samples || []).slice(0, 6).join('；')}` : '0 处');
  // 没捕获的异常和 console.error 都算。浏览器自己往控制台报的错（比如属性值不合法）也在这里，所以写错的地方能被点名。
  const errs = Array.from(new Set(rec.pageErrors.concat(rec.consoleErrors.filter((m) => !/Failed to load resource/i.test(m)))));
  rule('硬', '没有脚本错误，控制台没有报错', !errs.length, errs.length ? `${errs.length} 条：${errs.slice(0, 6).join('；')}` : '0 条');
  // 点了一遍按钮、标签页之后新冒出来的报错：加载时不报、一点就报的交互，以前只有人工点过才知道（第 14 轮加，先是提醒）
  const sw = d.sweep || {};
  // 浏览器自己的两句话不算页面的错："Failed to load resource"（加载失败另有规则管）和 ResizeObserver 那句（布局观察器在一帧里又触发了布局，浏览器只是提一句，图表跟着卡片宽度换版时常见）
  const swNoise = (m) => !/Failed to load resource|ResizeObserver loop/i.test(m);
  const swErrs = Array.from(new Set([...(sw.errors || []), ...(sw.newPage || []), ...(sw.newConsole || [])].filter(swNoise)));
  rule('提醒', '点了一遍按钮、标签页，点的过程中没有新报错', !swErrs.length && !sw.error, sw.error ? '核对失败：' + sw.error : (!(sw.clicked > 0) ? '不适用：页面上没有可点的按钮、标签页' : swErrs.length ? `${swErrs.length} 条（点了 ${sw.clicked} 个）：${swErrs.slice(0, 4).join('；')}` : `点了 ${sw.clicked} 个，没有新报错`));
  const eb = d.emptyBars || {};
  rule('提醒', '进度条有填充（没有空着的轨道）', !(eb.count > 0), eb.error ? '核对失败：' + eb.error : (eb.count > 0 ? `${eb.count} 处：${(eb.samples || []).join('；')}` : '正常'));
  const wcD = d.wrappedControls || {}, wcM = mo.wrappedControls || {}, cvD = d.cardVoids || {}, cvM = mo.cardVoids || {};
  const wrapped = (wcD.samples || []).concat((wcM.samples || []).map((x) => '手机 ' + x));
  rule('提醒', '按钮、标签、导航项各自是一行，不折行', !wrapped.length, wcD.error ? '核对失败：' + wcD.error : (wrapped.length ? `${num(wcD.count) + num(wcM.count)} 处：${wrapped.slice(0, 6).join('；')}` : '正常'));
  // 数字、英文和紧跟它的中文字被拆到两行（第 14 轮加）
  const splD = d.wordSplits || {}, splM = mo.wordSplits || {};
  // 同一处桌面、手机都有的话只列一次
  const splMap = new Map();
  for (const o of [splD, splM]) for (const x of (o.samples || [])) splMap.set(x, (splMap.get(x) || '') + (o === splM ? '手机 ' : '桌面 '));
  const splAll = Array.from(splMap.entries()).map(([x, w]) => (w === '桌面 手机 ' ? '（桌面、手机都是）' : w) + x);
  rule('提醒', '数字、英文和紧跟它的中文字没有被拆到两行', !(splD.error || splM.error) && !((splD.count || 0) + (splM.count || 0) > 0), (splD.error || splM.error) ? '核对失败：' + (splD.error || splM.error) : (((splD.count || 0) + (splM.count || 0)) ? `${num(splD.count) + num(splM.count)} 处：${splAll.slice(0, 6).join('；')}。修法：把"数字加单位"整个用 <span style="white-space:nowrap"> 包住（它所在的容器是 flex 或 grid 时，外面再包一层普通的 div 或 span，否则它会变成独立的一项）；标题、卡片说明这类短句，宁可加减两三个字挪一下断点。中文词被从中间拆开机审判不出来，看图时留意` : '没有发现'));
  const wgd = d.widgets || {}, wgm = mo.widgets || {};
  const badHidden = (wgd.badHidden || []).concat((wgm.badHidden || []).map((x) => '手机 ' + x));
  rule('硬', '写了 hidden 的元素是藏起来的（hidden 属性生效）', !badHidden.length && !wgd.error, wgd.error ? '核对失败：' + wgd.error : (!(wgd.hiddenTotal || wgm.hiddenTotal) ? '不适用：页面里没有用 hidden 的元素' : badHidden.length ? `${badHidden.length} 处：${badHidden.slice(0, 4).join('；')}。原因多半是给它写了 display:grid 或 flex，把 hidden 盖掉了。修法：PAGE 段里加一行 [hidden]{display:none!important}` : '正常'));
  const cutAll = (d.clipping || {}).cutSamples || [], cutM = (((mo.clipping || {}).cutSamples) || []).map((x) => '手机 ' + x);
  const cutBoth = cutAll.concat(cutM);
  rule('硬', '固定高度的卡片、面板没有把里面的内容切掉', !cutBoth.length, cutBoth.length ? `${cutBoth.length} 处：${cutBoth.slice(0, 4).join('；')}。修法：去掉写死的高度（改成 min-height），或者把内容减到放得下` : '0 处');
  const stretched = (wgd.stretched || []).concat((wgm.stretched || []).map((x) => '手机 ' + x));
  rule('提醒', '胶囊、小标签没有被拉成通栏', !stretched.length, stretched.length ? `${stretched.length} 处：${stretched.slice(0, 4).join('；')}。修法：自己的断点规则里不要给同时挂着胶囊类的元素写 width:100%，它靠内容撑宽` : '正常');
  const cgD = (d.colGaps || {}), cgM = (mo.colGaps || {}), cgAll = (cgD.samples || []).concat((cgM.samples || []).map((x) => '手机 ' + x));
  rule('提醒', '并排的两栏底部相近（短的一栏下面没有空出一大块）', !cgAll.length, cgD.error ? '核对失败：' + cgD.error : (cgAll.length ? `${cgAll.length} 处：${cgAll.slice(0, 4).join('；')}。修法：把内容挪匀（短的一栏补一块内容、长的一栏挪一块过去），或者让它跟随滚动（position:sticky;top:…;align-self:start）` : '正常'));
  const sq = d.straightQuotes || {};
  rule('提醒', '中文里用弯引号，不用英文直引号', !(sq.count > 0), sq.error ? '核对失败：' + sq.error : (sq.count > 0 ? `${sq.count} 处${(sq.samples || []).length ? '：' + sq.samples.slice(0, 6).join('；') : ''}` : '正常'));
  const dtD = d.dupeText || {}, dtM = mo.dupeText || {};
  const dt = (dtD.samples || []).concat((dtM.samples || []).map((x) => '手机 ' + x));
  rule('提醒', '单位、图例、口径在同一个面板里只写一次', !dt.length, dtD.error ? '核对失败：' + dtD.error : (dt.length ? `${dt.length} 处：${dt.slice(0, 6).join('；')}` : '正常'));
  const cv = (cvD.samples || []).concat((cvM.samples || []).map((x) => '手机 ' + x));
  rule('提醒', '卡片里面没有大块空白（内容把卡片填满）', !cv.length, cvD.error ? '核对失败：' + cvD.error : (cv.length ? `${num(cvD.count) + num(cvM.count)} 处：${cv.slice(0, 6).join('；')}` : '正常'));
  const dr = d.deadRules || {};
  rule('硬', '样式表里写的规则全部生效（没有哪条被浏览器悄悄丢掉）', !(dr.missing > 0), dr.error ? '核对失败：' + dr.error : (dr.missing > 0 ? `源码 ${num(dr.source)} 条，浏览器只解析出 ${num(dr.live)} 条；没生效：${(dr.samples || []).join('；')}` : `${num(dr.live)} 条规则全部生效`));
  rule('硬', '样式表里没有字面的反斜杠转义残留（它会让紧跟其后的规则整条失效）', !((rec.cssArtifacts || []).length > 0), (rec.cssArtifacts || []).length ? (rec.cssArtifacts || []).slice(0, 6).join('；') : '0 处');
  // 8 对齐
  const off = al.offgridShare || 0, drift = al.containerDriftPx || 0;
  rule(off > 15 || drift > 12 ? '硬' : off > 6 || drift > 6 ? '提醒' : '硬', '内容容器宽度统一，大块对齐', !(off > 15 || drift > 12), `相对父容器没对齐的大块 ${off}%（超过 15% 未过，超过 6% 提醒）${off > 6 ? '：' + ((al.offgrid || [])[0] || '') : ''}；各区块容器左边缘相差 ${num(al.containerDriftPx)}px`);
  // 9 图标
  // 下面这些机器只查得了零头，主要的靠看图。每条写明看哪张图、看什么、不合格怎么改（run 末尾的清单里标着"必看""桌面第 N 屏""手机整页"）
  rule('看图', '图标成套（同一套描边图标，线宽一致），不用 emoji', null, (c.emojiInUi ? `标题、按钮、导航里发现 ${c.emojiInUi} 个 emoji，需要改` : '没有 emoji 当图标') + '。看"桌面首屏""桌面第 2 屏"：同一页的图标是不是一种画法（都是描边，或都是实心）、线宽看着一致');
  rule('看图', '卡片里的标题、说明、署名、按钮各占一行（不连成一段）', null, '看"手机整页"拼图里的每张卡片：两样东西连在同一行就是不合格，给内层元素加 display:block');
  rule('看图', '吸顶的导航、目录滚动后还在原位', null, '看"滚到中间"那张：按设计应该固定的东西（后台的侧栏和顶栏、文章的顶栏和目录、落地页的导航；电商的导航按设计不吸顶）滚动后还在不在原位。整页图按屏切开，吸顶的东西只在第 1 屏截到一次，第 2、3 屏里看不到是正常的');
  rule('看图', '配图上没有别家的品牌字和 logo，缩略看得出主体，同排的图色调接近', null, num((d.orphans || {}).imgs) ? `页面里有 ${num((d.orphans || {}).imgs)} 张照片：第 4 步逐张 Read 成品图的三个问题，都要在报告里回答` : '不适用：页面里没有照片');
  rule('看图', '文字和图对得上（卡片、导航、页脚里是同一套名字）', null, '通读一遍页面文字：品牌名、栏目名、人名在所有重复出现的地方（导航、卡片标题、图注、页脚，页面里有哪些就算哪些）是不是同一套，有没有改过名字之后留下的旧名字');
  // 10 中文排版
  const ll = d.cjkLineLength;
  rule('提醒', '正文每行不超过 38 个汉字', !(ll && (ll.median > 38 || ll.over42 > 0)), ll ? `中位数 ${ll.median} 个字${ll.over42 ? `，${ll.over42} 段超过 42 个字（最长 ${ll.max}）${(ll.worst || []).length ? '：' + ll.worst.join('；') : ''}` : ''}` : '不适用：页面没有成段中文');
  rule('提醒', '正文列表有序号或圆点', !((d.unmarkedLists && d.unmarkedLists.count) > 0), (d.unmarkedLists && d.unmarkedLists.count > 0) ? `${d.unmarkedLists.count} 个列表没有标记：${(d.unmarkedLists.samples || []).slice(0, 6).join('；')}。口径：两项以上，每项是没有块级子元素、14 个字以上或带句读的行内文字，开头没有序号、圆点或图标。页脚的链接栏、标签墙这类本来就不是正文列表的，不用 ul（改成分行的 div，或 nav 里直接放 a）；是正文列表就给 li 加圆点或序号` : '正常');
  // 断行：桌面和手机分别量，合在一起报；手机上的那几条前面标"手机"
  const od = d.orphans || {}, om = mo.orphans || {};
  const tagMob = (xs) => xs.map((x) => '手机 ' + x);
  const hHard = (od.headHard || []).concat(tagMob(om.headHard || [])), hShort = (od.headShort || []).concat(tagMob(om.headShort || [])), bod = (od.body || []).concat(tagMob(om.body || [])), ph = (od.punctHeads || []).concat(tagMob(om.punctHeads || []));
  // 页面脚本（orphan.mjs）自动收窄过的文字块：说明孤字是调过的，机审还报出来的才是调不动的
  const autoN = num(od.auto) + num(om.auto);
  const autoNote = autoN ? `（桌面 ${num(od.auto)} 处、手机 ${num(om.auto)} 处的断行是页面脚本自动调好的${(od.autoNames || []).concat(om.autoNames || []).length ? '，比如 ' + (od.autoNames || []).concat(om.autoNames || []).slice(0, 3).join('、') : ''}。脚本做的是关掉浏览器自己的智能断行、把文字块收窄一到三个字、或者把两三行的短文字拉匀；不改文案，也不动你写的 <br> 和 nowrap）` : '';
  // 没注入孤字脚本的页面（不是用 look.mjs build 构建的）：不能说"脚本已经调过了"
  const noScript = !(od.hasScript || om.hasScript);
  rule(hHard.length ? '硬' : '提醒', '标题的最后一行不留孤字', !(hHard.length || hShort.length), od.error ? '核对失败：' + od.error : ((hHard.length || hShort.length) ? `${hHard.length} 处只剩一个字${hShort.length ? `，${hShort.length} 处只剩两个字` : ''}：${hHard.concat(hShort).slice(0, 6).join('；')}` : `核对了 ${num(od.heads) + num(om.heads)} 个标题，没有孤字${autoNote}`));
  rule('提醒', '段落、表格单元、卡片说明的最后一行不留孤字', !bod.length, od.error ? '核对失败：' + od.error : (bod.length ? `${bod.length} 处（最后一行只剩一两个字）：${bod.slice(0, 6).join('；')}。${noScript ? '这个页面里没有孤字自动调整脚本（要用 look.mjs build 构建才会有）。' : '页面脚本已经把能自动调的都调了，剩下的这些是调不动的。'}修法：文案加减两三个字；不能断开的数、日期放进一个不换行的元素（white-space:nowrap）` : `核对了 ${num(od.paras) + num(om.paras)} 段文字，没有孤字${autoNote}`));
  rule('提醒', '大字标题里不用逗号、句号、冒号、分号、顿号', !ph.length, ph.length ? `${ph.length} 处：${ph.slice(0, 6).join('；')}` : '正常');
  // 其它提醒
  rule('提醒', '页面中部没有整屏空白', !((ws.maxEmptyBandVh || 0) > 1.2), `最长的一条空白 ${num(ws.maxEmptyBandVh)} 屏高`);
  rule('提醒', '没有多组等宽卡片并排', !((v.uniformCardRows || 0) > 1), `${num(v.uniformCardRows)} 组等宽卡片并排`);
  rule('提醒', '没有"两侧有内容、中间空着"的大洞', !(d.holes && d.holes.w), d.holes && d.holes.w ? `最大一块宽 ${d.holes.w}px、高 ${d.holes.h}px，在第 ${Math.floor((d.holes.top || 0) / ((d.viewport || '1440x900').split('x')[1] || 900)) + 1} 屏、离左边约 ${Math.round((d.holes.left || 0) / (Number((d.viewport || '1440x900').split('x')[0]) || 1440) * 100)}% 的地方${d.holes.sideL || d.holes.sideR ? `（左边是 ${d.holes.sideL || '页面边缘'}，右边是 ${d.holes.sideR || '页面边缘'}）` : ''}。修法：把左右两边的内容拉近（去掉中间的空容器、改窄这一行的网格列），或者给这块空白补上内容。read-doc 的旁注飘在正文右侧的空白里，按设计就是空的，可以保留并写明理由` : (d.holes && d.holes.error ? '核对失败：' + d.holes.error : '0 处'));
  rule('提醒', '并排的卡片和面板高度相近（差不超过 100px）', !((d.sideGaps && d.sideGaps.count) > 0), (d.sideGaps && d.sideGaps.count > 0) ? `${d.sideGaps.count} 处：${(d.sideGaps.samples || []).join('；')}` : '正常');
  rule('提醒', '文案没有套话和占位文字', !((c.zhStock || 0) > 0 || (c.lorem || 0) > 0 || (c.emojiInUi || 0) > 0), `套话 ${num(c.zhStock)} 处${(c.stockWords || []).length ? '：' + c.stockWords.join('、') : ''}，占位文字 ${num(c.lorem)} 处${(c.loremWords || []).length ? '：' + c.loremWords.join('、') : ''}`);
  // 照抄样张、骨架、零件里的示例（look.mjs run 传了参考文案才查）
  if (d.copied && !d.copied.error && (d.copied.count > 0 || d.copied.refN > 0)) {
    const cp = d.copied;
    rule('提醒', '文案没有照抄样张、骨架和零件里的示例', !(cp.count >= 3 || cp.chars >= 30), `${num(cp.count)} 段和示例一模一样（共 ${num(cp.chars)} 个字）${(cp.samples || []).length ? '：' + cp.samples.join('；') : ''}。示例只是示意写法的，要换成需求里这个产品的内容；标签、按钮上的通用短词不算`);
  } else if (d.copied && d.copied.error) rule('提醒', '文案没有照抄样张、骨架和零件里的示例', null, '核对失败：' + d.copied.error);
  const cp = d.clipping || {}, st = d.svgText || {}, mst = mo.svgText || {};
  rule('硬', '文字没有被裁掉（没有看不见后半截的行）', !((cp.clipSamples || []).length > 0), (cp.clipSamples || []).length ? `${cp.clipped} 处：${cp.clipSamples.join('；')}` : '0 处');
  // 手机上的代码块：表格在手机上横向滑动是正常的，代码不行——截图里被切掉右半截的代码行，看图的人当成版式坏了
  const mcode = ((((mo.clipping || {}).scrollSamples) || []).filter((x) => /^(pre|code)(\.|\s)/i.test(x))).concat(((mo.clipping || {}).codeScrollSamples) || []);
  const codeL = (((mo.clipping || {}).codeLineSamples) || []).slice(0, 3);
  rule('提醒', '手机上代码块不用横向滑动就能看全', !mcode.length, mcode.length ? `${mcode.length} 处${codeL.length ? '，最长的是：' + codeL.join('；') : '：' + mcode.slice(0, 3).join('；')}。修法：把长行在运算符前面拆开（字符串拼接、参数各占一行），变量名缩短，一行不超过 34 个半角字符（含缩进；汉字算 2 个）` : '正常');
  rule('提醒', '代码块和表格在桌面上一屏放得下（不靠横向滚动）', !((cp.scrollSamples || []).length > 0), (cp.scrollSamples || []).length ? `${cp.scrolled} 处：${cp.scrollSamples.slice(0, 6).join('；')}` : '0 处');
  const wide = ((mo.clipping || {}).wideFigs) || [];
  rule('提醒', '手机上的示意图不用横向滑动就能看全', !wide.length, wide.length ? `${wide.length} 处：${wide.join('；')}。修法：给手机另画一张竖版（节点从上到下），桌面版外套 <div class="only-d">、手机版外套 <div class="only-m">（骨架里两张都有，760px 处自动切换）；节点不多的话把图缩到屏宽以内、字写大一点` : '正常');
  const tinyAll = Math.min(st.min == null ? 99 : st.min, mst.min == null ? 99 : mst.min);
  rule('提醒', '图里的文字不小于 12px（SVG 整体缩小后也一样）', !(st.tiny > 0 || mst.tiny > 0), tinyAll === 99 ? '不适用：页面没有 SVG 文字' : `最小的约 ${tinyAll}px${(st.samples || []).concat(mst.samples || []).slice(0, 2).length ? '：' + (st.samples || []).concat(mst.samples || []).slice(0, 6).join('；') : ''}`);

  // 零件（skel/parts/*.html）里的组件带着一段手机断点。只拷了普通样式、漏了断点那一段时，手机上整块被挤压，
  // 机审以前只能报出下游症状（孤字）。第 9 轮的活动页就栽在这里：漏抄了整段 @media，靠看手机拼图加 grep 才定位到。
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const partsDir = [path.join(here, '..', 'skel', 'parts'), path.join(here, '..', 'skill', 'skel', 'parts')].find((d) => fs.existsSync(d));
    const usedSet = new Set([...(od.used || []), ...(om.used || [])]), mediaSet = new Set(od.mediaC || []);
    const rowsP = [];
    if (partsDir) for (const f of fs.readdirSync(partsDir).filter((x) => x.endsWith('.html')).sort()) {
      const css = (fs.readFileSync(path.join(partsDir, f), 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/) || ['', ''])[1];
      // 顶层 @media 块里的文字（按花括号深度找）
      let mt = '', depth = 0, from = -1;
      for (let i = 0; i < css.length; i++) {
        const ch = css[i];
        if (ch === '{') { depth++; if (depth === 1 && from < 0 && /@media\s*\([^)]*\)\s*$/.test(css.slice(Math.max(0, i - 160), i))) from = i; }
        else if (ch === '}') { if (from >= 0 && depth === 1) { mt += css.slice(from, i); from = -1; } depth = Math.max(0, depth - 1); }
      }
      const cls = Array.from(new Set(Array.from(mt.matchAll(/\.([A-Za-z_][\w-]*)/g)).map((m) => m[1])));
      const inPage = cls.filter((c) => usedSet.has(c));
      // 整段断点都拷过来了的话，这些类大多会有断点规则；一条都没有才是漏拷
      if (inPage.length >= 3 && inPage.filter((c) => mediaSet.has(c)).length <= 1) rowsP.push(`${f}：${inPage.slice(0, 6).join('、')}${inPage.length > 6 ? ' 等' : ''}`);
    }
    rule('提醒', '用了零件里的组件，也拷了它的手机断点', !rowsP.length, rowsP.length ? `${rowsP.length} 组（${rowsP.join('；')}）在页面里有普通样式、没有断点规则。把零件文件里那段 @media 整段拷到 PAGE 段的最末尾，不然手机上整块被挤压` : '正常');
  } catch (e) { rule('提醒', '用了零件里的组件，也拷了它的手机断点', true, '核对失败：' + String(e && e.message ? e.message : e).slice(0, 80)); }
  const hard = R.filter((r) => r.kind === '硬');
  const warnAll = R.filter((r) => r.kind === '提醒');
  const warn = warnAll.filter((r) => !r.ok);
  const look = R.filter((r) => r.kind === '看图');
  const failed = hard.filter((r) => !r.ok);
  rec.gate = { pass: failed.length === 0, hard: failed.map((r) => r.title + '：' + r.detail), warn: warn.map((r) => r.title + '：' + r.detail), rules: R };
  const lines = [`  机审: ${failed.length ? '未通过' : '通过'}（硬规则 ${hard.length} 条${failed.length ? '，' + failed.length + ' 条未过' : '全过'}；提醒 ${warnAll.length - warn.length} 条通过${warn.length ? '、' + warn.length + ' 条没过' : ''}；另有 ${look.length} 条要靠看图）`];
  // 清单分三组：硬规则、提醒项、要靠看图的。状态行里的"硬规则 12 条、提醒 25 条"要能在清单里数出来
  const ORDER = { '硬': 0, '提醒': 1, '看图': 2 };
  const HEAD = { '硬': '    ---- 硬规则（必须全部通过）----', '提醒': '    ---- 提醒项（没过的会标出来；全部通过时也列在这里，方便逐条看一眼）----', '看图': '    ---- 机器只查了一半、要靠看图的项 ----' };
  let lastKind = null;
  for (const r of [...R].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])) {
    if (r.kind !== lastKind) { lines.push(HEAD[r.kind]); lastKind = r.kind; }
    const mark = String(r.detail).startsWith('核对失败') ? '[量不了]' : r.kind === '看图' ? '[看图]' : r.ok ? '[通过]' : r.kind === '硬' ? '[未过]' : '[提醒]';
    lines.push(`    ${mark} ${r.title} —— ${r.detail}`);
  }
  return { pass: failed.length === 0, hard: failed, warn, lines };
}
