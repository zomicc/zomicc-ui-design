#!/usr/bin/env node
// look.mjs — 设计语言的入口：起骨架（init）、构建成品页（build）、构建加截图加机审一条龙（run）、列出可选 look（list），
// 加两个辅助命令：环境自检（doctor）、用本平台的方式调 Python（py / img）。
//
// 为什么要有 build：成品页里内嵌了字体和图片（动辄 1MB 的 base64），模型如果直接读写这种文件，
// 上下文会被 base64 撑爆，还容易改坏。所以：
//   写的是  page.src.html   —— 干净的源文件，<style> 里只写一行 `/* @foundation <look> */`
//   交付的是 page.html      —— build 把 FOUNDATION 注入进去，再内嵌图片和字体
//
// 用法:
//   node look.mjs list                                   列出可用的 look
//   node look.mjs init <look> <out.src.html> [--kind landing|dashboard|admin|article|commerce|mobile]
//   node look.mjs build <in.src.html> [--out <out.html>] [--no-embed] [--no-fonts]
//   node look.mjs run <in.src.html> [--shots <dir>] [--max-slices 4] [--zoom] [--viewports 1440x900,390x844]
//       run = build + 截图 + 机审，一条命令走完；末尾列出该看的几张图
//       退出码：0 = 机审通过；1 = 有硬规则没过（或构建没过）；5 = 无浏览器模式（这台机器上没有能用的浏览器，只做了构建）
//   node look.mjs doctor                                 自检：Node、Python 和三个库、playwright-core、浏览器，缺什么、怎么装
//   node look.mjs py <scripts/ 里的 .py> [参数...]        用本平台的 Python 命令跑脚本
//   node look.mjs img <子命令> [参数...]                   同上，等于 py imgtool.py <子命令> …
//
// 环境变量（不设就用默认值）:
//   MX_PYTHON      调 Python 的命令，可以带参数。Windows 上默认 py -3，别的系统默认 python3
//   MX_BROWSER     浏览器可执行文件。不设时 Windows、macOS 用本机的 Edge，Linux 在 PATH 里找 Chromium / Chrome
//   MX_NO_BROWSER  设了（任意非空值）就不截图、不机审，run 只做构建和构建自检
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { playwrightDir, playwrightVersion, browserOptions, edgePath, onPhone } from './browser.mjs';
import { expandCharts } from './chart.mjs';
import { injectOrphanFix } from './orphan.mjs';
import { injectReveal } from './reveal.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const skillDir = path.join(here, '..');
const looksDir = path.join(skillDir, 'looks');
const argv = process.argv.slice(2);
const get = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const cmd = positional[0];
const KINDS = ['landing', 'dashboard', 'admin', 'article', 'commerce', 'mobile'];
// 每种类型的手册和骨架是按哪套 look 写的
const NATIVE = { landing: 'soft-pro', commerce: 'warm-photo', dashboard: 'quiet-admin', admin: 'quiet-admin', article: 'read-doc' };

// 调 Python：Windows 上用官方的 py 启动器（python.exe 在 Windows 上可能指向微软商店的占位程序，一跑就弹商店），别的系统用 python3；
// 环境变量 MX_PYTHON 可以换成别的命令，可以带参数（比如 MX_PYTHON="python3.12 -I"）；整个值是一个存在的文件路径时按一个命令算
const PY = (() => {
  const s = String(process.env.MX_PYTHON || (process.platform === 'win32' ? 'py -3' : 'python3')).trim();
  return fs.existsSync(s) ? [s] : s.split(/\s+/).filter(Boolean);
})();
const pyLabel = PY.join(' ');
// 这台机器是不是 Alpine（安卓 nanoMuse 的沙箱就是）：是的话缺东西时用 apk 的说法
const alpine = (() => { try { return /alpine/i.test(fs.readFileSync('/etc/os-release', 'utf8')); } catch { return false; } })();
// 缺 Python 或者它的库时，这台机器上该怎么装。missing 是 'python' 'pillow' 'fonttools' 'brotli' 里的几个
function pythonFix(missing) {
  const libs = ['pillow', 'fonttools', 'brotli'].filter((m) => missing.includes(m));
  const pip = `${pyLabel} -m pip install ${libs.join(' ')}`;
  if (alpine) return [`装：apk add ${['python3', ...libs.map((m) => 'py3-' + m)].join(' ')}`, `（下载慢时先换国内源：nanomuse-mirror cn。apk 装不上再用 pip：先 apk add py3-pip，再 ${pip}）`].join('\n');
  if (process.platform === 'win32') return `装：到 python.org 下载安装包，安装时勾选 "Add python.exe to PATH"（或者 winget install Python.Python.3.12）。${libs.length ? `装好后 ${pip}` : ''}`;
  if (process.platform === 'darwin') return `装：brew install python（或者到 python.org 下载安装包）。${libs.length ? `装好后 ${pip}` : ''}`;
  return `装：sudo apt install python3 python3-pip（Debian、Ubuntu）。${libs.length ? `装好后 ${pip}` : ''}`;
}
// 跑一条 Python 命令。找不到 Python 时 spawnSync 的 status 是 null、error 里有原因：统一成退出码 127，并把装法写进 stderr
function runPy(args) {
  const r = spawnSync(PY[0], [...PY.slice(1), ...args], { encoding: 'utf8' });
  if (r.error) return { status: 127, stdout: '', stderr: `[look] 找不到 Python（命令：${pyLabel}）：${r.error.message}\n  ${pythonFix(['python'])}` };
  return r;
}
// 现在能不能截图和机审。能就返回空串；不能就返回原因（run 和 build 据此走无浏览器模式）。
// 默认用 Edge 的那两种系统这里查不出"装没装"，要到真起浏览器的时候才知道：起不来时 shot.mjs 的退出码是 4，run 也会转成无浏览器模式
function noBrowserReason() {
  if (String(process.env.MX_NO_BROWSER || '').trim()) return '环境变量 MX_NO_BROWSER 已设置';
  if (!playwrightDir()) return '没有 playwright-core（截图脚本用它驱动浏览器）';
  const bo = browserOptions();
  if (bo.missing) return bo.missing;
  if (bo.executablePath && !fs.existsSync(bo.executablePath)) return `找不到浏览器可执行文件：${bo.executablePath}`;
  return '';
}

function list() {
  const rows = [];
  for (const d of fs.readdirSync(looksDir)) {
    const md = path.join(looksDir, d, 'LOOK.md');
    if (!fs.existsSync(md)) continue;
    const s = fs.readFileSync(md, 'utf8');
    const name = (s.match(/^# (.+)$/m) || [])[1] || d;
    const fit = (s.match(/\*\*适合\*\*：(.+)/) || [])[1] || '';
    rows.push(`${d.padEnd(14)} ${name.replace(/\s+/g, ' ').slice(0, 30).padEnd(32)} ${fit.slice(0, 60)}`);
  }
  console.log(rows.join('\n'));
}

// 这套 look 的 token（连同取值）和 FOUNDATION 里已有的组件类，写进源文件开头的注释里，写页面时不用再翻 foundation.css
function tokenComment(look) {
  const fcss = fs.readFileSync(path.join(looksDir, look, 'foundation.css'), 'utf8');
  const root = (fcss.match(/:root\s*\{([\s\S]*?)\}/) || [])[1] || '';
  // 这些行要放进一段 CSS 注释里。CSS 注释不能嵌套：token 里自带的 /* */ 必须去掉，
  // 否则注释在这里提前闭合，后面的 token 文字变成样式残渣，粘在下一条规则的选择器前面，把那条规则整条弄失效。
  const lines = root.split('\n').map((l) => l.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\*\//g, '* /').trim()).filter(Boolean).map((l) => '   ' + l);
  const classes = [];
  for (const m of fcss.matchAll(/^\.([a-z][a-z0-9-]*)/gm)) if (!classes.includes(m[1])) classes.push(m[1]);
  return { lines, classes };
}

// 样张 src.html 里 PAGE 标记之后的样式：这套 look 自己验证过的页面样式
function samplePageCss(look) {
  const src = fs.readFileSync(path.join(looksDir, look, 'src.html'), 'utf8');
  const m = src.match(/={3,} PAGE[^\n]*\*\/\n([\s\S]*?)<\/style>/);
  return m ? m[1].trim() : '';
}

function init() {
  const look = positional[1];
  const out = positional[2];
  if (!look || !out) { console.error('usage: node look.mjs init <look> <out.src.html> [--kind ...]'); process.exit(2); }
  if (!fs.existsSync(path.join(looksDir, look, 'foundation.css'))) { console.error(`没有这个 look：${look}`); list(); process.exit(2); }
  let kind = get('kind', 'landing');
  // 类型和 look 配错时（最常见：餐饮、品牌页选了 warm-photo，却用了 landing 骨架），骨架里的组件类对不上，等于没有骨架。按 look 换成对应的骨架
  if (kind === 'landing' && look === 'warm-photo') { console.log(`注意：${look} 要配 --kind commerce（已按 commerce 出骨架）。以照片为主的页面（电商、餐饮、文旅、品牌官网）都用 warm-photo 加 commerce。`); kind = 'commerce'; }
  else if (kind === 'commerce' && look !== 'warm-photo') { console.log(`注意：${look} 的电商骨架对不上，已按 --kind landing 出骨架。`); kind = 'landing'; }
  const skelDir = path.join(skillDir, 'skel');
  const variant = get('variant', 'a');
  const bodyFile = variant === 'a' ? path.join(skelDir, `${kind}.body.html`) : path.join(skelDir, `${kind}.${variant}.body.html`);
  const body = fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile, 'utf8') : (variant !== 'a' ? (console.log(`注意：没有 ${kind}.${variant}.body.html，用的是默认骨架`), fs.readFileSync(path.join(skelDir, `${kind}.body.html`), 'utf8')) : fs.readFileSync(path.join(skelDir, 'generic.body.html'), 'utf8'));
  // 变体 CSS：在样张样式后面追加一段覆盖（还在断点前面），改 hero 的构图
  let variantCss = '';
  if (variant !== 'a') {
    const vcss = path.join(skelDir, `${kind}.${variant}.style.css`);
    if (fs.existsSync(vcss)) variantCss = '\n\n/* ===== 变体 ' + variant + ' 覆盖（init 自动加在断点前面） ===== */\n' + fs.readFileSync(vcss, 'utf8').trim();
  }
  const { lines, classes } = tokenComment(look);
  let pageCss = '';
  const notes = [];
  if (NATIVE[kind] === look) {
    pageCss = samplePageCss(look);
    notes.push(`已带入样张的页面样式（${pageCss.split('\n').length} 行，在 PAGE 段）：导航、首屏、卡片、表格这些组件的样式都在里面，以换内容为主；样张里没有的区块，样式写在 PAGE 段里那条分界线的下面（断点的上面）。`);
  } else if (fs.existsSync(path.join(skelDir, `${kind}.style.css`))) {
    pageCss = fs.readFileSync(path.join(skelDir, `${kind}.style.css`), 'utf8').trim();
    notes.push(`带入了这个类型的通用页面样式（PAGE 段），只用 token，在这套 look 上可以直接渲染。`);
  } else {
    notes.push(`这个类型的骨架是按 ${NATIVE[kind] || '另一套 look'} 写的，当前 look 是 ${look}：骨架里的组件类在这套 look 里不一定有，样式要从 looks/${look}/src.html 的 PAGE 段里找着改。`);
  }
  // 样张的页面样式以断点（@media）收尾。新写的普通样式必须放在断点前面：
  // 同优先级的规则按源顺序生效，写在断点后面会把断点里的规则整个盖掉，而且不报错。这里在第一个断点前画一条分界线。
  // 页面样式里没有断点的（手机骨架的 mobile.style.css），分界线画在末尾：后面那句"普通样式写到分界线的后面"才有所指
  pageCss += variantCss;
  const atMedia = pageCss.search(/(^|\n)@media\b/);
  if (atMedia >= 0) {
    const cutAt = pageCss[atMedia] === '\n' ? atMedia + 1 : atMedia;
    pageCss = pageCss.slice(0, cutAt) + `/* ---- 你新写的样式加在这条线下面、断点的上面（写在断点后面，会把断点里的规则盖掉）。
   你自己的断点（@media）单独写到 PAGE 段的最末尾。 ---- */
` + pageCss.slice(cutAt);
  } else {
    pageCss = pageCss.trimEnd() + `

/* ---- 你新写的样式加在这条线下面。你自己的断点（@media）单独写到 PAGE 段的最末尾。 ---- */
`;
  }
  const html = `<!doctype html>
<!-- 页面类型：${kind}（run 按它排"必看"的截图；不要删这一行） -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>页面标题</title>
<style>
/* @foundation ${look} */
/* ↑ build 时会把 ${look} 的 FOUNDATION（token、字体声明、基础组件）注入到这里。不要删这一行。 */
/* 这套 look 的 token（页面里只用这些值，不新造颜色、圆角、阴影）：
${lines.join('\n')}
   （在页面自己的样式里覆盖 token，写在下面 PAGE 段的 :root 里） */
/* FOUNDATION 里已有的组件类：.${classes.join(' .')} */

/* ===== PAGE（页面自己的样式） ===== */
${pageCss}

/* 这里只放你自己写的断点（@media）；普通样式写到上面那条分界线的后面 */

</style>
</head>
<body>
${body}</body>
</html>
`;
  const abs = path.resolve(out);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, html);
  // 骨架里引用了还没下载的图片：先放占位图。这样第一次 run 就能跑通，先把版式和机审过一遍，再去配图；
  // 占位图没换成真图之前，run 不会判定通过。
  const refs = Array.from(new Set(body.match(/assets\/[\w.\-]+\.(?:jpg|jpeg|png|webp)/g) || []));
  if (refs.length) {
    const list = refs.map((r) => r.slice(7) + ':' + (/hero|visit/.test(r) ? '1600x900' : '800x1000')).join(',');
    const p = runPy([path.join(here, 'imgtool.py'), 'placeholder', '--dir', path.join(path.dirname(abs), 'assets'), '--list', list]);
    const t = String((p.stdout || '') + (p.stderr || '')).trim();
    if (t) console.log(t.split('\n').map((l) => '  ' + l).join('\n'));
  }
  console.log(`已生成 ${abs}（look=${look}，类型=${kind}）`);
  console.log(`  占位图和后面的截图都放在这个文件所在的目录：${path.dirname(abs)}。文件建在你运行命令时所在的目录下面；想放到别处，把路径写全，或者先 cd 过去再运行`);
  for (const n of notes) console.log('  ' + n);
  console.log('接着走 SKILL.md 的流程（下面的编号和它一致）：');
  console.log(`  第 1 步还没做完的话先做完：Read ${path.join(skillDir, 'looks', look, 'LOOK.md')} 和 ${path.join(skillDir, 'playbooks', kind + '.md')}；看 looks/${look}/ 下的 ref.png、ref-2.png、ref-m.png，以及 LOOK.md 里点名的其它样张`);
  console.log('  第 2 步：想好内容大纲（主标题、一句话主张、每个区块的标题与要点）');
  console.log('  第 3 步：改写这个源文件，骨架里的占位内容全部换成需求里的真实内容');
  console.log(`  然后按顺序：第 4 步配图（只有需要照片的 look 才做）→ 第 5 步 node "${path.join(here, 'look.mjs')}" run "${out}"（构建 + 截图 + 机审）→ 第 6 步过机审 → 第 7 步看图挑刺`);
}

// 返回 { out, ok }：调用方决定要不要往下走
function build(quiet) {
  const src = path.resolve(positional[1]);
  if (!positional[1] || !fs.existsSync(src)) { console.error('usage: node look.mjs build <in.src.html> [--out out.html]'); process.exit(2); }
  let html = fs.readFileSync(src, 'utf8');
  const m = html.match(/\/*\s*@foundation\s+([a-z0-9-]+)\s*\*\//i);
  if (!m) { console.error('源文件的 <style> 里没有 `/* @foundation <look> */` 标记。'); process.exit(2); }
  const look = m[1];
  const fcss = path.join(looksDir, look, 'foundation.css');
  if (!fs.existsSync(fcss)) { console.error(`没有这个 look：${look}`); process.exit(2); }
  html = html.replace(m[0], `/* ===== FOUNDATION ${look}（build 自动注入，改源文件里的 @foundation 标记才会变） ===== */\n${fs.readFileSync(fcss, 'utf8')}`);
  // 图表：源文件里只写数据（<svg data-chart="line" data-series="…">），这里换成画好的 SVG
  const charted = expandCharts(html);
  html = charted.html;
  const chartErrors = charted.errors;
  // 孤字：页面加载后由脚本把最后一行只剩一两个字的文字块收窄一点，断行自己就变好了（量法和机审一样）
  html = injectOrphanFix(html);
  // 入场动画：带 reveal 类的元素滚到眼前时加上 in（页面自己写了同功能的脚本时不重复注入）
  html = injectReveal(html);
  const out = path.resolve(get('out', src.replace(/\.src\.html$/, '.html')));
  fs.writeFileSync(out, html);
  // 子命令失败要原样透传：内嵌失败时页面照样能打开（回退到系统字体），不能靠"看起来还行"判断
  const step = (args, name) => {
    const r = runPy(args);
    const text = String((r.stdout || '') + (r.stderr || '')).trim();
    if (text && !quiet) console.log(text.split('\n').map((l) => '  ' + l).join('\n'));
    if (r.status !== 0) { console.log(`[look] ${name}失败（退出码 ${r.status}）：`); console.log((text || '').split('\n').slice(-8).map((l) => '  ' + l).join('\n')); return false; }
    return true;
  };
  // 源文件里新引用了还没有文件的图（骨架之外自己加的产品卡之类）：先放占位图，第一次 run 才能跑通。
  // 占位图没换成真图之前，run 不会判定通过（见下面的 placeholdersLeft）
  try {
    const srcDir = path.dirname(src);
    const missing = Array.from(new Set(html.match(/assets\/[\w.\-]+\.(?:jpg|jpeg|png|webp)/g) || [])).filter((r) => !fs.existsSync(path.join(srcDir, r)));
    if (missing.length) {
      step([path.join(here, 'imgtool.py'), 'placeholder', '--dir', path.join(srcDir, 'assets'), '--list', missing.map((r) => r.slice(7) + ':' + (/hero|visit/.test(r) ? '1600x900' : '800x1000')).join(',')], '占位图');
      console.log(`[look] 有 ${missing.length} 张图还没有文件，先放了占位图（${missing.join('、')}）。版式和机审先看起来；第 4 步用真图覆盖它们之后，这一项才会通过`);
    }
  } catch {}
  const hasImages = /<img[^>]+src="(?!data:)[^"]+"|url\((?!["']?data:)/.test(html);
  let ok = true;
  if (hasImages && !argv.includes('--no-embed')) ok = step([path.join(here, 'imgtool.py'), 'embed', '--page', out, '--q', '78'], '图片内嵌') && ok;
  if (!argv.includes('--no-fonts')) {
    const why = noBrowserReason();
    if (why) {
      // 没有浏览器，查不了"哪些字体真的被用到"：声明的全部内嵌。页会比电脑上构建出来的大，显示不受影响
      if (!quiet) console.log(`[look] 没有浏览器（${why}），字体查不了实际用到哪些：声明的字体全部内嵌，页会比电脑上构建的大一些`);
      ok = step([path.join(here, 'fontfit.py'), out], '字体内嵌') && ok;
    } else {
      // 先渲染一遍，问出页面上有哪些字体真的被文字用到；没用到的（比如换掉标题字体之后 FOUNDATION 原来那一套）不内嵌。
      // 同一遍渲染还记下每套字体实际要画的文字：这些字一定要裁进字体，不占名额。少了字，卡片标题、名字这类不是标题标签的文字里就会有几个字掉回系统字体
      // 这一步失败不影响构建，退回到"声明的全都内嵌"
      const usedFile = out + '.usedfonts';
      const mustFile = out + '.mustchars';
      const u = spawnSync(process.execPath, [path.join(here, 'fontuse.mjs'), out, mustFile], { encoding: 'utf8' });
      if (u.status === 0 && (u.stdout || '').trim()) {
        let pruned = false;
        try { fs.writeFileSync(usedFile, u.stdout); pruned = true; } catch {}
        if (pruned) {
          ok = step([path.join(here, 'fontfit.py'), out, '--prune-from', usedFile, '--must-from', mustFile], '字体内嵌') && ok;
          for (const f of [usedFile, mustFile]) try { fs.unlinkSync(f); } catch {}
        } else ok = step([path.join(here, 'fontfit.py'), out], '字体内嵌') && ok;
      } else ok = step([path.join(here, 'fontfit.py'), out], '字体内嵌') && ok;
    }
  }
  // 构建自检：成品页必须自包含。图片标签写坏（少个空格、少个尖括号）时内嵌会悄悄跳过它，
  // 浏览器靠容错照常显示，但页面一挪位置就缺图，而且被吞掉的下一个元素也没了。
  const final = fs.readFileSync(out, 'utf8');
  const problems = [...chartErrors];
  for (const mm of final.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = mm[1];
    if (/<[a-z]/i.test(attrs)) problems.push(`图片标签没有正确闭合（少了 ">" 或属性之间少了空格）：${mm[0].slice(0, 70).replace(/\s+/g, ' ')}`);
    else if (!/src="data:/i.test(attrs)) problems.push(`图片没有内嵌：${(attrs.match(/src=("[^"]{0,50}"|'[^']{0,50}'|\S{0,50})/i) || ['', '(没有 src)'])[1]}`);
  }
  // 只查 <style> 里的和 style="" 属性里的：SVG 的 marker-end="url(#箭头)" 是页内引用，不是没内嵌的图
  const cssText = Array.from(final.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)).map((x) => x[1]).join('\n') + ' ' + Array.from(final.matchAll(/\sstyle=(["'])([\s\S]*?)\1/gi)).map((x) => x[2]).join(' ');
  const cssLeft = cssText.match(/url\(\s*(?!["']?(?:data:|#))[^)]{0,60}\)/gi);
  if (cssLeft) problems.push(`样式里还有没内嵌的背景图：${cssLeft.slice(0, 3).join('，')}`);
  // 孤字自动调整脚本要在页面里，而且不能在注释里面（注释里写了 body 的结束标签那几个字时，以前它会被插进注释里，整段不执行）
  {
    const mark = final.indexOf('孤字自动调整：由 ui-polish 构建注入');
    if (mark < 0) problems.push('页面上没有孤字自动调整脚本');
    else if (final.lastIndexOf('<!--', mark) > final.lastIndexOf('-->', mark)) problems.push('孤字自动调整脚本被插在了一段注释里面，不会执行：注释或文案里不要直接写 body 的结束标签那几个字，换个说法');
  }
  if (problems.length) ok = false;
  if (!quiet) console.log(`[look] 构建完成：${out}（${Math.round(fs.statSync(out).size / 1024)} KB，look=${look}）`);
  if (problems.length) {
    console.log('[look] 构建自检未通过，先修源文件再重新 build：');
    for (const p of problems) console.log('  ✗ ' + p);
  }
  return { out, ok, look };
}

// 还没换成真图的占位图：init 放占位图时记下了文件大小，大小没变就说明没换
function placeholdersLeft(dir, page) {
  try {
    const list = path.join(dir, 'assets', '.placeholders.txt');
    if (!fs.existsSync(list)) return [];
    return fs.readFileSync(list, 'utf8').split('\n').map((l) => l.trim().split('\t'))
      .filter(([n, size]) => n && size)
      // 只算这个页面引用到的图：同一个目录里放好几个页面、共用一个 assets 时，别的页面的占位图不算到这个页面头上
      .filter(([n, size]) => { const p = path.join(dir, 'assets', n); return fs.existsSync(p) && String(fs.statSync(p).size) === size && (!page || page.includes('assets/' + n)); })
      .map(([n]) => 'assets/' + n);
  } catch { return []; }
}

// 样张、骨架、零件里的示例文案：去掉 script、style、svg 和注释，在每个标签处断开，再按标点和空白切段，7 个字以上的段留下（一段一行）
function samplePhrases(look) {
  const files = [];
  const skelDir = path.join(here, '..', 'skel');
  if (look) files.push(path.join(here, '..', 'looks', look, 'src.html'), path.join(here, '..', 'looks', look, 'LOOK.md'));
  for (const d of [skelDir, path.join(skelDir, 'parts')]) { try { for (const f of fs.readdirSync(d)) if (/\.html$/.test(f)) files.push(path.join(d, f)); } catch {} }
  const split = (s) => s.split(/[\s，。、；：？！,.!?;:·—–|「」『』“”"‘’()（）[\]【】《》<>…\/]+/).filter((x) => x.length >= 7);
  const out = new Set();
  for (const f of files) {
    let s;
    try { s = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (/\.md$/.test(f)) s = (s.match(/```[\s\S]*?```/g) || []).join('\n');   // 手册只取代码块里的示例
    s = s.replace(/<!--[\s\S]*?-->/g, '\n').replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, '\n').replace(/<[^>]+>/g, '\n')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
    for (const seg of split(s)) out.add(seg);
  }
  return Array.from(out);
}

function run() {
  const src = path.resolve(positional[1]);
  const r = build(false);
  if (!r.ok) { console.log('[look] 构建没过，先修上面列出的问题，再重新 run。'); process.exit(1); }
  // 这台机器上没有能用的浏览器（安卓沙箱、没装浏览器的服务器）：截图和机审做不了，run 到这里就停，把没做的事说清楚
  const nb = noBrowserReason();
  if (nb) return noBrowserRun(r, nb);
  const shots = path.resolve(get('shots', path.join(path.dirname(src), 'shots')));
  // 上一轮的截图挪到 _prev-<名字>：第 2 轮起要和上一轮并排比，同名文件直接覆盖的话就没得比了（只留最近的一轮）
  const baseName = path.basename(r.out).replace(/\.html?$/i, '');
  const prevDir = path.join(shots, '_prev-' + baseName);
  try {
    if (fs.existsSync(path.join(shots, baseName))) { fs.rmSync(prevDir, { recursive: true, force: true }); fs.renameSync(path.join(shots, baseName), prevDir); }
  } catch {}
  const maxSlices = String(get('max-slices', '8'));
  const mobSlices = String(get('mob-slices', '12'));
  const shotArgs = [path.join(here, 'shot.mjs'), r.out, '--out', shots, '--mode', 'flat', '--viewports', get('viewports', '1440x900,390x844'), '--max-slices', maxSlices, '--mob-slices', mobSlices, '--sheet', '4'];
  if (argv.includes('--zoom')) shotArgs.push('--zoom');
  const s = spawnSync(process.execPath, shotArgs, { encoding: 'utf8' });
  const stext = String((s.stdout || '') + (s.stderr || '')).trim();
  if (stext) console.log(stext.split('\n').map((l) => '  ' + l).join('\n'));
  // 退出码 3 = 缺 playwright-core，4 = 浏览器起不来：都是环境里没有浏览器，不算这一页的错，转成无浏览器模式
  if (s.status === 3 || s.status === 4) return noBrowserRun(r, noBrowserReason() || '浏览器起不来，原因见上面的报错');
  if (s.status !== 0) { console.log('[look] 截图失败，见上面的报错。'); process.exit(1); }
  const mArgs = [path.join(here, 'metrics.mjs'), r.out, '--gate', '--quiet', '--viewports', get('viewports', '1440x900,390x844')];
  // 照抄检查：把样张页面、骨架、零件文件、LOOK.md 代码块里的文字整理成"一段一行"交给机审（机审逐段比页面里的文字）
  try {
    const look = (fs.readFileSync(src, 'utf8').match(/\/\*\s*@foundation\s+([a-z0-9-]+)\s*\*\//i) || [])[1];
    const phrases = samplePhrases(look);
    if (phrases.length) {
      fs.mkdirSync(path.join(shots, '_metrics'), { recursive: true });
      const refFile = path.join(shots, '_metrics', 'no-copy-ref.txt');
      fs.writeFileSync(refFile, phrases.join('\n'));
      mArgs.push('--no-copy', refFile);
    }
  } catch {}
  const g = spawnSync(process.execPath, [...mArgs, '--out', path.join(shots, '_metrics')], { encoding: 'utf8' });
  const gtext = String((g.stdout || '') + (g.stderr || '')).trim();
  // 控制台里只打印要动手的：结论、没过的硬规则、量不了的、要靠看图的。通过的条目不逐条打印，没过的提醒不在这里重复
  // （输出末尾会再列一遍，带修法）。第 14 轮的反馈：每轮把五十多条"通过"重打一遍，看图清单被挤到很后面，有人只看到了前四张。
  // 全文（每一条通过的和没过的）都在 shots/gate.txt 里
  {
    const gl = gtext.split('\n');
    const passedN = gl.filter((l) => /^\s*\[通过\]/.test(l)).length;
    const keep = gl.filter((l) => l.trim() && !/^\s*\[通过\]/.test(l) && !/^\s*\[提醒\]/.test(l) && !/^\s*----/.test(l));
    if (keep.length) console.log(keep.map((l) => '  ' + l.replace(/\s+$/, '')).join('\n'));
    if (passedN) console.log(`  （另有 ${passedN} 条检查通过，没有逐条打印；每一条的全文都在 shots/gate.txt 里）`);
  }
  // 占位图还在：骨架自带的占位图没换成真图，不算做完
  let pageText = '';
  try { pageText = fs.readFileSync(src, 'utf8'); } catch {}
  const left = placeholdersLeft(path.dirname(src), pageText);
  const leftLine = left.length ? `    [未过] 占位图还没换成真图（流程第 4 步） —— ${left.join('、')}` : '';
  if (leftLine) console.log(leftLine);
  // 机审结果落盘：写报告要原样粘贴时不用再跑一遍
  try { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'gate.txt'), gtext.split('\n').map((l) => l.replace(/\s+$/, '')).join('\n') + (leftLine ? '\n' + leftLine : '') + '\n'); } catch {}
  const base = path.basename(r.out).replace(/\.html?$/i, '');
  const dir = path.join(shots, base);
  const allPngs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.png')) : [];
  // 标签前面带上设备（"桌面首屏""手机首屏"），否则桌面和手机的同名截图在清单里分不清
  const label = (f) => { if (/sheet/.test(f)) return '手机整页'; const m = f.match(/-s(\d+)\.png$/); if (/zoom/.test(f)) return (/^mob/.test(f) ? '手机' : '桌面') + '放大图' + (m ? ' ' + Number(m[1]) : ''); const one = m ? `第 ${Number(m[1])} 屏` : /fold/.test(f) ? '首屏' : /sticky/.test(f) ? '滚到中间' : /zoom/.test(f) ? '放大图' : f; return (/^mob/.test(f) ? '手机' : '桌面') + one; };
  // 标签按显示宽度对齐（一个汉字占两格）
  const pad = (s, n) => { let w = 0; for (const ch of s) w += ch.charCodeAt(0) > 255 ? 2 : 1; return s + ' '.repeat(Math.max(0, n - w)); };
  const sortKey = (f) => f.replace(/-sheet\.png$/, '-sheet-1.png');
  const first = (re) => allPngs.find((f) => re.test(f));
  // 时间紧的时候哪几张必须看（和 SKILL.md 第 7 步一致）：桌面首屏、手机整页的每一张拼图、桌面第 2 和第 3 屏、滚到中间。
  // 手机整页常常有两三张拼图（每张放几屏），只标第一张的话，后面的拼图（文末的作者卡、延伸阅读）会漏看（第 14 轮的反馈）；
  // "滚到中间"也要必看：[看图] 里"吸顶的导航、目录还在不在"就看它
  const sheets = allPngs.filter((f) => /^mob.*-sheet(-\d+)?\.png$/.test(f)).sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
  const mustSee = [first(/^desk.*-fold\.png$/), ...sheets, first(/^desk.*-s02\.png$/), first(/^desk.*-s03\.png$/), first(/^desk.*-sticky\.png$/)].filter(Boolean);
  const pngs = mustSee.concat(allPngs.filter((f) => !mustSee.includes(f)).sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1)));
  const passed = g.status === 0 && !left.length;
  // 这是第几次 run：记在 shots/.round 里。轮次多了以后，控制台里的输出和 gate.txt 容易对不上是哪一轮的
  let round = 0;
  try { round = (Number(fs.readFileSync(path.join(shots, '.round'), 'utf8')) || 0) + 1; } catch { round = 1; }
  try { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, '.round'), String(round)); } catch {}
  // 每一轮的机审全文按轮次留档：gate.txt 每次都被覆盖，想回看中间轮次从这里找
  try { fs.appendFileSync(path.join(shots, 'gate-history.txt'), `===== 第 ${round || '?'} 次 run（${new Date().toLocaleString('zh-CN', { hour12: false })}）=====\n` + gtext + '\n\n'); } catch {}
  // 机审的退出码只看硬规则：提醒没过也算"通过"。有提醒没过时要说清楚，不然容易被读成"全过了"
  const warnFail = Number((gtext.match(/提醒 \d+ 条通过(?:、(\d+) 条没过)?/) || [0, 0])[1]) || 0;
  const warnNote = passed && warnFail ? `，但有 ${warnFail} 条提醒没过。提醒可以不改，但要在报告里写明理由；改文案就能消掉的（折行、套话）建议直接改` : '';
  // 手机页（kind=mobile）：页面就是居中的一条竖栏，桌面截图和手机拼图基本重复。必看的换成手机的三张
  if (/页面类型：mobile/.test(fs.readFileSync(src, 'utf8'))) {
    const mob = [...sheets, first(/^mob.*-fold\.png$/), first(/^mob.*-sticky\.png$/)].filter(Boolean);
    mustSee.length = 0; mustSee.push(...mob);
    const rest = allPngs.filter((f) => !mob.includes(f)).sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
    pngs.length = 0; pngs.push(...mob, ...rest);
  }
  // 和上一轮比，哪些切片的像素变了（imgtool.py diffshots）：先看变了的，改好了没有；没变的扫一眼就行，不用再逐张 Read
  const changed = new Set(), fresh = new Set();
  try {
    if (fs.existsSync(prevDir)) {
      const cmp = runPy([path.join(here, 'imgtool.py'), 'diffshots', prevDir, dir]);
      for (const l of String((cmp.stdout || '')).split('\n')) { const m = l.match(/^(changed|new)\s+(\S+)/); if (m) (m[1] === 'new' ? fresh : changed).add(m[2]); }
    }
  } catch {}
  console.log(`\n[look] 第 ${round || '?'} 次 run：机审${passed ? '通过' : '未通过'}${warnNote}。`);
  // 没过的和要靠看图的，在末尾再列一遍：机审输出很长，只看输出的末尾时容易漏掉
  const glines = gtext.split('\n').map((l) => l.trim()).filter(Boolean);
  const failHard = glines.filter((l) => /^\[未过\]/.test(l)).concat(leftLine ? [leftLine.trim()] : []);
  const failWarn = glines.filter((l) => /^\[提醒\]/.test(l));
  const lookItems = glines.filter((l) => /^\[看图\]/.test(l));
  console.log(`  ---- 没过的：硬规则 ${failHard.length} 条、提醒 ${failWarn.length} 条（修法写在每条后面，也在 gate.txt 里）----`);
  for (const l of failHard) console.log('    ' + l);
  for (const l of failWarn) console.log('    ' + l);
  console.log(`  ---- 要靠看图的 ${lookItems.length} 条（每条看哪张图、看什么、不合格怎么改，在上面的机审输出里）----`);
  for (const l of lookItems) console.log('    ' + l.split(' —— ')[0]);
  console.log(`  看图挑刺，按顺序 Read 这几张（标了"必看"的时间紧就只看它们；放大图只在怀疑细节时看）：`);
  for (const f of pngs) console.log(`  ${pad(label(f), 12)} ${mustSee.includes(f) ? '必看 ' : '    '}${changed.has(f) ? '变了 ' : fresh.has(f) ? '新增 ' : '    '}${path.join(dir, f)}`);
  // 页面比截到的长时说一声：否则下半截不在任何截图里，等于没看过
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(dir, 'shot.json'), 'utf8'));
    // shot.json 里的视口记的是尺寸（"1440x900"），第一个是桌面、第二个是手机
    const vps = String(get('viewports', '1440x900,390x844')).split(',').map((s) => s.trim()).filter(Boolean);
    const desk = (rec.viewports || []).find((v) => v.viewport === vps[0]);
    if (desk && desk.viewport) {
      const screens = Math.ceil(desk.scrollHeight / Number(desk.viewport.split('x')[1]));
      const got = pngs.filter((f) => /^desk/.test(f) && !/zoom|sticky/.test(f)).length;
      // 截全了也要说一声：只在不全的时候提示，看到列表到 s08 为止会以为漏了一张
      if (screens > got) console.log(`  注意：桌面页面共 ${screens} 屏，这次只截了前 ${got} 屏。要看全，加 --max-slices ${Math.min(screens, 14)} 再跑一次 run。`);
      else console.log(`  桌面共 ${screens} 屏，上面的"桌面首屏""桌面第 N 屏"已经截全，没有漏的。`);
      const mob = (rec.viewports || []).find((v) => v.viewport === vps[1]);
      const mobScreens = mob ? Math.ceil(mob.scrollHeight / Number(mob.viewport.split('x')[1])) : 0;
      if (mobScreens > Number(mobSlices)) console.log(`  注意：手机页面共 ${mobScreens} 屏，整页拼图里只放了前 ${mobSlices} 屏。要看全，加 --mob-slices ${Math.min(mobScreens, 30)} 再跑一次 run。`);
      else if (mobScreens) console.log(`  手机共 ${mobScreens} 屏，都在"手机整页"拼图里（每格上方写着第几屏；最后一格下面写着"页面到这里就结束了"）。`);
    }
  } catch {}
  // 和样张并排比：Read 工具一次只能好好看一张大图，所以给一条现成的命令把两张拼成一张
  try {
    const mobKind = /页面类型：mobile/.test(fs.readFileSync(src, 'utf8'));
    const refImg = path.join(looksDir, r.look, mobKind ? 'ref-m.png' : 'ref.png');
    const mine = path.join(dir, first(mobKind ? /^mob.*-fold\.png$/ : /^desk.*-fold\.png$/));
    if (fs.existsSync(refImg) && fs.existsSync(mine)) console.log(`  和样张并排比完成度，先拼成一张再 Read（左边样张，右边你的首屏）：\n    node "${path.join(here, 'look.mjs')}" img pair "${refImg}" "${mine}" --out "${path.join(shots, 'compare-fold.png')}"`);
  } catch {}
  if (fs.existsSync(prevDir)) {
    const ch = pngs.filter((f) => changed.has(f) || fresh.has(f)).length, same = pngs.length - ch;
    console.log(`  和上一轮比（上一轮的截图在 ${prevDir}，和这一轮的文件同名、一一对应）：变了 ${ch} 张${ch ? '，清单里标了"变了"，先看这些，改好了没有' : ''}；没变 ${same} 张${same ? '，扫一眼有没有被带坏就行，不必再逐张 Read' : ''}。`);
  }
  else if (round <= 1) console.log('  这是第一次 run，没有上一轮可比。下一次 run 之前，这一轮的截图会挪到 shots/_prev-<名字>，和下一轮的同名文件一一对应');
  console.log(`  机审全文已存：${path.join(shots, 'gate.txt')}（写报告直接 Read 它，不用自己重定向 run 的输出；每一轮的全文都留档在同目录的 gate-history.txt）`);
  console.log('  改 .src.html，再跑一遍 run。通常 2 到 3 轮，最多 4 轮。');
  process.exitCode = passed ? 0 : 1;
}

// look.mjs body <名字>.src.html <新的正文.html>
// 把 <body> 里页面自己的内容整体换成新文件里的内容。为什么要它：骨架的占位正文有几十行、还带着很长的 SVG 路径，
// 用 Edit 一小块一小块地换很费劲（第 14 轮的反馈：有人只能自己写脚本拼接）。
// 不动的：<body> 这一行和它前面的全部内容（样式都在那里）；多页站点里带 @site-chrome 标记的共用段；
// 骨架末尾带 @skel:script 标记的那段页面脚本（比如导航吸顶的那一行）。新的正文里可以有自己的 <script>，照常放在你放的位置。
function body() {
  if (!positional[1] || !positional[2]) { console.error('用法: node look.mjs body <名字>.src.html <新的正文.html>'); process.exit(2); }
  const src = path.resolve(positional[1]);
  const crlf = (s => s.includes('\r\n'))(fs.readFileSync(src, 'utf8'));
  let s = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
  const nb = fs.readFileSync(path.resolve(positional[2]), 'utf8').replace(/\r\n/g, '\n').trim();
  const open = /<body[^>]*>/.exec(s);
  if (!open) { console.error('[look] 源文件里没有 <body>，没法换正文：' + src); process.exit(1); }
  const start = open.index + open[0].length;
  const low = s.toLowerCase();
  const end = low.lastIndexOf('</body>');
  if (end < 0) { console.error('[look] 源文件里没有 </body>，没法换正文：' + src); process.exit(1); }
  // 末尾要保留的：共用的段落（多页站点的 @site-chrome:foot）和骨架自带的页面脚本（@skel:script），谁更靠前就从谁开始保留
  const marks = ['<!-- @site-chrome:foot -->', '<!-- @skel:script'].map((m) => low.lastIndexOf(m)).filter((i) => i > start && i < end);
  const keepFrom = marks.length ? Math.min(...marks) : end;
  s = s.slice(0, start) + '\n' + nb + '\n\n' + s.slice(keepFrom);
  fs.writeFileSync(src, crlf ? s.replace(/\n/g, '\r\n') : s);
  console.log(`[look] 正文已换 → ${src}`);
  console.log('  没动的：<body> 之前的全部内容（样式都在那里）' + (marks.length ? '、末尾带标记的共用段落和页面脚本' : '') + '。');
  console.log(`  新的正文文件 ${positional[2]} 用完就不要了，删掉它。接着照常 run。`);
}

// 无浏览器模式：构建做完了，截图、机审、看图都没做。退出码 5：不是"通过"，也不让调用方以为构建失败
function noBrowserRun(r, why) {
  console.log(`\n[look] 无浏览器模式（退出码 5）：这台机器上现在截不了图 —— ${why}。`);
  console.log('  做了的：构建（注入 FOUNDATION、画图表、内嵌图片和字体）和构建自检。成品页：' + r.out);
  console.log('  没做的：截图、机审（版式、对比度、溢出、孤字这些都要在浏览器里量）、和样张并排比、看图挑刺。');
  console.log('  所以这一页只能算"写完了"，不能算"做完了"。交付说明里要写明：没有经过机审和看图，不要写"已过机审"。');
  console.log('  接下来：照 SKILL.md「手机模式」一节，把不靠眼睛能查的逐条核一遍再交付。');
  console.log('  补验证的办法：把 .src.html 和它旁边的 assets/ 目录拷到装有 Edge 的电脑上，在里面跑 node look.mjs run <这个 .src.html>。');
  console.log('  环境里还缺什么：node look.mjs doctor');
  process.exitCode = 5;
}

// 自检：这套工具依赖的东西逐个查一遍，缺什么、在这台机器上怎么装，一次说清。
// 退出码：0 = 至少能构建（能不能截图看最后一行的结论）；1 = 连构建都做不了
function doctor() {
  const rows = [];
  let canBuild = true, canShoot = true;
  const nv = process.versions.node.split('.').map(Number);
  if (nv[0] < 20) canBuild = false;
  rows.push([nv[0] >= 20, `Node ${process.versions.node}`, nv[0] >= 20 ? '' : '需要 20 或更新（playwright-core 1.62 的要求）。装：到 nodejs.org 下载，或者用系统的包管理器（Alpine：apk add nodejs）']);
  // Python 和三个库，一次问出来
  const pr = runPy(['-c', [
    'import importlib, json, sys',
    "out = {'python': sys.version.split()[0]}",
    "for name, mod in (('pillow', 'PIL'), ('fonttools', 'fontTools'), ('brotli', 'brotli')):",
    '    try:',
    '        importlib.import_module(mod); out[name] = True',
    '    except Exception:',
    '        out[name] = False',
    'print(json.dumps(out))',
  ].join('\n')]);
  let py = null;
  try { py = pr.status === 0 ? JSON.parse(String(pr.stdout).trim().split('\n').pop()) : null; } catch {}
  if (!py) {
    canBuild = false;
    const last = String(pr.stderr || '').trim().split('\n').filter(Boolean).pop() || '';
    rows.push([false, `Python（命令：${pyLabel}）`, pr.status === 127 ? pythonFix(['python']).replace(/^装：/, '找不到这个命令。装：') : `有这个命令，但跑不起来（退出码 ${pr.status}）${last ? '：' + last.slice(0, 160) : ''}。${pythonFix(['python'])}`]);
  } else {
    const miss = ['pillow', 'fonttools', 'brotli'].filter((m) => !py[m]);
    if (miss.length) canBuild = false;
    rows.push([!miss.length, `Python ${py.python}（${pyLabel}）${miss.length ? `：缺 ${miss.join('、')}` : '，Pillow、fonttools、brotli 都在'}`, miss.length ? pythonFix(miss) : '']);
  }
  const pd = playwrightDir();
  if (!pd) canShoot = false;
  rows.push([!!pd, `playwright-core${pd ? ' ' + playwrightVersion() : ''}`, pd ? `（${pd}）` : `没有它就截不了图、做不了机审。装：npm i playwright-core --prefix "${here}"（国内网络慢时在后面加 --registry=https://registry.npmmirror.com）。只做构建的话不用装`]);
  const off = String(process.env.MX_NO_BROWSER || '').trim();
  if (off) {
    canShoot = false;
    rows.push(['off', '浏览器', '环境变量 MX_NO_BROWSER 已设置（' + off + '）：截图和机审被关掉了，run 只做构建。这是有意的话不用管；想截图就去掉它']);
  } else {
    const bo = browserOptions();
    if (bo.missing) { canShoot = false; rows.push([false, '浏览器', bo.missing + '。只做构建的话不用管']); }
    else if (bo.executablePath && !fs.existsSync(bo.executablePath)) { canShoot = false; rows.push([false, '浏览器', `找不到 ${bo.executablePath}：MX_BROWSER 的路径写错了，改对它，或者取消这个环境变量让脚本自己找`]); }
    else if (bo.channel === 'msedge' && !edgePath()) { canShoot = false; rows.push([false, '浏览器（默认用 Microsoft Edge）', '本机没找到 Edge。装：到 microsoft.com/edge 下载；或者设环境变量 MX_BROWSER 指向一个 Chromium 内核的浏览器可执行文件']); }
    else rows.push([true, '浏览器', `（${bo.how}）`]);
  }
  console.log(`[look] 自检（${process.platform} ${process.arch}${onPhone ? '，nanoMuse 沙箱' : alpine ? '，Alpine' : ''}）`);
  for (const [ok, text, extra] of rows) {
    console.log(`  [${ok === true ? '有' : ok === 'off' ? '关' : '缺'}] ${text}`);
    if (extra) for (const l of extra.split('\n')) console.log(`        ${l}`);
  }
  console.log(canBuild && canShoot ? '结论：这台机器能跑完整流程（构建 + 截图 + 机审）。'
    : canBuild ? '结论：只能构建，截不了图、做不了机审。node look.mjs run 会只构建并自检，退出码是 5；接下来怎么办见 SKILL.md「手机模式」。'
      : '结论：现在连构建都做不了。先按上面的"装："补齐，再跑一遍 node look.mjs doctor。');
  process.exitCode = canBuild ? 0 : 1;
}

// look.mjs py <脚本.py> [参数...]：用本平台的 Python 命令跑 scripts/ 里的 Python 脚本；img 是 py imgtool.py 的简写。
// 为什么要它：Windows 上是 py -3、别的系统是 python3，手册里的命令写死哪个，都会在另一边跑不了。输出原样透传，退出码也是脚本的
function passthrough(alias) {
  // img --help 这种写法：--help 会被当成选项而不算位置参数，这里兜一下
  const script = positional[1] || (alias && argv[1] && argv[1].startsWith('--') ? argv[1] : undefined);
  if (!script) { console.error('usage: node look.mjs py <scripts/ 里的 .py> [参数...]\n       node look.mjs img <imgtool 的子命令> [参数...]'); process.exit(2); }
  const file = alias ? path.join(here, alias) : fs.existsSync(script) ? path.resolve(script) : path.join(here, script);
  if (!fs.existsSync(file)) { console.error(`[look] 找不到脚本：${file}`); process.exit(2); }
  // py：positional[1] 是脚本名，从它后面开始透传；img：positional[1] 是 imgtool 的子命令，要连同它一起透传
  const r = spawnSync(PY[0], [...PY.slice(1), file, ...argv.slice(argv.indexOf(script) + (alias ? 0 : 1))], { stdio: 'inherit' });
  if (r.error) { console.error(`[look] 找不到 Python（命令：${pyLabel}）：${r.error.message}\n  ${pythonFix(['python'])}`); process.exit(127); }
  process.exit(r.status === null ? 1 : r.status);
}

if (cmd === 'list') list();
else if (cmd === 'init') init();
else if (cmd === 'build') { const r = build(false); process.exitCode = r.ok ? 0 : 1; }
else if (cmd === 'run') run();
else if (cmd === 'body') body();
else if (cmd === 'doctor') doctor();
else if (cmd === 'py') passthrough('');
else if (cmd === 'img') passthrough('imgtool.py');
else { console.error('usage: node look.mjs <list|init|build|run|body|doctor|py|img> ...'); process.exit(2); }

