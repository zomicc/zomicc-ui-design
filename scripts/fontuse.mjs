// 列出页面上有文字用到的字体名（一行一个，写到标准输出），给 fontfit.py 的 --prune-from 用：没用到的字体不内嵌。
// 第二个参数给了路径时，另外写一个 JSON（{字体名: 用到这套字体的全部文字}），给 fontfit.py 的 --must-from 用：
// 这些字一定要裁进字体——少了字，那几个字就掉回系统字体，同一段文字里就混进了另一种字体。
//
// 用法：node fontuse.mjs <page.html> [must.json]
//
// 不看元素显不显示：手机断点、切到别的标签页才出现的文字，字体也要算进来。
// 收集之前先把页面上的按钮、标签页点一遍（sweep.mjs）：点了才由脚本拼出来的弹窗文字，也要算进"这套字体要画的字"里。
// 这一步失败时（退出码不是 0，或者一个字体名都没列出来）调用方退回到"声明的字体全都内嵌"，不影响构建。
import { launchBrowser } from './browser.mjs';
import { sweepClicks } from './sweep.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = process.argv[2];
const mustFile = process.argv[3];
if (!file) { console.error('usage: node fontuse.mjs <page.html> [must.json]'); process.exit(2); }

// 缺 playwright-core（退出码 3）或浏览器起不来（退出码 4）时直接退出去：调用方 build 会退回到"声明的字体全都内嵌"
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(pathToFileURL(path.resolve(file)).href, { waitUntil: 'load' });
  await page.waitForTimeout(300);
  try { await page.evaluate(sweepClicks, { max: 40, wait: 60 }); } catch {}
  const { fams, chars } = await page.evaluate(() => {
    const out = new Set();
    const chars = {};
    const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-\w+|inherit|initial|unset)$/i;
    const names = (ff) => String(ff || '').split(',').map((f) => f.trim().replace(/^["']+|["']+$/g, '')).filter((n) => n && !GENERIC.test(n));
    // 一段文字排在前面的字体会先挑字：字体的字库里有这个字就由它画。所以"字体栈里有这套字体"的文字，这套字体都可能要画
    const see = (ff, text) => { for (const n of names(ff)) { out.add(n); if (text) chars[n] = (chars[n] || '') + text; } };
    const all = document.querySelectorAll('body *');
    for (const el of all) {
      // 脚本和样式里的文字不显示（样式里还有大段 base64），不算
      if (/^(script|style|noscript|template)$/i.test(el.tagName)) continue;
      const isText = /^(text|tspan)$/i.test(el.tagName);
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue || '').join('');
      if (own.trim() || isText) see(getComputedStyle(el).fontFamily, isText ? el.textContent : own);
      // 输入框的提示文字不是文本节点，是浏览器按 ::placeholder 画的
      if (el.placeholder) see(getComputedStyle(el, '::placeholder').fontFamily, el.placeholder);
    }
    // 只靠 CSS 生成文字的地方（::before、::after 的 content）
    for (const el of all) {
      for (const ps of ['::before', '::after']) {
        const cs = getComputedStyle(el, ps);
        if (cs.content && cs.content !== 'none' && cs.content !== 'normal' && !/^url\(/i.test(cs.content)) see(cs.fontFamily, cs.content.replace(/^["']+|["']+$/g, ''));
      }
    }
    return { fams: Array.from(out), chars };
  });
  if (!fams.length) process.exit(1);
  process.stdout.write(fams.join('\n') + '\n');
  if (mustFile) fs.writeFileSync(mustFile, JSON.stringify(chars));
} catch {
  process.exit(1);
} finally {
  await browser.close();
}
