#!/usr/bin/env node
// site.mjs — 多页站点：全站统一的导航页脚、每页一个工作目录、拼装成站点目录、整站检查。
//
// 为什么要有它：一个站点的各个页面要像同一家的（同一套设计语言、同一副导航和页脚、同一批名字和数字）。
// 做法（详见 playbooks/site.md）：维护者先定 look 和全站共用的部分（chrome/），一页一个不知情的 agent 按 SKILL.md 各做一页，
// 最后拼起来、整站检查一遍。单页任务用不到这个脚本。
//
// 用法:
//   node site.mjs init <站点目录> --look <look> --pages <id>:<文件名>:<类型>[,<id>:<文件名>:<类型>…] [--title <站点名>]
//       建站点目录：site.json、SITE.md（全站约定，给做页面的 agent 读）、chrome/（共用部分的起始文件），并给每一页出骨架
//   node site.mjs apply <站点目录> <页面id>       把 chrome/ 里写了内容的共用部分合进这一页的源文件（可以重复执行，不会合两遍）
//   node site.mjs assemble <站点目录>             把各页的成品拼到站点根目录，源文件和图片收进 src/，顺手生成 README.md
//   node site.mjs check <站点目录>                    整站检查：报错、图片、链接和锚点、导航页脚是否全站一致、横向溢出、标题
//
// 站点目录的结构（init 建出来的）：
//   site.json            页面清单（id、成品文件名、骨架类型）
//   SITE.md              全站约定
//   chrome/              nav.html、footer.html、chrome.css、chrome.html、chrome.js（共用的导航、页脚、样式、弹窗、脚本）
//   pages/<id>/          每页一个工作目录：<文件名>.src.html、assets/、构建产物和截图都在这里
//   <文件名>.html        assemble 之后出现在站点根目录；src/ 里是全部源文件和图片
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const skillMd = path.resolve(here, '..', 'SKILL.md').replace(/\\/g, '/');   // 写进 SITE.md、README.md 的是真实路径：读它们的 agent 和人不一定知道 skill 装在哪
const scripts = here.replace(/\\/g, '/');
const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const cmd = argv[0];
const fail = (m) => { console.error('[site] ' + m); process.exit(2); };
const exists = (p) => fs.existsSync(p);
const rd = (p) => (exists(p) ? fs.readFileSync(p, 'utf8') : '');

// ---------- 站点配置 ----------
function loadSite(dir) {
  const f = path.join(dir, 'site.json');
  if (!exists(f)) fail('找不到 ' + f + '。先跑 init，或者手工建一份：{"look":"soft-pro","pages":[{"id":"home","file":"index","kind":"landing"}]}');
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { fail(f + ' 不是合法的 JSON：' + e.message); }
  if (!Array.isArray(j.pages) || !j.pages.length) fail(f + ' 里的 pages 是空的');
  for (const p of j.pages) if (!p.id || !p.file || !p.kind) fail(f + ' 里每一页都要有 id、file、kind：' + JSON.stringify(p));
  return j;
}
const pageDir = (dir, p) => path.join(dir, 'pages', p.id);
const srcOf = (dir, p) => path.join(pageDir(dir, p), p.file + '.src.html');
const builtOf = (dir, p) => path.join(pageDir(dir, p), p.file + '.html');
// 共用部分的五块：名字、文件、类型（html 合进正文、css 合进样式、js 包成 script 放到正文末尾）
const PIECES = [['nav', 'nav.html', 'html'], ['footer', 'footer.html', 'html'], ['css', 'chrome.css', 'css'], ['html', 'chrome.html', 'html'], ['js', 'chrome.js', 'js']];
const strip = (s) => s.replace(/\r\n/g, '\n').trim();

// ---------- init ----------
function init() {
  const dir = path.resolve(argv[1] || '');
  const look = get('look', '');
  const pages = String(get('pages', '')).split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const [id, file, kind] = s.split(':'); return { id, file, kind }; });
  if (!argv[1] || !look || !pages.length) fail('用法: node site.mjs init <站点目录> --look <look> --pages <id>:<文件名>:<类型>[,…]');
  if (!exists(path.join(here, '..', 'looks', look, 'LOOK.md'))) { fail('没有这个 look：' + look); }
  if (pages.length < 2) fail('只有一个页面就不算站点，直接按 SKILL.md 做单页。');
  const seen = new Set();
  for (const p of pages) {
    if (!p.id || !p.file || !p.kind) fail('--pages 每一项写成 id:文件名:类型，比如 home:index:landing。现在是：' + JSON.stringify(p));
    if (!/^[a-z][a-z0-9-]*$/.test(p.id) || !/^[a-z0-9][a-z0-9-]*$/.test(p.file)) fail('id 和文件名只用小写字母、数字、连字符：' + JSON.stringify(p));
    if (seen.has(p.file)) fail('文件名重复：' + p.file);
    seen.add(p.file);
  }
  const title = get('title', '站点名');
  fs.mkdirSync(path.join(dir, 'chrome'), { recursive: true });
  const blank = (name, note) => { const f = path.join(dir, 'chrome', name); if (!exists(f)) fs.writeFileSync(f, note + '\n'); };
  blank('nav.html', '<!-- 全站共用的导航：照样张的写法。apply 会用它替换每页源文件正文里的第一个导航地标：营销页、文章页是 <header>…</header>；\n     后台类（dashboard、admin）的导航是侧栏，替换的是 <aside class="side">…</aside>，这里放的就是整个这一段。\n     哪一个链接是当前页不要在这里写死：chrome.js 会按文件名自动给它加上 on 类（从样张拷过来时带着一个写死的 on 也不要紧，脚本会先清掉同一组里的）。还没写就留空，留空时 apply 不动页面里的导航 -->');
  blank('footer.html', '<!-- 全站共用的页脚：apply 会用它替换每页源文件里的最后一个 <footer>…</footer>。留空时不动页面里的 footer -->');
  blank('chrome.css', '/* 全站共用的样式（导航、页脚、弹窗这些）。apply 会把它合进每一页 PAGE 段的分界线下面、断点的上面。\n   类名带一个全站前缀（比如 st-），不要和页面自己的类撞上；只用 look 的 token。 */');
  blank('chrome.html', '<!-- 全站共用的 HTML 片段（登录弹窗这类）：apply 会把它放到每一页的 </body> 前面。留空时不放 -->');
  // chrome.js 的注释里不要出现 body 的结束标签怎么写：这段注释会跟着脚本进页面，构建按"页面里最后一个结束标签"插脚本，会插到它前面去
  blank('chrome.js', '// 全站共用的脚本：apply 会把它包成 script 标签，放到每一页的最后（紧跟 chrome.html）。下面这段是默认带的，其余的往下写\n// 当前页在导航里高亮：nav 元素里链接的文件名和当前页面一样的那一个加上 on 类；它所在的整块导航（header 或 aside）里原来写死的 on 先清掉（从样张拷导航时常带一个，侧栏还可能分成好几组）。\n// quiet-admin 侧栏的当前项靠它高亮；别的 look 的导航没有当前项样式，加了也看不出变化\n(function () {\n  var file = location.pathname.split(\'/\').pop() || \'index.html\';\n  var cur = null;\n  document.querySelectorAll(\'nav a[href]\').forEach(function (a) {\n    var href = (a.getAttribute(\'href\') || \'\').split(\'#\')[0].split(\'?\')[0];\n    if (!cur && href && href.split(\'/\').pop() === file) cur = a;\n  });\n  if (cur) {\n    (cur.closest(\'header, aside\') || cur.parentElement).querySelectorAll(\'a\').forEach(function (a) { a.classList.remove(\'on\'); });\n    cur.classList.add(\'on\');\n  }\n})();\n');
  const site = { look, title, pages };
  const sj = path.join(dir, 'site.json');
  if (!exists(sj)) fs.writeFileSync(sj, JSON.stringify(site, null, 2) + '\n');
  // 给每一页出骨架（在它自己的工作目录里）
  for (const p of pages) {
    const out = srcOf(dir, p);
    if (exists(out)) { console.log('[site] 已有源文件，跳过：' + path.relative(dir, out)); continue; }
    const r = spawnSync(process.execPath, [path.join(here, 'look.mjs'), 'init', look, out, '--kind', p.kind], { encoding: 'utf8', cwd: dir });
    const t = ((r.stdout || '') + (r.stderr || '')).trim();
    if (r.status !== 0) { fail('给 ' + p.id + ' 出骨架失败：\n' + t.split('\n').slice(-4).join('\n')); }
  }
  // 全站约定
  const smd = path.join(dir, 'SITE.md');
  if (!exists(smd)) {
    const rows = site.pages.map((p) => '| `' + p.id + '` | `' + p.file + '.html` | `' + p.kind + '` | 这页放什么（一句话） | ' + p.id + '- |').join('\n');
    // 配图那一步只有以照片为主的 look 才做；别的不让做页面的 agent 去找图
    const imgStep = look === 'warm-photo'
      ? '4. 配图：每种比例先拼九宫格选，再下载、裁比例、逐张 Read 成品图。全站照片是一个风格（维护者写在这里：比如自然光、暖调、主体清楚）。图片文件名用本页前缀开头，拼站的时候不会重名。'
      : '4. 这个站不用照片配图：`' + look + '` 靠界面示意、图表、排版。SKILL.md 第 4 步（配图）不做，骨架里也没有占位图。';
    fs.writeFileSync(smd, `# ${title}：站点说明（给做页面的 agent 读）

一个只做前端的多页站点，${site.pages.length} 个页面。每个页面是单独的自包含 HTML（字体、图片内嵌），页面之间用文件名互相链接。后端不做：数据都是虚构的、写死在页面里，交互只在前端完成。

## 设计语言（全站统一，不要改）

- look 是 \`${look}\`。主题（强调色、标题字体）全站已经定好：共用样式里改过的以它为准，不要再换色、不要换字体，也不要在页面的 \`:root\` 里改 token。
- 你的工作目录里已经有一个**起始文件** \`<文件名>.src.html\`（在 \`pages/<页面id>/\` 下，每页一个）：按 \`${look}\` 加对应的骨架生成，并且已经合入了全站共用的导航、页脚${rd(path.join(dir, 'chrome', 'chrome.html')).replace(/<!--[\s\S]*?-->/g, '').trim() ? '和弹窗' : ''}。所以不用再跑 \`init\`，SKILL.md 第 1 步的"选 look"也已经定好。从第 2 步（内容大纲）开始做。

## 页面清单

| 页面 id | 成品文件 | 骨架类型 | 内容 | 本页前缀（图片文件名、自己新写的类名都用它开头） |
|---|---|---|---|---|
${rows}

## 起始文件里不要动的东西

- **导航**和**页脚**：全站每个页面逐字相同（源文件里 \`<!-- @site-chrome:nav -->\` 到 \`<!-- /@site-chrome:nav -->\` 之间，页脚同理）。不要改它们的文字、链接、结构，也不要手工给哪个链接加上表示"当前页"的类：共用脚本会按文件名自动加。
- **共用的样式和脚本**：PAGE 段里 \`/* @site-chrome:css */\` 到 \`/* /@site-chrome:css */\` 之间，以及页面末尾 \`@site-chrome:foot\` 标记之间的那一段。
- PAGE 段里样张自带的样式和断点（\`@media\` 那几行）。

## 你要做的事

1. Read \`${skillMd}\`，严格按它的流程做（从第 2 步开始）。
2. 页面主体换成这一页的内容（"页面清单"里写了每页放什么）。
3. 样式写在 PAGE 段里那条分界线的下面、共用样式那一块的上面（共用样式要盖得住页面自己的样式；不要写进它的标记里面），你自己的断点写在 PAGE 段最末尾。只用 token，不要新造色值。自己新写的类名带本页的前缀（见"页面清单"最后一列），不要和别的页面撞上。
${imgStep}
5. \`run\` → 机审 → 看图挑刺，照 SKILL.md 第 5 到 7 步。
6. 链接到别的页面直接写文件名（\`href="${site.pages[0].file}.html"\`）。
7. 遇到卡住的地方、工具报的错看不懂的地方，在报告里如实写出来，不要绕过去。

## 全站一致的数据（用到时照这个写，不要另编一套）

- 品牌：**${title}**。一句话：（写在这里）。
- 规模数字：（写在这里，各页引用同一组；有合计和分项的，用命令算，让它们对得上）
- 栏目、分类、人名：（写在这里）

## 每一页放什么

（维护者按页写在这里：顶栏面包屑、区块顺序、每块的要点、要做的交互、别的页面会链接过来的锚点。做页面的 agent 只看得到这一页，这一节写得具体，各页才对得上。）

## 交付

在报告里写：这一页选了什么（look 已定，写区块和配图的取舍）、修了几轮、机审结果、做了哪些交互、哪些地方卡住了。卡住的地方如实写，不要绕过去。
`);
  }
  console.log('[site] 站点目录：' + dir);
  console.log('  接着：1) 改 chrome/ 里的导航、页脚（照样张的写法；后台类的导航是侧栏）；2) 把 SITE.md 里括号里的内容填上；3) 每一页跑 apply；4) 先挑一页 run 一次，确认共用部分没问题；5) 一页一个 agent，按 SITE.md 做；6) 全部交付后 assemble、check');
  for (const p of site.pages) console.log('  页面 ' + p.id + '：' + path.relative(dir, srcOf(dir, p)));
}

// ---------- apply ----------
// 把一块内容放进源文件，带上标记；已经有标记时替换标记之间的内容（可以重复执行）
function putMarked(s, mark, body, where) {
  const open = where === 'css' ? '/* @site-chrome:' + mark + ' */' : '<!-- @site-chrome:' + mark + ' -->';
  const close = where === 'css' ? '/* /@site-chrome:' + mark + ' */' : '<!-- /@site-chrome:' + mark + ' -->';
  const block = body.trim() ? open + '\n' + body.trim() + '\n' + close : open + '\n' + close;
  const a = s.indexOf(open);
  if (a >= 0) {
    const b = s.indexOf(close, a);
    if (b < 0) fail('源文件里有 ' + open + ' 却没有结束标记，手工修一下');
    return s.slice(0, a) + block + s.slice(b + close.length);
  }
  return null;
}
function insertAt(s, needle, block, mode) {
  let at = mode === 'last' ? s.lastIndexOf(needle) : s.indexOf(needle);
  if (at < 0) return null;
  return mode === 'after' ? s.slice(0, at + needle.length) + '\n' + block + s.slice(at + needle.length) : s.slice(0, at) + block + '\n' + s.slice(at);
}
function apply() {
  const dir = path.resolve(argv[1] || ''), id = argv[2];
  if (!argv[1] || !id) fail('用法: node site.mjs apply <站点目录> <页面id>');
  const site = loadSite(dir);
  const p = site.pages.find((x) => x.id === id);
  if (!p) fail('site.json 里没有这一页：' + id);
  const file = srcOf(dir, p);
  if (!exists(file)) fail('找不到源文件 ' + file);
  let s = fs.readFileSync(file, 'utf8');
  const crlf = s.includes('\r\n');
  s = s.replace(/\r\n/g, '\n');
  // 开头的说明注释（HTML 注释、// 行、/* */ 块，可以有好几行）不进页面
  const piece = (f) => strip(rd(path.join(dir, 'chrome', f))).replace(/^(?:(?:<!--[\s\S]*?-->|\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)+/, '').trim();
  const body = s.slice(Math.max(0, s.search(/<body[^>]*>/)));
  const bodyAt = s.search(/<body[^>]*>/);
  // 1 导航：替换正文里第一个导航地标。营销页、文章页是 <header>…</header>；后台类（dashboard、admin）的导航是侧栏 <aside class="side">…</aside>，
  //   它的顶栏也是 <header>，所以不能只认 header：header 和 aside 谁在正文里排在前面就替换谁。都没有就放在 <body> 后面
  const nav = piece('nav.html');
  if (nav) {
    let m = putMarked(s, 'nav', nav, 'html');
    if (m === null) {
      const re = /<(header|aside)\b[^>]*>[\s\S]*?<\/\1>/g;
      re.lastIndex = Math.max(0, bodyAt);
      const h = re.exec(s);
      m = h ? s.slice(0, h.index) + '<!-- @site-chrome:nav -->\n' + nav + '\n<!-- /@site-chrome:nav -->' + s.slice(h.index + h[0].length) : insertAt(s, /<body[^>]*>/.exec(s)[0], '<!-- @site-chrome:nav -->\n' + nav + '\n<!-- /@site-chrome:nav -->', 'after');
    }
    s = m;
  }
  // 2 页脚：替换正文里最后一个 <footer>…</footer>；没有就放在结束标记块的前面
  const foot = piece('footer.html');
  if (foot) {
    let m = putMarked(s, 'footer', foot, 'html');
    if (m === null) {
      const all = Array.from(s.matchAll(/<footer\b[^>]*>[\s\S]*?<\/footer>/g)).filter((x) => x.index > bodyAt);
      if (all.length) { const x = all[all.length - 1]; m = s.slice(0, x.index) + '<!-- @site-chrome:footer -->\n' + foot + '\n<!-- /@site-chrome:footer -->' + s.slice(x.index + x[0].length); }
      else { const at = s.lastIndexOf('<!-- @site-chrome:foot -->'); m = at >= 0 ? s.slice(0, at) + '<!-- @site-chrome:footer -->\n' + foot + '\n<!-- /@site-chrome:footer -->\n' + s.slice(at) : insertAt(s, '</body>', '<!-- @site-chrome:footer -->\n' + foot + '\n<!-- /@site-chrome:footer -->', 'before'); }
    }
    s = m;
  }
  // 3 样式：PAGE 段的分界线下面、断点的上面（写在断点后面会把断点里的规则盖掉，而且不报错）
  const css = piece('chrome.css');
  if (css) {
    let m = putMarked(s, 'css', css, 'css');
    if (m === null) {
      const pAt = s.indexOf('/* ===== PAGE');
      const div = /\/\* ---- 你新写的样式加在这条线下面[\s\S]*?\*\//.exec(s.slice(pAt));
      const media = /\n@media/.exec(s.slice(pAt));
      let at = -1;
      if (pAt >= 0 && div) at = pAt + div.index + div[0].length;            // 分界线注释的后面
      else if (pAt >= 0 && media) at = pAt + media.index + 1;                 // 没有分界线：第一条断点的前面
      if (at >= 0) m = s.slice(0, at) + '\n/* @site-chrome:css */\n' + css + '\n/* /@site-chrome:css */' + s.slice(at);
      else fail('源文件里找不到 PAGE 段（/* ===== PAGE … */），没法合入共用样式');
    }
    s = m;
  }
  // 4 共用的 HTML 片段和脚本：放到最后一个 </body> 前面（落点要是在没闭合的注释里，就挪到那个注释前面）
  const html = piece('chrome.html'), js = piece('chrome.js');
  const tail = (html ? html + '\n' : '') + (js ? '<script>\n' + js + '\n</script>' : '');
  if (tail.trim()) {
    let m = putMarked(s, 'foot', tail, 'html');
    if (m === null) {
      const low = s.toLowerCase();
      let at = low.lastIndexOf('</body>');
      if (at < 0) { m = s + '\n<!-- @site-chrome:foot -->\n' + tail + '\n<!-- /@site-chrome:foot -->\n'; }
      else {
        if (low.lastIndexOf('<!--', at) > low.lastIndexOf('-->', at)) at = low.lastIndexOf('<!--', at);
        m = s.slice(0, at) + '<!-- @site-chrome:foot -->\n' + tail + '\n<!-- /@site-chrome:foot -->' + s.slice(at);
      }
    }
    s = m;
  }
  if (crlf) s = s.replace(/\n/g, '\r\n');
  fs.writeFileSync(file, s);
  const done = [];
  if (nav) done.push('导航'); if (foot) done.push('页脚'); if (css) done.push('样式'); if (tail.trim()) done.push('弹窗和脚本');
  console.log('[site] 已合入共用部分（' + done.join('、') + '）→ ' + path.relative(dir, file));
}

// ---------- assemble ----------
function assemble() {
  const dir = path.resolve(argv[1] || '');
  if (!argv[1]) fail('用法: node site.mjs assemble <站点目录>');
  const site = loadSite(dir);
  const problems = [];
  fs.mkdirSync(path.join(dir, 'src', 'assets'), { recursive: true });
  const names = new Map();
  const rows = [];
  for (const p of site.pages) {
    const html = builtOf(dir, p), src = srcOf(dir, p);
    if (!exists(html)) { problems.push(p.id + '：没有成品 ' + path.relative(dir, html) + '（这一页还没 run 过）'); continue; }
    if (exists(src) && fs.statSync(src).mtimeMs > fs.statSync(html).mtimeMs + 1000) problems.push(p.id + '：源文件比成品新，先在 ' + path.relative(dir, pageDir(dir, p)) + ' 里重新 run，再来拼站');
    fs.copyFileSync(html, path.join(dir, p.file + '.html'));
    if (exists(src)) fs.copyFileSync(src, path.join(dir, 'src', p.file + '.src.html'));
    else problems.push(p.id + '：没有源文件 ' + path.relative(dir, src));
    let n = 0;
    const ad = path.join(pageDir(dir, p), 'assets');
    if (exists(ad)) for (const f of fs.readdirSync(ad)) {
      const full = path.join(ad, f);
      if (!fs.statSync(full).isFile() || f.startsWith('.')) continue;     // .placeholders.txt 是构建脚本的记账文件，不是图片
      if (names.has(f)) {
        if (!fs.readFileSync(names.get(f)).equals(fs.readFileSync(full))) problems.push('图片重名而且内容不同：' + f + '（每页的图片文件名要带本页前缀）');
        continue;
      }
      names.set(f, full);
      n += 1;
    }
    rows.push([p.file + '.html', (fs.statSync(html).size / 1024).toFixed(0) + ' KB', n + ' 张']);
  }
  for (const [f, full] of names) fs.copyFileSync(full, path.join(dir, 'src', 'assets', f));
  // README：以后怎么重新构建（都写成绝对路径，在任何目录下都能照着跑）
  const dirF = dir.replace(/\\/g, '/');
  const rebuild = site.pages.map((p) => `( cd "${dirF}/pages/${p.id}" && node "${scripts}/look.mjs" run ${p.file}.src.html )`).join('\n');
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${site.title}

${site.pages.length} 个自包含的 HTML 页面，直接用浏览器打开 \`${site.pages[0].file}.html\`。字体、图片都内嵌，不依赖网络。

- 根目录的 \`.html\` 是成品；\`src/\` 里是每一页的源文件（\`.src.html\`）和全部图片。
- \`pages/<页面id>/\` 是每一页的工作目录（源文件、图片、构建产物、截图），\`SITE.md\` 是全站约定，\`chrome/\` 是全站共用的导航、页脚。

## 重新构建

改了 \`pages/<页面id>/<文件名>.src.html\` 之后，重新构建（不要手改根目录的成品）：

\`\`\`bash
${rebuild}
node "${scripts}/site.mjs" assemble "${dirF}"
node "${scripts}/site.mjs" check "${dirF}"
\`\`\`

改了 \`chrome/\` 里的共用部分，先对每一页跑 \`node "${scripts}/site.mjs" apply "${dirF}" <页面id>\`，再按上面的顺序重建。
`);
  for (const [a, b, c] of rows) console.log(a.padEnd(16) + b.padStart(9) + '   ' + c);
  console.log('图片合计 ' + names.size + ' 张 → ' + path.join(dir, 'src', 'assets'));
  if (problems.length) { console.log('注意：'); for (const x of problems) console.log('  - ' + x); process.exitCode = 1; }
  else console.log('站点目录：' + dir);
}

// ---------- check ----------
async function check() {
  const dir = path.resolve(argv[1] || '');
  if (!argv[1]) fail('用法: node site.mjs check <站点目录>');
  const site = loadSite(dir);
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--inprivate', '--disable-sync', '--no-first-run', '--hide-scrollbars'] });
  const norm = (x) => (x || '').replace(/\s+/g, ' ').trim();
  const marked = (text, mark) => { const a = text.indexOf('<!-- @site-chrome:' + mark + ' -->'); if (a < 0) return null; const b = text.indexOf('<!-- /@site-chrome:' + mark + ' -->', a); return b < 0 ? null : norm(text.slice(a, b + 40)); };
  const report = [];
  const chrome = {};
  const titles = new Map();
  let bad = 0;
  for (const w of [1440, 390]) {
    for (const p of site.pages) {
      const file = path.join(dir, p.file + '.html');
      const row = { p, w };
      if (!exists(file)) { row.missing = true; bad++; report.push(row); continue; }
      const text = fs.readFileSync(file, 'utf8');
      const page = await browser.newPage({ viewport: { width: w, height: w === 390 ? 844 : 900 } });
      const errs = [];
      page.on('pageerror', (e) => errs.push('脚本错误：' + String(e).slice(0, 160)));
      page.on('console', (m) => { if (m.type() === 'error') errs.push('控制台：' + m.text().slice(0, 160)); });
      page.on('requestfailed', (r) => errs.push('加载失败：' + r.url().slice(0, 120)));
      await page.goto(pathToFileURL(file).href);
      await page.waitForTimeout(900);
      const info = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll('img'));
        return {
          title: document.title,
          h1: Array.from(document.querySelectorAll('h1')).map((h) => (h.textContent || '').replace(/\s+/g, ' ').trim()),
          imgs: imgs.length,
          broken: imgs.filter((i) => i.complete && i.naturalWidth === 0).length,
          links: Array.from(document.querySelectorAll('a[href]')).map((a) => ({ href: a.getAttribute('href'), text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 16) })),
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
          h: document.documentElement.scrollHeight,
          viewport: !!document.querySelector('meta[name="viewport"]'),
        };
      });
      row.title = info.title; row.h1 = info.h1; row.imgs = info.imgs; row.broken = info.broken; row.overflowX = info.overflowX; row.viewport = info.viewport;
      row.screens = (info.h / (w === 390 ? 844 : 900)).toFixed(1);
      // 链接：站内的文件要存在；带锚点的，目标页面里要有这个 id。外链、邮件、纯脚本不查
      row.dead = [];
      const seenHref = new Set();
      for (const l of info.links) {
        const href = (l.href || '').trim();
        if (!href || /^(https?:|mailto:|tel:|javascript:)/i.test(href) || seenHref.has(href)) continue;
        seenHref.add(href);
        const [fpart, hash] = href.split('#');
        const target = fpart ? path.join(dir, decodeURIComponent(fpart)) : file;
        if (fpart && !exists(target)) { row.dead.push(href + '（' + l.text + '）'); continue; }
        if (hash) {
          const t = fpart ? fs.readFileSync(target, 'utf8') : text;
          if (!new RegExp('id="' + hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"').test(t)) row.dead.push(href + '（' + l.text + '）没有这个锚点');
        }
      }
      row.errs = Array.from(new Set(errs));
      if (w === 1440) {
        chrome[p.file] = { nav: marked(text, 'nav'), footer: marked(text, 'footer'), css: /\/\* @site-chrome:css \*\//.test(text) };
        if (!info.title.trim()) { row.noTitle = true; }
        if (titles.has(norm(info.title))) row.dupTitle = titles.get(norm(info.title)); else titles.set(norm(info.title), p.file);
        if (info.h1.length !== 1) row.h1n = info.h1.length;
      }
      if (row.errs.length || info.broken || row.dead.length || info.overflowX || !info.viewport || row.noTitle || row.dupTitle || row.h1n !== undefined) bad++;
      report.push(row);
      await page.close();
    }
  }
  await browser.close();
  const navs = new Set(Object.values(chrome).map((c) => c.nav).filter((x) => x !== null));
  const foots = new Set(Object.values(chrome).map((c) => c.footer).filter((x) => x !== null));
  const noNav = Object.entries(chrome).filter(([, c]) => c.nav === null).map(([f]) => f);
  const noFoot = Object.entries(chrome).filter(([, c]) => c.footer === null).map(([f]) => f);
  console.log('导航全站一致：' + (navs.size <= 1 ? '是' : '否（' + navs.size + ' 种）') + (noNav.length ? '；没有合入导航的页面：' + noNav.join('、') : ''));
  console.log('页脚全站一致：' + (foots.size <= 1 ? '是' : '否（' + foots.size + ' 种）') + (noFoot.length ? '；没有合入页脚的页面：' + noFoot.join('、') : ''));
  for (const r of report) {
    if (r.missing) { console.log('缺文件 ' + r.p.file + '.html'); continue; }
    const line = [r.w === 390 ? '手机' : '桌面', (r.p.file + '.html').padEnd(14), '标题「' + r.title + '」', 'h1「' + r.h1.join(' / ') + '」', r.imgs + ' 张图', r.screens + ' 屏'];
    const issues = [];
    if (r.broken) issues.push(r.broken + ' 张图没加载');
    if (r.overflowX) issues.push('横向溢出');
    if (!r.viewport) issues.push('没有 viewport 设置（手机上会缩成一小条）');
    if (r.h1n !== undefined) issues.push('h1 有 ' + r.h1n + ' 个（应该是 1 个）');
    if (r.noTitle) issues.push('没有标题（<title>）');
    if (r.dupTitle) issues.push('标题和 ' + r.dupTitle + ' 一样');
    if (r.dead.length) issues.push('跳不通的链接：' + r.dead.slice(0, 5).join('、'));
    if (r.errs.length) issues.push('报错 ' + r.errs.length + ' 条：' + r.errs.slice(0, 2).join(' | '));
    console.log(line.join(' | ') + (issues.length ? '\n    问题：' + issues.join('；') : '  ✓'));
  }
  console.log(bad ? '有问题的页数（桌面、手机分开数）：' + bad : '全部正常');
  process.exitCode = bad ? 1 : 0;
}

if (cmd === 'init') init();
else if (cmd === 'apply') apply();
else if (cmd === 'assemble') assemble();
else if (cmd === 'check') await check();
else { console.error('用法: node site.mjs <init|apply|assemble|check> …（说明见文件开头和 playbooks/site.md）'); process.exit(2); }
