// reveal.mjs — 入场动画的脚本：带 reveal 类的元素滚到眼前时加上 in。构建时由 look.mjs build 自动注入，做页面的人只管加类。
// 样式在各 look 的 FOUNDATION 里（.reveal、.reveal.in），这里只负责加类。
// 页面自己已经写了同功能的脚本（脚本里查了 .reveal）时不重复注入；页面上没有带 reveal 类的元素也不注入。
//
// 截图和机审都按"入场之后"的样子量，不依赖这个脚本触发：没触发的 reveal 元素在它们那边被强制显出来。
const SCRIPT = '<script data-mx-reveal="1">\n/* 卡片入场动画：由 ui-polish 构建注入。带 reveal 类的元素滚到眼前时加上 in（样式在 FOUNDATION 里）。截图和机审都按"入场之后"的样子量 */\n(function(){try{\n  var els=document.querySelectorAll(\'.reveal:not(.in)\');\n  if(!(\'IntersectionObserver\' in window)){for(var i=0;i<els.length;i++)els[i].classList.add(\'in\');return}\n  var io=new IntersectionObserver(function(list){for(var i=0;i<list.length;i++)if(list[i].isIntersecting){list[i].target.classList.add(\'in\');io.unobserve(list[i].target)}},{rootMargin:\'0px 0px -8% 0px\'});\n  for(var i=0;i<els.length;i++){els[i].style.transitionDelay=((i%4)*70)+\'ms\';els[i].style.animationDelay=((i%4)*70)+\'ms\';io.observe(els[i])}\n}catch(e){}})();\n</script>';

export function injectReveal(html) {
  if (/<script\b[^>]*data-mx-reveal="1"/.test(html)) return html;
  if (!/class="[^"]*\breveal\b/.test(html)) return html;                       // 页面上没有带 reveal 类的元素
  if (/<script\b(?:(?!<\/script>)[\s\S])*querySelectorAll\(\s*['"]\.reveal(?:(?!<\/script>)[\s\S])*<\/script>/.test(html)) return html;   // 页面自己写了
  // 插在最后一个 </body> 前面；落点要是在一个没闭合的注释里，就挪到那个注释的前面（原因见 orphan.mjs 的 injectOrphanFix）
  const low = html.toLowerCase();
  let at = low.lastIndexOf('</body>');
  if (at < 0) return html + SCRIPT;
  if (low.lastIndexOf('<!--', at) > low.lastIndexOf('-->', at)) at = low.lastIndexOf('<!--', at);
  return html.slice(0, at) + SCRIPT + html.slice(at);
}
