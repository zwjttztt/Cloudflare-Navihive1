// script/chunk-offline-e2e.mjs
// 懒加载块「下载失败」的真实 Chrome 回归（第 12 批真机 / 故障注入矩阵）。
//
// 为什么不能只靠 jsdom：
//   - 失败得由**真的动态 import 被浏览器拦下**触发，jsdom 没有 chunk 加载管线；
//   - 出口按钮的真实行为是「清 Cache Storage + 真刷新页面」，要验刷新后确实能恢复；
//   - 离线态要靠 `Network.emulateNetworkConditions({offline:true})` 让 `navigator.onLine`
//     真的变 false，文案才会走离线分支。
//
// 三个场景（全部真实 Chrome + CDP + dist/client 静态服务）：
//   1. 在线但块被拦（站点刚更新 / CDN 缺块）：点 Ctrl+K 打开命令面板 → ChunkBoundary 兜住，
//      文案说「刷新页面」而不是「重试」；整页卡片仍在、没有冒到根 ErrorBoundary；
//      点「刷新页面」后页面真的重载，再按 Ctrl+K 面板能正常打开（恢复闭环）。
//   2. 离线（navigator.onLine === false）且块没下载到：文案变成「离线状态下这个功能打不开」，
//      不给任何按钮（离线重试/刷新都没用），整页不受影响。
//   3. 触屏模拟（Emulation.setTouchEmulationEnabled）：媒体查询变成 hover:none / pointer:coarse，
//      html 挂 `nav-touch`，卡片浮层只常显「设置 + 笔记」，星标与快捷条隐藏。
//      ⚠️ 这是浏览器触摸模拟，不是真机多点触控手势（真机手势仍未验证，见矩阵报告）。
//
// 用法：npm run build && node script/chunk-offline-e2e.mjs
//      CHROME_PATH / AUDIT_CDP_PORT / AUDIT_SITE_PORT 可覆盖环境。

import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { DIST, openBrowser, startSiteServer, waitRendered } from "./auditEnv.mjs";

if (!fs.existsSync(DIST)) {
    console.error(`找不到 ${DIST}，先跑 npm run build`);
    process.exit(1);
}

const SITE_PORT = Number(process.env.AUDIT_SITE_PORT || 0);
const CDP_PORT = Number(process.env.AUDIT_CDP_PORT || 9547);
const BLOCK_PATTERN = "*CommandPalette-*";

const site = await startSiteServer(SITE_PORT);
const { evaluate, send, done, getErrors } = await openBrowser({
    cdpPort: CDP_PORT,
    windowSize: "1440,950",
});

let failures = 0;
function check(label, ok, detail = "") {
    if (ok) {
        console.log(`  PASS ${label}${detail ? "  " + detail : ""}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${label}${detail ? "  " + detail : ""}`);
    }
}

const bail = err => {
    console.error("懒块故障矩阵异常：", err?.stack || err);
    try {
        site.close();
    } catch {
        // 已关闭
    }
    done(1);
};
process.on("uncaughtException", bail);
process.on("unhandledRejection", bail);

async function waitFor(expression, { timeoutMs = 15_000, label = expression } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            if (await evaluate(expression)) return true;
        } catch {
            // 导航 / 渲染中，下一轮再试
        }
        await sleep(150);
    }
    throw new Error(`等待超时：${label}`);
}

async function pressCommandPalette() {
    // 触发与真实 Ctrl+K 同一个 window keydown 监听（useGlobalShortcuts）。
    // headless 下 CDP Input.dispatchKeyEvent 没有聚焦的输入元素时不会送到 window 监听，
    // 所以这里直接派发带 ctrlKey 的 KeyboardEvent；后面真正的动态 import / 网络拦截 /
    // 错误边界 / 刷新重载全部仍是浏览器真实行为。
    await evaluate(
        'window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true })), true'
    );
}

async function pressEscape() {
    await evaluate(
        'window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })), true'
    );
}

// 离线时页面上还会出现「网络已断开」的提示条，它也带 role="alert" ——
// 所以必须按 ChunkBoundary 的文案精确找，不能抓第一个 role=alert。
const CHUNK_ALERT_EXPR =
    'Array.from(document.querySelectorAll(\'[role="alert"]\')).some(el => { const t = el.innerText || ""; return t.includes("这个功能没能加载出来") || t.includes("离线状态下这个功能打不开") || t.includes("这个功能没能打开"); })';

async function readAlert() {
    return evaluate(`(() => {
      const a = Array.from(document.querySelectorAll('[role="alert"]')).find(el => {
        const t = el.innerText || "";
        return t.includes("这个功能没能加载出来") || t.includes("离线状态下这个功能打不开") || t.includes("这个功能没能打开");
      });
      if (!a) return null;
      const btns = Array.from(a.querySelectorAll("button")).map(b => (b.textContent || "").trim());
      return {
        text: (a.innerText || "").replace(/\\s+/g, " ").trim(),
        buttons: btns,
        cards: document.querySelectorAll(".nav-card-in").length,
        rootError: (document.body.innerText || "").includes("页面出了点问题"),
        dialogOpen: !!document.querySelector('[aria-label="命令面板"]'),
      };
    })()`);
}

async function loadSite(query) {
    await send("Page.navigate", { url: `${site.url}/?t=${Date.now()}${query ? "&" + query : ""}` });
    await waitRendered(evaluate, { minButtons: 25, timeoutMs: 30_000 });
    await waitFor('document.querySelectorAll(".nav-card-in").length >= 3', { label: "卡片渲染" });
    // 全局快捷键的 window keydown 监听在首屏数据就绪后才挂上（买 1 秒保险，避免抢跑）
    await sleep(1000);
}

async function clearBlockedUrls() {
    await send("Network.setBlockedURLs", { urls: [] });
}

try {
    console.log(`Chrome: 已启动，页面: ${site.url}`);
    await send("Network.enable");
    await send("Network.setCacheDisabled", { cacheDisabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", {
        source: "try { localStorage.setItem('auth_token', 'ci-token'); } catch (e) {}",
    });

    // ---------- 1) 在线 + 懒块被拦 ----------
    console.log("\n[1/3] 在线时懒块下载失败（Ctrl+K → 命令面板块被拦）");
    await send("Network.setBlockedURLs", { urls: [BLOCK_PATTERN] });
    await loadSite("online-fail");
    const baselineOrigin = await evaluate("performance.timeOrigin");
    await pressCommandPalette();
    await waitFor(CHUNK_ALERT_EXPR, { label: "ChunkBoundary 错误态" });
    await sleep(200);
    const onlineFast = await readAlert();
    console.log("  浮层内容：", JSON.stringify(onlineFast));
    check("错误边界在弹窗层兜住（没有冒到根 ErrorBoundary）", onlineFast && onlineFast.rootError === false);
    check("页面卡片仍在（单弹窗失败不影响整站）", onlineFast && onlineFast.cards >= 3, `cards=${onlineFast?.cards}`);
    check(
        "在线失败文案：标题说明功能没加载出来",
        !!onlineFast && onlineFast.text.includes("这个功能没能加载出来"),
        onlineFast?.text
    );
    check(
        "在线失败出口是「刷新页面」而不是「重试」",
        !!onlineFast &&
            onlineFast.buttons.length === 1 &&
            onlineFast.buttons[0] === "刷新页面" &&
            !onlineFast.text.includes("重试"),
        JSON.stringify(onlineFast?.buttons)
    );

    // 清拦截后点刷新：页面要真的重载并恢复
    await clearBlockedUrls();
    await evaluate("document.querySelector('[role=\"alert\"] button').click(), true");
    const reloaded = await waitFor(
        "performance.timeOrigin !== " + JSON.stringify(baselineOrigin),
        { timeoutMs: 15_000, label: "点刷新后页面真的重载" }
    ).catch(() => false);
    await waitRendered(evaluate, { minButtons: 25, timeoutMs: 30_000 });
    await waitFor('document.querySelectorAll(".nav-card-in").length >= 3', { label: "重载后卡片渲染" });
    await sleep(1000);
    check("点「刷新页面」后页面真的重载", reloaded === true);
    const afterReloadAlert = await evaluate(CHUNK_ALERT_EXPR);
    check("重载后错误面板消失", afterReloadAlert === false);
    await pressCommandPalette();
    const recovered = await waitFor(
        'Boolean(document.querySelector(\'[aria-label="命令面板"]\'))',
        { timeoutMs: 15_000, label: "重载后命令面板能打开" }
    ).catch(() => false);
    const dialogText = await evaluate(
        '(() => { const d = document.querySelector(\'[aria-label="命令面板"]\'); return d ? (d.innerText || "").slice(0, 120) : ""; })()'
    );
    check("重载后按 Ctrl+K 命令面板正常打开（恢复闭环）", recovered === true, JSON.stringify(dialogText));
    await pressEscape();
    await sleep(400);

    // ---------- 2) 离线 + 懒块没下载到 ----------
    console.log("\n[2/3] 离线时懒块没下载到（navigator.onLine === false）");
    await send("Network.setBlockedURLs", { urls: [BLOCK_PATTERN] });
    await loadSite("offline-fail");
    await send("Network.emulateNetworkConditions", {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
    });
    await waitFor("navigator.onLine === false", { label: "navigator.onLine 变 false" });
    const onLine = await evaluate("navigator.onLine");
    check("CDP 离线模拟让 navigator.onLine 变成 false", onLine === false);
    await pressCommandPalette();
    await waitFor(CHUNK_ALERT_EXPR, { label: "离线 ChunkBoundary 错误态" });
    await sleep(200);
    const offlineFast = await readAlert();
    console.log("  浮层内容：", JSON.stringify(offlineFast));
    check(
        "离线文案：标题说明离线状态下打不开",
        !!offlineFast && offlineFast.text.includes("离线状态下这个功能打不开"),
        offlineFast?.text
    );
    check(
        "离线不给刷新/重试按钮（离线重试没用）",
        !!offlineFast && offlineFast.buttons.length === 0,
        JSON.stringify(offlineFast?.buttons)
    );
    check(
        "离线单弹窗失败不影响整站布局",
        !!offlineFast && offlineFast.cards >= 3 && offlineFast.rootError === false,
        `cards=${offlineFast?.cards} rootError=${offlineFast?.rootError}`
    );

    // 恢复网络 + 清拦截，再进触屏场景
    await send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
    });
    await clearBlockedUrls();

    // ---------- 3) 触屏模拟 ----------
    console.log("\n[3/3] 触屏模拟（Emulation.setTouchEmulationEnabled）");
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await loadSite("touch");
    await sleep(300);
    const touch = await evaluate(`(() => {
      const card = document.querySelector(".nav-card-in");
      const opacity = sel => {
        const el = card && card.querySelector(sel);
        return el ? +getComputedStyle(el).opacity : null;
      };
      return {
        hoverNone: matchMedia("(hover: none)").matches,
        pointerCoarse: matchMedia("(pointer: coarse)").matches,
        maxTouchPoints: navigator.maxTouchPoints,
        navTouch: document.documentElement.classList.contains("nav-touch"),
        settings: opacity(".nav-settings-btn"),
        note: opacity(".nav-note-btn"),
        more: opacity(".nav-card-more"),
        star: opacity('.nav-star-btn[data-starred="false"]'),
        // 没存账号密码的卡片本来就不渲染复制快捷条 → null 视为「隐藏」
        bar: opacity(".nav-card-actions:not(.nav-card-actions-always)"),
      };
    })()`);
    console.log("  触屏态：", JSON.stringify(touch));
    check("触摸模拟下媒体查询是 hover:none / pointer:coarse", touch.hoverNone === true && touch.pointerCoarse === true);
    check("html 挂上 nav-touch 且 maxTouchPoints ≥ 1", touch.navTouch === true && touch.maxTouchPoints >= 1);
    check(
        "触屏常显入口只留设置（左上角更多 / 笔记、星标与快捷条隐藏）",
        touch.settings === 1 &&
            touch.note === 0 &&
            touch.more === 0 &&
            touch.star === 0 &&
            (touch.bar === 0 || touch.bar === null),
        JSON.stringify({
            settings: touch.settings,
            note: touch.note,
            more: touch.more,
            star: touch.star,
            bar: touch.bar,
        })
    );
    await send("Emulation.setTouchEmulationEnabled", { enabled: false });
    console.log("  说明：本场景验证的是浏览器触摸模拟（媒体查询 + 常显入口），不含真机多点触控手势");

    const pageErrors = getErrors();
    console.log(`\n页面收集到的 console/异常（诊断用，可能含被拦截请求的报错）：${pageErrors.length} 条`);
    for (const e of pageErrors.slice(0, 5)) console.log("  - " + e.replace(/\s+/g, " ").slice(0, 180));

    console.log(failures === 0 ? "\n懒块失败 / 离线 / 触屏模拟 全部通过" : `\n${failures} 项未通过`);
    site.close();
    done(failures === 0 ? 0 : 1);
} catch (err) {
    bail(err);
}
