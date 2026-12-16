// orphan.mjs — 构建时往页面里注入一段小脚本，自动消掉"孤字"（一段文字的最后一行只剩一两个字）。
//
// 为什么需要：孤字是前几轮里最常让流程多跑一轮的提醒（每轮都在改文案、加 nowrap）。它本质上是断行问题，
// 不是文案问题：把这段文字的宽度收窄一两个字，断行位置就变了，最后一行自然变长。页面加载完和窗口宽度变化时各做一次。
//
// 做法：逐个文字块量出每一行（和机审量孤字用的是同一套办法），最后一行太短的，按顺序试三种办法，
// 哪个让最后一行够长就用哪个；都不行就恢复原样，留给机审去报：
//   1) 关掉浏览器自己的"智能断行"（text-wrap-style:pretty）。它每次都重新平衡，量出来的和改完的可能不是一回事
//   2) 把文字收窄 1 到 3 个字：占满一行的普通块加内边距（盒子不变）；并排的小块、表格里那种按内容定宽的，改最大宽度
//   3) 两三行的短文字拉匀各行（text-wrap-style:balance）
//
// 用法（look.mjs 构建时自动调用）：injectOrphanFix(html) -> html
// 页面里被调整过的元素带 data-mx-orphan：数字是收窄了几个字，w 是只关了智能断行，b 是拉匀了各行。
// window.__mxOrphans.reset() 可以恢复原样（调试用）。

const SCRIPT = `<script>/* 孤字自动调整：由 ui-polish 构建注入。量法同机审，只调断行，不改文案 */
(function(){try{
var NOT_WORD=/[\\s\\u0000-\\u002F\\u003A-\\u0040\\u005B-\\u0060\\u007B-\\u007E\\u00A0-\\u00BF\\u2000-\\u206F\\u3000-\\u303F\\uFF00-\\uFFEF]/;
var isCjk=function(ch){return /[\\u3400-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]/.test(ch);};
var isAlnum=function(ch){return /[A-Za-z0-9]/.test(ch);};
var SKIP=/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|OPTION|PRE|CODE|KBD|SAMP)$/;
var CAN_WALK=/^(inline|inline-block|contents)$/;
var BLOCKISH=/^(block|list-item|table-cell|flow-root|inline-block)$/;
var NOT_STRETCH_PARENT=/^(flex|inline-flex|grid|inline-grid|table|inline-table|table-row|table-row-group|table-header-group|table-footer-group|table-caption)$/;
var range=document.createRange();
function unitsOf(s){var u=0,prev='';for(var i=0;i<s.length;i++){var ch=s.charAt(i);if(isCjk(ch)||!isAlnum(ch)||!isAlnum(prev))u++;prev=ch;}return u;}
function ownText(el){
  for(var n=el.firstChild;n;n=n.nextSibling){
    if(n.nodeType===3&&(n.nodeValue||'').replace(NOT_WORD,''))return true;
    if(n.nodeType===1&&n.tagName!=='BR'&&CAN_WALK.test(getComputedStyle(n).display)&&!SKIP.test(n.tagName)&&(n.textContent||'').replace(NOT_WORD,''))return true;
  }
  return false;
}
function measure(el){
  var chars=[];
  function walk(node){
    for(var n=node.firstChild;n;n=n.nextSibling){
      if(n.nodeType===3){
        var s=n.nodeValue||'';
        for(var i=0;i<s.length;i++){
          var ch=s.charAt(i);
          if(NOT_WORD.test(ch))continue;
          try{range.setStart(n,i);range.setEnd(n,i+1);}catch(e){continue;}
          var rc=range.getClientRects()[0];
          if(rc&&rc.width>0)chars.push({x:rc.left,y:rc.top+rc.height/2,ch:ch});
        }
      }else if(n.nodeType===1){
        // <br class="br-d"> 只在桌面生效、<br class="br-m"> 只在手机生效，藏起来的那个不算断行（第 14 轮：当成断行会把行数数多）
        if(n.tagName==='BR'){if(getComputedStyle(n).display!=='none')chars.push({br:true});continue;}
        if(CAN_WALK.test(getComputedStyle(n).display)&&!SKIP.test(n.tagName))walk(n);
      }
    }
  }
  walk(el);
  var real=0;for(var i=0;i<chars.length;i++)if(!chars[i].br)real++;
  if(real<3)return [];
  // 先按出现顺序记下强制断行（<br>）的序号，再按位置归行
  var br=0;for(i=0;i<chars.length;i++){if(chars[i].br){br++;chars.splice(i,1);i--;}else chars[i].br=br;}
  chars.sort(function(a,b){return a.y-b.y||a.x-b.x;});
  var cs=getComputedStyle(el),fs=parseFloat(cs.fontSize)||14,lines=[],cur=null,lastBr=chars[0].br;
  for(i=0;i<chars.length;i++){
    var c=chars[i],forced=c.br!==lastBr;lastBr=c.br;
    if(!cur||forced||c.y-cur.y>fs*0.55){cur={y:c.y,x0:c.x,x1:c.x,s:''};lines.push(cur);}
    cur.x0=Math.min(cur.x0,c.x);cur.x1=Math.max(cur.x1,c.x);cur.s+=c.ch;
  }
  return lines;
}
var fixed=[];
function fixOne(el){
  var cs=getComputedStyle(el);
  if(!BLOCKISH.test(cs.display)||cs.visibility!=='visible'||Number(cs.opacity)<0.05||cs.direction==='rtl')return false;
  if(!ownText(el))return false;
  var r=el.getBoundingClientRect();
  if(r.width<96||r.height<8)return false;
  var fs=parseFloat(cs.fontSize)||14,em=fs;
  var lines=measure(el),n=lines.length;
  if(n<2||n>14)return false;
  var last=lines[n-1],u=unitsOf(last.s);
  var head=/^(H[1-4])$/.test(el.tagName)||fs>=24;
  var limit=head?2:(n<=3?2:1);
  if(u>limit)return false;
  // 一整块不能断开的内容（电话号码、邮箱、长单词）单独落在最后一行，不算孤字
  if(u<=1&&last.x1-last.x0>fs*3)return false;
  var keep={};
  function setProp(p,v){if(!(p in keep))keep[p]=el.style.getPropertyValue(p);el.style.setProperty(p,v);}
  function undoProps(list){for(var i=0;i<list.length;i++){if(list[i] in keep){if(keep[list[i]]==='')el.style.removeProperty(list[i]);else el.style.setProperty(list[i],keep[list[i]]);}}}
  function restore(){for(var p in keep){if(keep[p]==='')el.style.removeProperty(p);else el.style.setProperty(p,keep[p]);}el.removeAttribute('data-mx-orphan');}
  function lastUnits(){var m=measure(el);if(!m.length)return {n:0,u:99};return {n:m.length,u:unitsOf(m[m.length-1].s)};}
  // 占满一行的普通块：加内边距，盒子不动。并排的小块、按内容定宽的（弹性项目、浮动块）：内边距只会把它撑大，要改最大宽度
  var pcs=getComputedStyle(el.parentElement);
  var stretch=/^(block|list-item|flow-root)$/.test(cs.display)&&!NOT_STRETCH_PARENT.test(pcs.display)
    &&Math.abs(el.offsetWidth-(el.parentElement.clientWidth-(parseFloat(pcs.paddingLeft)||0)-(parseFloat(pcs.paddingRight)||0)))<2;
  var maxK=r.width>=em*10?3:2;
  var ta=cs.textAlign;if(ta==='start')ta='left';if(ta==='end')ta='right';
  if(ta!=='center'&&ta!=='right')ta='left';
  var sides=ta==='center'?['padding-left','padding-right']:(ta==='right'?['padding-left']:['padding-right']);
  var p0={};for(var i=0;i<sides.length;i++)p0[sides[i]]=parseFloat(cs.getPropertyValue(sides[i]))||0;
  var wEm=(el.clientWidth-(parseFloat(cs.paddingLeft)||0)-(parseFloat(cs.paddingRight)||0))/em;
  function inset(k){
    if(stretch){for(var i=0;i<sides.length;i++)setProp(sides[i],(p0[sides[i]]+em*(ta==='center'?k/2:k))+'px');}
    else{setProp('max-width',(wEm-k)+'em');}
  }
  var ok=false,how='';
  // 1) 先关掉浏览器自己的智能断行，看普通断行下最后一行够不够长
  setProp('text-wrap-style','wrap');
  var m=lastUnits();
  if(m.n===n&&m.u>=3){ok=true;how='w';}
  // 2) 收窄 1 到 maxK 个字
  var fb=0;
  for(var k=1;k<=maxK&&!ok;k++){
    inset(k);
    m=lastUnits();
    if(m.n===n&&m.u>=3){ok=true;how=String(k);}
    else if(!fb&&m.n===n+1&&m.u>=3)fb=k;
  }
  if(!ok&&fb){inset(fb);ok=true;how=String(fb);}
  // 3) 收窄不行就拉匀各行（只对 6 行以内的短文字有意义，浏览器也只对前 6 行生效）
  if(!ok&&n<=6){
    undoProps(sides.concat(['max-width']));
    setProp('text-wrap-style','balance');
    m=lastUnits();
    if(m.n<=n+1&&m.n<=6&&m.u>=3){ok=true;how='b';}
  }
  if(ok){el.setAttribute('data-mx-orphan',how);fixed.push({el:el,keep:keep});return true;}
  restore();return false;
}
function reset(){for(var i=0;i<fixed.length;i++){var f=fixed[i];for(var p in f.keep){if(f.keep[p]==='')f.el.style.removeProperty(p);else f.el.style.setProperty(p,f.keep[p]);}f.el.removeAttribute('data-mx-orphan');}fixed=[];}
function run(){
  reset();
  var all=document.body?document.body.querySelectorAll('*'):[],cnt=0;
  for(var i=0;i<all.length;i++){try{if(fixOne(all[i]))cnt++;}catch(e){}}
  return cnt;
}
var timer=null,lastW=window.innerWidth;
// 窗口宽度变了才重算：手机浏览器滚动时地址栏收起也会触发 resize，那不是宽度变化
function schedule(){clearTimeout(timer);if(window.innerWidth===lastW)return;timer=setTimeout(function(){lastW=window.innerWidth;run();},150);}
window.__mxOrphans={run:run,reset:reset,count:function(){return fixed.length;}};
function start(){
  lastW=window.innerWidth;
  run();
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(function(){run();}).catch(function(){});
  window.addEventListener('resize',schedule);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
}catch(e){}})();</script>`;

// 只注入一次；放在 </body> 前面，没有 </body> 就接在末尾
export function injectOrphanFix(html) {
  if (/孤字自动调整：由 ui-polish 构建注入/.test(html)) return html;
  // 插在最后一个 </body> 前面。注释、文案里也可能出现这几个字：第 13 轮真实试用时，全站共用的登录弹窗的注释里
  // 写了一句“放在 </body> 前面”，脚本就被插进了那句注释里，整段成了注释的一部分，五个页面一个都没执行，
  // 机审还提示“要用 look.mjs build 构建才会有”。所以落点要是在一个没闭合的注释里，就挪到那个注释的前面
  const low = html.toLowerCase();
  let at = low.lastIndexOf('</body>');
  if (at < 0) return html + SCRIPT;
  if (low.lastIndexOf('<!--', at) > low.lastIndexOf('-->', at)) at = low.lastIndexOf('<!--', at);
  return html.slice(0, at) + SCRIPT + html.slice(at);
}
