// sweep.mjs — 把页面上像"会点出东西"的元素点一遍（标签页、折叠标题、按钮），让点了才出现的内容露出来。
// 构建时 fontuse.mjs 用它收集"点了才出现的文字"（裁字体要带上这些字）；机审时 metrics.mjs 用它核对这类文字有没有掉字，
// 并记下点的过程中新冒出来的报错。不点会跳走的链接（href 指向别的页面或页面里的锚点）、不点表单里的提交按钮（会刷新或跳转）。
// 页面跑在一次性的无痕环境里，点按钮改掉的 localStorage 不留痕。
//
// 先点"会点出一片内容"的（标签页、带 aria-controls 的、折叠标题、带 data-toggle 的），再点普通按钮，最后点链接做的按钮：
// 动态、社区这类页面点赞、关注的按钮成百个，不排顺序的话名额全被它们占掉，真正的弹窗按钮轮不到。
//
// 链接做的控件也点（第 14 轮加）：落地页的按钮多半是 <a class="btn">，后台的标签页、分段切换是 <nav> 里的 <a>。
// 只点点了不会跳走的：href 就是 "#"，或者没有 href；带 target、download 的不点。
//
// 这个函数整体交给 page.evaluate 在页面里执行，不能引用外面任何变量。
export async function sweepClicks(opt) {
  const max = (opt && opt.max) || 40, wait = (opt && opt.wait) || 60;
  const errs = [];
  const onErr = (e) => errs.push(String((e && e.message) || e).slice(0, 160));
  window.addEventListener('error', onErr);
  window.addEventListener('unhandledrejection', (e) => onErr(e.reason));
  const MAIN = '[role="tab"], [aria-controls], summary, [data-toggle], [data-target], [data-popup], [data-modal], nav a[href="#"], [class*="tabs"] a, [class*="-tab"] a, [class*="seg"] a';
  const ALL = MAIN + ', button';
  const LINKS = 'a[href="#"], a:not([href])';
  const ok = (x) => !x.disabled && x.getAttribute('type') !== 'submit' && !x.closest('form') && !x.hasAttribute('target') && !x.hasAttribute('download') && x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden';
  const done = new WeakSet();
  const next = (sel) => Array.from(document.querySelectorAll(sel)).find((x) => !done.has(x) && ok(x));
  let clicked = 0;
  for (let i = 0; i < max * 6 && clicked < max; i++) {
    const el = next(MAIN) || next(ALL) || next(LINKS);
    if (!el) break;
    done.add(el); clicked++;
    try { el.click(); } catch (e) { onErr(e); }
    await new Promise((r) => setTimeout(r, wait));
  }
  window.removeEventListener('error', onErr);
  window.removeEventListener('unhandledrejection', onErr);
  return { clicked, errors: errs };
}
