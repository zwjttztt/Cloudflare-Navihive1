// script/auth-flows-e2e.mjs
// 真实登录后的浏览器交互回归：真实 Chrome（CDP）+ 真实自托管后端（Node + SQLite，临时库）。
//
// 为什么要有这一条：
//   现有的浏览器审计（smoke / a11y / dnd:e2e）跑的是「dist + 只读 API 桩」，
//   不需要登录、也不能写数据；它们覆盖不到「登录之后点出来的流程」。
//   这个脚本把临时自托管实例真起起来，用管理员账号在**登录页 UI**里登录，
//   然后按用户操作顺序走一遍：
//     0. 首次登录强制改密（旧密码登录 → 提示去「设置 → 账号与安全」→ UI 改密 → 新密码重登）
//     1. 站点增删改（新建分组 / 添加卡片 / 编辑网站名称 / 删除站点）
//     2. 记事本（新建笔记 → 写标题与正文 → 保存 → 刷新后重新打开）
//     3. WebDAV（设置里配连接 → 测试连接并保存 → 备份到 WebDAV，mock 网盘收到文件）
//     4. AI（AI 设置保存 → 测试连接 → 添加站点时 AI 补全回填名称与描述）
//     5. 密码保险库（建库 → 新增条目 → 关闭重开解锁 → 改主密码 → 恢复码重置 → 删除条目）
//     6. 跨组拖拽（真实指针事件把一个站点拖到另一分组 → 保存 → 刷新后归属保持）
//     7. 回收站（删除站点 → 数据与维护 → 回收站还原 / 清空回收站）
//     8. 书签导入（恢复 / 导入页 → 选书签 HTML → 新增/重复预览 → 提交）
//     9. 备份导出与恢复（下载本地备份 JSON → 删除站点 → 恢复页合并导入预览 → 确认恢复）
//    10. 记事本深水区（版本历史恢复 / 附件上传与删除 / 笔记分享 / 删除→回收站→还原→彻底删除）
//    11. 分组分享（创建分享链接 → 公开接口可读 → 撤销后失效）
//    12. AI 标签建议（标签管理 → 建议勾选应用）与语义搜索（建索引 → 开关 → 结果）
//    13. 账号与安全（再次改密 / 恢复密钥 / 登录设备 / 邀请码注册）
//
// 边界说明：
//   - AI 上游不真的连外网：测试进程通过 NODE_OPTIONS=--import 预加载
//     `script/auth-flows-preload.mjs`，只替换 undici 的 fetch 对测试端点
//     （默认 https://1.1.1.1/v1）的响应；产品代码里的 safeFetch / SSRF 校验 /
//     egress dispatcher 全部照常运行（1.1.1.1 是合法公网地址）。
//   - WebDAV 用 script/e2eEnv.mjs 的 startMockWebDav（真实 socket），并在界面上
//     打开「允许内网地址」——这是产品自带的 owner 开关，不是绕过。
//   - 初始管理员必须先改密才能写数据：脚本先用 API 把初始密码改掉（与
//     selfhost-smoke / webdav-e2e 同一套初始化流程），随后浏览器里仍走真实登录表单。
//
// 用法：npm run build && npm run build:server && npm run e2e:auth
//      （CI 里 build 与 e2e:share-extra 已经分别产出 dist/client 与 dist-server）

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

import { ROOT, openBrowser } from "./auditEnv.mjs";
import { pickPort, startMockWebDav } from "./e2eEnv.mjs";

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------
const ADMIN = "root";
const OLD_PW = "auth-e2e-old-pass-1";
const NEW_PW = "auth-e2e-new-pass-2";
const CHANGED_PW = "auth-e2e-changed-pass-3";
const REG_USER = "e2e-reg-user";
const REG_PW = "auth-e2e-register-pass-4";
const AUTH_SECRET = "auth-e2e-secret-".padEnd(48, "x");
/** 当前管理员密码（随两次改密更新；给 Node API 断言与后续 UI 登录用） */
let adminPassword = OLD_PW;

const GROUP_A = "回归分组A";
const GROUP_B = "回归分组B";
const SITE_1 = "回归站点一";
const SITE_1_EDITED = "回归站点一-已改";
const SITE_2 = "回归站点二"; // 用来验证删除
const SITE_3 = "回归站点三"; // A 组第二张卡（拖拽前的同伴）
const SITE_4 = "回归站点四"; // B 组卡片（跨组拖拽目标）
const SITE_URL_1 = "https://example.com";
const SITE_URL_2 = "https://example.org";
const SITE_URL_3 = "https://example.net";
const SITE_URL_4 = "https://example.edu";

const NOTE_TITLE = "回归笔记";
const NOTE_BODY = "正文回归-auth-e2e-20261217";

const DAV_USER = "dav-user";
const DAV_PASS = "dav-pass-1";

const AI_ENDPOINT = "https://1.1.1.1/v1";
const AI_API_KEY = "sk-auth-e2e-mock-key";
const AI_TEXT_MODEL = "mock-text-model";
const AI_EMBED_MODEL = "mock-embed-model";
const AI_SITE_NAME = "AI 补全站点";

const VAULT_PW = "Vault-master-123";
const VAULT_PW2 = "Vault-master-456";
const VAULT_PW3 = "Vault-master-789";
const VAULT_TITLE = "回归保险库条目";
const VAULT_USER = "vault-user";
// 值里带 mock 字样：避免 gitleaks 的 generic-api-key 高熵规则把测试常量当真实密钥
const VAULT_SECRET = "vault-mock-secret-123";

const RECYCLE_SITE_RESTORE = "回收站还原站点";
const RECYCLE_SITE_CLEAR_A = "回收站清空站点甲";
const RECYCLE_SITE_CLEAR_B = "回收站清空站点乙";
const BOOKMARK_GROUP = "书签导入回归";
const BACKUP_SITE = "备份恢复站点";
const DEEP_NOTE_TITLE = "笔记深水区";
const DEEP_NOTE_BODY_V1 = "深水区正文-第一版";
const DEEP_NOTE_BODY_V2 = "深水区正文-第二版";
const DEEP_NOTE_TRASH_TITLE = "回收站笔记";
const ATTACH_NAME = "回归附件.txt";
const ATTACH_CONTENT = "回归附件正文-auth-e2e";
const AI_SUGGEST_TAG = "AI整理";

const DIST_SERVER = path.join(ROOT, "dist-server", "entry.mjs");
const PRELOAD = path.join(ROOT, "script", "auth-flows-preload.mjs");
const STATIC_DIR = path.join(ROOT, "dist", "client");

if (!fs.existsSync(DIST_SERVER)) {
    console.error("找不到 dist-server/entry.mjs —— 先跑 npm run build:server（本脚本不替你构建）。");
    process.exit(1);
}
if (!fs.existsSync(path.join(STATIC_DIR, "index.html"))) {
    console.error("找不到 dist/client/index.html —— 先跑 npm run build。");
    process.exit(1);
}

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
    checks += 1;
    if (ok) {
        console.log(`  PASS ${label}${detail ? "  " + detail : ""}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${label}${detail ? "  " + detail : ""}`);
    }
    return ok;
}

// ---------------------------------------------------------------------------
// 临时自托管实例（真实 Node + SQLite）
// ---------------------------------------------------------------------------
let scratch = "";
let serverChild = null;
let serverLog = "";
let dav = null;
let browser = null;
let BASE = "";
/** 恢复私钥下载目录（临时目录内，跑完随 scratch 一起清掉；避免落到用户真实下载目录） */
let downloadsDir = "";

async function bootSelfhost() {
    const port = await pickPort("AUTH_E2E_PORT");
    BASE = `http://127.0.0.1:${port}`;
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "navihive-auth-e2e-"));
    const env = {
        ...process.env,
        NAVIHIVE_PORT: String(port),
        NAVIHIVE_HOST: "127.0.0.1",
        NAVIHIVE_DB: path.join(scratch, "navihive.db"),
        NAVIHIVE_FILES: path.join(scratch, "files"),
        NAVIHIVE_STATIC_DIR: STATIC_DIR,
        NAVIHIVE_CRON: "0",
        NAVIHIVE_COOKIE_SECURE: "0",
        AUTO_E2E_ROOT: ROOT,
        NAVIHIVE_E2E_ROOT: ROOT,
        NAVIHIVE_AI_MOCK_BASE: AI_ENDPOINT,
        AUTH_ENABLED: "true",
        AUTH_USERNAME: ADMIN,
        AUTH_PASSWORD: OLD_PW,
        AUTH_SECRET,
        // 只给这个子进程挂 AI mock 预加载（见文件头说明）
        NODE_OPTIONS: `--import=${pathToFileURL(PRELOAD).href}`,
    };
    serverChild = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", DIST_SERVER], {
        cwd: ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env,
    });
    const append = d => {
        serverLog += d.toString();
        if (serverLog.length > 20000) serverLog = serverLog.slice(-20000);
    };
    serverChild.stdout.on("data", append);
    serverChild.stderr.on("data", append);

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
        if (serverChild.exitCode !== null) break;
        try {
            const res = await fetch(`${BASE}/api/init`);
            if (res.ok) return;
        } catch {
            // 还没起来
        }
        await sleep(250);
    }
    throw new Error(`自托管实例 30s 内没就绪（exit=${serverChild.exitCode}）\n${serverLog.slice(-3000)}`);
}

async function shutdown() {
    try {
        browser?.ws?.close();
    } catch {
        // 忽略
    }
    try {
        if (dav) await dav.close();
    } catch {
        // 忽略
    }
    try {
        if (serverChild && serverChild.exitCode === null) {
            serverChild.kill("SIGTERM");
            await Promise.race([new Promise(r => serverChild.once("exit", r)), sleep(2500)]);
            if (serverChild.exitCode === null) serverChild.kill("SIGKILL");
        }
    } catch {
        // 忽略
    }
    try {
        if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    } catch {
        // Windows 句柄延迟，忽略
    }
}

// ---------------------------------------------------------------------------
// Node 侧 API 会话（只用于改初始密码与断言数据落库）
// ---------------------------------------------------------------------------
let nodeCookie = "";
async function api(method, apiPath, body) {
    const res = await fetch(`${BASE}/api/${apiPath}`, {
        method,
        headers: {
            ...(nodeCookie ? { Cookie: nodeCookie } : {}),
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const raw of res.headers.getSetCookie?.() ?? []) {
        const pair = raw.split(";")[0];
        if (pair.startsWith("navihive_token=")) nodeCookie = pair;
    }
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        // 非 JSON
    }
    return { status: res.status, json, text };
}

function listOf(json, key) {
    if (Array.isArray(json)) return json;
    if (json && Array.isArray(json[key])) return json[key];
    if (json && Array.isArray(json.data)) return json.data;
    if (json && json.data && Array.isArray(json.data[key])) return json.data[key];
    return [];
}

/** 用当前管理员密码做一次 Node API 登录，刷新 nodeCookie（改密/批量踢下线后重拿会话） */
async function nodeLogin(password, username = ADMIN) {
    nodeCookie = "";
    const res = await api("POST", "login", { username, password });
    if (res.status >= 400 || res.json?.success === false) {
        throw new Error(`管理员 API 登录失败：${res.status} ${res.text.slice(0, 200)}`);
    }
    return res;
}

/** 独立 Node 会话（可指定 User-Agent，用于登录设备列表区分）；不影响全局 nodeCookie */
async function rawLogin(username, password, userAgent = "") {
    const headers = { "Content-Type": "application/json" };
    if (userAgent) headers["User-Agent"] = userAgent;
    const res = await fetch(`${BASE}/api/login`, {
        method: "POST",
        headers,
        body: JSON.stringify({ username, password }),
    });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        // 非 JSON
    }
    const cookies = (res.headers.getSetCookie?.() ?? [])
        .map(raw => raw.split(";")[0])
        .filter(pair => pair.startsWith("navihive_token="));
    return { status: res.status, json, text, cookie: cookies.join("; ") };
}

/** 用指定 cookie 调一个 GET API（核对某台设备会话是否已被吊销） */
async function apiWithCookie(cookie, apiPath) {
    const res = await fetch(`${BASE}/api/${apiPath}`, {
        headers: cookie ? { Cookie: cookie } : {},
    });
    return { status: res.status };
}

/** 公开注册入口（用于核对邀请码只能使用一次） */
async function rawRegister(body) {
    const res = await fetch(`${BASE}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        // 非 JSON
    }
    return { status: res.status, json, text };
}

async function openAccountPanel() {
    await openSettingsPanel(
        "account",
        `(document.querySelectorAll("[role=dialog] [role=tab]").length > 0 && (document.body.innerText || "").includes("账号与安全"))`,
        "账号与安全面板加载"
    );
}

/** 设置 → 账号与安全 → 账号信息：填当前密码 + 新密码并保存（成功后服务端踢回登录页） */
async function changePasswordViaAccountPanel(currentPw, nextPw) {
    const tab = await clickTab("账号信息");
    if (!tab?.ok) throw new Error("找不到「账号信息」页签：" + JSON.stringify(tab));
    await waitFor(
        `Boolean(window.__nhE2E.findField(null, "当前密码")) && Boolean(window.__nhE2E.findField(null, "新密码"))`,
        { label: "账号与密码表单" }
    );
    const cur = await setField("当前密码", currentPw);
    if (!cur.ok) throw new Error("找不到当前密码输入框");
    const nxt = await setField("新密码", nextPw);
    if (!nxt.ok) throw new Error("找不到新密码输入框");
    await sleep(250);
    const save = await clickButton("保存账号与密码");
    if (!save?.ok) throw new Error("找不到可用的「保存账号与密码」按钮：" + JSON.stringify(save));
    await waitFor(
        `Boolean(document.querySelector('input[type="password"]')) && !document.querySelector('[aria-label="设置"]')`,
        { timeoutMs: 15000, label: "改密后退出到登录页" }
    );
    await sleep(300);
}

/**
 * 步骤 0：首次部署的初始管理员密码来自部署变量（等同半公开）——
 * 登录后 UI 提示去改密，写操作被 403 拦下；改完密码会退出登录，需用新密码重登。
 */
async function stepFirstLoginForcedChange() {
    console.log("\n[0/14] 首次登录强制改密（初始密码 UI 登录 → 提示 → 账号与安全改密 → 新密码重登）");
    await loginThroughUi(OLD_PW, ADMIN, "首次登录：浏览器 UI 用初始密码登录成功");

    let hintOk = false;
    try {
        await waitText("请先到「设置 → 账号与安全」修改密码", 8000);
        hintOk = true;
    } catch {
        // 没看到提示：由断言报出，继续往下走看是否还有别的拦法
    }
    check("首次登录 UI 提示去「设置 → 账号与安全」修改密码", hintOk);

    const blocked = await browser.evaluate(`fetch("/api/groups", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "must-change-blocked" }),
    }).then(async r => ({ status: r.status, body: await r.text() })).catch(e => ({ status: 0, body: String(e) }))`);
    check(
        "强制改密期间写操作被服务端 403 拦下",
        blocked.status === 403 && blocked.body.includes("请先修改管理员密码"),
        `status=${blocked.status}`
    );

    await dismissFirstRunGuide();
    await openAccountPanel();
    await changePasswordViaAccountPanel(OLD_PW, NEW_PW);
    check("UI 账号改密成功并退出到登录页", true);

    const oldTry = await rawLogin(ADMIN, OLD_PW);
    check(
        "改密后旧密码不能再登录",
        oldTry.status >= 400 || oldTry.json?.success === false,
        `status=${oldTry.status}`
    );

    adminPassword = NEW_PW;
    const node = await nodeLogin(NEW_PW);
    const me = await api("GET", "auth/me");
    check(
        "新密码 API 登录成功且强制改密状态已解除",
        node.json?.mustChangePassword !== true &&
            me.status === 200 &&
            me.json?.username === ADMIN &&
            me.json?.role === "owner",
        `status=${me.status} role=${me.json?.role}`
    );

    await loginThroughUi(NEW_PW, ADMIN, "新密码浏览器 UI 重新登录成功");
    await dismissFirstRunGuide();
}

// ---------------------------------------------------------------------------
// 浏览器页面辅助（注入到页面里的 window.__nhE2E）
// ---------------------------------------------------------------------------
function installHelpers() {
    if (window.__nhE2E) return true;
    const norm = s => (s || "").replace(/\s+/g, " ").trim();
    const visible = el => !!el && el.getClientRects().length > 0;
    const rootOf = root => (root && root.querySelectorAll ? root : document);

    function findField(root, label) {
        const target = norm(label);
        const scope = rootOf(root);
        const inputs = Array.from(scope.querySelectorAll("input, textarea")).filter(
            el => visible(el) && el.type !== "hidden"
        );
        let el = inputs.find(e => e.getAttribute("aria-label") === target);
        if (!el) el = inputs.find(e => e.placeholder === target);
        if (!el) {
            const labels = Array.from(scope.querySelectorAll("label")).filter(l => {
                const t = norm(l.textContent).replace(/\s*\*$/, "").trim();
                return t === target || t.startsWith(target + "（") || t.startsWith(target + " (");
            });
            labels.sort((a, b) => norm(a.textContent).length - norm(b.textContent).length);
            for (const l of labels) {
                const id = l.getAttribute("for");
                const cand = id ? document.getElementById(id) : null;
                if (cand && (cand.tagName === "INPUT" || cand.tagName === "TEXTAREA")) {
                    el = cand;
                    break;
                }
                const nested = l.querySelector("input, textarea");
                if (nested) {
                    el = nested;
                    break;
                }
            }
        }
        if (!el) el = inputs.find(e => norm(e.getAttribute("aria-label")).includes(target));
        return el || null;
    }

    window.__nhE2E = {
        norm,
        visible,
        findField,
        setField(root, label, value) {
            const el = findField(root, label);
            if (!el) return { ok: false, reason: "not-found" };
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
            el.focus();
            setter.call(el, value);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return { ok: true, tag: el.tagName, type: el.type || "" };
        },
        fieldValue(root, label) {
            const el = findField(root, label);
            return el ? el.value : null;
        },
        fieldExists(root, label) {
            return !!findField(root, label);
        },
        clickButton(root, text, opts) {
            opts = opts || {};
            const scope = rootOf(root);
            const target = norm(text);
            const btns = Array.from(scope.querySelectorAll("button, [role=button]")).filter(
                b => !b.disabled && visible(b)
            );
            let hit = btns.find(b => norm(b.textContent) === target);
            if (!hit && opts.contains) hit = btns.find(b => norm(b.textContent).includes(target));
            if (!hit) hit = btns.find(b => norm(b.getAttribute("aria-label")) === target);
            if (!hit) {
                return {
                    ok: false,
                    found: btns.map(b => norm(b.textContent) || b.getAttribute("aria-label") || "?").slice(0, 50),
                };
            }
            hit.click();
            return { ok: true };
        },
        clickAria(root, label, opts) {
            opts = opts || {};
            const scope = rootOf(root);
            const target = norm(label);
            const els = Array.from(scope.querySelectorAll("[aria-label]")).filter(
                el => visible(el) && !el.disabled
            );
            const hit = els.find(el => {
                const a = el.getAttribute("aria-label") || "";
                return opts.prefix ? a.startsWith(target) : a === target;
            });
            if (!hit) {
                return { ok: false, labels: els.map(el => el.getAttribute("aria-label")).slice(0, 60) };
            }
            hit.click();
            return { ok: true };
        },
        clickMenuItem(root, text) {
            const scope = rootOf(root);
            const target = norm(text);
            const items = Array.from(scope.querySelectorAll("[role=menuitem]")).filter(visible);
            const hit = items.find(el => norm(el.textContent) === target) || items.find(el => norm(el.textContent).includes(target));
            if (!hit) return { ok: false, items: items.map(el => norm(el.textContent)).slice(0, 30) };
            hit.click();
            return { ok: true };
        },
        clickTab(root, text) {
            const scope = rootOf(root);
            const target = norm(text);
            const tabs = Array.from(scope.querySelectorAll("[role=tab]")).filter(visible);
            const hit = tabs.find(el => norm(el.textContent) === target);
            if (!hit) return { ok: false, tabs: tabs.map(el => norm(el.textContent)).slice(0, 20) };
            hit.click();
            return { ok: true };
        },
        clickButtonInDialog(dialogText, buttonText) {
            const dialogs = Array.from(document.querySelectorAll("[role=dialog]")).filter(visible);
            const dlg = dialogs.reverse().find(d => norm(d.innerText).includes(norm(dialogText)));
            if (!dlg) return { ok: false, dialogs: dialogs.map(d => norm(d.innerText).slice(0, 50)) };
            const btns = Array.from(dlg.querySelectorAll("button")).filter(b => !b.disabled && visible(b));
            const target = norm(buttonText);
            const hit =
                btns.find(b => norm(b.textContent) === target) ||
                btns.find(b => norm(b.textContent).includes(target)) ||
                btns.find(b => norm(b.getAttribute("aria-label")) === target);
            if (!hit) {
                return { ok: false, buttons: btns.map(b => norm(b.textContent) || b.getAttribute("aria-label")) };
            }
            hit.click();
            return { ok: true };
        },
        closeTopDialog() {
            const els = Array.from(document.querySelectorAll('[data-dialog-close="1"]')).filter(visible);
            if (!els.length) return { ok: false };
            els[els.length - 1].click();
            return { ok: true, count: els.length };
        },
        dialogCount() {
            return Array.from(document.querySelectorAll("[role=dialog]")).filter(visible).length;
        },
    };
    return true;
}

async function waitFor(expr, { timeoutMs = 15000, label = "", interval = 120 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
        try {
            if (await browser.evaluate(expr)) return true;
        } catch (error) {
            lastErr = error;
        }
        await sleep(interval);
    }
    throw new Error(`等待超时：${label || expr}${lastErr ? `（${lastErr.message}）` : ""}`);
}

async function ensureHelpers() {
    const has = await browser.evaluate("Boolean(window.__nhE2E)");
    if (!has) await browser.evaluate("(" + installHelpers.toString() + ")()");
}

async function act(method, ...args) {
    await ensureHelpers();
    const expr = "window.__nhE2E." + method + "(" + args.map(a => JSON.stringify(a)).join(",") + ")";
    return browser.evaluate(expr);
}

const setField = (label, value, root = null) => act("setField", root, label, value);
const fieldValue = (label, root = null) => act("fieldValue", root, label);
const clickButton = (text, opts = {}) => act("clickButton", null, text, opts);
const clickAria = (label, opts = {}) => act("clickAria", null, label, opts);
const clickMenuItem = text => act("clickMenuItem", null, text);
const clickTab = text => act("clickTab", null, text);
const clickButtonInDialog = (dialogText, buttonText) => act("clickButtonInDialog", dialogText, buttonText);
const closeTopDialog = () => act("closeTopDialog");
async function bodyText() {
    return browser.evaluate("document.body?.innerText || ''");
}

/** 在当前最上层的指定弹窗里往隐藏的文件选择框塞一个内存文件（避免命中下层弹窗的同名 input） */
async function setInputFileInDialog(dialogText, { name, mime = "text/plain", content }) {
    const expr = `(() => {
        const dlg = Array.from(document.querySelectorAll('[role=dialog]'))
            .filter(d => d.getClientRects().length > 0)
            .reverse()
            .find(d => (d.innerText || "").includes(${JSON.stringify(dialogText)}));
        const el = dlg && dlg.querySelector('input[type=file]');
        if (!el) return { ok: false, reason: "not-found" };
        const dt = new DataTransfer();
        dt.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(name)}, { type: ${JSON.stringify(mime)} }));
        el.files = dt.files;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, files: el.files.length };
    })()`;
    return browser.evaluate(expr);
}

/** 往隐藏的文件选择框塞一个内存文件（DataTransfer + change，走页面真实 onChange） */
async function setInputFile(selector, { name, mime = "text/plain", content }) {
    const expr = `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { ok: false, reason: "not-found" };
        const dt = new DataTransfer();
        dt.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(name)}, { type: ${JSON.stringify(mime)} }));
        el.files = dt.files;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, files: el.files.length };
    })()`;
    return browser.evaluate(expr);
}

/** 通过 CDP 发一次真实按键（给聚焦元素用，如标签输入回车 / 关抽屉） */
async function pressKey(key, code, vk) {
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
    });
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
    });
}

async function pressEnter() {
    await pressKey("Enter", "Enter", 13);
}

async function pressEscape() {
    await pressKey("Escape", "Escape", 27);
}

/** 等某个下载目录出现指定前缀/后缀的新文件（排除已见过的文件名） */
async function waitDownloadedFile(predicate, { timeoutMs = 10000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const files = fs.existsSync(downloadsDir) ? fs.readdirSync(downloadsDir) : [];
        const hit = files.find(predicate);
        if (hit) return path.join(downloadsDir, hit);
        await sleep(150);
    }
    return "";
}

async function goto(pathname, { readyExpr = null, timeoutMs = 25000, label = "" } = {}) {
    await browser.send("Page.navigate", { url: BASE + pathname });
    await sleep(300);
    await waitFor(
        "location.origin === " + JSON.stringify(BASE) + " && document.readyState === 'complete'",
        { timeoutMs: 20000, label: "页面加载 " + pathname }
    );
    await ensureHelpers();
    if (readyExpr) await waitFor(readyExpr, { timeoutMs, label: label || "页面就绪 " + pathname });
}

const HOME_READY = 'Boolean(document.querySelector(\'[aria-label="设置"]\'))';

async function waitText(text, timeoutMs = 15000) {
    return waitFor("(document.body?.innerText || '').includes(" + JSON.stringify(text) + ")", {
        timeoutMs,
        label: `页面文本含「${text}」`,
    });
}

async function waitDialogClosed(timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const n = await browser.evaluate(
                'Array.from(document.querySelectorAll("[role=dialog]")).filter(el => el.getClientRects().length > 0).length'
            );
            if (n === 0) return true;
        } catch {
            // 页面切换中
        }
        await sleep(150);
    }
    throw new Error("弹窗没有关闭");
}

/** 某个 page 动作失败时，把当前页面状态带出来便于排查 */
async function dumpState(tag = "") {
    try {
        const text = (await bodyText()).replace(/\n+/g, " ⏎ ").slice(0, 1600);
        const dialogs = await browser.evaluate(
            'Array.from(document.querySelectorAll("[role=dialog]")).filter(el => el.getClientRects().length > 0).map(d => (d.innerText || "").replace(/\\s+/g, " ").slice(0, 200))'
        );
        const alerts = await browser.evaluate(
            'Array.from(document.querySelectorAll(".MuiAlert-message, [role=alert]")).filter(el => el.getClientRects().length > 0).map(el => (el.innerText || "").replace(/\\s+/g, " ").slice(0, 300))'
        );
        const dialogButtons = await browser.evaluate(
            'Array.from(document.querySelectorAll("[role=dialog] button")).filter(el => el.getClientRects().length > 0).slice(-12).map(el => ({ t: (el.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 30), a: el.getAttribute("aria-label"), d: el.disabled }))'
        );
        console.error(`\n[诊断${tag ? " " + tag : ""}] URL=${await browser.evaluate("location.href")}`);
        console.error(`  文本: ${text}`);
        if (dialogs.length) console.error(`  弹窗: ${JSON.stringify(dialogs)}`);
        if (alerts.length) console.error(`  提示: ${JSON.stringify(alerts)}`);
        if (dialogButtons.length) console.error(`  弹窗按钮: ${JSON.stringify(dialogButtons)}`);
    } catch {
        // 忽略诊断失败
    }
    if (serverLog) console.error(`  服务端日志尾部: ${serverLog.slice(-2400).replace(/\n/g, " ⏎ ")}`);
}

// ---------------------------------------------------------------------------
// 页面流程
// ---------------------------------------------------------------------------

async function loginThroughUi(password = adminPassword, username = ADMIN, label = "浏览器 UI 登录成功（管理员）") {
    await goto("/", {
        readyExpr:
            'Boolean(document.querySelector("input")) && (document.body.innerText || "").includes("登录")',
        label: "登录页渲染",
    });
    const u = await setField("账号", username);
    if (!u.ok) throw new Error("找不到账号输入框");
    const p = await setField("密码", password);
    if (!p.ok) throw new Error("找不到密码输入框");
    const submit = await browser.evaluate(`(() => {
        const form = document.querySelector("form");
        const btn = form && form.querySelector('button[type="submit"]');
        if (!btn || btn.disabled) return { ok: false };
        btn.click();
        return { ok: true };
    })()`);
    if (!submit?.ok) throw new Error("找不到登录提交按钮（或仍处于禁用态：字段未填上）");
    await waitFor(HOME_READY, { timeoutMs: 20000, label: "登录成功并进入首页" });
    check(label, true);
}

async function dismissFirstRunGuide() {
    await sleep(600);
    const text = await bodyText();
    if (text.includes("稍后再说")) {
        const r = await clickButton("稍后再说");
        if (r?.ok) {
            await sleep(400);
            check("关闭首次运行向导", true);
        }
    }
    // 空库首页：等顶栏「新增」按钮就绪
    await waitFor(
        'Boolean(document.querySelector(\'[aria-label="更多新增选项"]\')) || Boolean(document.querySelector(\'[aria-label="设置"]\'))',
        { label: "首页顶栏就绪" }
    );
}

async function createGroup(name) {
    const before = await browser.evaluate('document.querySelectorAll("[data-group-anchor]").length');
    const r = await clickAria("更多新增选项");
    if (!r?.ok) throw new Error("找不到顶栏「更多新增选项」：" + JSON.stringify(r));
    await waitFor(
        '[...document.querySelectorAll("[role=menuitem]")].some(el => (el.textContent || "").trim() === "新增分组")',
        { label: "新增分组菜单项" }
    );
    const item = await clickMenuItem("新增分组");
    if (!item?.ok) throw new Error("点击「新增分组」菜单失败：" + JSON.stringify(item));
    await waitFor(
        'Boolean(document.querySelector("[role=dialog]")) && (document.body.innerText || "").includes("分组名称")',
        { label: "新增分组弹窗" }
    );
    const f = await setField("分组名称", name);
    if (!f.ok) throw new Error("找不到分组名称输入框");
    const created = await clickButton("创建");
    if (!created?.ok) throw new Error("点击创建分组失败：" + JSON.stringify(created));
    await waitFor(`document.querySelectorAll("[data-group-anchor]").length >= ${before + 1}`, {
        timeoutMs: 8000,
        label: `分组「${name}」出现`,
    });
    await waitDialogClosed();
    await sleep(300);
}

/** 在指定分组里点「添加卡片」并填写新增站点弹窗 */
async function addSiteInGroup(groupName, siteName, siteUrl) {
    const before = await browser.evaluate('document.querySelectorAll("[data-site-id]").length');
    const opened2 = await browser.evaluate(
        "(" +
            function (groupName) {
                const norm = s => (s || "").replace(/\s+/g, " ").trim();
                const anchors = Array.from(document.querySelectorAll("[data-group-anchor]"));
                const target = anchors.find(a => norm(a.innerText).includes(groupName));
                if (!target) return { ok: false, reason: "no-group", groups: anchors.map(a => norm(a.innerText).slice(0, 30)) };
                const btns = Array.from(target.querySelectorAll("button")).filter(b => norm(b.textContent) === "添加卡片");
                const btn = btns[0] || Array.from(target.querySelectorAll("button")).find(b => norm(b.textContent).includes("添加卡片"));
                if (!btn) {
                    return {
                        ok: false,
                        reason: "no-add-btn",
                        buttons: Array.from(target.querySelectorAll("button")).map(b => norm(b.textContent) || b.getAttribute("aria-label")),
                    };
                }
                btn.click();
                return { ok: true };
            }.toString() +
            ")(" +
            JSON.stringify(groupName) +
            ")",
    );
    if (!opened2?.ok) throw new Error(`在分组「${groupName}」里找不到「添加卡片」：${JSON.stringify(opened2)}`);
    await waitFor(
        'Array.from(document.querySelectorAll("[role=dialog]")).some(d => (d.innerText || "").includes("站点名称"))',
        { label: "添加站点弹窗" }
    );
    const f1 = await setField("站点名称", siteName);
    if (!f1.ok) throw new Error("找不到站点名称输入框");
    const f2 = await setField("站点URL", siteUrl);
    if (!f2.ok) throw new Error("找不到站点URL输入框");
    const created = await clickButton("创建");
    if (!created?.ok) throw new Error("点击创建站点失败：" + JSON.stringify(created));
    await waitFor(`document.querySelectorAll("[data-site-id]").length >= ${before + 1}`, {
        timeoutMs: 10000,
        label: `站点「${siteName}」卡片出现`,
    });
    await waitDialogClosed();
    await sleep(350);
}

async function openSiteSettings(siteName) {
    const r = await browser.evaluate(
        "(" +
            function (siteName) {
                const norm = s => (s || "").replace(/\s+/g, " ").trim();
                const cards = Array.from(document.querySelectorAll("[data-site-id]"));
                const card = cards.find(c => norm(c.innerText).includes(siteName));
                if (!card) return { ok: false, reason: "no-card", cards: cards.map(c => norm(c.innerText).slice(0, 40)) };
                const btn = card.querySelector('[aria-label="网站设置"]');
                if (!btn) return { ok: false, reason: "no-settings-btn" };
                btn.click();
                return { ok: true };
            }.toString() +
            ")(" +
            JSON.stringify(siteName) +
            ")",
    );
    if (!r?.ok) throw new Error(`打开「${siteName}」的网站设置失败：${JSON.stringify(r)}`);
    await waitFor(
        'Array.from(document.querySelectorAll("[role=dialog]")).some(d => (d.innerText || "").includes("网站名称"))',
        { label: "网站设置弹窗" }
    );
}

// ---------------------------------------------------------------------------
// 1) 站点增删改
// ---------------------------------------------------------------------------
async function stepSiteCrud() {
    console.log("\n[1/14] 站点增删改（新建分组 / 添加卡片 / 编辑 / 删除）");
    await createGroup(GROUP_A);
    await createGroup(GROUP_B);
    check("通过 UI 新建两个分组", true, `${GROUP_A} / ${GROUP_B}`);

    await addSiteInGroup(GROUP_A, SITE_1, SITE_URL_1);
    await addSiteInGroup(GROUP_B, SITE_2, SITE_URL_2);
    await addSiteInGroup(GROUP_A, SITE_3, SITE_URL_3);
    await addSiteInGroup(GROUP_B, SITE_4, SITE_URL_4);
    check("通过 UI 添加四个站点（按分组）", true);

    // 编辑第一个站点名称
    await openSiteSettings(SITE_1);
    const f = await setField("网站名称", SITE_1_EDITED);
    if (!f.ok) throw new Error("找不到网站名称输入框");
    const saved = await clickButton("保存");
    if (!saved?.ok) throw new Error("找不到网站设置里的「保存」按钮：" + JSON.stringify(saved));
    await waitDialogClosed();
    await sleep(400);
    const text = await bodyText();
    check("编辑站点名称后卡片更新", text.includes(SITE_1_EDITED), SITE_1_EDITED);

    // 删除第二个站点
    await openSiteSettings(SITE_2);
    const del = await clickButton("删除");
    if (!del?.ok) throw new Error("找不到网站设置里的「删除」按钮：" + JSON.stringify(del));
    await waitFor('(document.body.innerText || "").includes("删除这个网站？")', { label: "删除确认弹窗" });
    const confirmed = await clickButtonInDialog("删除这个网站？", "删除");
    if (!confirmed?.ok) throw new Error("确认删除按钮失败：" + JSON.stringify(confirmed));
    await waitFor(
        "!Array.from(document.querySelectorAll(\"[data-site-id]\")).some(c => (c.innerText || \"\").includes(" +
            JSON.stringify(SITE_2) +
            "))",
        { timeoutMs: 8000, label: "删除后卡片消失" }
    );
    await sleep(500);
    check("删除站点成功（确认弹窗 → 卡片消失）", true);

    // API 侧核对落库
    const sites = listOf((await api("GET", "sites")).json, "sites");
    const names = sites.map(s => s.name);
    check(
        "API 核对站点增删改落库",
        names.includes(SITE_1_EDITED) && !names.includes(SITE_1) && !names.includes(SITE_2) && names.includes(SITE_3) && names.includes(SITE_4),
        `共 ${sites.length} 个`
    );
    const groups = listOf((await api("GET", "groups")).json, "groups");
    const gA = groups.find(g => g.name === GROUP_A);
    const gB = groups.find(g => g.name === GROUP_B);
    const inGroup = (gid, name) => sites.some(s => s.group_id === gid && s.name === name);
    check(
        "站点分组归属正确（A 两张 / B 一张）",
        !!gA && !!gB && inGroup(gA.id, SITE_1_EDITED) && inGroup(gA.id, SITE_3) && inGroup(gB.id, SITE_4)
    );
}

// ---------------------------------------------------------------------------
// 2) 记事本
// ---------------------------------------------------------------------------
async function openNotes() {
    const r = await clickAria("打开记事本", { prefix: true });
    if (!r?.ok) throw new Error("找不到「打开记事本」按钮：" + JSON.stringify(r));
    await waitFor('Boolean(document.querySelector(\'[aria-label="新建笔记"]\'))', {
        timeoutMs: 30000,
        label: "记事本工作区加载",
    });
}

async function stepNotes() {
    console.log("\n[2/14] 记事本（新建 → 写正文 → 保存 → 刷新重开）");
    await openNotes();
    const created = await clickAria("新建笔记");
    if (!created?.ok) throw new Error("找不到「新建笔记」按钮：" + JSON.stringify(created));
    await waitFor('Boolean(document.querySelector(\'[data-template="blank"]\'))', { label: "新建笔记模板菜单" });
    await browser.evaluate('document.querySelector(\'[data-template="blank"]\').click()');
    await waitFor('Boolean(document.querySelector(\'[aria-label="笔记标题"]\'))', {
        timeoutMs: 15000,
        label: "笔记编辑器打开",
    });
    const t = await setField("笔记标题", NOTE_TITLE);
    if (!t.ok) throw new Error("找不到笔记标题输入框");

    // 点进正文（CodeMirror）并用真实输入事件敲字
    const focused = await browser.evaluate(`(() => {
        const el = document.querySelector(".cm-content");
        if (!el) return false;
        el.focus();
        return true;
    })()`);
    if (!focused) throw new Error("编辑器正文区（.cm-content）没挂载");
    await sleep(300);
    await browser.send("Input.insertText", { text: NOTE_BODY });
    await sleep(500);
    const typed = await browser.evaluate(
        '(document.querySelector(".cm-content")?.innerText || document.querySelector(".cm-content")?.textContent || "").includes(' +
            JSON.stringify(NOTE_BODY) +
            ")"
    );
    if (!typed) {
        // 回退：execCommand 插入（部分环境 Input.insertText 需要先真实点击）
        await browser.evaluate(
            "document.execCommand('insertText', false, " + JSON.stringify(NOTE_BODY) + ")"
        );
        await sleep(400);
    }
    // 手动 Ctrl+S 促成立即保存，再等自动保存落定
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        modifiers: 2,
        key: "s",
        code: "KeyS",
        windowsVirtualKeyCode: 83,
    });
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        modifiers: 2,
        key: "s",
        code: "KeyS",
        windowsVirtualKeyCode: 83,
    });
    await waitFor(
        '(() => { const d = document.querySelector("[data-save-dot]"); return d && d.getAttribute("data-save-dot") === "saved" && d.getAttribute("data-dirty") === "0"; })()',
        { timeoutMs: 15000, label: "笔记保存完成（data-save-dot=saved）" }
    );

    // 等 API 里能读到正文
    let noteRecord = null;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !noteRecord) {
        const notes = listOf((await api("GET", "notes")).json, "notes");
        const hit = notes.find(n => n.title === NOTE_TITLE);
        if (hit) {
            const full = (await api("GET", "notes/" + hit.id)).json;
            const note = full?.data ?? full?.note ?? full;
            if (note && typeof note.content === "string" && note.content.includes(NOTE_BODY)) noteRecord = note;
        }
        if (!noteRecord) await sleep(300);
    }
    check("新建笔记并保存正文（服务端已落库）", !!noteRecord, noteRecord ? `id=${noteRecord.id}` : "");

    // 返回导航站 → 整页刷新 → 重开记事本验证列表与正文
    const back = await clickAria("返回导航站");
    if (!back?.ok) throw new Error("找不到「返回导航站」按钮：" + JSON.stringify(back));
    await waitFor(HOME_READY, { timeoutMs: 15000, label: "返回首页" });
    await goto("/", { readyExpr: HOME_READY, label: "刷新首页" });
    await openNotes();
    await waitText(NOTE_TITLE, 10000);
    const opened = await browser.evaluate(
        "(" +
            function (title) {
                const row = Array.from(document.querySelectorAll("[data-note-id]")).find(el =>
                    (el.innerText || "").includes(title)
                );
                if (!row) return false;
                row.click();
                return true;
            }.toString() +
            ")(" +
            JSON.stringify(NOTE_TITLE) +
            ")",
    );
    await sleep(800);
    const reText = await browser.evaluate(
        '(document.querySelector(".cm-content")?.innerText || document.querySelector(".cm-content")?.textContent || "")'
    );
    check("刷新后重新打开记事本：列表与正文仍在", !!opened && String(reText).includes(NOTE_BODY), opened ? "" : "列表行未点到");

    const back2 = await clickAria("返回导航站");
    if (back2?.ok) {
        await waitFor(HOME_READY, { timeoutMs: 15000, label: "返回首页" });
        await sleep(400);
    }
}

// ---------------------------------------------------------------------------
// 3) WebDAV（设置中心 → 备份与恢复）
// ---------------------------------------------------------------------------
async function openSettingsPanel(navId, readyExpr, label) {
    const alreadyOpen = await browser.evaluate(
        'Array.from(document.querySelectorAll("[data-workspace-nav]")).some(el => el.getClientRects().length > 0)'
    );
    if (!alreadyOpen) {
        const r = await clickAria("设置");
        if (!r?.ok) throw new Error("找不到顶栏「设置」按钮：" + JSON.stringify(r));
        await waitFor('Boolean(document.querySelector("[data-workspace-nav]"))', { label: "设置中心打开" });
    }
    const nav = await browser.evaluate(
        "(" +
            function (id) {
                const el = document.querySelector('[data-workspace-nav="' + id + '"]');
                if (!el) return { ok: false, ids: Array.from(document.querySelectorAll("[data-workspace-nav]")).map(e => e.getAttribute("data-workspace-nav")) };
                el.click();
                return { ok: true };
            }.toString() +
            ")(" +
            JSON.stringify(navId) +
            ")",
    );
    if (!nav?.ok) throw new Error(`找不到设置中心条目 ${navId}：${JSON.stringify(nav)}`);
    await waitFor(readyExpr, { timeoutMs: 20000, label: label || "面板加载 " + navId });
    await sleep(500);
}

async function stepWebdav() {
    console.log("\n[3/14] WebDAV（配置连接 → 测试并保存 → 备份到 mock 网盘）");
    await openSettingsPanel(
        "backup",
        '(document.body.innerText || "").includes("WebDAV 地址")',
        "备份与恢复面板加载"
    );
    const u = await setField("WebDAV 地址", dav.url);
    if (!u.ok) throw new Error("找不到 WebDAV 地址输入框");
    const a = await setField("账号", DAV_USER);
    if (!a.ok) throw new Error("找不到 WebDAV 账号输入框");
    const p = await setField("密码 / 应用密码", DAV_PASS);
    if (!p.ok) throw new Error("找不到 WebDAV 密码输入框");

    // 展开「高级连接设置」并勾选「允许内网地址」（owner 的产品开关）
    const adv = await clickButton("高级连接设置", { contains: true });
    if (!adv?.ok) throw new Error("找不到高级连接设置按钮：" + JSON.stringify(adv));
    await waitFor('Boolean(document.querySelector(\'input[aria-label="允许内网地址"]\'))', {
        label: "允许内网地址开关出现",
    });
    await sleep(250);
    const toggled = await browser.evaluate(`(() => {
        const el = document.querySelector('input[aria-label="允许内网地址"]');
        if (!el) return { ok: false };
        if (!el.checked) el.click();
        return { ok: true, checked: el.checked };
    })()`);
    if (!toggled?.ok) throw new Error("无法勾选允许内网地址");

    const test = await clickButton("测试连接并保存");
    if (!test?.ok) throw new Error("找不到「测试连接并保存」按钮：" + JSON.stringify(test));
    await waitText("连接成功，备份目录可用", 20000);
    check("WebDAV 测试连接并保存成功", true);

    // 等折叠成摘要（已配置）后点备份
    await sleep(400);
    const backup = await clickButton("备份到 WebDAV");
    if (!backup?.ok) throw new Error("找不到「备份到 WebDAV」按钮：" + JSON.stringify(backup));
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && dav.files.size === 0) await sleep(250);
    const puts = dav.requests.filter(r => r.startsWith("PUT "));
    check(
        "WebDAV 备份：mock 网盘收到备份文件",
        dav.files.size > 0 && puts.length > 0,
        `PUT ${puts.length} 次 / 文件 ${dav.files.size} 个`
    );
    check(
        "WebDAV 请求带 Basic 凭据",
        dav.authorizations.some(x => x === dav.expected)
    );

    const closed = await closeTopDialog();
    if (closed?.ok) await waitDialogClosed();
    await sleep(400);
}

// ---------------------------------------------------------------------------
// 4) AI（设置 → 测试连接 → 添加站点 AI 补全）
// ---------------------------------------------------------------------------
async function pickProvider(optionText) {
    const opened = await browser.evaluate(`(() => {
        const combos = Array.from(document.querySelectorAll('[role="combobox"]')).filter(el => el.getClientRects().length > 0);
        const hit = combos.find(el => /Workers AI|OpenAI 兼容/.test(el.textContent || "")) || combos[0];
        if (!hit) return { ok: false, count: combos.length };
        hit.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        hit.click();
        return { ok: true, text: (hit.textContent || "").trim() };
    })()`);
    if (!opened?.ok) throw new Error("找不到 AI 服务商下拉：" + JSON.stringify(opened));
    await waitFor('document.querySelectorAll(\'[role="option"]\').length > 0', { label: "AI 服务商选项" });
    const picked = await browser.evaluate(
        "(" +
            function (text) {
                const opts = Array.from(document.querySelectorAll('[role="option"]'));
                const hit = opts.find(o => (o.textContent || "").trim() === text);
                if (!hit) return { ok: false, opts: opts.map(o => (o.textContent || "").trim()) };
                hit.click();
                return { ok: true };
            }.toString() +
            ")(" +
            JSON.stringify(optionText) +
            ")",
    );
    if (!picked?.ok) throw new Error("选择 AI 服务商失败：" + JSON.stringify(picked));
    await sleep(350);
}

async function stepAi() {
    console.log("\n[4/14] AI（保存设置 → 测试连接 → 添加站点时 AI 补全）");
    await openSettingsPanel(
        "ai",
        '(document.body.innerText || "").includes("启用 AI 助手")',
        "AI 设置面板加载"
    );
    // 等配置读取完成（凭据按需取回，可能有一小段 loading）
    await waitFor('Boolean(document.querySelector(\'input[aria-label="启用 AI 助手"]\'))', {
        label: "AI 开关出现",
    });
    await sleep(400);
    const enabled = await browser.evaluate(`(() => {
        const el = document.querySelector('input[aria-label="启用 AI 助手"]');
        if (!el) return false;
        if (!el.checked) el.click();
        return true;
    })()`);
    if (!enabled) throw new Error("无法勾选启用 AI 助手");
    await sleep(250);

    await pickProvider("OpenAI 兼容接口");

    const ep = await setField("接口地址", AI_ENDPOINT);
    if (!ep.ok) throw new Error("找不到接口地址输入框");
    const key = await setField("API 密钥", AI_API_KEY);
    if (!key.ok) throw new Error("找不到 API 密钥输入框");
    const tm = await setField("文本模型（补全与整理用）", AI_TEXT_MODEL);
    if (!tm.ok) throw new Error("找不到文本模型输入框");
    const embBtn = await clickButton("嵌入模型（语义搜索用）");
    if (!embBtn?.ok) throw new Error("找不到展开嵌入模型按钮：" + JSON.stringify(embBtn));
    await waitFor('Boolean(document.querySelector(\'input[aria-label="嵌入模型"], label[for]\'))', { label: "嵌入模型字段" });
    await sleep(350);
    const em = await setField("嵌入模型", AI_EMBED_MODEL);
    if (!em.ok) throw new Error("找不到嵌入模型输入框");

    const saved = await clickButton("保存");
    if (!saved?.ok) throw new Error("找不到 AI 设置保存按钮：" + JSON.stringify(saved));
    // 保存成功的判据：/api/ai/status 变成 enabled 且没有 problem
    let status = null;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        const res = await api("GET", "ai/status");
        status = res.json;
        if (status && status.enabled && !status.problem) break;
        await sleep(250);
    }
    check(
        "AI 设置保存成功（/api/ai/status enabled 且无 problem）",
        !!status && status.enabled === true && !status.problem,
        status ? JSON.stringify({ provider: status.provider, textModel: status.textModel, problem: status.problem }) : "无响应"
    );

    // 测试连接（用当前表单里的配置真跑一次：mock 的 chat + embeddings 都通）
    await sleep(300);
    const testBtn = await clickAria("测试连接");
    if (!testBtn?.ok) throw new Error("找不到「测试连接」按钮：" + JSON.stringify(testBtn));
    await waitFor(
        '(() => { const t = document.body.innerText || ""; return t.includes("文本模型（补全 / 整理）：通") && t.includes("嵌入模型（语义搜索）：通"); })()',
        { timeoutMs: 30000, label: "AI 测试连接通过（文本 + 嵌入都通）" }
    );
    check("AI 测试连接通过（文本模型 + 嵌入模型）", true);

    // 关闭设置中心，打开添加站点弹窗，用 AI 补全回填
    const closed = await closeTopDialog();
    if (closed?.ok) await waitDialogClosed();
    await sleep(500);

    const menu = await clickAria("更多新增选项");
    if (!menu?.ok) throw new Error("找不到更多新增选项：" + JSON.stringify(menu));
    await waitFor(
        '[...document.querySelectorAll("[role=menuitem]")].some(el => (el.textContent || "").trim() === "新增网站")',
        { label: "新增网站菜单项" }
    );
    const addItem = await clickMenuItem("新增网站");
    if (!addItem?.ok) throw new Error("点击新增网站菜单失败：" + JSON.stringify(addItem));
    await waitFor(
        'Array.from(document.querySelectorAll("[role=dialog]")).some(d => (d.innerText || "").includes("站点URL"))',
        { label: "添加站点弹窗" }
    );
    const urlField = await setField("站点URL", "https://ai-e2e.example");
    if (!urlField.ok) throw new Error("找不到站点URL输入框");
    await sleep(300);
    // 等 AI 补全按钮可用（aiStatus 刷新后 ai.ready=true 才亮）
    await waitFor(`(() => {
        const btn = document.querySelector('[aria-label="AI 补全名称与简介"]');
        return !!btn && !btn.disabled;
    })()`, { timeoutMs: 10000, label: "AI 补全按钮可用" });
    const aiClick = await clickAria("AI 补全名称与简介");
    if (!aiClick?.ok) throw new Error("点击 AI 补全按钮失败：" + JSON.stringify(aiClick));
    const filled = await waitFor(
        'window.__nhE2E.fieldValue(null, "站点名称") === ' + JSON.stringify(AI_SITE_NAME),
        { timeoutMs: 20000, label: "AI 补全回填站点名称" }
    );
    const descValue = await fieldValue("站点描述");
    check(
        "添加站点时 AI 补全回填名称与描述",
        !!filled && String(descValue || "").includes("mock 模型"),
        `描述=${String(descValue || "").slice(0, 30)}`
    );
    const cancel = await clickButton("取消");
    if (!cancel?.ok) throw new Error("找不到添加站点弹窗的取消按钮：" + JSON.stringify(cancel));
    await waitDialogClosed();
    await sleep(500);
}

// ---------------------------------------------------------------------------
// 5) 密码保险库
// ---------------------------------------------------------------------------
async function stepVault() {
    console.log("\n[5/14] 密码保险库（建库 → 新增条目 → 密文核对 → 重开解锁 → 改主密码 → 恢复码重置 → 删除）");
    const open = await clickAria("打开密码保险库");
    if (!open?.ok) throw new Error("找不到「打开密码保险库」按钮：" + JSON.stringify(open));
    await waitFor(
        'Array.from(document.querySelectorAll("[role=dialog]")).some(d => (d.innerText || "").includes("密码保险库"))',
        { timeoutMs: 10000, label: "保险库弹窗打开" }
    );
    await waitFor(
        'Array.from(document.querySelectorAll("[role=dialog]")).some(d => (d.innerText || "").includes("创建保险库")) || Boolean(window.__nhE2E.findField(document, "主密码"))',
        { timeoutMs: 15000, label: "保险库状态探测完成" }
    );
    const initialText = await bodyText();
    let vaultPw = VAULT_PW;
    let vaultRecoveryCode = "";
    if (initialText.includes("创建保险库")) {
        // 首次使用：建库（先捕获只展示一次的恢复码，后面恢复码重置要用）
        const p1 = await setField("主密码（至少 8 位）", VAULT_PW);
        if (!p1.ok) throw new Error("找不到建库主密码输入框");
        const p2 = await setField("再输一次主密码", VAULT_PW);
        if (!p2.ok) throw new Error("找不到建库确认主密码输入框");
        const setup = await clickButton("创建保险库");
        if (!setup?.ok) throw new Error("找不到「创建保险库」按钮：" + JSON.stringify(setup));
        await waitFor('(document.body.innerText || "").includes("我已保存，进入保险库")', {
            timeoutMs: 25000,
            label: "建库完成并展示恢复码",
        });
        vaultRecoveryCode = await browser.evaluate(`(() => {
            const d = Array.from(document.querySelectorAll("[role=dialog]")).filter(x => x.getClientRects().length > 0).pop();
            const m = (d ? (d.innerText || "") : "").match(/[0-9A-F]{5}(?:-[0-9A-F]{5}){5,}/);
            return m ? m[0] : "";
        })()`);
        check(
            "保险库建库成功并展示一次性恢复码",
            /^[0-9A-F]{5}(?:-[0-9A-F]{5}){5,}$/.test(vaultRecoveryCode),
            vaultRecoveryCode ? `${vaultRecoveryCode.slice(0, 5)}…` : "未抓到恢复码"
        );
        const savedRecovery = await clickButton("我已保存，进入保险库");
        if (!savedRecovery?.ok) throw new Error("找不到「我已保存，进入保险库」按钮");
    } else {
        // 库已存在（重复运行场景）：输入主密码解锁
        const p = await setField("主密码", VAULT_PW);
        if (!p.ok) throw new Error("找不到解锁主密码输入框");
        const unlock = await clickButton("解锁");
        if (!unlock?.ok) throw new Error("找不到解锁按钮");
    }
    await waitFor('(document.body.innerText || "").includes("已解锁")', { timeoutMs: 25000, label: "保险库已解锁" });

    const add = await clickButton("新增条目");
    if (!add?.ok) throw new Error("找不到「新增条目」按钮：" + JSON.stringify(add));
    await waitFor('Boolean(document.querySelector(\'input[aria-label="标题"], label[for]\'))', { label: "条目表单" });
    const t = await setField("标题", VAULT_TITLE);
    if (!t.ok) throw new Error("找不到条目标题输入框");
    const u = await setField("用户名", VAULT_USER);
    if (!u.ok) throw new Error("找不到条目用户名输入框");
    const s = await setField("密码", VAULT_SECRET);
    if (!s.ok) throw new Error("找不到条目密码输入框");
    const save = await clickButton("保存");
    if (!save?.ok) throw new Error("找不到条目保存按钮：" + JSON.stringify(save));
    await waitFor("(document.body.innerText || '').includes(" + JSON.stringify(VAULT_TITLE) + ")", {
        timeoutMs: 10000,
        label: "保险库条目出现在列表",
    });
    check("保险库新增条目并显示在列表", true);

    // 服务端只存密文：API 响应里不能出现明文
    const entriesRes = await api("GET", "vault/entries");
    const entries = listOf(entriesRes.json, "entries");
    check(
        "服务端仅存密文（响应不含明文密码）",
        entriesRes.status < 400 && !entriesRes.text.includes(VAULT_SECRET) && entries.length >= 1 && entriesRes.text.includes("ciphertext"),
        `条目 ${entries.length} 个`
    );

    // 关闭并重开 → 必须重新解锁（DEK 只在内存）
    const closed = await closeTopDialog();
    if (!closed?.ok) throw new Error("找不到保险库弹窗关闭按钮");
    await waitDialogClosed();
    await sleep(400);
    const open2 = await clickAria("打开密码保险库");
    if (!open2?.ok) throw new Error("找不到「打开密码保险库」按钮");
    await waitFor(
        '(document.body.innerText || "").includes("解锁密码保险库") && Boolean(window.__nhE2E.findField(document, "主密码"))',
        { timeoutMs: 15000, label: "保险库重开后进入解锁态" }
    );
    const pw = await setField("主密码", vaultPw);
    if (!pw.ok) throw new Error("重开后找不到主密码输入框");
    const unlock = await clickButton("解锁");
    if (!unlock?.ok) throw new Error("重开后找不到解锁按钮");
    await waitFor('(document.body.innerText || "").includes("已解锁")', { timeoutMs: 25000, label: "重新解锁成功" });
    await waitText(VAULT_TITLE, 8000);
    check("关闭重开后解锁，条目仍在", true);

    // ---- 改主密码：旧主密码立即失效，新主密码可解锁且条目仍可解密 ----
    const changeBtn = await clickButton("修改主密码");
    if (!changeBtn?.ok) throw new Error("找不到「修改主密码」按钮：" + JSON.stringify(changeBtn));
    await waitFor('(document.body.innerText || "").includes("确认修改")', { label: "改主密码内联表单" });
    const np1 = await setField("新主密码（至少 8 位）", VAULT_PW2);
    if (!np1.ok) throw new Error("找不到新主密码输入框");
    const np2 = await setField("再输一次新主密码", VAULT_PW2);
    if (!np2.ok) throw new Error("找不到新主密码确认输入框");
    await sleep(250);
    const confirmCh = await clickButton("确认修改");
    if (!confirmCh?.ok) throw new Error("找不到「确认修改」按钮：" + JSON.stringify(confirmCh));
    await waitFor('!(document.body.innerText || "").includes("确认修改")', {
        timeoutMs: 15000,
        label: "主密码修改完成（表单收起）",
    });
    const lock1 = await clickButton("立即锁定");
    if (!lock1?.ok) throw new Error("找不到「立即锁定」按钮：" + JSON.stringify(lock1));
    await waitFor(
        '(document.body.innerText || "").includes("解锁密码保险库") && Boolean(window.__nhE2E.findField(document, "主密码"))',
        { timeoutMs: 10000, label: "锁定后回到解锁态" }
    );
    await setField("主密码", vaultPw);
    await clickButton("解锁");
    await waitFor('(document.body.innerText || "").includes("主密码不正确")', {
        timeoutMs: 15000,
        label: "旧主密码解锁被拒",
    });
    check("修改主密码后旧主密码不能再解锁", true);
    await setField("主密码", VAULT_PW2);
    const ok2 = await clickButton("解锁");
    if (!ok2?.ok) throw new Error("找不到解锁按钮");
    await waitFor('(document.body.innerText || "").includes("已解锁")', { timeoutMs: 25000, label: "新主密码解锁成功" });
    await waitText(VAULT_TITLE, 8000);
    check("新主密码解锁成功且已有条目仍可解密", true);
    vaultPw = VAULT_PW2;

    // ---- 恢复码重置：忘记主密码时用恢复码设新主密码并解锁 ----
    if (vaultRecoveryCode) {
        const lock2 = await clickButton("立即锁定");
        if (!lock2?.ok) throw new Error("找不到「立即锁定」按钮");
        await waitFor('(document.body.innerText || "").includes("解锁密码保险库")', { label: "再次锁定" });
        const r1 = await setField("恢复码", vaultRecoveryCode);
        if (!r1.ok) throw new Error("找不到恢复码输入框");
        const r2 = await setField("新主密码（至少 8 位）", VAULT_PW3);
        if (!r2.ok) throw new Error("找不到恢复码重置的新主密码输入框");
        await sleep(200);
        const rec = await clickButton("用恢复码重置并解锁");
        if (!rec?.ok) throw new Error("找不到「用恢复码重置并解锁」按钮：" + JSON.stringify(rec));
        await waitFor('(document.body.innerText || "").includes("已解锁")', {
            timeoutMs: 25000,
            label: "恢复码重置并解锁成功",
        });
        await waitText(VAULT_TITLE, 8000);
        check("恢复码重置主密码成功且条目仍可解密", true);

        // 重置后：上一枚主密码失效，恢复码设的新主密码可解锁
        const lock3 = await clickButton("立即锁定");
        if (!lock3?.ok) throw new Error("找不到「立即锁定」按钮");
        await waitFor('(document.body.innerText || "").includes("解锁密码保险库")', { label: "重置后锁定" });
        await setField("主密码", vaultPw);
        await clickButton("解锁");
        await waitFor('(document.body.innerText || "").includes("主密码不正确")', {
            timeoutMs: 15000,
            label: "重置后旧主密码被拒",
        });
        await setField("主密码", VAULT_PW3);
        const ok3 = await clickButton("解锁");
        if (!ok3?.ok) throw new Error("找不到解锁按钮");
        await waitFor('(document.body.innerText || "").includes("已解锁")', { timeoutMs: 25000, label: "恢复码新主密码解锁成功" });
        await waitText(VAULT_TITLE, 8000);
        check("恢复码重置后新主密码可解锁、旧主密码失效", true);
        vaultPw = VAULT_PW3;
    } else {
        check("恢复码重置主密码（恢复码缺失，跳过）", false, "未捕获建库恢复码");
    }

    // 删除条目并核对服务端清零
    const del = await clickAria("删除");
    if (!del?.ok) throw new Error("找不到条目删除按钮：" + JSON.stringify(del));
    let entriesLeft = -1;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
        const res = await api("GET", "vault/entries");
        entriesLeft = listOf(res.json, "entries").length;
        if (entriesLeft === 0) break;
        await sleep(250);
    }
    check("保险库删除条目（服务端条目清零）", entriesLeft === 0, `剩余 ${entriesLeft}`);
    const closed2 = await closeTopDialog();
    if (closed2?.ok) await waitDialogClosed();
    await sleep(500);
}

// ---------------------------------------------------------------------------
// 6) 跨组拖拽（真实指针）
// ---------------------------------------------------------------------------
async function readOrder() {
    return browser.evaluate(`(() => [...document.querySelectorAll("[data-group-anchor]")].map(g => ({
        group: Number(g.dataset.groupAnchor),
        sites: [...g.querySelectorAll("[data-site-id]")].map(el => Number(el.dataset.siteId)),
    })))()`);
}

async function centerOf(selector) {
    const exists = await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (!exists) throw new Error(`找不到元素：${selector}`);
    await browser.evaluate(
        `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center", inline: "center" })`
    );
    await sleep(250);
    const point = await browser.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!point || point.w <= 0 || point.h <= 0) throw new Error(`元素没有可见尺寸：${selector}`);
    return point;
}

async function dragCard(fromId, toId) {
    const from = await centerOf(`[data-site-id="${fromId}"]`);
    const to = await centerOf(`[data-site-id="${toId}"]`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y, button: "none" });
    await browser.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: from.x,
        y: from.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
    });
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await browser.send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: from.x + (to.x - from.x) * t,
            y: from.y + (to.y - from.y) * t,
            button: "left",
            buttons: 1,
        });
        await sleep(18);
    }
    await sleep(150);
    await browser.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: to.x,
        y: to.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
    });
    await sleep(500);
}

async function stepDnd() {
    console.log("\n[6/14] 跨组拖拽（真实指针 → 保存 → 刷新后归属保持）");
    await goto("/", { readyExpr: HOME_READY, label: "返回首页" });
    await waitFor('document.querySelectorAll("[data-group-anchor]").length >= 2', { label: "两个分组" });
    await waitFor('document.querySelectorAll("[data-site-id]").length >= 3', { label: "三张站点卡片" });
    await sleep(600);

    const groups = listOf((await api("GET", "groups")).json, "groups");
    const gA = groups.find(g => g.name === GROUP_A);
    const gB = groups.find(g => g.name === GROUP_B);
    if (!gA || !gB) throw new Error("找不到回归分组（API）");

    const initial = await readOrder();
    const bBefore = initial.find(x => x.group === gB.id)?.sites ?? [];
    const aBefore = initial.find(x => x.group === gA.id)?.sites ?? [];
    check("拖拽前：A 两张卡片 / B 一张卡片", aBefore.length === 2 && bBefore.length === 1, JSON.stringify(initial));

    // 进入站点排序模式：第一个分组的更多菜单 → 排序
    const menu = await browser.evaluate(`(() => {
        const btn = document.querySelector('[aria-label="更多分组操作"]');
        if (!btn) return false;
        btn.click();
        return true;
    })()`);
    if (!menu) throw new Error("找不到更多分组操作按钮");
    await sleep(350);
    const sortItem = await clickMenuItem("排序");
    if (!sortItem?.ok) throw new Error("找不到排序菜单项：" + JSON.stringify(sortItem));
    await waitText("取消编辑", 8000);
    await sleep(350);

    // A 组第一张卡拖到 B 组第一张卡
    const moving = aBefore[0];
    const target = bBefore[0];
    await dragCard(moving, target);
    let afterDrag = await readOrder();
    let bSites = afterDrag.find(x => x.group === gB.id)?.sites ?? [];
    if (!bSites.includes(moving)) {
        // 重试一次（第一次可能落在卡片边缘/未激活）
        await sleep(300);
        await dragCard(moving, target);
        afterDrag = await readOrder();
        bSites = afterDrag.find(x => x.group === gB.id)?.sites ?? [];
    }
    check("跨组拖拽：站点归属 B 分组", bSites.includes(moving), `B=${JSON.stringify(bSites)}`);

    const save = await clickButton("保存");
    if (!save?.ok) throw new Error("找不到排序保存按钮：" + JSON.stringify(save));
    await waitFor('!(document.body.innerText || "").includes("取消编辑")', {
        timeoutMs: 10000,
        label: "保存后退出排序模式",
    });
    await sleep(600);

    // 刷新页面核对持久化
    await goto("/", { readyExpr: HOME_READY, label: "保存后刷新首页" });
    await waitFor('document.querySelectorAll("[data-site-id]").length >= 3', { label: "刷新后卡片挂载" });
    await sleep(600);
    const persisted = await readOrder();
    const bAfter = persisted.find(x => x.group === gB.id)?.sites ?? [];
    check("刷新后跨组结果持久化", bAfter.includes(moving), `B=${JSON.stringify(bAfter)}`);
}

// ---------------------------------------------------------------------------
// 7) 回收站（删除站点 → 还原 / 清空）
// ---------------------------------------------------------------------------
async function deleteSiteThroughUi(name) {
    await openSiteSettings(name);
    const del = await clickButton("删除");
    if (!del?.ok) throw new Error(`找不到「${name}」网站设置里的「删除」按钮：` + JSON.stringify(del));
    await waitFor(`(document.body.innerText || "").includes("删除这个网站？")`, { label: "删除站点确认弹窗" });
    const confirmed = await clickButtonInDialog("删除这个网站？", "删除");
    if (!confirmed?.ok) throw new Error("确认删除站点失败：" + JSON.stringify(confirmed));
    await waitFor(
        `!Array.from(document.querySelectorAll("[data-site-id]")).some(c => (c.innerText || "").includes(${JSON.stringify(name)}))`,
        { timeoutMs: 10000, label: "删除后卡片消失" }
    );
    await sleep(350);
}

async function openRecycleSection() {
    await openSettingsPanel(
        "config-data",
        `(document.body.innerText || "").includes("回收站") || (document.body.innerText || "").includes("数据与维护")`,
        "数据与维护面板加载"
    );
    const tab = await clickTab("清理");
    if (!tab?.ok) throw new Error("找不到「清理」页签：" + JSON.stringify(tab));
    await waitFor(
        `Boolean([...document.querySelectorAll("[role=dialog]")].find(d => d.getClientRects().length > 0 && (d.innerText || "").includes("回收站")))`,
        { timeoutMs: 15000, label: "回收站小节" }
    );
    await sleep(400);
}

async function stepRecycle() {
    console.log("\n[7/14] 回收站（删除站点 → 还原 / 清空回收站）");

    // ---- 还原链路 ----
    await addSiteInGroup(GROUP_A, RECYCLE_SITE_RESTORE, "https://recycle-restore.example");
    await deleteSiteThroughUi(RECYCLE_SITE_RESTORE);
    let sites = listOf((await api("GET", "sites")).json, "sites");
    let recycle = listOf((await api("GET", "recycle")).json, "items");
    check(
        "删除站点进入回收站（站点列表消失 + 回收站出现该条目）",
        !sites.some(s => s.name === RECYCLE_SITE_RESTORE) &&
            recycle.some(r => String(r.name || "").includes(RECYCLE_SITE_RESTORE)),
        `recycle=${recycle.length}`
    );

    await openRecycleSection();
    await waitFor(
        `(document.body.innerText || "").includes(${JSON.stringify(RECYCLE_SITE_RESTORE)})`,
        { timeoutMs: 15000, label: "回收站列出被删站点" }
    );
    const restored = await browser.evaluate(`(() => {
        const norm = s => (s || "").replace(/\\s+/g, " ").trim();
        const row = Array.from(document.querySelectorAll("[role=dialog] li")).find(li =>
            norm(li.innerText || "").includes(${JSON.stringify(RECYCLE_SITE_RESTORE)})
        );
        const btn = row && Array.from(row.querySelectorAll("button")).find(b => norm(b.textContent) === "还原");
        if (!btn) return { ok: false, rows: Array.from(document.querySelectorAll("[role=dialog] li")).length };
        btn.click();
        return { ok: true };
    })()`);
    if (!restored?.ok) throw new Error("回收站里找不到目标站点的「还原」按钮：" + JSON.stringify(restored));
    await sleep(500);
    await waitFor(
        `!Array.from(document.querySelectorAll("[role=dialog]")).some(d => (d.getClientRects().length > 0 && (d.innerText || "").includes(${JSON.stringify(RECYCLE_SITE_RESTORE)})))`,
        { timeoutMs: 10000, label: "还原后条目从回收站消失" }
    );
    sites = listOf((await api("GET", "sites")).json, "sites");
    recycle = listOf((await api("GET", "recycle")).json, "items");
    check(
        "回收站还原站点（重新出现在站点列表、回收站条目消失）",
        sites.some(s => s.name === RECYCLE_SITE_RESTORE) &&
            !recycle.some(r => String(r.name || "").includes(RECYCLE_SITE_RESTORE))
    );

    // ---- 清空回收站 ----
    const closed = await closeTopDialog();
    if (closed?.ok) await waitDialogClosed();
    await sleep(300);
    await addSiteInGroup(GROUP_A, RECYCLE_SITE_CLEAR_A, "https://recycle-clear-a.example");
    await addSiteInGroup(GROUP_A, RECYCLE_SITE_CLEAR_B, "https://recycle-clear-b.example");
    await deleteSiteThroughUi(RECYCLE_SITE_CLEAR_A);
    await deleteSiteThroughUi(RECYCLE_SITE_CLEAR_B);
    recycle = listOf((await api("GET", "recycle")).json, "items");
    check(
        "两个待清空站点进入回收站",
        recycle.some(r => String(r.name || "").includes(RECYCLE_SITE_CLEAR_A)) &&
            recycle.some(r => String(r.name || "").includes(RECYCLE_SITE_CLEAR_B))
    );

    await openRecycleSection();
    await waitFor(
        `(document.body.innerText || "").includes(${JSON.stringify(RECYCLE_SITE_CLEAR_A)}) && (document.body.innerText || "").includes(${JSON.stringify(RECYCLE_SITE_CLEAR_B)})`,
        { timeoutMs: 15000, label: "回收站列出两个待清空站点" }
    );
    const clearBtn = await clickButton("清空回收站");
    if (!clearBtn?.ok) throw new Error("找不到「清空回收站」按钮：" + JSON.stringify(clearBtn));
    await waitFor(`(document.body.innerText || "").includes("将永久删除回收站里的全部条目")`, {
        label: "清空回收站确认弹窗",
    });
    const clearConfirm = await clickButtonInDialog("清空回收站", "清空");
    if (!clearConfirm?.ok) throw new Error("找不到清空确认按钮：" + JSON.stringify(clearConfirm));
    await waitFor(
        `(document.body.innerText || "").includes("已清空回收站") || (document.body.innerText || "").includes("回收站是空的")`,
        { timeoutMs: 10000, label: "清空回收站完成" }
    );
    await sleep(400);
    recycle = listOf((await api("GET", "recycle")).json, "items");
    sites = listOf((await api("GET", "sites")).json, "sites");
    check(
        "清空回收站：回收站条目清空且站点不再恢复",
        recycle.length === 0 &&
            !sites.some(s => [RECYCLE_SITE_CLEAR_A, RECYCLE_SITE_CLEAR_B].includes(s.name)),
        `recycle=${recycle.length}`
    );
    const closed2 = await closeTopDialog();
    if (closed2?.ok) await waitDialogClosed();
    await sleep(350);
}

// ---------------------------------------------------------------------------
// 8) 书签导入（恢复 / 导入页 → 书签 HTML → 预览 → 提交）
// ---------------------------------------------------------------------------
async function stepBookmarkImport() {
    console.log("\n[8/14] 书签导入（恢复 / 导入页 → 书签 HTML → 新增/重复预览 → 提交）");
    await openSettingsPanel(
        "backup",
        `(document.body.innerText || "").includes("下载备份文件") || (document.body.innerText || "").includes("恢复 / 导入")`,
        "备份与恢复面板加载"
    );
    const tab = await clickTab("恢复 / 导入");
    if (!tab?.ok) throw new Error("找不到「恢复 / 导入」页签：" + JSON.stringify(tab));
    await waitFor(
        `Boolean([...document.querySelectorAll("button")].find(b => (b.textContent || "").includes("导入浏览器书签")))`,
        { label: "恢复 / 导入页" }
    );
    const openImport = await clickButton("导入浏览器书签", { contains: true });
    if (!openImport?.ok) throw new Error("找不到「导入浏览器书签」按钮：" + JSON.stringify(openImport));
    await waitFor(
        `Array.from(document.querySelectorAll('[role=dialog]')).some(d => d.getClientRects().length > 0 && (d.innerText || "").includes("在浏览器书签管理器里选"))`,
        { timeoutMs: 15000, label: "书签导入弹窗" }
    );

    const bookmarkHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000">${BOOKMARK_GROUP}</H3>
    <DL><p>
        <DT><A HREF="https://bookmark-a.example/">书签甲</A>
        <DT><A HREF="https://bookmark-b.example/">书签乙</A>
        <DT><A HREF="${SITE_URL_1}">已存在站点</A>
    </DL><p>
</DL><p>`;
    const picked = await setInputFileInDialog("在浏览器书签管理器里选", {
        name: "bookmarks-e2e.html",
        mime: "text/html",
        content: bookmarkHtml,
    });
    if (!picked?.ok) throw new Error("书签文件选择失败：" + JSON.stringify(picked));
    await waitFor(`(document.body.innerText || "").includes("共 3 条链接")`, {
        timeoutMs: 10000,
        label: "书签导入预览统计",
    });
    const previewText = await browser.evaluate(`(() => {
        const d = Array.from(document.querySelectorAll("[role=dialog]")).filter(x => x.getClientRects().length > 0).pop();
        return d ? (d.innerText || "") : "";
    })()`);
    const importBtnState = await browser.evaluate(`(() => {
        const dlg = Array.from(document.querySelectorAll("[role=dialog]")).filter(x => x.getClientRects().length > 0)
            .find(x => (x.innerText || "").includes("在浏览器书签管理器里选"));
        const btn = dlg && Array.from(dlg.querySelectorAll("button")).find(b => (b.textContent || "").trim() === "导入 2 个");
        return { ok: !!btn && !btn.disabled };
    })()`);
    check(
        "书签导入预览：新增 2 / 重复 1，分组文件夹可见，提交按钮只计 2 个",
        previewText.includes("新增 2") &&
            previewText.includes("重复 1") &&
            previewText.includes(BOOKMARK_GROUP) &&
            !!importBtnState?.ok,
        importBtnState?.ok ? "" : JSON.stringify(importBtnState)
    );
    const groupsBefore = listOf((await api("GET", "groups")).json, "groups");
    check("预览阶段尚未写库（分组列表还没有书签文件夹）", !groupsBefore.some(g => g.name === BOOKMARK_GROUP));

    const importBtn = await clickButton("导入 2 个");
    if (!importBtn?.ok) throw new Error("找不到书签导入提交按钮：" + JSON.stringify(importBtn));
    await waitFor(
        `!Array.from(document.querySelectorAll("[role=dialog]")).some(d => d.getClientRects().length > 0 && (d.innerText || "").includes("在浏览器书签管理器里选"))`,
        { timeoutMs: 15000, label: "书签导入完成并关闭弹窗" }
    );
    await sleep(500);
    const groups = listOf((await api("GET", "groups")).json, "groups");
    const importedGroup = groups.find(g => g.name === BOOKMARK_GROUP);
    const sites = listOf((await api("GET", "sites")).json, "sites");
    const importedSites = sites
        .filter(s => importedGroup && Number(s.group_id) === Number(importedGroup.id))
        .map(s => s.name);
    check(
        "书签导入提交成功（新建分组 + 2 条站点，重复链接未重复建）",
        !!importedGroup &&
            importedSites.includes("书签甲") &&
            importedSites.includes("书签乙") &&
            importedSites.length === 2,
        importedGroup ? `group=${importedGroup.id} sites=${importedSites.length}` : "未建分组"
    );
    const closed = await closeTopDialog();
    if (closed?.ok) await waitDialogClosed();
    await sleep(350);
}

// ---------------------------------------------------------------------------
// 9) 备份导出与恢复（本地下载 → 删除站点 → 恢复预览合并导入）
// ---------------------------------------------------------------------------
async function stepBackupRestore() {
    console.log("\n[9/14] 备份导出与恢复（下载本地备份 → 删除站点 → 恢复预览合并导入）");
    await addSiteInGroup(GROUP_A, BACKUP_SITE, "https://backup-restore.example");
    await openSettingsPanel(
        "backup",
        `(document.body.innerText || "").includes("下载备份文件") || (document.body.innerText || "").includes("恢复 / 导入")`,
        "备份与恢复面板加载"
    );
    const tab = await clickTab("备份");
    if (!tab?.ok) throw new Error("找不到「备份」页签：" + JSON.stringify(tab));
    await waitFor(
        `Boolean([...document.querySelectorAll("button")].find(b => (b.textContent || "").trim() === "下载备份文件"))`,
        { label: "备份页就绪" }
    );
    const beforeFiles = new Set(fs.existsSync(downloadsDir) ? fs.readdirSync(downloadsDir) : []);
    const dlBtn = await clickButton("下载备份文件");
    if (!dlBtn?.ok) throw new Error("找不到「下载备份文件」按钮：" + JSON.stringify(dlBtn));
    await waitText("备份文件已开始下载", 10000);
    let backupPath = "";
    let backupRaw = "";
    let backupJson = null;
    const dlDeadline = Date.now() + 10000;
    while (Date.now() < dlDeadline && !backupJson) {
        const files = fs.existsSync(downloadsDir) ? fs.readdirSync(downloadsDir) : [];
        const hit = files.find(
            f => !beforeFiles.has(f) && f.endsWith(".json") && !f.startsWith("navihive-recovery-key-")
        );
        if (hit) {
            backupPath = path.join(downloadsDir, hit);
            try {
                const raw = fs.readFileSync(backupPath, "utf8");
                const parsed = JSON.parse(raw);
                if (raw.includes(BACKUP_SITE) && raw.includes(GROUP_A)) {
                    backupRaw = raw;
                    backupJson = parsed;
                }
            } catch {
                // 文件可能还没写完：下一轮再读
            }
        }
        if (!backupJson) await sleep(200);
    }
    check(
        "本地备份文件下载成功且包含分组/站点",
        !!backupJson &&
            Array.isArray(backupJson.groups) &&
            Array.isArray(backupJson.sites) &&
            backupJson.sites.some(s => s.name === BACKUP_SITE),
        backupPath ? path.basename(backupPath) : "未找到下载文件"
    );
    if (!backupJson) throw new Error("备份文件没生成或不是合法 JSON，无法继续恢复验证");

    const closed = await closeTopDialog();
    if (closed?.ok) await waitDialogClosed();
    await sleep(300);

    // 备份后删掉临时站点，制造「本地缺失、备份里有」的差异供恢复预览识别
    await deleteSiteThroughUi(BACKUP_SITE);
    const sitesAfterDelete = listOf((await api("GET", "sites")).json, "sites");
    check("备份后删除站点（本地站点列表已无该站点）", !sitesAfterDelete.some(s => s.name === BACKUP_SITE));

    await openSettingsPanel(
        "backup",
        `(document.body.innerText || "").includes("下载备份文件") || (document.body.innerText || "").includes("恢复 / 导入")`,
        "备份与恢复面板加载"
    );
    const tab2 = await clickTab("恢复 / 导入");
    if (!tab2?.ok) throw new Error("找不到「恢复 / 导入」页签：" + JSON.stringify(tab2));
    await waitFor(
        `Boolean([...document.querySelectorAll("button")].find(b => (b.textContent || "").trim() === "开始恢复"))`,
        { label: "恢复页就绪" }
    );
    const fileName = path.basename(backupPath);
    const picked = await setInputFileInDialog("从本地文件恢复", {
        name: fileName,
        mime: "application/json",
        content: backupRaw,
    });
    if (!picked?.ok) throw new Error("备份文件选择失败：" + JSON.stringify(picked));
    await waitFor(
        `(document.body.innerText || "").includes(${JSON.stringify("已选择：" + fileName)})`,
        { timeoutMs: 10000, label: "备份文件已选中并解析" }
    );
    await waitFor(
        `(() => { const b = [...document.querySelectorAll("button")].find(x => (x.textContent || "").trim() === "开始恢复"); return !!b && !b.disabled; })()`,
        { timeoutMs: 10000, label: "开始恢复按钮可用" }
    );
    const startRestore = await clickButton("开始恢复");
    if (!startRestore?.ok) throw new Error("找不到可用的「开始恢复」按钮：" + JSON.stringify(startRestore));
    await waitFor(
        `Array.from(document.querySelectorAll("[role=dialog]")).some(d => d.getClientRects().length > 0 && (d.innerText || "").includes("增量合并"))`,
        { timeoutMs: 15000, label: "导入预览弹窗" }
    );
    const previewText = await browser.evaluate(`(() => {
        const d = Array.from(document.querySelectorAll("[role=dialog]")).filter(x => x.getClientRects().length > 0)
            .reverse()
            .find(x => (x.innerText || "").includes("增量合并"));
        return d ? (d.innerText || "") : "";
    })()`);
    check(
        "恢复预览：增量合并并识别新增 1 张卡片",
        previewText.includes("增量合并") && previewText.includes("新增 1"),
        previewText.includes("新增 1") ? "" : previewText.replace(/\s+/g, " ").slice(0, 120)
    );
    const confirmInfo = await browser.evaluate(`(() => {
        const dlg = Array.from(document.querySelectorAll("[role=dialog]")).filter(x => x.getClientRects().length > 0)
            .find(x => (x.innerText || "").includes("增量合并"));
        if (!dlg) return { ok: false, reason: "no-dialog" };
        const btn = Array.from(dlg.querySelectorAll("button")).find(
            b => !b.disabled && /^导入\\s+\\d+\\s*\\/\\s*\\d+\\s*项$/.test((b.textContent || "").replace(/\\s+/g, " ").trim())
        );
        if (!btn) return { ok: false, buttons: Array.from(dlg.querySelectorAll("button")).map(b => (b.textContent || "").trim()) };
        const text = (btn.textContent || "").replace(/\\s+/g, " ").trim();
        btn.click();
        return { ok: true, text };
    })()`);
    if (!confirmInfo?.ok) throw new Error("找不到导入预览确认按钮：" + JSON.stringify(confirmInfo));
    await waitFor(
        `(document.body.innerText || "").includes("导入完成：") || (document.body.innerText || "").includes("已从本地备份恢复数据")`,
        { timeoutMs: 20000, label: "恢复完成提示" }
    );
    await waitFor(
        `!Array.from(document.querySelectorAll("[role=dialog]")).some(d => d.getClientRects().length > 0 && (d.innerText || "").includes("增量合并"))`,
        { timeoutMs: 10000, label: "导入预览关闭" }
    );
    await sleep(500);
    const sitesAfterRestore = listOf((await api("GET", "sites")).json, "sites");
    const groupsAfterRestore = listOf((await api("GET", "groups")).json, "groups");
    const restoredSites = sitesAfterRestore.filter(s => s.name === BACKUP_SITE);
    const restoredGroup =
        groupsAfterRestore.find(g => Number(g.id) === Number(restoredSites[0]?.group_id)) || null;
    check(
        "合并恢复后站点重新落库且不产生重复",
        restoredSites.length === 1 &&
            !!restoredGroup &&
            restoredGroup.name === GROUP_A,
        `count=${restoredSites.length} gid=${restoredSites[0]?.group_id} group=${restoredGroup?.name}`
    );
    const closed2 = await closeTopDialog();
    if (closed2?.ok) await waitDialogClosed();
    await sleep(350);
}

// ---------------------------------------------------------------------------
// 10) 记事本深水区（版本历史 / 附件 / 只读分享 / 回收站）
// ---------------------------------------------------------------------------
async function ctrlSAndWaitSaved() {
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        modifiers: 2,
        key: "s",
        code: "KeyS",
        windowsVirtualKeyCode: 83,
    });
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        modifiers: 2,
        key: "s",
        code: "KeyS",
        windowsVirtualKeyCode: 83,
    });
    await waitFor(
        `(() => { const d = document.querySelector("[data-save-dot]"); return d && d.getAttribute("data-save-dot") === "saved" && d.getAttribute("data-dirty") === "0"; })()`,
        { timeoutMs: 15000, label: "笔记保存完成（data-save-dot=saved）" }
    );
}

async function getNoteByTitle(title) {
    const notes = listOf((await api("GET", "notes")).json, "notes");
    const hit = notes.find(n => n.title === title);
    if (!hit) return null;
    const full = (await api("GET", "notes/" + hit.id)).json;
    return full?.data ?? full?.note ?? full;
}

async function waitNoteContent(title, predicate, { timeoutMs = 10000, label = "笔记内容落库" } = {}) {
    const deadline = Date.now() + timeoutMs;
    let note = null;
    while (Date.now() < deadline) {
        note = await getNoteByTitle(title);
        if (note && predicate(String(note.content || ""))) return note;
        await sleep(300);
    }
    return null;
}

async function createNoteViaUi(title, body) {
    const created = await clickAria("新建笔记");
    if (!created?.ok) throw new Error("找不到「新建笔记」按钮：" + JSON.stringify(created));
    await waitFor(`Boolean(document.querySelector('[data-template="blank"]'))`, { label: "新建笔记模板菜单" });
    await browser.evaluate(`document.querySelector('[data-template="blank"]').click()`);
    await waitFor(`Boolean(document.querySelector('[aria-label="笔记标题"]'))`, {
        timeoutMs: 15000,
        label: "笔记编辑器打开",
    });
    const t = await setField("笔记标题", title);
    if (!t.ok) throw new Error("找不到笔记标题输入框");
    const focused = await browser.evaluate(`(() => {
        const el = document.querySelector(".cm-content");
        if (!el) return false;
        el.focus();
        return true;
    })()`);
    if (!focused) throw new Error("编辑器正文区（.cm-content）没挂载");
    await sleep(300);
    await browser.send("Input.insertText", { text: body });
    await sleep(400);
    await ctrlSAndWaitSaved();
    return waitNoteContent(title, content => content.includes(body), { label: "新笔记正文落库" });
}

async function openNotesRow(title) {
    return browser.evaluate(
        "(" +
            function (title) {
                const row = Array.from(document.querySelectorAll("[data-note-id]")).find(el =>
                    (el.innerText || "").includes(title)
                );
                if (!row) return false;
                row.click();
                return true;
            }.toString() +
            ")(" +
            JSON.stringify(title) +
            ")"
    );
}

async function deleteNoteRowViaMenu(title) {
    const rowOp = await clickAria(`${title} 的操作`);
    if (!rowOp?.ok) throw new Error(`找不到「${title}」行操作按钮：` + JSON.stringify(rowOp));
    await waitFor(`Boolean(document.querySelector('[data-row-op="delete"]'))`, { label: "笔记行菜单删除项" });
    await browser.evaluate(`document.querySelector('[data-row-op="delete"]').click()`);
    await waitFor(
        `!Array.from(document.querySelectorAll("[data-note-id]")).some(el => (el.innerText || "").includes(${JSON.stringify(title)}))`,
        { timeoutMs: 10000, label: `「${title}」从列表消失` }
    );
    await sleep(300);
}

async function stepNotesDeep() {
    console.log("\n[10/14] 记事本深水区（版本历史恢复 / 附件上传删除 / 只读分享 / 回收站还原与彻底删除）");
    await openNotes();

    // ---- A. 新建深水区笔记：v1 保存 → 改到 v2 保存 ----
    const created = await createNoteViaUi(DEEP_NOTE_TITLE, DEEP_NOTE_BODY_V1);
    if (!created) throw new Error("深水区笔记新建失败");
    const noteId = created.id;
    check("深水区笔记创建并保存第一版", !!noteId, `id=${noteId}`);

    // 编辑成第二版：全选 → 输入 → Ctrl+S（改动前内容会被服务端留档成历史版本）
    await browser.evaluate(`(() => { const el = document.querySelector(".cm-content"); if (!el) return false; el.focus(); return true; })()`);
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        modifiers: 2,
        key: "a",
        code: "KeyA",
        windowsVirtualKeyCode: 65,
    });
    await browser.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        modifiers: 2,
        key: "a",
        code: "KeyA",
        windowsVirtualKeyCode: 65,
    });
    await sleep(200);
    await browser.send("Input.insertText", { text: DEEP_NOTE_BODY_V2 });
    await sleep(400);
    await ctrlSAndWaitSaved();
    const savedV2 = await waitNoteContent(DEEP_NOTE_TITLE, content => content.includes(DEEP_NOTE_BODY_V2), {
        label: "第二版正文落库",
    });
    check("深水区笔记保存第二版", !!savedV2 && !String(savedV2.content || "").includes(DEEP_NOTE_BODY_V1));

    const revisionsRes = await api("GET", `notes/${noteId}/revisions`);
    const revisionsBefore = listOf(revisionsRes.json, "revisions");
    check("改动正文后服务端自动留档历史版本", revisionsBefore.length >= 1, `版本 ${revisionsBefore.length} 个`);

    // 找出正文是第一版的那条历史快照（最早的快照可能是刚建笔记时的空白草稿）
    let targetRevisionId = null;
    for (const rev of revisionsBefore) {
        const detailRes = await api("GET", `notes/${noteId}/revisions/${rev.id}`);
        const detail = detailRes.json?.data ?? detailRes.json?.revision ?? detailRes.json;
        if (String(detail?.content ?? "").includes(DEEP_NOTE_BODY_V1)) {
            targetRevisionId = rev.id;
            break;
        }
    }
    if (targetRevisionId === null) throw new Error("历史版本里没找到包含第一版正文的快照");

    // ---- B. 版本历史：选旧版本 → 预览 diff → 恢复此版本 ----
    const revBtnInfo = await browser.evaluate(`(() => {
        const btn = document.querySelector('[data-tool="revisions"]');
        if (!btn) return { ok: false, reason: "not-found" };
        const info = { ok: true, disabled: !!btn.disabled, rects: btn.getClientRects().length };
        if (!btn.disabled) btn.click();
        return info;
    })()`);
    if (!revBtnInfo?.ok || revBtnInfo.disabled) {
        throw new Error("无法点击「版本历史」按钮：" + JSON.stringify(revBtnInfo));
    }
    await waitFor(`Boolean(document.querySelector("[data-version-history]"))`, {
        timeoutMs: 15000,
        label: "版本历史弹窗",
    });
    await waitFor(`document.querySelectorAll("[data-version-item]").length >= 1`, {
        timeoutMs: 10000,
        label: "历史版本列表加载",
    });
    const pickedRev = await browser.evaluate(`(() => {
        const el = document.querySelector('[data-version-item="${targetRevisionId}"]');
        if (!el) return { ok: false, items: Array.from(document.querySelectorAll("[data-version-item]")).map(x => x.getAttribute("data-version-item")) };
        el.click();
        return { ok: true };
    })()`);
    if (!pickedRev?.ok) throw new Error("历史版本列表里没找到目标快照：" + JSON.stringify(pickedRev));
    await waitFor(`Boolean(document.querySelector("[data-diff-summary]"))`, { label: "版本差异预览" });
    const restoreVersion = await clickButton("恢复此版本");
    if (!restoreVersion?.ok) throw new Error("找不到「恢复此版本」按钮：" + JSON.stringify(restoreVersion));
    await waitFor(
        `!(document.querySelector("[data-version-history]") && document.querySelector("[data-version-history]").getClientRects().length > 0)`,
        { timeoutMs: 15000, label: "恢复版本后弹窗关闭" }
    );
    const restoredNote = await waitNoteContent(DEEP_NOTE_TITLE, content => content.includes(DEEP_NOTE_BODY_V1), {
        label: "恢复旧版本后正文落库",
    });
    const revisionsAfter = listOf((await api("GET", `notes/${noteId}/revisions`)).json, "revisions");
    check(
        "版本历史恢复成功（正文回到旧版 + 当前版已追加为新快照）",
        !!restoredNote && !String(restoredNote.content || "").includes(DEEP_NOTE_BODY_V2) && revisionsAfter.length >= 2,
        `版本 ${revisionsAfter.length} 个`
    );

    // ---- C. 附件：工具栏上传 txt → 正文插入链接并落库 → 附件管理器删除 ----
    await browser.evaluate(`(() => { const el = document.querySelector(".cm-content"); if (!el) return false; el.focus(); return true; })()`);
    await sleep(200);
    const attachPicked = await setInputFile('[data-attach-input="1"]', {
        name: ATTACH_NAME,
        mime: "text/plain",
        content: ATTACH_CONTENT,
    });
    if (!attachPicked?.ok) throw new Error("找不到添加附件文件框：" + JSON.stringify(attachPicked));
    let attachments = [];
    const attDeadline = Date.now() + 12000;
    while (Date.now() < attDeadline) {
        const list = (await api("GET", "notes/attachments/list")).json;
        attachments = Array.isArray(list) ? list : listOf(list, "attachments");
        if (attachments.some(a => a.filename === ATTACH_NAME)) break;
        await sleep(250);
    }
    const uploaded = attachments.find(a => a.filename === ATTACH_NAME);
    check("附件上传成功（附件列表出现该文件）", !!uploaded, uploaded ? `id=${uploaded.id}` : "");
    if (!uploaded) throw new Error("附件上传后列表里没有该文件");
    await waitFor(
        `(document.querySelector(".cm-content")?.innerText || document.querySelector(".cm-content")?.textContent || "").includes(${JSON.stringify(ATTACH_NAME)})`,
        { timeoutMs: 10000, label: "正文插入附件链接" }
    );
    await ctrlSAndWaitSaved();
    const savedWithAttach = await waitNoteContent(
        DEEP_NOTE_TITLE,
        content => content.includes(ATTACH_NAME) && content.includes("/api/notes/attachments/"),
        { label: "附件链接落库" }
    );
    const attContentRes = await api("GET", `notes/attachments/${uploaded.id}`);
    check(
        "附件正文可读取且笔记正文已保存附件链接",
        !!savedWithAttach && attContentRes.status < 400 && attContentRes.text.includes(ATTACH_CONTENT),
        `status=${attContentRes.status}`
    );

    // 打开左侧导航「附件」抽屉 → 删除附件（二次确认）→ 服务端清零
    const openedAtt = await browser.evaluate(`(() => {
        const el = document.querySelector('[data-nav-attachments="1"]');
        if (!el || el.getClientRects().length === 0) return { ok: false };
        el.click();
        return { ok: true };
    })()`);
    if (!openedAtt?.ok) throw new Error("找不到记事本导航里的「附件」入口");
    await waitFor(
        `Boolean(document.querySelector("[data-attachment-root]")) && (document.querySelector("[data-attachment-root]")?.innerText || "").includes(${JSON.stringify(ATTACH_NAME)})`,
        { timeoutMs: 15000, label: "附件管理器列出文件" }
    );
    const delAtt = await clickAria(`删除 ${ATTACH_NAME}`);
    if (!delAtt?.ok) throw new Error("找不到附件删除按钮：" + JSON.stringify(delAtt));
    await waitFor(`(document.body.innerText || "").includes("删除这个附件？")`, { label: "删除附件确认弹窗" });
    const confirmDelAtt = await clickButtonInDialog("删除这个附件？", "删除");
    if (!confirmDelAtt?.ok) throw new Error("找不到删除附件确认按钮：" + JSON.stringify(confirmDelAtt));
    await waitFor(`(document.body.innerText || "").includes("附件已删除")`, { timeoutMs: 10000, label: "附件已删除提示" });
    let attLeft = -1;
    const attDelDeadline = Date.now() + 8000;
    while (Date.now() < attDelDeadline) {
        const list = (await api("GET", "notes/attachments/list")).json;
        const arr = Array.isArray(list) ? list : listOf(list, "attachments");
        attLeft = arr.filter(a => a.filename === ATTACH_NAME).length;
        if (attLeft === 0) break;
        await sleep(250);
    }
    check("附件管理器删除附件成功（服务端列表不再含该文件）", attLeft === 0, `剩余 ${attLeft}`);
    await pressEscape();
    await waitFor(
        `(() => { const el = document.querySelector("[data-attachment-root]"); return !el || el.getClientRects().length === 0; })()`,
        { timeoutMs: 8000, label: "附件抽屉关闭" }
    );
    await sleep(300);

    // ---- D. 笔记只读分享：生成链接 → 匿名可读 → 撤销后失效 ----
    const shareBtn = await browser.evaluate(`(() => {
        const btn = document.querySelector('[data-tool="share"]');
        if (!btn) return { ok: false, reason: "not-found" };
        const info = { ok: true, disabled: !!btn.disabled };
        if (!btn.disabled) btn.click();
        return info;
    })()`);
    if (!shareBtn?.ok || shareBtn.disabled) throw new Error("无法点击「只读分享」按钮：" + JSON.stringify(shareBtn));
    await waitFor(`(document.body.innerText || "").includes("生成公开链接")`, { timeoutMs: 10000, label: "笔记分享弹窗" });
    const genShare = await clickButton("生成公开链接");
    if (!genShare?.ok) throw new Error("找不到「生成公开链接」按钮：" + JSON.stringify(genShare));
    await waitFor(`Boolean(document.querySelector('input[aria-label="公开链接"]'))`, {
        timeoutMs: 10000,
        label: "笔记公开链接生成",
    });
    const noteLink = String((await fieldValue("公开链接")) || "");
    const noteToken = (noteLink.match(/\/s\/([a-f0-9]{64})/) || [])[1] || "";
    check("笔记只读分享链接已生成（64 位 token）", !!noteToken, noteLink ? noteLink.replace(noteToken, "…") : "");
    if (!noteToken) throw new Error("没拿到笔记分享 token");
    const notePub = await fetch(`${BASE}/api/note-shares/${noteToken}`);
    const notePubText = await notePub.text();
    check(
        "笔记公开接口未登录可读且返回标题与正文",
        notePub.status === 200 && notePubText.includes(DEEP_NOTE_TITLE) && notePubText.includes(DEEP_NOTE_BODY_V1),
        `status=${notePub.status}`
    );
    const notePage = await fetch(`${BASE}/s/${noteToken}`);
    const notePageText = await notePage.text();
    check(
        "笔记公开页 SPA 路由返回 HTML 200",
        notePage.status === 200 && /<html/i.test(notePageText),
        `status=${notePage.status}`
    );
    const revokeNote = await clickButton("撤销链接");
    if (!revokeNote?.ok) throw new Error("找不到「撤销链接」按钮：" + JSON.stringify(revokeNote));
    await waitFor(`(document.body.innerText || "").includes("撤销这条公开链接？")`, { label: "撤销笔记分享确认弹窗" });
    const confirmRevokeNote = await clickButtonInDialog("撤销这条公开链接？", "撤销链接");
    if (!confirmRevokeNote?.ok) throw new Error("找不到撤销链接确认按钮：" + JSON.stringify(confirmRevokeNote));
    await waitFor(`(document.body.innerText || "").includes("链接已撤销")`, { timeoutMs: 10000, label: "链接已撤销提示" });
    const notePubAfter = await fetch(`${BASE}/api/note-shares/${noteToken}`);
    const notePubAfterText = await notePubAfter.text();
    check(
        "撤销笔记分享后公开接口不再返回正文",
        notePubAfter.status !== 200 || (!notePubAfterText.includes(DEEP_NOTE_BODY_V1) && !notePubAfterText.includes(DEEP_NOTE_TITLE)),
        `status=${notePubAfter.status}`
    );
    const closedShare = await closeTopDialog();
    if (!closedShare?.ok) await clickAria("关闭分享弹窗");
    await waitDialogClosed();
    await sleep(350);

    // ---- E. 笔记回收站：删除 → 回收站还原 → 再次删除 → 彻底删除 ----
    const trashCreated = await createNoteViaUi(DEEP_NOTE_TRASH_TITLE, "回收站笔记正文-临时");
    if (!trashCreated) throw new Error("回收站笔记新建失败");
    const trashNoteId = trashCreated.id;
    await deleteNoteRowViaMenu(DEEP_NOTE_TRASH_TITLE);
    let notes = listOf((await api("GET", "notes")).json, "notes");
    const recycleNotes = listOf((await api("GET", "recycle?kind=note")).json, "items");
    check(
        "删除笔记进入记事本回收站（活动列表消失 + 回收站出现该笔记）",
        !notes.some(n => n.id === trashNoteId) &&
            recycleNotes.some(r => String(r.name || "").includes(DEEP_NOTE_TRASH_TITLE) || Number(r.id) === Number(trashNoteId)),
        `recycle=${recycleNotes.length}`
    );
    await browser.evaluate(`document.querySelector('[data-view="trash"]').click()`);
    await waitFor(
        `Boolean(document.querySelector("[data-trash-id]")) && (document.body.innerText || "").includes(${JSON.stringify(DEEP_NOTE_TRASH_TITLE)})`,
        { timeoutMs: 10000, label: "记事本回收站列出笔记" }
    );
    const restoreTrash = await clickAria(`还原 ${DEEP_NOTE_TRASH_TITLE}`);
    if (!restoreTrash?.ok) throw new Error("找不到回收站笔记的还原按钮：" + JSON.stringify(restoreTrash));
    let restoredBack = null;
    const restoreDeadline = Date.now() + 10000;
    while (Date.now() < restoreDeadline && !restoredBack) {
        notes = listOf((await api("GET", "notes")).json, "notes");
        // 还原笔记会重新 INSERT，id 会变（reinsertNote 返回新 id）：按标题认
        restoredBack = notes.find(n => n.title === DEEP_NOTE_TRASH_TITLE) || null;
        if (!restoredBack) await sleep(300);
    }
    check("记事本回收站还原笔记（重新回到活动列表）", !!restoredBack, restoredBack ? `new id=${restoredBack.id}` : "");

    // 再从「全部」视图删除 → 回收站彻底删除
    await browser.evaluate(`document.querySelector('[data-view="all"]').click()`);
    await waitFor(
        `Array.from(document.querySelectorAll("[data-note-id]")).some(el => (el.innerText || "").includes(${JSON.stringify(DEEP_NOTE_TRASH_TITLE)}))`,
        { timeoutMs: 10000, label: "笔记回到全部视图" }
    );
    await openNotesRow(DEEP_NOTE_TRASH_TITLE);
    await sleep(400);
    await deleteNoteRowViaMenu(DEEP_NOTE_TRASH_TITLE);
    await browser.evaluate(`document.querySelector('[data-view="trash"]').click()`);
    await waitFor(
        `(document.body.innerText || "").includes(${JSON.stringify(DEEP_NOTE_TRASH_TITLE)})`,
        { timeoutMs: 10000, label: "笔记再次出现在回收站" }
    );
    const purgeBtn = await clickAria(`彻底删除 ${DEEP_NOTE_TRASH_TITLE}`);
    if (!purgeBtn?.ok) throw new Error("找不到彻底删除按钮：" + JSON.stringify(purgeBtn));
    await waitFor(`(document.body.innerText || "").includes("彻底删除这篇笔记")`, { label: "彻底删除确认弹窗" });
    const confirmPurge = await clickButtonInDialog("彻底删除这篇笔记", "彻底删除");
    if (!confirmPurge?.ok) throw new Error("找不到彻底删除确认按钮：" + JSON.stringify(confirmPurge));
    await waitFor(
        `!(document.querySelector("[data-trash-id]") && (document.querySelector("[data-trash-id]")?.innerText || "").includes(${JSON.stringify(DEEP_NOTE_TRASH_TITLE)}))`,
        { timeoutMs: 10000, label: "彻底删除后回收站不再列出" }
    );
    const recycleAfter = listOf((await api("GET", "recycle?kind=note")).json, "items");
    const notesAfter = listOf((await api("GET", "notes")).json, "notes");
    check(
        "笔记彻底删除（活动列表与回收站均无残留）",
        !notesAfter.some(n => n.id === trashNoteId || n.title === DEEP_NOTE_TRASH_TITLE) &&
            !recycleAfter.some(r => String(r.name || "").includes(DEEP_NOTE_TRASH_TITLE) || Number(r.id) === Number(trashNoteId))
    );

    const back = await clickAria("返回导航站");
    if (!back?.ok) throw new Error("找不到「返回导航站」按钮");
    await waitFor(HOME_READY, { timeoutMs: 15000, label: "返回首页" });
    await sleep(400);
}

// ---------------------------------------------------------------------------
// 11) 分组分享（创建 → 匿名可读 → 撤销失效）
// ---------------------------------------------------------------------------
async function stepGroupShare() {
    console.log("\n[11/14] 分组分享（创建分享链接 → 公开接口可读 → 撤销后失效）");
    await waitFor(HOME_READY, { label: "首页就绪" });
    const menuOpen = await browser.evaluate(`(() => {
        const norm = s => (s || "").replace(/\\s+/g, " ").trim();
        const g = Array.from(document.querySelectorAll("[data-group-anchor]")).find(a =>
            norm(a.innerText || "").includes(${JSON.stringify(GROUP_A)})
        );
        if (!g) return { ok: false, reason: "no-group" };
        const btn = g.querySelector('[aria-label="更多分组操作"]');
        if (!btn) return { ok: false, reason: "no-btn" };
        btn.click();
        return { ok: true };
    })()`);
    if (!menuOpen?.ok) throw new Error("找不到分组「" + GROUP_A + "」的更多操作按钮：" + JSON.stringify(menuOpen));
    await waitFor(`Boolean(document.querySelector('[data-group-share-entry="1"]'))`, {
        label: "分组菜单项「分享分组」",
    });
    await browser.evaluate(`document.querySelector('[data-group-share-entry="1"]').click()`);
    await waitFor(
        `Array.from(document.querySelectorAll("[role=dialog]")).some(d => d.getClientRects().length > 0 && (d.innerText || "").includes(${JSON.stringify("分享分组「" + GROUP_A + "」")}))`,
        { timeoutMs: 10000, label: "分组分享弹窗" }
    );
    await sleep(400);
    const createShare = await clickButton("创建分享链接");
    if (!createShare?.ok) throw new Error("找不到「创建分享链接」按钮：" + JSON.stringify(createShare));
    await waitFor(`Boolean(document.querySelector('input[aria-label="分享链接"]'))`, {
        timeoutMs: 10000,
        label: "分组分享链接生成",
    });
    const groupLink = String((await fieldValue("分享链接")) || "");
    const groupToken = (groupLink.match(/\/sg\/([a-f0-9]{64})/) || [])[1] || "";
    check("分组分享链接已生成（64 位 token）", !!groupToken, groupLink ? groupLink.replace(groupToken, "…") : "");
    if (!groupToken) throw new Error("没拿到分组分享 token");

    const pub = await fetch(`${BASE}/api/group-shares/${groupToken}`);
    const pubText = await pub.text();
    check(
        "分组公开接口未登录可读且返回分组名与站点",
        pub.status === 200 && pubText.includes(GROUP_A) && pubText.includes(SITE_3),
        `status=${pub.status}`
    );
    const groupPage = await fetch(`${BASE}/sg/${groupToken}`);
    const groupPageText = await groupPage.text();
    check(
        "分组公开页 SPA 路由返回 HTML 200",
        groupPage.status === 200 && /<html/i.test(groupPageText),
        `status=${groupPage.status}`
    );

    const revokeShare = await clickButton("撤销分享");
    if (!revokeShare?.ok) throw new Error("找不到「撤销分享」按钮：" + JSON.stringify(revokeShare));
    await waitFor(`(document.body.innerText || "").includes("公开链接将立即失效")`, {
        label: "撤销分组分享确认弹窗",
    });
    const confirmRevoke = await clickButtonInDialog("撤销分享", "撤销");
    if (!confirmRevoke?.ok) throw new Error("找不到撤销分享确认按钮：" + JSON.stringify(confirmRevoke));
    await waitFor(`(document.body.innerText || "").includes("分享已撤销")`, {
        timeoutMs: 10000,
        label: "分享已撤销提示",
    });
    const pubAfter = await fetch(`${BASE}/api/group-shares/${groupToken}`);
    const pubAfterText = await pubAfter.text();
    check(
        "撤销分组分享后公开接口不再返回分组内容",
        pubAfter.status !== 200 || (!pubAfterText.includes(GROUP_A) && !pubAfterText.includes('"status":"ok"')),
        `status=${pubAfter.status}`
    );
    const closed = await closeTopDialog();
    if (!closed?.ok) await clickAria("关闭");
    await waitDialogClosed();
    await sleep(350);
}

// ---------------------------------------------------------------------------
// 12) AI 标签建议与语义搜索
// ---------------------------------------------------------------------------
async function stepAiDeep() {
    console.log("\n[12/14] AI 标签建议（标签管理 → 勾选应用）与语义搜索（建索引 → 开关 → 结果）");

    // ---- A. 先给一个站点加普通标签，让首页出现标签筛选栏 ----
    await openSiteSettings(SITE_1_EDITED);
    const tagField = await setField("添加标签", "回归标签");
    if (!tagField.ok) throw new Error("找不到网站设置里的标签输入框");
    await pressEnter();
    await waitFor(
        `Array.from(document.querySelectorAll(".MuiChip-root")).some(c => (c.textContent || "").trim() === "回归标签")`,
        { timeoutMs: 8000, label: "站点标签 chip 出现" }
    );
    const saveSite = await clickButton("保存");
    if (!saveSite?.ok) throw new Error("找不到网站设置「保存」按钮：" + JSON.stringify(saveSite));
    await waitDialogClosed();
    await sleep(500);

    await waitFor(`Boolean(document.querySelector(".nav-tag-bar"))`, { timeoutMs: 10000, label: "首页标签筛选栏" });
    const openedTagMgr = await browser.evaluate(`(() => {
        const chip = Array.from(document.querySelectorAll(".nav-tag-bar .MuiChip-root")).find(
            c => (c.textContent || "").trim() === "管理"
        );
        if (!chip) return { ok: false, chips: Array.from(document.querySelectorAll(".nav-tag-bar .MuiChip-root")).map(c => (c.textContent || "").trim()) };
        chip.click();
        return { ok: true };
    })()`);
    if (!openedTagMgr?.ok) throw new Error("找不到标签筛选栏的「管理」入口：" + JSON.stringify(openedTagMgr));
    await waitFor(`(document.body.innerText || "").includes("标签管理")`, { label: "标签管理弹窗" });
    const aiSuggestBtn = await clickButton("用 AI 整理标签");
    if (!aiSuggestBtn?.ok) throw new Error("找不到「用 AI 整理标签」按钮：" + JSON.stringify(aiSuggestBtn));
    await waitFor(`(document.body.innerText || "").includes("AI 标签建议")`, { timeoutMs: 10000, label: "AI 标签建议弹窗" });
    await waitFor(`(document.body.innerText || "").includes("共 1 条建议")`, {
        timeoutMs: 15000,
        label: "AI 标签建议列表加载",
    });
    const suggestText = await bodyText();
    check(
        "AI 标签建议返回候选（含建议标签 chip）",
        suggestText.includes("AI 标签建议") && suggestText.includes(AI_SUGGEST_TAG),
        suggestText.includes(AI_SUGGEST_TAG) ? "" : "未见建议标签"
    );
    const applySuggest = await clickButton("应用 1 条");
    if (!applySuggest?.ok) throw new Error("找不到「应用 1 条」按钮：" + JSON.stringify(applySuggest));
    await waitFor(`(document.body.innerText || "").includes("已按 AI 建议给 1 个网站加上标签")`, {
        timeoutMs: 10000,
        label: "应用标签建议成功提示",
    });
    let persistedTags = "";
    const tagDeadline = Date.now() + 5000;
    while (Date.now() < tagDeadline) {
        persistedTags = await browser.evaluate(
            `Object.keys(localStorage).filter(k => k.includes("tags")).map(k => localStorage.getItem(k) || "").join("\\n")`
        );
        if (String(persistedTags).includes(AI_SUGGEST_TAG)) break;
        await sleep(200);
    }
    const tagBarText = await bodyText();
    check(
        "AI 标签建议应用成功（标签写入本机存储并出现在标签栏）",
        String(persistedTags).includes(AI_SUGGEST_TAG) && tagBarText.includes(AI_SUGGEST_TAG)
    );
    const closedTagMgr = await clickAria("关闭标签管理");
    if (!closedTagMgr?.ok) throw new Error("找不到关闭标签管理按钮：" + JSON.stringify(closedTagMgr));
    await waitDialogClosed();
    await sleep(300);

    // ---- B. 语义搜索：开开关 → 引导建索引 → 现在生成 → 结果出现 ----
    const querySet = await browser.evaluate(`(() => {
        const el = document.querySelector('input[aria-label="搜索网站"]');
        if (!el) return false;
        el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        el.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        setter.call(el, "看图的工具");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
    })()`);
    if (!querySet) throw new Error("找不到顶栏搜索输入框");
    await waitFor(
        `(() => { const b = document.querySelector('button[aria-label="语义搜索"]'); return !!b && !b.disabled; })()`,
        { timeoutMs: 10000, label: "语义搜索按钮可用" }
    );
    const semOn = await clickAria("语义搜索");
    if (!semOn?.ok) throw new Error("找不到语义搜索开关：" + JSON.stringify(semOn));
    await waitFor(`Boolean(document.querySelector('button[aria-label="语义搜索"][aria-pressed="true"]'))`, {
        label: "语义搜索开关已打开",
    });
    await waitFor(`(document.body.innerText || "").includes("语义搜索要先给站点建一次索引")`, {
        timeoutMs: 8000,
        label: "语义索引引导提示",
    });
    // 刚打开开关时 semanticBusy 会短暂处于「搜索中」（400ms 防抖窗口），先等「现在生成」可点
    await waitFor(
        `(() => { const b = [...document.querySelectorAll("button")].find(x => (x.textContent || "").trim() === "现在生成"); return !!b && !b.disabled; })()`,
        { timeoutMs: 8000, label: "语义索引「现在生成」按钮可点" }
    );
    const buildIdx = await clickButton("现在生成");
    if (!buildIdx?.ok) throw new Error("找不到「现在生成」索引按钮：" + JSON.stringify(buildIdx));
    await waitFor(`(document.body.innerText || "").includes("建好语义索引")`, {
        timeoutMs: 20000,
        label: "语义索引生成成功提示",
    });
    let embedded = -1;
    const statusRes = await api("GET", "ai/status");
    embedded = Number(statusRes.json?.embedded ?? -1);
    check("语义索引生成成功（/api/ai/status embedded > 0）", embedded > 0, `embedded=${embedded}`);

    // 关键词本身（看图的工具）匹配不到任何站点；语义命中后应出现站点卡片
    await waitFor(`document.querySelectorAll("[data-site-id]").length > 0`, {
        timeoutMs: 15000,
        label: "语义搜索结果出现",
    });
    const semText = await bodyText();
    check(
        "语义搜索返回站点结果（未提示语义没找到）",
        !semText.includes("语义上没找到很像的站点") && semText.includes(SITE_1_EDITED)
    );
    const clearSearch = await clickAria("清空搜索");
    if (!clearSearch?.ok) throw new Error("找不到「清空搜索」按钮：" + JSON.stringify(clearSearch));
    await sleep(400);
}

// ---------------------------------------------------------------------------
// 13) 账号与安全（改密 / 恢复密钥 / 登录设备 / 邀请码注册）
// ---------------------------------------------------------------------------
async function stepAccountSecurity() {
    console.log("\n[13/14] 账号与安全（再次改密 → 恢复密钥 → 登录设备 → 邀请码生成 → 注册新账号）");

    // ---- A. 账号管理里再次改密（当前密码 → CHANGED_PW）----
    await openAccountPanel();
    await changePasswordViaAccountPanel(adminPassword, CHANGED_PW);
    check("账号与安全面板再次改密成功并退出到登录页", true);

    const oldReject = await rawLogin(ADMIN, adminPassword);
    check(
        "再次改密后旧密码失效",
        oldReject.status >= 400 || oldReject.json?.success === false,
        `status=${oldReject.status}`
    );

    adminPassword = CHANGED_PW;
    await loginThroughUi(CHANGED_PW, ADMIN, "再次改密后用新密码重新登录成功");
    await dismissFirstRunGuide();
    await nodeLogin(adminPassword);
    const me = await api("GET", "auth/me");
    check(
        "再次改密后 Node API 会话有效（owner）",
        me.status === 200 && me.json?.username === ADMIN && me.json?.role === "owner",
        `status=${me.status}`
    );

    // ---- B. 恢复密钥：身份确认弹窗 → 生成并下载私钥 → 服务端公钥已配置 ----
    await openAccountPanel();
    const infoTab = await clickTab("账号信息");
    if (!infoTab?.ok) throw new Error("找不到「账号信息」页签：" + JSON.stringify(infoTab));
    await waitFor(`(document.body.innerText || "").includes("恢复密钥")`, { label: "恢复密钥小节" });
    const statusBefore = await api("GET", "auth/recovery-status");
    const preConfigured = statusBefore.json?.configured === true;
    const genLabel = preConfigured ? "重新生成并下载私钥" : "生成并下载私钥";
    const gen = await clickButton(genLabel);
    if (!gen?.ok) throw new Error(`找不到「${genLabel}」按钮：` + JSON.stringify(gen));
    await waitFor(`(document.body.innerText || "").includes("验证身份后生成恢复私钥")`, {
        label: "恢复密钥身份确认弹窗",
    });
    const rp = await setField("当前账号密码", adminPassword);
    if (!rp.ok) throw new Error("找不到当前账号密码输入框");
    await sleep(200);
    const confirmKey = await clickButtonInDialog("验证身份后生成恢复私钥", "确认并下载私钥");
    if (!confirmKey?.ok) throw new Error("找不到「确认并下载私钥」按钮：" + JSON.stringify(confirmKey));
    await waitFor(`(document.body.innerText || "").includes("私钥已下载为")`, {
        timeoutMs: 15000,
        label: "恢复私钥生成成功提示",
    });
    const statusAfter = await api("GET", "auth/recovery-status");
    check(
        "恢复密钥生成成功（界面提示已下载 + 服务端已配置公钥）",
        statusAfter.json?.configured === true &&
            (await bodyText()).includes("已配置"),
        `configured=${String(statusAfter.json?.configured)}`
    );
    // 私钥文件确实由浏览器下载落盘（固定到临时下载目录）：读取核对确实是本地生成的密钥对
    let downloadedFile = "";
    const dlDeadline = Date.now() + 8000;
    while (Date.now() < dlDeadline) {
        const files = fs.existsSync(downloadsDir)
            ? fs.readdirSync(downloadsDir).filter(f => f.startsWith("navihive-recovery-key-") && f.endsWith(".json"))
            : [];
        if (files.length) {
            downloadedFile = path.join(downloadsDir, files[0]);
            break;
        }
        await sleep(150);
    }
    let downloadedKey = null;
    try {
        downloadedKey = downloadedFile ? JSON.parse(fs.readFileSync(downloadedFile, "utf8")) : null;
    } catch {
        downloadedKey = null;
    }
    check(
        "恢复私钥文件真实下载到本地（仅本机生成，含公钥/私钥）",
        !!downloadedKey &&
            downloadedKey.v === 1 &&
            typeof downloadedKey.publicKey === "string" &&
            downloadedKey.publicKey.length > 20 &&
            typeof downloadedKey.privateKey === "string" &&
            downloadedKey.privateKey.length > 20,
        downloadedKey ? `alg=${downloadedKey.alg}` : "未发现下载文件"
    );

    // ---- C. 登录设备：单台踢下线 + 退出其它设备 ----
    const other = await rawLogin(ADMIN, adminPassword, "E2E-Kick-Me/1.0");
    check("额外设备会话登录成功", other.status === 200 && !!other.cookie, `status=${other.status}`);
    const closed = await closeTopDialog();
    if (closed?.ok) await waitDialogClosed();
    await sleep(300);
    await openAccountPanel();
    await clickTab("账号信息");
    await waitFor(
        `(document.body.innerText || "").includes("登录设备") && (document.body.innerText || "").includes("E2E-Kick-Me/1.0")`,
        { timeoutMs: 15000, label: "登录设备列表含其它设备" }
    );
    const deviceText = await bodyText();
    check(
        "登录设备小节列出当前设备（当前设备）与其它设备",
        deviceText.includes("登录设备") && deviceText.includes("（当前设备）") && deviceText.includes("退出其它设备")
    );

    const kicked = await browser.evaluate(`(() => {
        const norm = s => (s || "").replace(/\\s+/g, " ").trim();
        const btns = Array.from(document.querySelectorAll("[role=dialog] button")).filter(
            b => b.getClientRects().length > 0 && norm(b.textContent) === "踢下线"
        );
        const hit = btns.find(b => norm((b.parentElement && b.parentElement.innerText) || "").includes("E2E-Kick-Me/1.0"));
        if (!hit) return { ok: false, count: btns.length };
        hit.click();
        return { ok: true };
    })()`);
    if (!kicked?.ok) throw new Error("找不到目标设备的「踢下线」按钮：" + JSON.stringify(kicked));
    await waitText("已将该设备踢下线", 10000);
    await waitFor(`!(document.body.innerText || "").includes("E2E-Kick-Me/1.0")`, {
        timeoutMs: 10000,
        label: "被踢设备从列表消失",
    });
    const kickedCheck = await apiWithCookie(other.cookie, "groups");
    const browserAlive = await browser.evaluate(
        `fetch("/api/groups", { credentials: "include" }).then(r => r.status)`
    );
    check(
        "单台设备踢下线：该会话令牌立即失效，当前浏览器会话不受影响",
        kickedCheck.status === 401 && browserAlive === 200,
        `other=${kickedCheck.status} browser=${browserAlive}`
    );

    const bulk = await rawLogin(ADMIN, adminPassword, "E2E-Bulk-Other/1.0");
    if (bulk.status !== 200 || !bulk.cookie) {
        throw new Error(`第二批设备会话登录失败：${bulk.status}`);
    }
    const closed2 = await closeTopDialog();
    if (closed2?.ok) await waitDialogClosed();
    await sleep(300);
    await openAccountPanel();
    await clickTab("账号信息");
    await waitFor(`(document.body.innerText || "").includes("E2E-Bulk-Other/1.0")`, {
        timeoutMs: 15000,
        label: "第二批设备出现在登录设备列表",
    });
    const bulkBtn = await clickButton("退出其它设备");
    if (!bulkBtn?.ok) throw new Error("找不到「退出其它设备」按钮：" + JSON.stringify(bulkBtn));
    await waitFor(
        `(document.body.innerText || "").includes("已退出") && (document.body.innerText || "").includes("台其它设备")`,
        { timeoutMs: 10000, label: "退出其它设备成功提示" }
    );
    const bulkCheck = await apiWithCookie(bulk.cookie, "groups");
    const nodeCheck = await apiWithCookie(nodeCookie, "groups");
    const browserAlive2 = await browser.evaluate(
        `fetch("/api/groups", { credentials: "include" }).then(r => r.status)`
    );
    check(
        "退出其它设备：其它会话（含脚本会话）全部失效，当前浏览器仍可用",
        bulkCheck.status === 401 && nodeCheck.status === 401 && browserAlive2 === 200,
        `bulk=${bulkCheck.status} node=${nodeCheck.status} browser=${browserAlive2}`
    );
    await nodeLogin(adminPassword); // 批量下线把脚本会话也踢了，重新登录供后续按账号断言

    // ---- D. 邀请码生成（所有者专属「管理」页签）----
    const mgmtTab = await clickTab("管理");
    if (!mgmtTab?.ok) throw new Error("找不到「管理」页签：" + JSON.stringify(mgmtTab));
    await waitFor(
        `(document.body.innerText || "").includes("邀请码") && Boolean(Array.from(document.querySelectorAll("[role=dialog] button")).find(b => (b.textContent || "").trim() === "生成邀请码"))`,
        { label: "邀请码小节" }
    );
    const inv = await clickButton("生成邀请码");
    if (!inv?.ok) throw new Error("找不到「生成邀请码」按钮：" + JSON.stringify(inv));
    let inviteCode = "";
    const invDeadline = Date.now() + 10000;
    while (Date.now() < invDeadline) {
        inviteCode = await browser.evaluate(`(() => {
            const el = Array.from(document.querySelectorAll("[role=dialog] code")).find(e => e.getClientRects().length > 0);
            return el ? (el.textContent || "").trim() : "";
        })()`);
        if (/^[A-Z0-9]{8}$/.test(inviteCode)) break;
        await sleep(200);
    }
    check(
        "所有者生成邀请码并显示在界面",
        /^[A-Z0-9]{8}$/.test(inviteCode),
        inviteCode ? `${inviteCode.slice(0, 2)}****${inviteCode.slice(-2)}` : "未出现"
    );
    if (!/^[A-Z0-9]{8}$/.test(inviteCode)) throw new Error("没拿到邀请码，后续注册无法继续");

    // ---- E. 设置中心退出登录 → 登录页注册新账号（仅凭邀请码）----
    const logoutItem = await browser.evaluate(`(() => {
        const el = document.querySelector('[data-workspace-nav="logout"]');
        if (!el || el.getClientRects().length === 0) return { ok: false };
        el.click();
        return { ok: true };
    })()`);
    if (!logoutItem?.ok) throw new Error("找不到设置中心「退出登录」入口");
    await waitFor(`(document.body.innerText || "").includes("退出后要重新登录")`, {
        label: "退出登录二次确认弹窗",
    });
    const confirmed = await clickButtonInDialog("退出后要重新登录", "退出登录");
    if (!confirmed?.ok) throw new Error("找不到退出登录确认按钮：" + JSON.stringify(confirmed));
    await waitFor(
        `Boolean(document.querySelector('input[type="password"]')) && (document.body.innerText || "").includes("注册")`,
        { timeoutMs: 15000, label: "退出登录后回到登录页" }
    );
    check("设置中心退出登录回到登录页", true);

    const regEntry = await clickButton("注册");
    if (!regEntry?.ok) throw new Error("找不到登录页「注册」按钮：" + JSON.stringify(regEntry));
    await waitFor(`(document.body.innerText || "").includes("注册并登录")`, { label: "注册表单" });
    const ru = await setField("账号名", REG_USER);
    if (!ru.ok) throw new Error("找不到注册账号名输入框");
    const rp1 = await setField("密码", REG_PW);
    if (!rp1.ok) throw new Error("找不到注册密码输入框");
    const rp2 = await setField("确认密码", REG_PW);
    if (!rp2.ok) throw new Error("找不到注册确认密码输入框");
    const rc = await setField("邀请码", inviteCode);
    if (!rc.ok) throw new Error("找不到邀请码输入框");
    await sleep(250);
    const regBtn = await clickButton("注册并登录");
    if (!regBtn?.ok) throw new Error("找不到可用的「注册并登录」按钮：" + JSON.stringify(regBtn));
    await waitFor(HOME_READY, { timeoutMs: 20000, label: "注册并自动登录进入首页" });
    check("用邀请码注册新账号并自动登录", true);

    const regMe = await browser.evaluate(
        `fetch("/api/auth/me", { credentials: "include" }).then(r => r.json()).catch(() => null)`
    );
    check(
        "注册后浏览器会话身份为普通账号（role=user）",
        regMe?.username === REG_USER && regMe?.role === "user",
        JSON.stringify(regMe ? { u: regMe.username, r: regMe.role } : null)
    );
    const regLogin = await rawLogin(REG_USER, REG_PW);
    check(
        "新账号 API 登录成功且角色为 user",
        regLogin.status === 200 && regLogin.json?.role === "user",
        `status=${regLogin.status} role=${regLogin.json?.role}`
    );
    const usersRes = await api("GET", "users");
    const users = listOf(usersRes.json, "users");
    const regRecord = users.find(u => u.username === REG_USER);
    check(
        "服务端账号清单包含新注册账号（落库核对）",
        !!regRecord && regRecord.role === "user",
        regRecord ? `id=${regRecord.id} role=${regRecord.role}` : "未找到"
    );

    const reuse = await rawRegister({ username: `${REG_USER}-2`, password: REG_PW, inviteCode });
    check(
        "邀请码只能使用一次（重复注册被拒）",
        reuse.status === 400 && reuse.json?.success !== true,
        `status=${reuse.status}`
    );

    // 普通账号：账号与安全面板没有所有者专属「管理」页签 / 邀请码入口，但有注销入口
    await openAccountPanel();
    await sleep(500);
    const tabs = await browser.evaluate(
        `Array.from(document.querySelectorAll('[role=dialog] [role=tab]')).filter(e => e.getClientRects().length > 0).map(e => (e.textContent || "").trim())`
    );
    const panelText = await bodyText();
    check(
        "普通账号看不到「管理」页签与邀请码入口",
        !tabs.includes("管理") && !panelText.includes("生成邀请码"),
        JSON.stringify(tabs)
    );
    check("普通账号账号与安全面板有「注销当前账号」入口", panelText.includes("注销当前账号"));
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
try {
    console.log("启动临时自托管实例（真实 Node + SQLite）…");
    await bootSelfhost();

    dav = await startMockWebDav({ username: DAV_USER, password: DAV_PASS });
    console.log(`mock WebDAV: ${dav.url}`);

    browser = await openBrowser({ cdpPort: Number(process.env.AUTH_E2E_CDP_PORT || 9555), windowSize: "1440,950" });
    console.log(`Chrome: ${browser.chromePath}\n页面: ${BASE}\n`);

    // 把浏览器下载固定到临时目录：恢复私钥文件由真实下载产生，别放进用户的真实下载目录
    downloadsDir = path.join(scratch, "downloads");
    fs.mkdirSync(downloadsDir, { recursive: true });
    try {
        await browser.send("Browser.setDownloadBehavior", {
            behavior: "allow",
            downloadPath: downloadsDir,
            eventsEnabled: true,
        });
    } catch {
        await browser.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadsDir });
    }

    await stepFirstLoginForcedChange();
    await stepSiteCrud();
    await stepNotes();
    await stepWebdav();
    await stepAi();
    await stepVault();
    await stepDnd();
    await stepRecycle();
    await stepBookmarkImport();
    await stepBackupRestore();
    await stepNotesDeep();
    await stepGroupShare();
    await stepAiDeep();
    await stepAccountSecurity();

    // 页面运行期错误：React 崩溃/未捕获异常为零
    const errors = browser.getErrors();
    const fatal = errors.filter(m =>
        /Minified React error|React #185|Maximum update depth|Cannot update a component|TypeError|ReferenceError/i.test(m)
    );
    check("全程无 React 运行时错误 / 未捕获异常", fatal.length === 0, fatal.slice(0, 3).join(" | "));
    if (errors.length) {
        const noisy = errors.filter(m => !fatal.includes(m)).filter(m => !/Failed to load resource/i.test(m));
        if (noisy.length) console.log(`  （页面 console.error 共 ${noisy.length} 条，非致命：${noisy.slice(0, 2).join(" | ").slice(0, 200)}）`);
    }

    console.log(`\n${failures === 0 ? "✅ 登录后浏览器交互回归通过" : "❌ 存在失败项"}：${checks - failures}/${checks}`);
    await shutdown();
    browser.done(failures === 0 ? 0 : 1);
} catch (error) {
    console.error("\n登录后浏览器交互回归失败：", error?.stack || error);
    if (browser) await dumpState("抛错时");
    await shutdown();
    if (browser) browser.done(1);
    process.exit(1);
}
