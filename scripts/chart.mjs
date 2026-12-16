// chart.mjs — 内联 SVG 图表生成器。页面里只写数据，构建时生成 SVG，不引任何图表库。
//
// 源文件里的写法（一个 <svg> 标签，属性里放数据，构建时 look.mjs build 把它换成画好的图）：
//   折线（可多条）：  <svg data-chart="line" data-labels="09-14,10-26,11-16" data-unit="万" data-series="我的持仓:2.90,2.96,3.05|沪深300:2.90,2.94,3.00"></svg>
//   柱状（单系列）：  <svg data-chart="bars" data-labels="周一,周二,周三" data-unit="笔" data-series="成交量:120,240,180"></svg>
//   环图加图例：    <svg data-chart="donut" data-center="28.7 万" data-center-label="总资产" data-slices="股票型基金:132570|混合型基金:68770" data-values="132,570|68,770"></svg>
//                    （data-slices 冒号后面可以是金额也可以是百分比，按各自占总和的比例画；data-values 是图例右侧显示的文字，用竖线分隔）
//   迷你走势：      <svg data-chart="spark" data-series="2.90,2.96,2.93,3.05,3.10"></svg>
// 可选：data-y-min、data-y-max、data-y-ticks（折线和柱状的纵轴）、data-highlight（柱状里要强调的那一根的序号，从 0 起）；
//      data-value-labels="off"（柱状）：不标柱顶的数值，只靠纵轴读数。柱子多、数值文字挤的时候用；
//      千分位逗号从一千起就加（柱顶的数值和纵轴刻度一个写法），十万以上的纵轴刻度缩写成"万"。
// 柱状图可以有负数（月收益、环比这类）：有负数时纵轴从最小值画到最大值，零线加粗当基线，正数柱往上、负数柱往下长，数值标在柱子上方或下方。
//      data-h="300"（折线、柱状）：把图调高，只能调高（默认 240，特宽版 260），最高 420，手机版不变。侧卡比主图高、图下面空出一块时用。
// 纵轴刻度：步长只取 1、2、2.5、5 乘以 10 的整数次方；data-y-ticks 是"最多几段"（默认 4，也就是最多 5 条刻度线）。
// 给的起止不在刻度上时（比如 0.8 到 2.0），会向外扩到最近的刻度（0.5 到 2.0），不会出现顶上少一条网格线的情况。
// 颜色只用页面里的 token（--accent、--ink、--ink-3、--line、--line-strong），换强调色时图表跟着变。
//
// 三种宽度，按图表所在卡片的实际宽度自动切换：
//       窄版（画布 300）：卡片不到 560px 时用（环图是 330px），所以手机上、窄卡片里都会换成窄版；字不缩小，横轴只留三个左右的标签。
//       宽版（画布 560）：卡片 560 到 699px。
//       特宽版（画布 720）：卡片 700px 以上，比如占两栏的主图卡。没有它的话宽版会被整体放大 1.3 倍，坐标文字比正文还大、图也高出 60px；
//       页面为了躲这个只能给图表限宽，卡片右边又空出一块。
//       每一版的画布宽都不大于它开始生效的卡片宽，所以图只会被放大（最多 1.25 倍），不会被缩小。
// 几条上限（超了构建时会报出来）：环图最多 6 块，小项并成"其它"；环图中心（data-center）只放一个短的数（28.7 万、3,842 这种长度，按像素宽度算，放不下会报）；
//       中心下面那行说明（data-center-label）四个字以内。纵轴刻度不用管位数，左边留的位置会按刻度文字自动加宽。

// 颜色：优先用页面的分类色 token（--ch-1 到 --ch-6，quiet-admin 定义了五色加一个灰，图表一眼能分清几条线、几块环）；
// 页面没定义这些 token 时退回"强调色、灰、近黑、浅灰"四档。给图表外层的卡片设 --ch-1 可以单独换它的颜色（指标卡里的迷你走势跟着卡片的颜色走）。
// 第二条用灰色虚线，不用近黑：强调色换成石墨时，近黑和强调色分不开
const PALETTE = ['var(--ch-1, var(--accent))', 'var(--ch-2, var(--ink-3))', 'var(--ch-3, var(--ink))', 'var(--ch-4, var(--line-strong))', 'var(--ch-5, var(--line))', 'var(--ch-6, var(--ink-3))'];

const round = (v, d) => String(Number(Number(v).toFixed(d)));
// 千分位从一千起就加。以前一万以下不加：柱顶上 11,420 和 9900 并排，同一张图里两种写法（第 14 轮的数据报告页）
const fmt = (v) => (Math.abs(v) >= 1000 ? Number(v).toLocaleString('en-US') : round(v, Math.abs(v) < 10 ? 2 : Math.abs(v) < 100 ? 1 : 0));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function niceStep(range, ticks) {
  const raw = (range || 1) / Math.max(2, ticks);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
// 纵轴的刻度：步长只取 1、2、2.5、5 乘以 10 的整数次方，所以刻度永远落在整齐的数上。
// 给了起止（data-y-min / data-y-max）但它们不在刻度上时，向外扩到最近的刻度，刻度线数不超过 ticks + 1。
// 没给起止就按数据的最小值、最大值向外取整。返回的 min、max 一定都在刻度上。
function tickPlan(lo, hi, ticks, hasLo, hasHi) {
  const snapLo = (s) => Math.floor(lo / s + 1e-9) * s, snapHi = (s) => Math.ceil(hi / s - 1e-9) * s;
  const onStep = (v, s) => Math.abs(v / s - Math.round(v / s)) < 1e-6;
  let s = niceStep(hi - lo, ticks);
  for (let k = 0; k < 4; k++) {
    const a = hasLo && onStep(lo, s) ? lo : snapLo(s), b = hasHi && onStep(hi, s) ? hi : snapHi(s);
    if ((b - a) / s <= ticks + 1 + 1e-6) return { min: a, max: b, step: s };
    s /= 2;
  }
  return { min: snapLo(s), max: snapHi(s), step: s };
}
function parseSeries(s) {
  return String(s || '').split('|').map((part) => {
    const i = part.indexOf(':');
    const name = i >= 0 ? part.slice(0, i).trim() : '';
    const data = (i >= 0 ? part.slice(i + 1) : part).split(',').map((x) => Number(x.trim())).filter((x) => Number.isFinite(x));
    return { name, data };
  }).filter((x) => x.data.length);
}
const axisText = (x, y, t, anchor = 'middle', extra = '') => `<text x="${x}" y="${y}" font-size="13" fill="var(--ink-3)" text-anchor="${anchor}" ${extra}>${esc(t)}</text>`;
// 纵轴上的大数缩写（十万以上写成"万"），不然刻度文字会伸到图外
const axisNum = (v, d) => { const a = Math.abs(v); return a >= 100000 ? round(v / 10000, a >= 1000000 ? 0 : 1) + '万' : a >= 1000 ? Number(v).toLocaleString('en-US', { maximumFractionDigits: d }) : round(v, d); };
// 估一段文字在图里有多宽（13px 的数字约 7.5px 一个，汉字一个字宽）。用来给纵轴留位置、给环图中心的文字选字号
const textW = (s, fs) => Array.from(String(s)).reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? fs : /[.,:;\s]/.test(ch) ? fs * 0.3 : /[A-Z]/.test(ch) ? fs * 0.66 : /[0-9a-z]/.test(ch) ? fs * 0.58 : fs * 0.5), 0);
// 纵轴刻度文字长（五位数、"12.5 万"）时左边要留够位置，不然首位伸到画布外被裁掉
const axisLeft = (g, vals, d) => Math.max(g.L, Math.ceil(Math.max(0, ...vals.map((v) => textW(axisNum(v, d), 13)))) + 12);

// 横轴标签留哪几个：均匀取，最多 maxLabels 个；最后一个总是留着（右端对齐），它和前一个保留的标签挨得太近时去掉前一个
function keepIndexes(n, maxLabels) {
  const every = Math.max(1, Math.ceil(n / maxLabels));
  const keep = [];
  for (let i = 0; i < n; i++) if (i % every === 0) keep.push(i);
  if (n > 1 && keep[keep.length - 1] !== n - 1) { if (n - 1 - keep[keep.length - 1] < every) keep.pop(); keep.push(n - 1); }
  return keep;
}

// 每种图的几何：d 是宽版（桌面），x 是特宽版（占两栏的主图卡），m 是窄版（手机）。环图没有特宽版。
// 每一版的画布宽和它开始生效的卡片宽相同（宽版 560、特宽版 720）：图在卡片里只会被放大、不会被缩小，写 13px 的字显示出来就不小于 13px
// （以前画布 640、最小渲染 520：卡片 520 到 640px 宽时整张图缩到 0.81 倍，13px 的字只剩 10.6px）
const GEO = {
  line: {
    d: { W: 560, H: 240, L: 50, R: 14, T: 20, B: 34, maxLabels: 6, legendItem: 110, legendTwoRows: 99 },
    x: { W: 720, H: 260, L: 50, R: 14, T: 20, B: 34, maxLabels: 8, legendItem: 110, legendTwoRows: 99 },
    m: { W: 300, H: 200, L: 38, R: 10, T: 30, B: 28, maxLabels: 3, legendItem: 92, legendTwoRows: 3 },
  },
  bars: {
    d: { W: 560, H: 240, L: 50, R: 14, T: 26, B: 34, valueLabels: 10, labelEvery: 1 },
    x: { W: 720, H: 260, L: 50, R: 14, T: 26, B: 34, valueLabels: 14, labelEvery: 1 },
    m: { W: 300, H: 200, L: 38, R: 8, T: 24, B: 30, valueLabels: 6, labelEvery: 2 },
  },
  donut: {
    d: { W: 330, H: 170, cx: 74, cy: 85, r: 52, sw: 16, lx: 152, tx: 170, centerSize: 22 },
    m: { W: 300, H: 170, cx: 60, cy: 85, r: 47, sw: 14, lx: 118, tx: 136, centerSize: 18 },   /* 环画大一点：中心放得下 7 个字符的数（3,842.5） */
  },
};

function line(a, g) {
  const { W, H, R, B } = g;
  const series = parseSeries(a.series);
  if (!series.length) return '';
  const labels = String(a.labels || '').split(',').map((s) => s.trim());
  const n = Math.max(...series.map((s) => s.data.length));
  const vals = series.flatMap((s) => s.data);
  const ticks = Number(a['y-ticks']) || 4;
  let plan = tickPlan(a['y-min'] !== undefined ? Number(a['y-min']) : Math.min(...vals), a['y-max'] !== undefined ? Number(a['y-max']) : Math.max(...vals), ticks, a['y-min'] !== undefined, a['y-max'] !== undefined);
  if (!(plan.max > plan.min)) plan = tickPlan(plan.min - 1, plan.max + 1, ticks, false, false);
  const min = plan.min, max = plan.max, step = plan.step;
  const d = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
  const tickVals = []; for (let v = min; v <= max + step * 0.001; v += step) tickVals.push(v);
  const L = axisLeft(g, tickVals, d);
  // 系列多到一行放不下时，图例放第二行，绘图区往下让一行
  const twoRows = series.length > g.legendTwoRows;
  // 有单位时绘图区往下让 6px：单位那一行（基线 12px）和最上面一条刻度的文字挨得太近，看着像叠在一起
  const T = g.T + (twoRows ? 18 : 0) + (a.unit ? 6 : 0);
  const x = (i) => L + (n === 1 ? 0 : (i / (n - 1)) * (W - L - R));
  const y = (v) => T + (1 - (v - min) / (max - min)) * (H - T - B);
  let out = '';
  for (let v = min; v <= max + step * 0.001; v += step) {
    out += `<line x1="${L}" y1="${y(v).toFixed(1)}" x2="${W - R}" y2="${y(v).toFixed(1)}" stroke="var(--line)"/>` + axisText(L - 8, y(v) + 4, axisNum(v, d), 'end');
  }
  if (a.unit) out += `<text x="0" y="12" font-size="13" fill="var(--ink-3)">单位：${esc(a.unit)}</text>`;
  series.forEach((s, k) => {
    const color = PALETTE[k % PALETTE.length];
    const pts = s.data.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
    if (k === 0) out += `<polygon class="mx-area" points="${pts.join(' ')} ${x(s.data.length - 1).toFixed(1)},${H - B} ${L},${H - B}" fill="var(--ch-1, var(--accent))" fill-opacity=".1"/>`;
    out += `<polyline class="mx-ln" points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${k === 1 ? 'stroke-dasharray="5 5"' : ''}/>`;
    const li = s.data.length - 1;
    out += `<circle cx="${x(li).toFixed(1)}" cy="${y(s.data[li]).toFixed(1)}" r="3" fill="${color}"/>`;
  });
  // 标签比数据点少（或一样多）时，按位置均匀铺在横轴上
  const lx = (i) => x(Math.round((i * (n - 1)) / Math.max(1, labels.length - 1)));
  keepIndexes(labels.length, g.maxLabels).forEach((i, k, arr) => { out += axisText(lx(i), H - 10, labels[i], k === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'); void arr; });
  if (series.length > 1) {
    const items = series.length > g.legendTwoRows ? [series.slice(0, Math.ceil(series.length / 2)), series.slice(Math.ceil(series.length / 2))] : [series];
    out += items.map((row, ri) => `<g transform="translate(${items.length > 1 ? 0 : W - R - row.length * g.legendItem + 10},${twoRows ? 22 + ri * 18 : 2})">${row.map((s, k) => { const idx = ri * Math.ceil(series.length / 2) + k; return `<g transform="translate(${k * g.legendItem},0)"><rect width="10" height="3" y="7" rx="1.5" fill="${PALETTE[idx % PALETTE.length]}" ${idx === 1 ? 'stroke-dasharray="2 2"' : ''}/><text x="16" y="12" font-size="13" fill="var(--ink-2, var(--ink))">${esc(s.name)}</text></g>`; }).join('')}</g>`).join('');
  }
  return out;
}

function bars(a, g) {
  const { W, H, R, T } = g;
  const series = parseSeries(a.series);
  if (!series.length) return '';
  const data = series[0].data;
  const labels = String(a.labels || '').split(',').map((s) => s.trim());
  // 有负数时（月收益、环比这类数据）纵轴从最小值画到最大值，柱子从零线往上下两个方向长；全是非负数时照旧从 0 起。
  // 第 14 轮以前负数被悄悄当成 0：柱子没了，数值还标在基线上，构建也不报（月报页的 -500 只剩两根柱子）
  const hasNeg = data.some((v) => v < 0);
  const ticks = Number(a['y-ticks']) || 4;
  const hasMax = a['y-max'] !== undefined;
  // 给了 data-y-min 时照它来，但不能把数据切到图外：下界取"给的值、0、数据最小值"里最小的
  const lo = a['y-min'] !== undefined ? Math.min(Number(a['y-min']), ...data) : hasNeg ? Math.min(0, ...data) : 0;
  let plan = tickPlan(lo, hasMax ? Number(a['y-max']) : Math.max(0, ...data), ticks, a['y-min'] !== undefined || !hasNeg, hasMax);
  if (!(plan.max > plan.min)) plan = { min: plan.min, max: plan.min + (plan.step || 1), step: plan.step || 1 };
  const min = plan.min, max = plan.max, step = plan.step;
  const d = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
  // 刻度值先修到 10 位小数再比大小：-0.5 + 0.1 * 5 得到的是 -2.8e-17，不修的话零刻度会写成"-0"
  const tickVals = [];
  for (let k = 0; ; k++) { const v = Number((min + k * step).toFixed(10)); if (v > max + step * 0.001) break; tickVals.push(v); }
  const L = axisLeft(g, tickVals, d);
  const x0 = L, plotW = W - L - R;
  // 有负数时负数柱下面的数值要占一行，底部多留一点，别压到类别标签上
  const B = g.B + (hasNeg ? 16 : 0);
  const plotH = H - T - B;
  const y = (v) => T + (1 - (v - min) / (max - min)) * plotH;
  const y0 = y(0);
  let out = '';
  for (const v of tickVals) {
    out += `<line x1="${L}" y1="${y(v).toFixed(1)}" x2="${W - R}" y2="${y(v).toFixed(1)}" stroke="var(--line)"/>` + axisText(L - 8, y(v) + 4, axisNum(v, d), 'end');
  }
  // 有负数时零线是基线，画重一点
  if (hasNeg) out += `<line x1="${L}" y1="${y0.toFixed(1)}" x2="${W - R}" y2="${y0.toFixed(1)}" stroke="var(--line-strong)"/>`;
  if (a.unit) out += `<text x="0" y="12" font-size="13" fill="var(--ink-3)">单位：${esc(a.unit)}</text>`;
  const slot = plotW / data.length;
  const bw = Math.min(44, Math.round(slot * 0.56));
  const hi = a.highlight !== undefined ? Number(a.highlight) : data.indexOf(Math.max(...data));
  // 柱顶的数值：柱子少才标（窄版更早就不标，否则挤在一起）；data-value-labels="off" 全部不标
  const showVals = a['value-labels'] !== 'off';
  const fill = `fill="var(--ch-1, var(--accent))" fill-opacity="`;
  data.forEach((v, i) => {
    const cxm = x0 + slot * i + slot / 2;
    const bx = cxm - bw / 2;
    const yv = y(v);
    // 柱子的上沿、下沿：正数柱从零线往上，负数柱从零线往下
    const top = Math.min(y0, yv), bot = Math.max(y0, yv);
    const h = bot - top;
    const r = Math.min(3, h / 2, bw / 2);
    const on = i === hi;
    const tf = (n) => n.toFixed(1);
    const style = `style="animation-delay:${i * 45}ms${v < 0 ? ';transform-origin:50% 0' : ''}"`;
    // mx-bar 给样式用：look 可以让柱子长出来（动画），每根错开一点。样式表里的原点在柱子下沿，负数柱要从零线往下长，所以这里把原点改到上沿
    if (h > 0.5) out += v >= 0
      ? `<path class="mx-bar" ${style} d="M${tf(bx)},${tf(bot)} V${tf(top + r)} a${r},${r} 0 0 1 ${r},-${r} h${bw - 2 * r} a${r},${r} 0 0 1 ${r},${r} V${tf(bot)} Z" ${fill}${on ? 1 : 0.3}"/>`
      : `<path class="mx-bar" ${style} d="M${tf(bx)},${tf(top)} V${tf(bot - r)} a${r},${r} 0 0 0 ${r},${r} h${bw - 2 * r} a${r},${r} 0 0 0 ${r},-${r} V${tf(top)} Z" ${fill}${on ? 1 : 0.3}"/>`;
    // 数值标在柱子上方；负数柱标在柱子下面
    if (showVals && data.length <= g.valueLabels) out += axisText(cxm, v >= 0 ? top - 8 : bot + 15, fmt(v), 'middle', data.length > (g.valueLabels >= 10 ? 8 : 4) ? 'font-size="12"' : '');
    // 类别标签：柱子多时隔一个标一个，最后一根总是标
    const last = i === data.length - 1;
    if (labels[i] && (i % g.labelEvery === 0 || (last && i % g.labelEvery !== 0 && (i - 1) % g.labelEvery !== 0))) out += axisText(cxm, H - 10, labels[i]);
  });
  return out;
}

// 环图的每一块用什么颜色。前几块和折线的配色一样（页面的分类色 token）；块数多时后面用 token 调出来的浅色，不会转一圈又撞回第一种
const SLICE = ['var(--ch-1, var(--accent))', 'var(--ch-2, var(--ink-3))', 'var(--ch-3, var(--ink))', 'var(--ch-4, var(--line-strong))', 'var(--ch-5, color-mix(in srgb, var(--accent) 50%, var(--surface, #fff)))', 'var(--ch-6, color-mix(in srgb, var(--accent) 28%, var(--surface, #fff)))', 'color-mix(in srgb, var(--ink) 50%, var(--surface, #fff))', 'var(--line)'];
function donutSlices(a) {
  return String(a.slices || '').split('|').map((part) => {
    const i = part.lastIndexOf(':');
    return { name: (i >= 0 ? part.slice(0, i) : part).trim(), pct: Number(i >= 0 ? part.slice(i + 1) : 0) };
  }).filter((x) => Number.isFinite(x.pct));
}
// 环图块数多时，图例上下都放不下：圆心下移，画布跟着加高（宽版、窄版各按自己的位置算）
function fitGeo(type, a, g) {
  if (type !== 'donut') return g;
  const n = donutSlices(a).length;
  const cy = Math.max(g.cy, (n - 1) * 19 + 22);
  return { ...g, cy, H: Math.max(g.H, 2 * cy) };
}
function donut(a, g) {
  const { W, cx, cy, r, sw, lx, tx } = g;
  const slices = donutSlices(a);
  const values = String(a.values || '').split('|').map((x) => x.trim());  // 数值自带千分位逗号，所以用竖线分隔
  const total = slices.reduce((n, s) => n + s.pct, 0) || 100;
  const C = 2 * Math.PI * r;
  // mx-slices 把轨道和各块包在一起：look 可以让整个环弹出来（动画），不影响每一块自己的角度
  let out = '<g class="mx-slices">' + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-3, var(--line))" stroke-width="${sw}"/>`;
  let acc = 0;
  slices.forEach((s, k) => {
    const len = (C * s.pct) / total;
    const gap = slices.length > 1 && s.pct / total > 0.02 ? 2 : 0;
    out += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${SLICE[k % SLICE.length]}" stroke-width="${sw}" stroke-dasharray="${Math.max(0, len - gap).toFixed(2)} ${(C - len + gap).toFixed(2)}" stroke-dashoffset="${(-acc - gap / 2).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`;
    acc += len;
  });
  out += '</g>';
  // 中心的文字：圆环内孔就那么宽，字数多了先缩字号（最小 12px），再放不下就在构建时报出来
  const inner = 2 * r - sw - 10;
  const center = String(a.center || ''), clabel = String(a['center-label'] || '');
  const fitSize = (t, fs) => { const w = textW(t, fs); return w > inner ? Math.max(12, Math.floor(fs * inner / w)) : fs; };
  const cs = fitSize(center, g.centerSize), ls = fitSize(clabel, 13);
  const notes = a.__notes || (a.__notes = []);
  if (center && textW(center, cs) > inner + 1) notes.push(`环图中心的文字放不进圆环：data-center="${center}"。中心只放一个短的数（28.7 万、3,842 这种长度，按像素宽度算），长的说明放到图外的文字里；金额带分、带逗号放不下时，中心写整数（比如 3,842），精确的数写在这张卡的标题或说明里`);
  if (clabel && textW(clabel, ls) > inner + 1) notes.push(`环图中心下面那行说明放不进圆环：data-center-label="${clabel}"。改成四个字以内，或者不写`);
  out += `<text x="${cx}" y="${cy + 2}" font-size="${cs}" font-weight="600" fill="var(--ink)" text-anchor="middle" font-variant-numeric="tabular-nums">${esc(center)}</text>`;
  out += `<text x="${cx}" y="${cy + 22}" font-size="${ls}" fill="var(--ink-3)" text-anchor="middle">${esc(clabel)}</text>`;
  slices.forEach((s, k) => {
    const yy = cy - (slices.length - 1) * 19 + k * 38 - 8;
    const col = SLICE[k % SLICE.length];
    out += `<rect x="${lx}" y="${yy - 3}" width="10" height="10" rx="2" fill="${col}"/><text x="${tx}" y="${yy + 6}" font-size="13" fill="var(--ink)">${esc(s.name)}</text>`;
    out += `<text x="${tx}" y="${yy + 24}" font-size="13" fill="var(--ink-3)" font-variant-numeric="tabular-nums">${round((s.pct / total) * 100, 1)}%</text>`;
    if (values[k] !== undefined && values[k] !== '') out += `<text x="${W - 2}" y="${yy + 6}" font-size="13" fill="var(--ink)" text-anchor="end" font-variant-numeric="tabular-nums">${esc(values[k])}</text>`;
  });
  return out;
}

function spark(a) {
  const W = 96, H = 32;
  const data = (parseSeries(a.series)[0] || { data: [] }).data;
  if (data.length < 2) return '';
  const min = Math.min(...data), max = Math.max(...data);
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * (W - 6) + 3).toFixed(1)},${(H - 5 - ((v - min) / (max - min || 1)) * (H - 10)).toFixed(1)}`);
  const last = pts[pts.length - 1].split(',');
  return `<polyline class="mx-spark" points="${pts.join(' ')}" fill="none" stroke="var(--ch-1, var(--accent))" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${last[0]}" cy="${last[1]}" r="2" fill="var(--ch-1, var(--accent))"/>`;
}

const DRAW = { line, bars, donut };
// 宽版、特宽版、窄版按图表所在卡片的实际宽度切换（下面那段脚本给外层加 mx-narrow、mx-x）；视口 600px 以下再兜一层底，脚本没跑也换成窄版
const CHART_CSS = '<style id="mx-chart-css">:where(.mx-chart){max-width:100%;min-width:0;flex:1 1 auto}.mx-chart-m,.mx-chart-x{display:none!important}.mx-chart.mx-narrow .mx-chart-d{display:none!important}.mx-chart.mx-narrow .mx-chart-m{display:block!important}.mx-chart.mx-x .mx-chart-d{display:none!important}.mx-chart.mx-x .mx-chart-x{display:block!important}@media (max-width:600px){.mx-chart-d,.mx-chart-x{display:none!important}.mx-chart-m{display:block!important}}</style>';
// 第 9 轮：外层容器原来带 contain:inline-size，套进弹性居中容器后宽度被算成 0，桌面图例溢出卡片、手机上环图整个消失。
// 现在外层就是一个普通块，宽度靠量：卡片比宽版需要的宽度窄就换窄版
const CHART_JS = '<script id="mx-chart-js">(function(){try{var obs=new ResizeObserver(function(es){for(var i=0;i<es.length;i++){var el=es[i].target;el.classList.toggle("mx-narrow",es[i].contentRect.width<Number(el.getAttribute("data-mx-min")||560));el.classList.toggle("mx-x",es[i].contentRect.width>=Number(el.getAttribute("data-mx-wide")||1e9));}});var run=function(){Array.prototype.forEach.call(document.querySelectorAll(".mx-chart:not([data-mx-obs])"),function(el){el.setAttribute("data-mx-obs","1");obs.observe(el);});};run();window.addEventListener("load",run);window.__mxCharts=run;}catch(e){}})();</script>';

export function renderChart(attrs, errors) {
  errors = errors || [];
  const type = attrs.chart;
  const label = attrs['aria-label'] || (type === 'line' || type === 'bars' ? '趋势图' : type === 'donut' ? '占比图' : '走势');
  const svg = (body, w, h, cls, style) => `<svg${cls ? ` class="${cls}"` : ''} viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet" font-family="inherit" style="display:block;height:auto;${style}">${body}</svg>`;
  if (type === 'spark') { const body = spark(attrs); return body ? svg(body, 96, 32, '', 'max-width:96px') : null; }
  const geo = GEO[type];
  if (!geo) return null;
  const n = donutSlices(attrs).length;
  if (type === 'donut' && n > 6) errors.push(`环图有 ${n} 块，最多 6 块：把最小的几块并成"其它"`);
  // data-h：把图调高（只能调高，200 到 420；手机版不变）。侧卡比主图高、图下面空出一块时用（第 11 轮的数据报告页："把图调高"原来根本调不了）
  const wantH = Number(attrs.h) || 0;
  const tall = (g) => (wantH > g.H ? { ...g, H: Math.min(420, wantH) } : g);
  const gd = fitGeo(type, attrs, tall(geo.d)), gm = fitGeo(type, attrs, geo.m);
  const gx = geo.x ? fitGeo(type, attrs, tall(geo.x)) : null;
  const wide = DRAW[type](attrs, gd), narrow = DRAW[type](attrs, gm);
  if (!wide) return null;
  if (attrs.__notes) { for (const x of attrs.__notes) errors.push(x); delete attrs.__notes; }
  const donutType = type === 'donut';
  // 环图的宽版不写 min-width（第 14 轮：写了 330px 之后，右栏比 370px 窄时整张卡被撑破页面，1081 到 1425 宽的后台页都横向溢出；
  // 机审只量 1440 和 390，一直没抓到）。卡片比 330px 窄时上面的脚本会换成窄版，不靠 min-width 撑
  const wideStyle = donutType ? 'max-width:380px' : '';
  // 外层的 max-width、min-width、flex 写在上面那段样式里（:where，优先级为 0）：页面想给图表限宽，写一条普通规则就能盖掉；
  //   写在内联样式里的话页面只能用 !important 去盖。flex:1 只在图表被放进弹性容器时起作用：让它占满剩下的宽度
  //   （否则宽度按内容算，宽卡片里只摆出一张窄图）；普通排版里没有影响
  const extra = gx ? DRAW[type](attrs, gx) : '';
  return `<div class="mx-chart" data-mx-min="${donutType ? 330 : 560}"${gx ? ' data-mx-wide="700"' : ''}>${svg(wide, gd.W, gd.H, 'mx-chart-d', wideStyle)}${extra ? svg(extra, gx.W, gx.H, 'mx-chart-x') : ''}${svg(narrow, gm.W, gm.H, 'mx-chart-m', donutType ? '' : 'max-width:400px')}</div>`;
}

// 把源文件里的 <svg data-chart="…"></svg> 换成画好的图。数据写错的（没有数据、类型不认识）原样留着并返回错误，由构建报出来。
export function expandCharts(html) {
  const errors = [];
  let used = false;
  const out = html.replace(/<svg\b([^>]*?\bdata-chart="([^"]*)"[^>]*)>\s*<\/svg>|<svg\b([^>]*?\bdata-chart="([^"]*)"[^>]*)\/>/g, (m, a1, t1, a2, t2) => {
    const raw = a1 || a2;
    const attrs = { chart: t1 || t2 };
    for (const x of raw.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[x[1].replace(/^data-/, '')] = x[2];
    const svg = renderChart(attrs, errors);
    if (!svg) { errors.push(`不认识的图表类型或没有数据：data-chart="${attrs.chart}"`); return m; }
    if (attrs.chart !== 'spark') used = true;
    return svg;
  });
  // 宽窄两版靠这段样式和脚本切换：每个页面只放一份
  if (!used) return { html: out, errors };
  let page = out;
  if (!/id="mx-chart-js"/.test(page)) page = /<\/body>/i.test(page) ? page.replace(/<\/body>/i, CHART_JS + '\n</body>') : page + '\n' + CHART_JS;
  if (!/id="mx-chart-css"/.test(page)) page = /<\/head>/i.test(page) ? page.replace(/<\/head>/i, CHART_CSS + '\n</head>') : CHART_CSS + '\n' + page;
  return { html: page, errors };
}
