#!/usr/bin/env node
// shot.mjs — 用无头 Edge 渲染本地 HTML，输出确定性的截图（首屏 / 整页 / 逐屏切片）和基础运行信号。
//
// 用法:
//   node shot.mjs <a.html> [b.html ...] [--out <dir>] [--viewports 1440x900,390x844]
//                  [--mode fold|slices|flat|full|all] [--dpr 1] [--settle 700] [--max-slices 8] [--strip] [--mob-slices 8] [--sheet 4] [--zoom] [--json]
//
// 输出: <out>/<文件名去扩展名>/<desk|mob>-<宽>x<高>-{fold,full,sNN}.png 以及同目录 shot.json
//       --zoom 另出首屏的 2 倍放大图：desk-…-zoom-{tl,tr,bl,br}.png、mob-…-zoom.png（挑刺时用来看小细节）
//       --sheet N 把移动端全部切片拼成每行 N 张的拼图 mob-…-sheet.png（看图挑刺用，整页切满也不会漏掉下半截）
//
// 两种切片方式：
//   slices  滚一屏截一张。吸顶的导航、目录会出现在每一屏顶部，盖住它下面约 72px 的内容（截图方式造成的，不是页面的毛病）。
//   flat    整页截一张再按屏切开。吸顶的东西只在它自然的位置出现一次，看图的人不会误判。另出一张 -sticky.png（滚到页面中间的视口），
//           用来看吸顶的导航、目录还在不在。给裁判配对用 flat。

import { launchBrowser } from './browser.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';

// 外部资源磁盘缓存：同一个 URL 第二次起直接从磁盘回放。截图必须可复现——否则外链图片时有时无，
// 评审比较的就是"网络运气"而不是设计。只缓存成功响应（失败不缓存，下次照常重试）。
// 放系统临时目录，不写进 skill 目录
const NETCACHE = process.env.POLISH_NETCACHE || path.join(os.tmpdir(), 'ui-polish-netcache');
const HOP_HEADERS = ['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie', 'vary', 'x-cache', 'age', 'cf-cache-status', 'server-timing', 'alt-svc', 'strict-transport-security'];
async function installNetCache(ctx) {
  fs.mkdirSync(NETCACHE, { recursive: true });
  await ctx.route(/^https?:\/\//, async (route) => {
    const req = route.request();
    const url = req.url();
    if (req.method() !== 'GET' || /(google-analytics|doubleclick|baidu\.com\/hm|cnzz|sentry)/.test(url)) return route.abort();
    const key = crypto.createHash('sha1').update(url).digest('hex');
    const bodyPath = path.join(NETCACHE, key + '.bin');
    const metaPath = path.join(NETCACHE, key + '.json');
    if (fs.existsSync(bodyPath) && fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        return await route.fulfill({ status: meta.status, headers: meta.headers, body: fs.readFileSync(bodyPath) });
      } catch {}
    }
    try {
      const resp = await route.fetch();
      const body = await resp.body();
      const headers = Object.fromEntries(Object.entries(resp.headers()).filter(([k]) => !HOP_HEADERS.includes(k.toLowerCase())));
      if (resp.status() === 200 && body && body.length) {
        fs.writeFileSync(bodyPath, body);
        fs.writeFileSync(metaPath, JSON.stringify({ url: url.slice(0, 300), status: resp.status(), headers }));
      }
      await route.fulfill({ response: resp, body });
    } catch (e) {
      try { await route.abort(); } catch {}
    }
  });
}

const argv = process.argv.slice(2);
const files = [];
const opt = { out: null, viewports: '1440x900,390x844', mode: 'slices', dpr: 1, settle: 700, maxSlices: 8, json: false, timeout: 45000, strip: false, mobSlices: 8, sheet: 0 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') opt.out = argv[++i];
  else if (a === '--viewports') opt.viewports = argv[++i];
  else if (a === '--mode') opt.mode = argv[++i];
  else if (a === '--dpr') opt.dpr = Number(argv[++i]);
  else if (a === '--settle') opt.settle = Number(argv[++i]);
  else if (a === '--max-slices') opt.maxSlices = Number(argv[++i]);
  else if (a === '--timeout') opt.timeout = Number(argv[++i]);
  else if (a === '--json') opt.json = true;
  else if (a === '--strip') opt.strip = true;
  else if (a === '--mob-slices') opt.mobSlices = Number(argv[++i]);
  else if (a === '--sheet') opt.sheet = Number(argv[++i]);
  else if (a === '--zoom') opt.zoom = true;
  else if (a.endsWith('.html') || a.endsWith('.htm')) files.push(a);
  else { console.error('unknown arg: ' + a); process.exit(2); }
}
if (!files.length) { console.error('usage: node shot.mjs <a.html> [...] [--out dir]'); process.exit(2); }
if (!opt.out) opt.out = path.join(process.cwd(), '.shots');

const viewports = opt.viewports.split(',').map((s) => {
  const [w, h] = s.trim().toLowerCase().split('x').map(Number);
  return { w, h, tag: w >= 900 ? 'desk' : 'mob' };
});

const FREEZE = `
*, *::before, *::after {
  animation-duration: 0.001s !important;
  animation-delay: 0s !important;
  animation-iteration-count: 1 !important;
  transition: none !important;
  scroll-behavior: auto !important;
  caret-color: transparent !important;
}
`;
const FORCE_VISIBLE = `
/* 只救"入场动画停在透明态"的元素：本身带 reveal 类且被动画控制 opacity 的，不在这里硬改，
   交给截图参数 animations:'disabled' 快进；这里只处理最顽固的 will-change/transform 残留。 */
/* 入场动画（.reveal）没触发的卡片是透明的，整页截图里会整块消失（第 13 轮真实试用）：截图一律按"入场之后"的样子截。机审里也有一条一样的 */
.reveal:not(.in){opacity:1!important;transform:none!important}
html { scroll-behavior: auto !important; }
`;

// 浏览器怎么挑、起不来怎么办，都在 browser.mjs（默认本机的 Edge；设了 MX_BROWSER 就用它指定的）
const browser = await launchBrowser(['--font-render-hinting=none']);

async function settle(page) {
  try { await page.evaluate(() => (document.fonts ? document.fonts.ready.then(() => true) : true)); } catch {}
  // 等已加载的图片解码完：内嵌的大图解码要时间，不等的话截图里会是空白
  try { await page.evaluate(() => Promise.race([Promise.all(Array.from(document.images).filter((i) => i.naturalWidth > 0).map((i) => i.decode().catch(() => null))), new Promise((r) => setTimeout(r, 8000))])); } catch {}
  await page.waitForTimeout(opt.settle);
}

// 逐步滚到底再回顶：触发懒加载与 IntersectionObserver，保证切片里内容已就位
async function warmScroll(page) {
  await page.evaluate(async (step) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const max = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    for (let y = 0; y < max; y += step) {
      window.scrollTo(0, y);
      await sleep(40);
    }
    window.scrollTo(0, max);
    await sleep(120);
    window.scrollTo(0, 0);
    await sleep(120);
  }, 600);
}

async function collect(page, vp) {
  return page.evaluate((vp) => {
    const de = document.documentElement;
    const body = document.body;
    const all = Array.from(document.querySelectorAll('body *'));
    let overflowEls = [];
    const docW = de.clientWidth;
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed') continue;
      if (r.right > docW + 2 && cs.overflow !== 'hidden') {
        overflowEls.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 60), right: Math.round(r.right) });
      }
      if (overflowEls.length >= 8) break;
    }
    return {
      viewport: vp,
      scrollWidth: de.scrollWidth,
      clientWidth: de.clientWidth,
      scrollHeight: de.scrollHeight,
      horizontalOverflow: de.scrollWidth > de.clientWidth + 1,
      overflowEls,
      title: document.title,
      lang: de.lang || '',
      bodyChildren: body ? body.children.length : 0,
    };
  }, vp);
}

const results = [];
for (const file of files) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) { results.push({ file, error: 'not found' }); continue; }
  const base = path.basename(abs).replace(/\.(html?|htm)$/i, '');
  const outDir = path.join(opt.out, base);
  fs.mkdirSync(outDir, { recursive: true });
  const url = pathToFileURL(abs).href;
  const rec = { file: abs, out: outDir, consoleErrors: [], pageErrors: [], failedRequests: [], viewports: [] };
  const ctx = await browser.newContext({ deviceScaleFactor: opt.dpr, reducedMotion: 'no-preference' });
  await installNetCache(ctx);
  for (const vp of viewports) {
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') rec.consoleErrors.push(m.text().slice(0, 300)); });
    page.on('pageerror', (e) => rec.pageErrors.push(String(e && e.message ? e.message : e).slice(0, 300)));
    page.on('requestfailed', (r) => rec.failedRequests.push(r.url().slice(0, 200) + ' :: ' + (r.failure() ? r.failure().errorText : '')));
    page.on('response', (r) => { if (r.status() >= 400) rec.failedRequests.push(r.status() + ' ' + r.url().slice(0, 200)); });
    await page.setViewportSize({ width: vp.w, height: vp.h });
    let ok = true;
    try {
      await page.goto(url, { waitUntil: 'load', timeout: opt.timeout });
    } catch (e) {
      ok = false;
      rec.pageErrors.push('goto: ' + String(e.message).slice(0, 300));
    }
    await settle(page);
    const info = await collect(page, `${vp.w}x${vp.h}`);
    const shots = [];
    const stem = `${vp.tag}-${vp.w}x${vp.h}`;
    // 先清掉上一次留下的同名截图：页面变短以后，旧的多余切片还留在目录里会被当成这一次的
    for (const f of fs.readdirSync(outDir)) if (f.startsWith(stem + '-')) { try { fs.unlinkSync(path.join(outDir, f)); } catch {} }
    // 单张失败不拖垮整组：记一笔、继续截下一张。否则两侧图片数量不对称，裁判比较的就成了"谁截图失败"。
    const snap = async (pg, p, extra = {}) => {
      try {
        await pg.screenshot({ path: p, animations: 'disabled', caret: 'hide', ...extra });
        shots.push(p);
        return true;
      } catch (e) {
        rec.pageErrors.push(`shot ${path.basename(p)}: ${String(e && e.message ? e.message : e).slice(0, 200)}`);
        return false;
      }
    };
    if (ok && opt.mode !== 'full' && opt.mode !== 'flat') {
      await page.addStyleTag({ content: FORCE_VISIBLE });
      await snap(page, path.join(outDir, `${stem}-fold.png`));
    }
    if (ok && (opt.mode === 'slices' || opt.mode === 'all')) {
      await warmScroll(page);
      await settle(page, 200);
      const total = info.scrollHeight;
      const cap = vp.tag === 'mob' ? Math.min(opt.maxSlices, opt.mobSlices) : opt.maxSlices;
      const n = Math.min(cap, Math.max(1, Math.ceil(total / vp.h)));
      // 第 1 屏就是 fold，不重复截（看图的人每多读一张重复的截图都是浪费）
      for (let i = 1; i < n; i++) {
        await page.evaluate((y) => window.scrollTo(0, y), i * vp.h);
        await page.waitForTimeout(220);
        await snap(page, path.join(outDir, `${stem}-s${String(i + 1).padStart(2, '0')}.png`));
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    if (ok && opt.mode === 'flat') {
      await page.addStyleTag({ content: FORCE_VISIBLE });
      await warmScroll(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle(page, 250);
      const fullP = path.join(outDir, `${stem}-full.png`);
      if (await snap(page, fullP, { fullPage: true })) {
        const total = info.scrollHeight;
        const cap = vp.tag === 'mob' ? opt.mobSlices : opt.maxSlices;   // 手机页更长，上限单独给，不被桌面的上限卡住
        const n = Math.min(cap, Math.max(1, Math.ceil(total / vp.h)));
        // 在一个只放这张图的页面里按坐标裁：图片按原始尺寸摆放（直接打开 png 的话，浏览器会把大图缩小到窗口里）
        const tmp = path.join(outDir, '_full.html');
        fs.writeFileSync(tmp, `<!doctype html><body style="margin:0;background:#fff"><img style="display:block;width:${vp.w}px" src="${path.basename(fullP)}">`);
        const sp = await ctx.newPage();
        try {
          await sp.setViewportSize({ width: vp.w, height: vp.h });
          await sp.goto(pathToFileURL(tmp).href);
          // 等整页图解码完（几兆的大图要一点时间）
          const fullH = await sp.evaluate(() => new Promise((res) => { const im = document.querySelector('img'); const done = () => res(im.naturalHeight); if (im.complete && im.naturalWidth) done(); else { im.onload = done; im.onerror = done; } }));
          // 截图脚本的裁剪区域不能超出视口：把这个页面的视口拉到和整页图一样高，再按坐标裁
          await sp.setViewportSize({ width: vp.w, height: Math.max(vp.h, Math.min(fullH, 16000)) });
          await sp.waitForTimeout(150);
          for (let i = 0; i < n; i++) {
            const p = path.join(outDir, i === 0 ? `${stem}-fold.png` : `${stem}-s${String(i + 1).padStart(2, '0')}.png`);
            // 最后一张对齐到页面底部：页尾只剩十几像素时，按整屏切会得到一条看不清的细条（第 14 轮的反馈）。
            // 这一张会和前一张重叠一段，底部是完整的
            const y = i === n - 1 && i > 0 && fullH - i * vp.h < vp.h * 0.35 ? Math.max(0, fullH - vp.h) : i * vp.h;
            await sp.screenshot({ path: p, clip: { x: 0, y, width: vp.w, height: Math.min(vp.h, Math.max(1, fullH - y)) }, animations: 'disabled', caret: 'hide' });
            shots.push(p);
          }
        } catch (e) {
          rec.pageErrors.push(`shot flat: ${String(e && e.message ? e.message : e).slice(0, 200)}`);
        } finally {
          await sp.close();
          fs.unlinkSync(tmp);
        }
        try { fs.unlinkSync(fullP); } catch {}
        for (let i = shots.length - 1; i >= 0; i--) if (shots[i] === fullP) shots.splice(i, 1);
      }
      // 滚到页面中间再截一张视口：吸顶的导航、跟随的目录还在不在，看这一张
      const total = info.scrollHeight;
      if (total > vp.h * 1.6) {
        await page.evaluate((y) => window.scrollTo(0, y), Math.round((total - vp.h) / 2));
        await page.waitForTimeout(250);
        await snap(page, path.join(outDir, `${stem}-sticky.png`));
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    if (ok && (opt.mode === 'full' || opt.mode === 'all')) {
      await warmScroll(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle(page, 200);
      const p = path.join(outDir, `${stem}-full.png`);
      await page.screenshot({ path: p, fullPage: true, animations: 'disabled', caret: 'hide' });
      shots.push(p);
    }
    if (ok && vp.tag === 'mob' && (opt.strip || opt.sheet > 0)) {
      // 移动端切片拼成拼图，一次看全：
      //   --strip   一张横条（给裁判配对用，两侧张数对称）
      //   --sheet N 每行 N 张、每张图最多两行的拼图（给自己看图挑刺用，整页切满）
      // 首屏单张和滚到中间的那张（-sticky）都不进拼条、拼图：裁判两侧的张数要对称
      const parts = shots.filter((p) => !/-fold\.png$|-sticky\.png$/.test(p));
      if (parts.length && opt.strip) {
        const stripW = vp.w * parts.length + 20 * (parts.length - 1);
        const tmp = path.join(outDir, '_strip.html');
        fs.writeFileSync(tmp, '<!doctype html><body style="margin:0;background:#6b6b6b;display:flex;align-items:flex-start;gap:20px">' + parts.map((p) => `<img style="display:block;width:${vp.w}px;height:auto;max-height:${vp.h}px" src="${path.basename(p)}">`).join('') + '</body>');
        const sp = await ctx.newPage();
        try {
          await sp.setViewportSize({ width: stripW, height: vp.h });
          await sp.goto(pathToFileURL(tmp).href);
          await sp.waitForTimeout(250);
          await snap(sp, path.join(outDir, `${stem}-strip.png`));
        } catch (e) {
          rec.pageErrors.push(`shot strip: ${String(e && e.message ? e.message : e).slice(0, 200)}`);
        } finally {
          await sp.close();
          fs.unlinkSync(tmp);
        }
      }
      // 拼图给自己看图用：从第 1 屏（首屏）开始按顺序摆，每一格左上角标"第几屏 / 共几屏"，顶上一行写明排列顺序。
      // 以前不摆首屏、也不标序号：看到最后一格找不到页尾，分不清是没截到还是被灰格盖住了
      const tiles = shots.filter((p) => !/-sticky\.png$|-full\.png$|-strip\.png$|-sheet/.test(p)).sort((a, b) => (/fold/.test(a) ? -1 : 0) - (/fold/.test(b) ? -1 : 0) || Number((a.match(/-s(\d+)\.png$/) || [0, 0])[1]) - Number((b.match(/-s(\d+)\.png$/) || [0, 0])[1]));
      if (tiles.length && opt.sheet > 0) {
        const cols = Math.max(1, Math.min(6, opt.sheet)), gap = 16, per = cols * 2, pad = 14, head = 40;
        const total = tiles.length;
        for (let k = 0, n = 1; k < total; k += per, n++) {
          const chunk = tiles.slice(k, k + per);
          const rows = Math.ceil(chunk.length / cols);
          const tmp = path.join(outDir, '_sheet.html');
          // 每格上方留一条放序号，不压在页面内容上；最后一屏往往只有一小截，按原样摆、不拉伸
          // （拉伸过一次：按钮文字被拉成竖条纹，看图的人以为是页面的 bug）
          const lab = 30, cell = vp.h + lab;
          fs.writeFileSync(tmp, `<!doctype html><body style="margin:0;background:#6b6b6b;color:#fff;font:14px/1 system-ui,sans-serif"><div style="height:${head}px;display:flex;align-items:center;padding:0 ${pad}px">手机端整页，共 ${total} 屏${n > 1 ? `（这张是第 ${k + 1} 到第 ${Math.min(k + per, total)} 屏）` : ''}；从左到右、从上到下，每格上方写着它是第几屏</div><div style="display:grid;grid-template-columns:repeat(${cols},${vp.w}px);grid-auto-rows:${cell}px;gap:${gap}px;padding:0 ${pad}px ${pad}px">` + chunk.map((p, i) => `<div style="position:relative;padding-top:${lab}px;height:${cell}px;box-sizing:border-box;background:#dcdcdc"><span style="position:absolute;left:0;top:0;color:#fff;font:600 14px/1 system-ui,sans-serif">${k + i + 1} / ${total}</span><img style="display:block;width:${vp.w}px;height:auto" src="${path.basename(p)}"></div>`).join('') + `</div><script>
for (const im of document.querySelectorAll('img')) {
  const done = () => { if (!im.naturalWidth) return; const h = im.getBoundingClientRect().height; if (h < ${vp.h} - 2) { const s = document.createElement('span'); s.textContent = '页面到这里就结束了，下面不是内容'; s.style.cssText = 'position:absolute;left:0;top:' + (${lab} + h + 10) + 'px;color:#555'; im.parentElement.appendChild(s); } };
  if (im.complete) done(); else im.addEventListener('load', done);
}
</script></body>`);
          const sp = await ctx.newPage();
          try {
            await sp.setViewportSize({ width: vp.w * cols + gap * (cols - 1) + pad * 2, height: head + cell * rows + gap * (rows - 1) + pad });
            await sp.goto(pathToFileURL(tmp).href);
            await sp.waitForFunction(() => Array.from(document.images).every((im) => im.complete), null, { timeout: 15000 }).catch(() => {});
            await snap(sp, path.join(outDir, n === 1 ? `${stem}-sheet.png` : `${stem}-sheet-${n}.png`));
          } catch (e) {
            rec.pageErrors.push(`shot sheet: ${String(e && e.message ? e.message : e).slice(0, 200)}`);
          } finally {
            await sp.close();
            fs.unlinkSync(tmp);
          }
        }
        // 单张切片已经拼进拼图，留着只会让人多读几张重复的图；首屏单张保留（放大核对时定位用）
        for (const p of shots.filter((x) => /-s\d+\.png$/.test(x))) { try { fs.unlinkSync(p); } catch {} }
        for (let i = shots.length - 1; i >= 0; i--) if (/-s\d+\.png$/.test(shots[i])) shots.splice(i, 1);
      }
    }
    rec.viewports.push({ ...info, shots });
    await page.close();
  }
  await ctx.close();
  // 放大图：把首屏按 2 倍像素密度切成四块（移动端首屏整张放大）。用来看 1 倍图上看不清的小毛病——
  // 圆点被裁掉、标签折行、图标没对齐、进度条没填充，这些只有放大了才现形。
  const zooms = [];
  if (opt.zoom) {
    const zctx = await browser.newContext({ deviceScaleFactor: 2, reducedMotion: 'no-preference' });
    await installNetCache(zctx);
    for (const vp of viewports) {
      const page = await zctx.newPage();
      try {
        await page.setViewportSize({ width: vp.w, height: vp.h });
        await page.goto(url, { waitUntil: 'load', timeout: opt.timeout });
        await settle(page);
        await page.addStyleTag({ content: FORCE_VISIBLE });
        const stem = `${vp.tag}-${vp.w}x${vp.h}`;
        if (vp.tag === 'desk') {
          for (const [name, fx, fy] of [['tl', 0, 0], ['tr', 1, 0], ['bl', 0, 1], ['br', 1, 1]]) {
            const p = path.join(outDir, `${stem}-zoom-${name}.png`);
            await page.screenshot({ path: p, clip: { x: (fx * vp.w) / 2, y: (fy * vp.h) / 2, width: vp.w / 2, height: vp.h / 2 }, animations: 'disabled', caret: 'hide' });
            zooms.push(p);
          }
        } else {
          // 手机出前三屏各一张：压图文字的亮暗，在整页拼图那种 300px 宽的格子里看不出来（第 10 轮的面馆页就是这样）
          const total = await page.evaluate(() => document.documentElement.scrollHeight);
          for (let k = 0; k < 3; k++) {
            const y = k * vp.h;
            if (y >= total) break;
            const p = path.join(outDir, `${stem}-zoom${k ? '-s' + String(k + 1).padStart(2, '0') : ''}.png`);
            await page.screenshot({ path: p, fullPage: true, clip: { x: 0, y, width: vp.w, height: Math.min(vp.h, total - y) }, animations: 'disabled', caret: 'hide' });
            zooms.push(p);
          }
        }
      } catch (e) {
        rec.pageErrors.push(`shot zoom: ${String(e && e.message ? e.message : e).slice(0, 200)}`);
      }
      await page.close();
    }
    await zctx.close();
  }
  rec.zooms = zooms;
  fs.writeFileSync(path.join(outDir, 'shot.json'), JSON.stringify(rec, null, 2));
  results.push(rec);
  if (!opt.json) {
    for (const v of rec.viewports) {
      console.log(`${base} @${v.viewport}: h=${v.scrollHeight} overflowX=${v.horizontalOverflow} shots=${v.shots.length}`);
    }
    if (zooms.length) console.log(`  zoom: ${zooms.length} 张放大图`);
    const errs = rec.pageErrors.length + rec.failedRequests.length;
    console.log(`  pageErrors=${rec.pageErrors.length} consoleErrors=${rec.consoleErrors.length} failedRequests=${rec.failedRequests.length}${errs ? '  <-- see ' + path.join(outDir, 'shot.json') : ''}`);
  }
}
await browser.close();
if (opt.json) console.log(JSON.stringify(results, null, 2));
