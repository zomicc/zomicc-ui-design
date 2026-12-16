// browser.mjs — 截图、机审、查字体这三个脚本共用的浏览器启动：找到 playwright-core，按平台挑浏览器，起不来时把原因和办法说清楚。
// 退出码：3 = 缺 playwright-core；4 = 浏览器起不来。look.mjs run 遇到这两种会转成"无浏览器模式"（只构建，并明说没做截图和机审）。
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 这几个参数三个脚本都要：不带上一个用户的登录态和同步、不开首次运行页、藏掉滚动条（截图里不要它）、颜色按 srgb 出
const BASE_ARGS = ['--inprivate', '--disable-sync', '--no-first-run', '--hide-scrollbars', '--force-color-profile=srgb'];

let pwDir; // undefined = 还没找；null = 找不到
// playwright-core 可能装在脚本目录、当前工程或全局。"npm root -g" 要等 npm 启动，所以一次进程里只问一遍
export function playwrightDir() {
  if (pwDir !== undefined) return pwDir;
  pwDir = null;
  for (const from of [import.meta.url, path.join(process.cwd(), 'noop.js')]) {
    try { pwDir = path.dirname(createRequire(from).resolve('playwright-core/package.json')); return pwDir; } catch {}
  }
  try {
    const root = execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    pwDir = path.dirname(createRequire(path.join(root, 'noop.js')).resolve('playwright-core/package.json'));
  } catch {}
  return pwDir;
}

export function playwrightVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(playwrightDir(), 'package.json'), 'utf8')).version; } catch { return ''; }
}

// 安卓 nanoMuse 的沙箱（Alpine 跑在 proot 里）：Chromium 装得上也起得来，但要带对参数（--no-sandbox --disable-gpu --disable-dev-shm-usage；
// 2026-12 在 proot 沙箱里实测通过：apk add chromium 后 headless 截图正常）。早先"起不来"的结论是不带这些参数时的误判
export const onPhone = process.env.NANOMUSE_DEVICE === 'android';

// 在 PATH 里找可执行文件
function which(names) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = path.join(dir, n);
      try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
    }
  }
  return null;
}

// Microsoft Edge 的默认安装位置：自检时用（真起不起得来，要到 launch 才知道）
export function edgePath() {
  const cands = process.platform === 'win32'
    ? [path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(process.env.ProgramFiles || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')].filter((p) => path.isAbsolute(p))
    : process.platform === 'darwin' ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] : [];
  return cands.find((p) => fs.existsSync(p)) || null;
}

// 怎么起浏览器。默认用本机自带的 Edge（Windows、macOS）；设了环境变量 MX_BROWSER 就用它指定的浏览器可执行文件；
// Linux 上没设的话在 PATH 里找 Chromium / Chrome。不用 Edge 的一律加 --no-sandbox：容器和沙箱里的用户常常没有沙箱要的权限，不加起不来
export function browserOptions(extra = []) {
  const args = [...BASE_ARGS, ...extra];
  const exe = String(process.env.MX_BROWSER || '').trim();
  if (exe) return { executablePath: exe, args: [...args, '--no-sandbox'], how: `MX_BROWSER 指定的浏览器（${exe}）` };
  if (process.platform === 'linux') {
    const p = which(['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'chrome']);
    // 容器和安卓 proot 沙箱里必须关 GPU、不共用 /dev/shm，不然起不来或截着截着崩；桌面 Linux 上带着也无害
    const safe = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];
    if (p) return { executablePath: p, args: [...args, ...safe], how: `PATH 里的 ${path.basename(p)}（${p}）` };
    return { missing: 'Linux 上没找到浏览器：apk add chromium（Alpine）或 apt install chromium（Debian、Ubuntu），或者设环境变量 MX_BROWSER 指向一个 Chromium 内核浏览器的可执行文件' };
  }
  return { channel: 'msedge', args, how: '本机的 Microsoft Edge' };
}

// 起浏览器。extra 是这个脚本自己要加的启动参数
export async function launchBrowser(extra = []) {
  const dir = playwrightDir();
  if (!dir) {
    console.error('缺少 playwright-core（截图和机审用它驱动浏览器）。安装：');
    console.error(`  npm i playwright-core --prefix "${path.dirname(fileURLToPath(import.meta.url))}"`);
    console.error('  国内网络慢时在后面加 --registry=https://registry.npmmirror.com');
    console.error('没有浏览器又不想装的环境可以设 MX_NO_BROWSER=1，node look.mjs run 会只做构建和构建自检');
    process.exit(3);
  }
  const { chromium } = await import(pathToFileURL(path.join(dir, 'index.mjs')).href);
  const opt = browserOptions(extra);
  if (opt.missing) {
    console.error('[browser] ' + opt.missing + '。');
    console.error('  设 MX_NO_BROWSER=1，node look.mjs run 会只做构建和构建自检；缺什么，跑 node look.mjs doctor');
    process.exit(4);
  }
  try { return await chromium.launch(opt); } catch (e) {
    console.error(`[browser] 浏览器起不来（${opt.how}）：${String(e && e.message ? e.message : e).split('\n')[0]}`);
    console.error('  有浏览器但这里没找到它：设环境变量 MX_BROWSER 指向浏览器可执行文件再试。');
    console.error('  这台机器上本来就没有能用的浏览器：设 MX_NO_BROWSER=1，node look.mjs run 会只做构建和构建自检。');
    console.error('  环境里缺什么，跑 node look.mjs doctor');
    process.exit(4);
  }
}
