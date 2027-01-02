// 可移植的冒烟测试：只依赖 Node 标准库 + 本机已装的 Chrome，不装 puppeteer / playwright。
//
// 和本机那套 harness/*.mjs 的分工：
// - harness 里的 ui-smoke.mjs 是「全量」的（两百多条断言），但它绑在这台机器的目录结构上；
// - 这个脚本是给 CI 用的「最小可移植版」，只挑几条最要命的：页面能不能渲染、
//   地标在不在、安全头有没有真的下发、卡片浮层显隐对不对、键盘焦点环有没有丢。
// 一旦它挂了，说明是结构性回归，值得拦下 PR。
//
// 用法：node script/ci-smoke.mjs
//   CHROME_PATH=/usr/bin/google-chrome 指定浏览器
//   需要先 `npm run build`（要读 dist/client）
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { findChrome } from "./auditEnv.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DIST = path.join(ROOT, "dist", "client");
const PORT = Number(process.env.SMOKE_PORT || 5310);
const CDP_PORT = Number(process.env.CDP_PORT || 9515);

if (!fs.existsSync(DIST)) {
    console.error(`找不到 ${DIST}，先跑 npm run build`);
    process.exit(1);
}

// ---------------- 找 Chrome ----------------
// 与审计脚本共用一份（script/auditEnv.mjs）：以前 findChrome 在这儿有一份副本，
// 审计脚本要接 CI 时又得再抄一遍，改了一处另一处就会漂。
const CHROME = findChrome();
if (!CHROME) {
    console.error("没找到 Chrome，可用 CHROME_PATH 指定");
    process.exit(1);
}
console.log(`Chrome: ${CHROME}`);

// ---------------- 静态服务 + API 打桩 ----------------
const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json",
    ".woff2": "font/woff2",
};

// 把 public/_headers 原样下发：CSP 写错了只有在真的下发之后才测得出来
function parseHeadersFile() {
    const rules = [];
    const file = path.join(ROOT, "public", "_headers");
    if (!fs.existsSync(file)) return rules;
    let current = null;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (!line.trim() || line.trimStart().startsWith("#")) continue;
        if (!/^\s/.test(line)) {
            current = { pattern: line.trim(), headers: {} };
            rules.push(current);
        } else if (current) {
            const idx = line.indexOf(":");
            if (idx > 0) current.headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
    }
    return rules;
}

const HEADER_RULES = parseHeadersFile();
const headersFor = pathname => {
    const out = {};
    for (const rule of HEADER_RULES) {
        const re = new RegExp(
            "^" +
                rule.pattern
                    .split("*")
                    .map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                    .join(".*") +
                "$"
        );
        if (re.test(pathname)) Object.assign(out, rule.headers);
    }
    return out;
};

const GROUPS = [
    { id: 1, name: "常用工具", order_num: 0 },
    { id: 2, name: "开发", order_num: 1 },
];
const SITES = [
    {
        id: 11,
        group_id: 1,
        name: "示例一",
        url: "https://example.com/",
        icon: "",
        description: "示例站点一",
        notes: "",
        // 第一张卡必须带凭据：下面第 4 / 7 步量的是右下角快捷操作条
        // （复制账号 / 复制密码）的悬停显隐与触屏常显，没凭据时整条不渲染
        // （2026-10-17 去掉「复制链接」后加了内容守卫），量到 null 会假红。
        username: "alice",
        password: "pw",
        order_num: 0,
    },
    {
        id: 12,
        group_id: 1,
        name: "示例二",
        url: "https://example.org/",
        icon: "",
        description: "示例站点二",
        notes: "",
        username: "",
        password: "",
        order_num: 1,
    },
    {
        id: 13,
        group_id: 2,
        name: "示例三",
        url: "https://example.net/",
        icon: "",
        description: "示例站点三",
        notes: "",
        username: "",
        password: "",
        order_num: 0,
    },
];

// 新建站点 / 删除还原要发号：真实后端是自增主键，撤销批量删除靠它区分卡片
let nextSiteId = 100;
let nextRecycleId = 500;
// 回收站（软删除）：recycleId -> 原始站点行
const RECYCLE = new Map();
const readJson = req =>
    new Promise(resolve => {
        let body = "";
        req.on("data", c => (body += c));
        req.on("end", () => {
            try {
                resolve(JSON.parse(body || "{}"));
            } catch {
                resolve({});
            }
        });
    });

const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, `http://127.0.0.1:${PORT}`).pathname;

    if (p.startsWith("/api/")) {
        res.setHeader("Content-Type", MIME[".json"]);
        if (p === "/api/bootstrap") {
            res.end(JSON.stringify({ groups: GROUPS, sites: SITES, configs: {} }));
            return;
        }
        if (p === "/api/login") {
            res.end(JSON.stringify({ success: true, token: "ci-token" }));
            return;
        }
        if (p === "/api/icon") {
            res.setHeader("Content-Type", "image/png");
            res.end(
                Buffer.from(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
                    "base64"
                )
            );
            return;
        }
        // 新建站点必须真的发一个新 id：撤销「批量删除」走的是从回收站还原，
        // 没有回收站 id 时退回按快照重建，那时靠的就是这个 id 把卡片挂回界面。
        // 返回空对象的话撤销后卡片不会回来，流程断言会假红。
        if (p === "/api/sites" && req.method === "POST") {
            res.end(JSON.stringify({ id: nextSiteId++, group_id: 1, ...(await readJson(req)) }));
            return;
        }
        // 批量删除：真实后端一次请求搬完（20 张卡过去是 20 次往返），这里也照做
        if (p === "/api/sites/batch-delete" && req.method === "POST") {
            const { ids = [] } = await readJson(req);
            const items = [];
            const failed = [];
            for (const id of ids) {
                const idx = SITES.findIndex(s => s.id === id);
                if (idx === -1) {
                    failed.push(id);
                    continue;
                }
                const [site] = SITES.splice(idx, 1);
                const recycleId = nextRecycleId++;
                RECYCLE.set(recycleId, site);
                items.push({ id, recycleId });
            }
            res.end(JSON.stringify({ items, failed }));
            return;
        }
        // 批量还原：把卡片本身带回给前端，前端就地插回界面（不再 bootstrap 全量重拉）
        if (p === "/api/recycle/restore-batch" && req.method === "POST") {
            const { ids = [] } = await readJson(req);
            const restored = [];
            const failed = [];
            for (const id of ids) {
                const site = RECYCLE.get(id);
                if (!site) {
                    failed.push(id);
                    continue;
                }
                RECYCLE.delete(id);
                if (!SITES.some(s => s.id === site.id)) SITES.push(site);
                restored.push(site);
            }
            res.end(JSON.stringify({ restored, failed }));
            return;
        }
        if (p === "/api/recycle/purge-batch" && req.method === "POST") {
            const { ids = [] } = await readJson(req);
            for (const id of ids) RECYCLE.delete(id);
            res.end(JSON.stringify({ success: true }));
            return;
        }
        // 删除是软删除：真实后端会回 recycleId，撤销时按它精确还原
        if (p.startsWith("/api/sites/") && req.method === "DELETE") {
            const id = Number(p.split("/")[3]);
            const idx = SITES.findIndex(s => s.id === id);
            if (idx === -1) {
                res.end(JSON.stringify({ success: false }));
                return;
            }
            const [site] = SITES.splice(idx, 1);
            const recycleId = nextRecycleId++;
            RECYCLE.set(recycleId, site);
            res.end(JSON.stringify({ success: true, recycleId }));
            return;
        }
        res.end(JSON.stringify({ success: true }));
        return;
    }

    let file = path.join(DIST, p === "/" ? "index.html" : decodeURIComponent(p));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        file = path.join(DIST, "index.html");
    }
    for (const [k, v] of Object.entries(headersFor(p))) res.setHeader(k, v);
    res.setHeader("Content-Type", MIME[path.extname(file)] || "application/octet-stream");
    fs.createReadStream(file).pipe(res);
});

await new Promise(resolve => server.listen(PORT, "127.0.0.1", resolve));
console.log(`静态服务: http://127.0.0.1:${PORT}`);

// ---------------- 起 Chrome，连 CDP ----------------
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ci-smoke-"));
const chrome = spawn(
    CHROME,
    [
        "--headless=new",
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--hide-scrollbars",
        // CI 容器里多半是 root，不加这条 Chrome 起不来
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--window-size=1440,950",
        "about:blank",
    ],
    // ⚠️ stderr 不能丢（2026-10-08：CI 的 ubuntu runner 上报「连不上 Chrome 的
    // 调试端口」，而这里是 `stdio:"ignore"`，Chrome 自己为什么起不来一条都看不到，
    // 只能对着一句「连不上」猜）。只接 stderr：stdout 里是没用的启动噪音。
    { stdio: ["ignore", "ignore", "pipe"] }
);

/** Chrome 自己报的错，等连接失败时打出来 —— 否则无从下手 */
const chromeStderr = [];
/** Chrome 是否已经退出（code / signal）。先声明再用，别踩 TDZ。 */
let chromeExited = null;
chrome.stderr.on("data", chunk => chromeStderr.push(chunk.toString()));
chrome.on("exit", (code, signal) => {
    // Chrome 起来了但**中途退出**（缺共享库 / 端口被占）时，这里会先有信号，
    // 而上面还在傻等 —— 记下来，失败信息里一并报出。
    if (code !== null || signal) chromeExited = { code, signal };
});

let ws;
let msgId = 1;
const pending = new Map();
const send = (method, params = {}) => {
    const id = msgId++;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};

const cleanup = () => {
    try {
        ws && ws.close();
    } catch {}
    try {
        chrome.kill();
    } catch {}
    try {
        server.close();
    } catch {}
    try {
        fs.rmSync(profile, { recursive: true, force: true });
    } catch {}
};

let fails = 0;
const check = (name, ok, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? "  " + extra : ""}`);
    if (!ok) fails++;
};

let target = null;
// ⚠️ 窗口从 60×300ms（18s）放宽到 60 秒：CI 上 Chrome 冷启动偶尔就是要更久，
// 18 秒等满直接判失败，看日志只看到「连不上」，很容易被误判成产品问题。
const CHROME_READY_TIMEOUT_MS = 60_000;
const readyT0 = Date.now();
let readyAttempts = 0;
for (let i = 0; i < 400 && !target; i++) {
    if (Date.now() - readyT0 > CHROME_READY_TIMEOUT_MS) break;
    await sleep(300);
    readyAttempts++;
    try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        target = list.find(t => t.type === "page");
    } catch {}
}
if (!target) {
    const waited = ((Date.now() - readyT0) / 1000).toFixed(1);
    console.error(
        `连不上 Chrome 的调试端口（等了 ${waited}s / 探了 ${readyAttempts} 次，二进制：${CHROME}）`
    );
    if (chromeExited) {
        console.error(
            `⚠️ Chrome 进程已经退出了（code=${chromeExited.code} signal=${chromeExited.signal}）` +
                ` —— 不是「没起来」，是起来就崩了`
        );
    }
    const err = chromeStderr.join("").trim();
    if (err) {
        console.error("Chrome 的 stderr（最后 25 行）：");
        console.error(err.split("\n").slice(-25).join("\n"));
    } else {
        console.error("Chrome 没有输出任何 stderr —— 可能是还没来得及写就退出了");
    }
    cleanup();
    process.exit(1);
}

ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(resolve => ws.addEventListener("open", resolve));
ws.addEventListener("message", ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    }
});

const consoleErrors = [];
await send("Runtime.enable");
await send("Page.enable");
// 收集页面里的 error 级日志（CSP 拦截、资源 404 都会在这里冒出来）
ws.addEventListener("message", ev => {
    const m = JSON.parse(ev.data);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        consoleErrors.push(m.params.args.map(a => a.value ?? a.description ?? "").join(" "));
    }
});

const evaluate = async expr => {
    const r = await send("Runtime.evaluate", {
        expression: expr,
        returnByValue: true,
        awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
};

// 登录态是存在 localStorage 里的令牌：先在文档创建前塞进去，
// 否则首屏会渲染登录页，下面所有关于卡片的断言都不成立
await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem('auth_token', 'ci-token'); } catch (e) {}`,
});

// 这里本来想用 Emulation.setEmulatedMedia 把媒体特性钉成「有鼠标的桌面」，实测没用：
// CDP 改不动 hover / pointer，只有 setTouchEmulationEnabled 会连带把它们变成 none / coarse
// （见 harness/media-probe.mjs 的探针输出）。所以「桌面」和「触屏」两种环境，靠下面
// 第 4 步的自然状态、以及最后那步显式开触摸模拟来分别覆盖。

await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?t=${Date.now()}` });
await sleep(3000);

// ---------------- 断言 ----------------
// 1) 渲染
const rendered = await evaluate(`(() => ({
  cards: document.querySelectorAll('.nav-card-in').length,
  groups: document.querySelectorAll('.nav-group, .nav-card-in').length > 0,
  title: document.title,
}))()`);
check("页面渲染出卡片", rendered.cards >= 3, `${rendered.cards} 张`);
check("标题不是 Vite 默认值", rendered.title.includes("Navihive"), rendered.title);

// 2) 地标与跳转链接（读屏 / 键盘用户能不能定位到页面结构）
const landmarks = await evaluate(`(() => ({
  main: document.querySelectorAll('main').length,
  nav: document.querySelectorAll('nav').length,
  header: document.querySelectorAll('header').length,
  skip: document.querySelectorAll('.nav-skip-link').length,
  mainId: !!document.querySelector('main#main-content'),
}))()`);
check("有 main 地标且带 id", landmarks.main === 1 && landmarks.mainId, JSON.stringify(landmarks));
check("有 header / nav 地标", landmarks.header >= 1 && landmarks.nav >= 1, JSON.stringify(landmarks));
check("有跳过导航的跳转链接", landmarks.skip === 1);

// 3) 安全响应头真的下发了
const headers = await evaluate(`fetch('/').then(r => ({
  csp: r.headers.get('content-security-policy') || '',
  nosniff: r.headers.get('x-content-type-options') || '',
  frame: r.headers.get('x-frame-options') || '',
  referrer: r.headers.get('referrer-policy') || '',
}))`);
check("下发了 CSP", headers.csp.includes("default-src"), headers.csp.slice(0, 48) + "…");
check("下发了 nosniff", headers.nosniff === "nosniff");
check("下发了 frame-ancestors / X-Frame-Options", headers.frame === "DENY");
check("下发了 Referrer-Policy", !!headers.referrer);

// 4) 卡片浮层显隐：悬停才出现，鼠标移开必须收回
const cardBox = await evaluate(`(() => {
  const c = document.querySelector('.nav-card-in');
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
const overlay = () =>
    evaluate(`(() => {
      const c = document.querySelector('.nav-card-in');
      const g = sel => { const el = c && c.querySelector(sel); return el ? +getComputedStyle(el).opacity : null; };
      return {
        // 排除列表视图那条本来就常显的（.nav-card-actions-always），否则量到的是它
        bar: g('.nav-card-actions:not(.nav-card-actions-always)'),
        settings: g('.nav-settings-btn'),
        star: g('.nav-star-btn[data-starred="false"]'),
        // #477 卡片角上的笔记入口：与设置同一套悬停显隐，漏了它就等于没守卫
        note: g('.nav-note-btn'),
        // 手机端左上角的「更多操作」：2027-01-02 起与笔记一起隐藏
        more: g('.nav-card-more'),
        touch: document.documentElement.classList.contains('nav-touch'),
        // 诊断：CI 上真的红了时，一眼看出是「被判成触屏」还是「cascade 被别人压住」
        media: matchMedia('(hover: none)').matches ? 'hover:none' : 'hover:hover',
        mtp: navigator.maxTouchPoints,
      };
    })()`);

const overlayBefore = await overlay();
check(
    "鼠标不在卡片上时浮层是隐形的",
    overlayBefore?.bar === 0 &&
        overlayBefore?.settings === 0 &&
        overlayBefore?.star === 0 &&
        overlayBefore?.note === 0 &&
        overlayBefore?.touch === false,
    JSON.stringify(overlayBefore)
);
if (cardBox) {
    await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: cardBox.x,
        y: cardBox.y,
        buttons: 0,
    });
    await sleep(500);
    check("悬停卡片后浮层出现", (await overlay()).bar === 1);
    check("悬停卡片后笔记入口也浮出", (await overlay()).note === 1);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5, buttons: 0 });
    await sleep(500);
    check("鼠标移开后浮层收回", (await overlay()).bar === 0);
    check("鼠标移开后笔记入口必须收回", (await overlay()).note === 0);
}

// 5) 键盘焦点环：真的按 Tab，不用 el.focus()（后者在 headless 里不触发 :focus-visible）
//
//    两种焦点指示都算数：
//      a) 外圈 outline / box-shadow（按钮一类）
//      b) outlined 输入框的 .MuiOutlinedInput-notchedOutline 边框加粗到 2px 主色
//    搜索框走的是 b —— 它**不该**再补外圈：那样会和 MUI 自带的聚焦边框叠成两圈
//    同心环，也就是用户报的「点搜索框有双红圈」。这里必须认 b，否则修好双圈反而
//    会被判成「焦点环丢了」。
let sawSearchRing = false;
let focusRingLost = "";
for (let i = 0; i < 12; i++) {
    for (const type of ["rawKeyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", {
            type,
            key: "Tab",
            code: "Tab",
            windowsVirtualKeyCode: 9,
            nativeVirtualKeyCode: 9,
        });
    }
    await sleep(60);
    const ring = await evaluate(`(() => {
      const a = document.activeElement;
      if (!a) return null;
      const target = a.closest('.MuiInputBase-root') || a;
      const cs = getComputedStyle(target);
      const notched = target.querySelector('.MuiOutlinedInput-notchedOutline');
      return {
        tag: a.tagName,
        label: a.getAttribute('aria-label') || a.getAttribute('placeholder') || '',
        outline: cs.outlineStyle === 'none' ? 'none' : cs.outlineWidth,
        boxShadow: cs.boxShadow === 'none' ? 'none' : 'yes',
        // outlined 输入框的聚焦指示：边框加粗到 2px
        notchedWidth: notched ? getComputedStyle(notched).borderTopWidth : 'none',
        notchedColor: notched ? getComputedStyle(notched).borderTopColor : 'none',
      };
    })()`);
    if (!ring) continue;
    if (String(ring.label).includes("搜索")) {
        sawSearchRing = true;
        const hasOutline = ring.outline !== "none" || ring.boxShadow !== "none";
        const hasNotched = ring.notchedWidth === "2px";
        if (!hasOutline && !hasNotched) {
            focusRingLost = "搜索框";
        }
    }
}
check("Tab 到搜索框时有焦点环", sawSearchRing && !focusRingLost, focusRingLost || "");

// 5b) 带 label 的输入框不能画外圈焦点环：
//     outlined 的 label 骑在上边框线上，整圈的轮廓在那一段没有缺口、必然横穿文字
//     （用户看到的「分组名称四个字与边框重叠」）。这类输入框的焦点指示由 MUI 的
//     「边框 1px 灰 → 2px 主色」承担，这里同时守住「没有环」和「仍有可见指示」两件事。
const groupBtn = await evaluate(`(() => {
  // 「新增分组」在「新增」的下拉里：先定位下拉箭头
  const arrow = document.querySelector('button[aria-label="更多新增选项"]');
  if (!arrow) return null;
  const r = arrow.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
if (!groupBtn) {
    check("找得到「新增分组」按钮", false, "顶栏按钮缺失");
} else {
    // 必须用真实鼠标事件：element.click() 不触发 :focus-visible，测不到聚焦态
    for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", {
            type,
            x: groupBtn.x,
            y: groupBtn.y,
            button: "left",
            clickCount: 1,
        });
        await sleep(60);
    }
    await sleep(900);
    // 下拉打开后点菜单项「新增分组」，弹窗里才有带 label 的输入框
    const opened = await evaluate(`(() => {
      const it = [...document.querySelectorAll('.MuiMenuItem-root')].find(i => i.innerText.trim() === '新增分组');
      if (it) it.click();
      return !!it;
    })()`);
    if (!opened) {
        check("找得到「新增分组」按钮", false, "下拉里没有新增分组");
    }
    await sleep(900);
    const field = await evaluate(`(() => {
      const fc = document.querySelector('.MuiDialog-paper .MuiFormControl-root:has(> .MuiInputLabel-root)');
      if (!fc) return { error: '对话框里没有带 label 的输入框' };
      const root = fc.querySelector('.MuiInputBase-root');
      const outline = fc.querySelector('.MuiOutlinedInput-notchedOutline');
      const cs = getComputedStyle(root);
      return {
        label: fc.querySelector('.MuiInputLabel-root')?.innerText,
        focusVisible: !!document.activeElement && document.activeElement.matches(':focus-visible'),
        outlineStyle: cs.outlineStyle,
        // MUI 内建的聚焦指示：边框加粗到 2px 并换成主色
        ringWidth: getComputedStyle(outline).borderTopWidth,
        ringColor: getComputedStyle(outline).borderTopColor,
      };
    })()`);
    check(
        "带 label 的输入框不画外圈环（环会横穿骑在边框上的 label）",
        field?.outlineStyle === "none",
        JSON.stringify(field)
    );
    check(
        "带 label 的输入框聚焦时仍有可见指示（边框加粗变主色）",
        field?.ringWidth === "2px",
        JSON.stringify(field)
    );
    // 关掉对话框，别影响后面的用例
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll('.MuiDialog-paper button')].find(b => b.innerText.trim() === '取消');
      if (btn) btn.click();
      return !!btn;
    })()`);
    await sleep(600);
}

// 5c) 方向键在卡片网格里移动焦点（utils/cardFocus.ts）
//
// 这段逻辑原先写在 App.tsx 里，抽出来之后补上这条：浏览器里 `document.activeElement`
// 到底动没动，是纯函数单测碰不到的部分（那边只能拿假矩形验证）。
// 「同一行」是看垂直中心差 <16px 判的，「同一列」看水平中心差 <24px —— 所以期望值
// 得按同一套规则在 Node 侧先算一遍，不能写死「一定往右移一张」，否则换个布局就假红。
const cardRects = await evaluate(`(() => [...document.querySelectorAll('[data-nav-card="true"]')]
  .map(c => { const r = c.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }))()`);

const focusedIndex = () =>
    evaluate(`(() => {
      const cards = [...document.querySelectorAll('[data-nav-card="true"]')];
      return document.activeElement ? cards.indexOf(document.activeElement) : -1;
    })()`);

/** 与 utils/cardFocus.ts 同款：找同一方向上最近的那一张，没有则返回 -1 */
function expectTarget(rects, from, dir) {
    if (rects.length === 0 || from < 0) return -1;
    const cur = rects[from];
    const cx = (cur.left + cur.right) / 2;
    const cy = (cur.top + cur.bottom) / 2;
    const horizontal = dir === "left" || dir === "right";
    const tolerance = horizontal ? 16 : 24;
    let best = -1;
    let bestKey = null;
    rects.forEach((r, i) => {
        if (i === from) return;
        const near = horizontal ? (r.top + r.bottom) / 2 : (r.left + r.right) / 2;
        const base = horizontal ? cy : cx;
        if (Math.abs(near - base) >= tolerance) return;
        const forward = dir === "right" || dir === "down";
        const key = horizontal
            ? (forward ? r.left : -r.right)
            : (forward ? r.top : -r.bottom);
        const ahead = horizontal
            ? (forward ? r.left > cx : r.right < cx)
            : (forward ? r.top > cy : r.bottom < cy);
        if (!ahead) return;
        if (bestKey === null || key < bestKey) {
            bestKey = key;
            best = i;
        }
    });
    // 没有候选时逻辑要求在原地不动（焦点仍在第 from 张）
    return best === -1 ? from : best;
}

async function pressArrow(key, code, vk) {
    for (const type of ["rawKeyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", {
            type,
            key,
            code,
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk,
        });
    }
    await sleep(150);
}

if (cardRects.length >= 2) {
    await evaluate(`document.querySelectorAll('[data-nav-card="true"]')[0].focus()`);
    await sleep(120);
    const startIndex = await focusedIndex();
    await pressArrow("ArrowRight", "ArrowRight", 39);
    const afterRight = await focusedIndex();
    check(
        "ArrowRight：焦点移到同一行的下一张卡片（没有则原地不动）",
        afterRight === expectTarget(cardRects, startIndex, "right"),
        `${startIndex} → ${afterRight}（期望 ${expectTarget(cardRects, startIndex, "right")}）`
    );

    await evaluate(`document.querySelectorAll('[data-nav-card="true"]')[0].focus()`);
    await sleep(120);
    await pressArrow("ArrowDown", "ArrowDown", 40);
    const afterDown = await focusedIndex();
    check(
        "ArrowDown：焦点移到同一列的下一张卡片（没有则原地不动）",
        afterDown === expectTarget(cardRects, startIndex, "down"),
        `${startIndex} → ${afterDown}（期望 ${expectTarget(cardRects, startIndex, "down")}）`
    );
} else {
    check("页面上有足够的卡片可以试方向键", false, `只有 ${cardRects.length} 张`);
}

// 5d) 卡片上的站点凭据不能让浏览器当成密码字段
//
// 这条守的东西超出一般人的直觉：导航站自己的登录密码和「某个网站的账号密码」在
// 账号密码」在浏览器眼里长得一模一样，只要页面同时出现「文本框 + type=password」，
// 它就会弹「要不要保存密码」、还会拿导航站自己的账号去自动填充卡片。
// 有效抑制只有一条（utils/secretInput.ts 里写了为什么 autocomplete=off 没用）：
// type="text" + CSS `-webkit-text-security: disc` 做视觉遮蔽。一旦有人改回
// type="password"，用户看到的功能一切正常、只是密码管理器开始乱填 —— 本地冒烟也
// 未必会发现，所以在 CI 里钉住。
const secretField = await evaluate(`(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const card = document.querySelector('.nav-card-in');
  const btn = card && card.querySelector('.nav-settings-btn');
  if (!btn) return { error: '卡片上没有设置按钮' };
  btn.click();
  await wait(1000);
  const pwd = document.querySelector('#password');
  if (!pwd) return { error: '站点设置里没有密码框' };
  const cs = getComputedStyle(pwd);
  return {
    type: pwd.type,
    mask: cs.webkitTextSecurity || cs.WebkitTextSecurity || '',
    name: pwd.getAttribute('name'),
    autocomplete: pwd.getAttribute('autocomplete'),
  };
})()`);
if (secretField && secretField.error) {
    check("打开得出站点设置里的密码框", false, secretField.error);
} else {
    check(
        "站点凭据的密码框用 type=text + CSS 遮蔽（不被浏览器识别为密码）",
        secretField.type === "text" && secretField.mask === "disc",
        JSON.stringify(secretField)
    );
    check(
        "密码框的 name 不是 password（否则还是会被引擎当成登录字段）",
        secretField.name === "site-secret",
        String(secretField.name)
    );
}
// MUI 的 Dialog 合成 KeyboardEvent，直接 el.dispatchEvent 关不掉 —— 走 CDP 发真键
await pressArrow("Escape", "Escape", 27);
await sleep(600);

// 5e) 搜索：真的敲字进去，看结果面板有没有给命中项
//
// 「元素在不在」这类断言有个共同的盲区：受控组件的 onChange 断掉（比如改了 input 的
// name 却忘了同步 utils/secretInput.ts 的 formDataKey 映射）时，页面照常渲染、
// 输入框看起来也在，就是**敲键盘没反应**。所以这里用 CDP 真的往里插文本。
// 注意必须走 Input.insertText：直接给 el.value 赋值不会触发 React 的 onChange。
const searched = await (async () => {
    await evaluate(`document.querySelector('input[aria-label="搜索网站"]')?.focus()`);
    await sleep(200);
    await send("Input.insertText", { text: "示例一" });
    await sleep(900);
    return evaluate(`(() => {
      const input = document.querySelector('input[aria-label="搜索网站"]');
      const items = [...document.querySelectorAll('.MuiListItemButton-root')];
      return {
        value: input ? input.value : null,
        count: items.length,
        texts: items.map(i => (i.innerText || '').replace(/\\s+/g, ' ')).slice(0, 5),
      };
    })()`);
})();
check("搜索框能真的吃到键盘输入（受控组件没断）", searched.value === "示例一", JSON.stringify(searched.value));
check(
    "输入关键字后结果面板给出命中项",
    searched.count >= 1 && searched.texts.some(t => t.includes("示例一")),
    JSON.stringify(searched.texts)
);

// 收尾：把关键字删干净。不清的话后面的批量删除流程是在「过滤后的列表」上跑的，
// 卡片数量对不上会出假红 —— 这类串扰很难在 CI 日志里一眼看出来。
await evaluate(`document.querySelector('input[aria-label="搜索网站"]')?.focus()`);
for (let i = 0; i < searched.value.length; i++) {
    await pressArrow("Backspace", "Backspace", 8);
}
await sleep(500);
const clearedCards = await evaluate(`(() => ({
  value: document.querySelector('input[aria-label="搜索网站"]')?.value ?? null,
  cards: document.querySelectorAll('.nav-card-in').length,
}))()`);
check("清空搜索后页面恢复全部卡片", clearedCards.value === "" && clearedCards.cards >= 3, JSON.stringify(clearedCards));

// 6) 控制台不能有 error（CSP 拦资源、图标 404 都会在这里现形）
const realErrors = consoleErrors.filter(
    e => !e.includes("favicon") && !e.includes("Failed to load resource: net::ERR")
);
check("页面无控制台 error", realErrors.length === 0, realErrors.slice(0, 3).join(" | "));

// 7) 触屏兜底：手机上根本没有「悬停」，靠 hover 浮出的按钮等于点不到，必须有常显入口。
//    常显范围按 2027-01-02 用户要求进一步收窄为「只留右上角设置」：左上角「更多操作」
//    与「绑定笔记」、收藏（星标）与右下角快捷操作（复制账号 / 复制密码）一律隐藏。
//    这里守住两条：
//    - 一旦判成触屏，设置按钮必须常显（opacity 1）；笔记 / 更多 / 星标 / 快捷条必须为 0
//      （styles/interactions.css 用 display:none 隐藏，opacity 也会被读到 0）。设置按钮
//      曾经在组件里写死内联透明度，而 sx 是 emotion 运行时注入、排在 index.css 之后，
//      于是只有快捷条亮起来 —— CI 报的 {"bar":1,"settings":0} 就是它的反面教训。
//    - 判定不能只看「指针能不能悬停」：无头浏览器 / 没有输入设备的容器也这么报。
//      上面第 4 步跑的恰好就是那种环境（CI 天然 hover:none 且没有触摸点），
//      那里断言了 touch=false、浮层隐形；这里再补一条真触屏。
await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
await send("Page.reload", { ignoreCache: false });
await sleep(3000);
const onTouch = await overlay();
check(
    "触屏上浮层：仅保留设置（左上角更多/笔记、收藏与快捷操作隐藏）",
    onTouch?.touch === true &&
        onTouch?.settings === 1 &&
        onTouch?.note === 0 &&
        onTouch?.more === 0 &&
        onTouch?.star === 0 &&
        onTouch?.bar === 0,
    JSON.stringify(onTouch)
);
await send("Emulation.setTouchEmulationEnabled", { enabled: false });

// 8) 多视口：不管窗口多宽，都得有办法跳分组；同时不能出现横向滚动条。
//    这一组专门盯两类**已经发生过**的回归：
//      a) 断档 —— 左侧分组栏要 ≥1344px 才显示，底部胶囊导航原来只在 <900px 显示，
//         于是 900~1343px（1920 屏放大到 143%~213% 时就是这个区间）两个都不出现，
//         用户没有任何快速跳分组的入口。
//      b) 永久隐藏 —— 媒体查询键写成裸的 "(min-width:1344px)"（MUI 的 sx 要求
//         以 "@media " 开头），基础样式 display:none 一直生效，多宽的屏都看不见栏。
//    只断言「至少一个导航可见」，不绑死具体是哪个 —— 断点怎么调是设计自由，
//    「任何宽度都能跳分组」才是不能破的底线。
const VIEWPORTS = [
    { w: 1536, h: 950 }, // 1920 物理宽 @125% 缩放：左栏必须展开成「紧凑态」并显示分组名
    { w: 1519, h: 950 }, // 同上再扣掉 Windows 经典滚动条 ~17px：用户真实反馈里卡住的宽度
    { w: 1480, h: 950 }, // 紧凑展开下界：左槽预留起点，栏右缘与内容列仍须留出间隙
    { w: 1440, h: 950 },
    { w: 1200, h: 900 }, // 上面说的断档区间
    { w: 1000, h: 850 },
    { w: 900, h: 800 },
    { w: 420, h: 780 }, // 手机
];
for (const vp of VIEWPORTS) {
    await send("Emulation.setDeviceMetricsOverride", {
        width: vp.w,
        height: vp.h,
        deviceScaleFactor: 1,
        mobile: false,
    });
    await send("Page.reload", { ignoreCache: false });
    await sleep(2500);
    const nav = await evaluate(`(() => {
      const vis = el => {
        if (!el) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const rail = document.querySelector('.nav-group-rail');
      const mainCol = document.querySelector('.nav-main-col');
      const bar = document.querySelector('.nav-mobile-tabbar');
      // 900~1343.98px 这一档：左栏没有、底栏也没有，靠顶栏的「分组」按钮兜住
      // ⚠️ 下面三条手写查询串必须与 src/theme/mediaQueries.ts 逐位一致：
      //    qRail   ← GroupNavRail 的 min-width:1344px（CSS 里，对应 QUERY_GROUP_RAIL_MIN）
      //    qBar    ← 第 2 个导出 QUERY_BELOW_900
      //    qGroups ← 第 5 个导出 QUERY_COMPACT_DESKTOP
      // 这是 mjs，import 不到 TS 常量，只能写字面量 ——
      // tests/mediaBreakpoints.test.ts 会断言这三个数字都在白名单里。
      const groupsBtn = [...document.querySelectorAll('button')].find(
          b => b.innerText.trim().startsWith('分组')
      );
      return {
        rail: vis(rail),
        bar: vis(bar),
        groups: vis(groupsBtn),
        // 诊断用：CI 真红了的时候，一眼看出是「断点没衔接上」还是「元素被 CSS 藏了」
        innerWidth: window.innerWidth,
        qRail: matchMedia('(min-width:1344px)').matches,
        qRailExpanded: matchMedia('(min-width:1480px)').matches,
        qBar: matchMedia('(max-width:899.98px)').matches,
        qGroups: matchMedia('(min-width:900px) and (max-width:1343.98px)').matches,
        // 125% 缩放专项：栏要真展开、能读到分组名、且右缘不能压到内容列上
        railCollapsed: rail?.getAttribute('data-collapsed') ?? null,
        railCompact: rail?.getAttribute('data-compact') ?? null,
        railHasName: rail ? /开发|常用工具/.test(rail.innerText || '') : false,
        railRight: rail ? Math.round(rail.getBoundingClientRect().right) : -1,
        mainLeft: mainCol ? Math.round(mainCol.getBoundingClientRect().left) : -1,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`);
    check(
        `${vp.w}px 宽下仍有分组导航可用（左栏 / 底栏 / 顶栏分组按钮）`,
        nav.rail || nav.bar || nav.groups,
        JSON.stringify(nav)
    );
    if (vp.w >= 1480) {
        check(
            `${vp.w}px 宽（125% 缩放档）：分组栏展开显示名称且不压内容列`,
            nav.rail === true &&
                nav.railCollapsed === "false" &&
                nav.railCompact === "true" &&
                nav.railHasName === true &&
                nav.railRight + 8 <= nav.mainLeft,
            JSON.stringify(nav)
        );
    }
    check(`${vp.w}px 宽下没有横向溢出`, nav.overflowX <= 2, `溢出 ${nav.overflowX}px`);
}
await send("Emulation.clearDeviceMetricsOverride");

// 9) 设置中心左栏滚动比预算（B4）+ 打开前后零位移（滚动锁回归线）。
//    「一屏能看全的目录」开始需要滚动就失去了意义（23.1.0 的设计承诺）；
//    B1 把全站设置三张 Tab 摊成左栏三条（9→11）后，这条预算就是承重墙。
//    零位移：打开中心会锁背景滚动（overflow:hidden + scrollbar-gutter 收掉 +
//    等宽 padding），documentElement.clientWidth 前后必须逐位相等 ——
//    不等就是「导航站标题跳位」或「右侧白条」那类回归（2026-10-31 用户实测过两种）。
for (const vp of [{ w: 1440, h: 950 }, { w: 420, h: 780 }]) {
    await send("Emulation.setDeviceMetricsOverride", {
        width: vp.w,
        height: vp.h,
        deviceScaleFactor: 1,
        mobile: false,
    });
    await send("Page.reload", { ignoreCache: false });
    await sleep(2500);
    const center = await evaluate(`(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const vis = el => {
        if (!el) return false;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const btn = [...document.querySelectorAll('button,[role="button"]')]
          .filter(vis)
          .find(b => (b.textContent || '').trim() === '设置'
                  || (b.getAttribute('aria-label') || '').trim() === '设置');
      if (!btn) return { error: 'no-center-button' };
      const beforeWidth = document.documentElement.clientWidth;
      btn.click();
      for (let i = 0; i < 80 && !document.querySelector('[data-workspace-nav]'); i++) await wait(100);
      const items = [...document.querySelectorAll('[data-workspace-nav]')];
      if (!items.length) return { error: 'no-nav-items', beforeWidth };
      const scroller = document.querySelector('nav[aria-label="设置分组"] > div');
      if (!scroller) return { error: 'no-nav-scroller', beforeWidth };
      return {
        count: items.length,
        scrollH: scroller.scrollHeight,
        clientH: scroller.clientHeight,
        beforeWidth,
        afterWidth: document.documentElement.clientWidth,
        ids: items.map(el => el.getAttribute('data-workspace-nav')).join(','),
      };
    })()`);
    const ids = typeof center.ids === "string" ? center.ids.split(",") : [];
    check(
        `${vp.w}px：设置中心打开，新结构条目在左栏（A+B：数据与维护/数据安全/外观与搜索）`,
        !center.error &&
            ids.includes("config-appearance") &&
            ids.includes("config-data") &&
            ids.includes("backup") &&
            !ids.includes("config-advanced") &&
            !ids.includes("recycle"),
        center.error ? center.error : `${center.count} 条`
    );
    check(
        `${vp.w}px：设置中心左栏一屏看全（B4 滚动比 ≤ 1）`,
        !!center.clientH && center.scrollH <= center.clientH,
        `scroll ${center.scrollH}/${center.clientH}`
    );
    check(
        `${vp.w}px：打开设置中心内容零位移（滚动锁不改内容宽度）`,
        center.afterWidth === center.beforeWidth,
        `before=${center.beforeWidth} after=${center.afterWidth}`
    );
    // 关掉中心再测下一档（× 是唯一常驻出口；Esc 在某些焦点态下会被面板先吃掉）
    await evaluate(
        `(() => { const b = document.querySelector('[data-dialog-close]'); if (b) b.click(); })()`
    );
    await sleep(600);
}
await send("Emulation.clearDeviceMetricsOverride");

// ---------------- 用户流程：批量删除 → 撤销 ----------------
// 这条是拿真实回归换来的：曾经「点删除 → 确认」之后还会再弹一道看不见的确认，
// 于是删不掉任何卡片、也没有任何提示，看起来就是按钮失灵。
// 只断言「元素在不在」拦不住这类问题，必须真的走一遍流程看结果。
const bulkFlow = await evaluate(`(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const count = () => document.querySelectorAll('.nav-card-in').length;
  const btn = document.querySelector('.nav-multiselect-btn');
  if (!btn) return { error: '没有多选入口' };
  if (!document.querySelector('.nav-bulk-bar')) btn.click();
  // 底部批量条是 lazy 加载的（首屏不背那 6 KB），所以它什么时候出现取决于
  // 那个块什么时候下载完 —— 固定 sleep 在 CI 慢的时候会偶发「底部操作条上没有
  // 删除按钮」的假红。轮询等它出现，最多等 3 秒。
  for (let i = 0; i < 30 && !document.querySelector('.nav-bulk-bar'); i++) await wait(100);

  const before = count();
  const cards = [...document.querySelectorAll('.nav-card-in')].slice(0, 2);
  cards.forEach(c => c.click());
  await wait(400);

  const bar = document.querySelector('.nav-bulk-bar');
  const delBtn = bar ? [...bar.querySelectorAll('button')].find(b => (b.textContent || '').includes('删除')) : null;
  if (!delBtn) return { error: '底部操作条上没有删除按钮', before };
  delBtn.click();
  await wait(700);

  // 确认弹窗里那个「删除」
  const dialogs = [...document.querySelectorAll('.nav-confirm-dialog')];
  const confirm = dialogs
    .flatMap(d => [...d.querySelectorAll('button')])
    .find(b => (b.textContent || '').trim() === '删除');
  if (!confirm) return { error: '没有删除确认按钮', before, dialogs: dialogs.length };
  const dialogCount = dialogs.length;
  confirm.click();
  await wait(1200);

  const after = count();
  // 提示条上应该有「撤销」；用 textContent 而不是 innerText（过渡期间 innerText 会是空串）
  const snack = document.querySelector('.MuiSnackbar-root');
  const undo = snack ? [...snack.querySelectorAll('button')].find(b => (b.textContent || '').trim() === '撤销') : null;
  if (undo) undo.click();
  await wait(1500);
  const restored = count();
  // 收尾：退出多选，别影响后面的断言
  const exit = document.querySelector('.nav-bulk-bar')
    ? [...document.querySelector('.nav-bulk-bar').querySelectorAll('button')].find(b => (b.textContent || '').includes('完成'))
    : null;
  if (exit) exit.click();
  await wait(400);
  return { before, after, restored, hasUndo: !!undo, dialogCount, snackText: snack ? snack.textContent.replace(/\\s+/g, ' ') : '' };
})()`);
if (bulkFlow && bulkFlow.error) {
    check("批量删除流程能走到确认", false, bulkFlow.error);
} else {
    check(
        "批量删除：确认后卡片真的变少（不会被第二道确认卡住）",
        bulkFlow.after < bulkFlow.before,
        `${bulkFlow.before} → ${bulkFlow.after}`
    );
    check("批量删除后提示条上有「撤销」", bulkFlow.hasUndo === true, bulkFlow.snackText.slice(0, 40));
    check(
        "点「撤销」后卡片恢复",
        bulkFlow.restored >= bulkFlow.before,
        `${bulkFlow.after} → ${bulkFlow.restored}`
    );
    check(
        "批量删除只有一道确认（不会叠两层弹窗）",
        bulkFlow.dialogCount === 1,
        `同时存在 ${bulkFlow.dialogCount} 个确认弹窗`
    );
}

console.log(`\n${fails === 0 ? "全部通过" : fails + " 条失败"}`);
cleanup();
process.exit(fails === 0 ? 0 : 1);
