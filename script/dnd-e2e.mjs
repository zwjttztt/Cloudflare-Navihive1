// script/dnd-e2e.mjs
// 真实浏览器里的跨组拖拽回归：不是 handler 单测，也不是 jsdom。
//
// 为什么必须单独有这一条：
//   - 2026-11 的 React #185 只在真实 DndContext + 指针传感器 + 真实布局下出现；
//   - tests/sortController.dom.test.tsx 直接调 handleSiteSortDragOver/End，
//     能证明「写回逻辑对」，但证明不了「dnd-kit 的碰撞/测量不会把组件打崩」；
//   - jsdom 里没有 PointerEvent 传感器，DragOverlay 也不会挂载（测试注释已写明）。
//
// 本脚本用现有 auditEnv 的 dist + API 桩 + headless Chrome CDP：
//   1. 点分组菜单进入「排序」；
//   2. 用 Input.dispatchMouseEvent 真实按下/移动/松开，20 轮同组/跨组交替；
//   3. 监听 Runtime.exceptionThrown 与 console.error，出现 React #185 立即失败；
//   4. 取消后必须回滚；再次进入排序并保存后必须退出排序模式。
//
// 用法：npm run build && node script/dnd-e2e.mjs
//      CHROME_PATH / AUDIT_CDP_PORT 可覆盖环境。

import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DIST, openBrowser, startSiteServer, waitRendered } from "./auditEnv.mjs";

if (!fs.existsSync(DIST)) {
    console.error(`找不到 ${DIST}，先跑 npm run build`);
    process.exit(1);
}

const SITE_PORT = Number(process.env.AUDIT_SITE_PORT || 0);
const CDP_PORT = Number(process.env.AUDIT_CDP_PORT || 9541);
const ROUNDS = Number(process.env.DND_ROUNDS || 20);

const site = await startSiteServer(SITE_PORT);
const { evaluate, send, done, chromePath, getErrors } = await openBrowser({
    cdpPort: CDP_PORT,
    windowSize: "1440,950",
});

const bail = err => {
    console.error("DND 探针异常：", err?.stack || err);
    try {
        site.close();
    } catch {
        // 已关闭
    }
    done(1);
};
process.on("uncaughtException", bail);
process.on("unhandledRejection", bail);

console.log(`Chrome: ${chromePath}`);
console.log(`页面: ${site.url}`);
console.log(`轮数: ${ROUNDS}\n`);

/** 轮询一个页面表达式，直到返回 truthy */
async function waitFor(expression, { timeoutMs = 10_000, label = expression } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            if (await evaluate(expression)) return;
        } catch {
            // 导航/渲染中，下一轮再试
        }
        await sleep(200);
    }
    throw new Error(`等待超时：${label}`);
}

/** 元素中心点（先滚到视口中央，避免被 sticky 头挡住） */
async function centerOf(selector) {
    const sel = JSON.stringify(selector);
    const exists = await evaluate(`Boolean(document.querySelector(${sel}))`);
    if (!exists) throw new Error(`找不到元素：${selector}`);
    await evaluate(`document.querySelector(${sel}).scrollIntoView({ block: "center", inline: "center" })`);
    await sleep(220);
    const point = await evaluate(`(() => {
        const el = document.querySelector(${sel});
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!point || point.w <= 0 || point.h <= 0) {
        throw new Error(`元素没有可见尺寸：${selector} ${JSON.stringify(point)}`);
    }
    return point;
}

/** 真实指针拖拽：按下 → 多次移动（超过 PointerSensor distance:5）→ 松开 */
async function dragCard(fromId, toId) {
    const from = await centerOf(`[data-site-id="${fromId}"]`);
    const to = await centerOf(`[data-site-id="${toId}"]`);

    await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: from.x,
        y: from.y,
        button: "none",
    });
    await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: from.x,
        y: from.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
    });

    // 12 步、约 180ms：既超过激活阈值，也给 dnd-kit 的测量留出帧
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: from.x + (to.x - from.x) * t,
            y: from.y + (to.y - from.y) * t,
            button: "left",
            buttons: 1,
        });
        await sleep(16);
    }
    await sleep(120);
    await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: to.x,
        y: to.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
    });
    // 等 React 提交 + dnd-kit 清理 overlay
    await sleep(420);
}

/** 当前分组顺序：[[group1, [siteIds]], ...] */
async function readOrder() {
    return evaluate(`(() => [...document.querySelectorAll('[data-group-anchor]')].map(g => ({
        group: Number(g.dataset.groupAnchor),
        sites: [...g.querySelectorAll('[data-site-id]')].map(el => Number(el.dataset.siteId))
    })))()`);
}

/** 进入「站点排序」模式：打开第一个分组的更多菜单 → 点排序 */
async function enterSiteSort() {
    await waitFor(`document.body.innerText.includes('添加卡片')`, { label: "首页渲染" });
    const clicked = await evaluate(`(() => {
        const btn = document.querySelector('[aria-label="更多分组操作"]');
        if (!btn) return "no-menu-button";
        btn.click();
        return "ok";
    })()`);
    if (clicked !== "ok") throw new Error(`无法打开分组菜单：${clicked}`);
    await sleep(320);
    const item = await evaluate(`(() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        const target = items.find(el => (el.textContent || "").trim() === "排序");
        if (!target) return items.map(el => (el.textContent || "").trim()).join(" | ");
        target.click();
        return "ok";
    })()`);
    if (item !== "ok") throw new Error(`找不到「排序」菜单项：${item}`);
    await waitFor(`document.body.innerText.includes('取消编辑')`, { label: "进入排序模式" });
    await sleep(250);
}

async function clickButtonByText(text) {
    const result = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].find(el => (el.textContent || "").trim() === ${JSON.stringify(text)});
        if (!btn) return "not-found";
        btn.click();
        return "ok";
    })()`);
    if (result !== "ok") throw new Error(`找不到按钮「${text}」`);
    await sleep(350);
}

// 期望：两个分组；卡片 11 从 group1 出发，与 group2 的 13、group1 的 12 交替拖
await evaluate(`location.href = ${JSON.stringify(site.url + "/?t=" + Date.now())}`);
await waitRendered(evaluate, { minButtons: 20 });
await waitFor(`document.querySelectorAll('[data-group-anchor]').length >= 2`, {
    label: "至少两个分组",
});
// ⚠️ 还要等**卡片全部挂载**再拍初始快照：CI 比本机慢，group2 的卡片（13）可能还在
//    异步渲染，这时 readOrder 读到的是空数组；20 轮后 13 出现，就被断言成
//    「没回到初始结构」——纯竞态假红（2026-12-09 CI 撞到过一次，本地从没复现）。
await waitFor(`document.querySelectorAll('[data-site-id]').length >= 3`, {
    label: "三个站点卡片都挂载",
});
const initial = await readOrder();
console.log("初始顺序：", JSON.stringify(initial));
if (initial.length < 2) throw new Error("需要至少两个分组才能跑跨组拖拽");
await enterSiteSort();

for (let round = 0; round < ROUNDS; round++) {
    const target = round % 2 === 0 ? 13 : 12;
    await dragCard(11, target);
    const order = await readOrder();
    if (round === 0 || round === ROUNDS - 1) {
        console.log(`第 ${round + 1} 轮（11 → ${target}）：`, JSON.stringify(order));
    }
}

const afterRounds = await readOrder();
// 20 轮后（偶数轮去 group2、奇数轮回 group1）应回到初始结构
const normalize = value => JSON.stringify(value);
if (normalize(afterRounds) !== normalize(initial)) {
    throw new Error(`20 轮后顺序没有回到初始结构：\n初始 ${normalize(initial)}\n实际 ${normalize(afterRounds)}`);
}

// 取消必须整体回滚
await clickButtonByText("取消编辑");
const afterCancel = await readOrder();
if (normalize(afterCancel) !== normalize(initial)) {
    throw new Error(`取消后没有回滚：\n初始 ${normalize(initial)}\n实际 ${normalize(afterCancel)}`);
}
console.log("取消后回滚：OK");

// 再拖一次并保存：必须退出排序模式，且不报 React #185
await enterSiteSort();
await dragCard(11, 13);
const beforeSave = await readOrder();
console.log("保存前：", JSON.stringify(beforeSave));
await clickButtonByText("保存");
await waitFor(`!document.body.innerText.includes('取消编辑')`, { label: "保存后退出排序模式" });
console.log("保存后退出排序：OK");

const reactErrors = getErrors().filter(message =>
    /Minified React error|React #185|Maximum update depth|Cannot update a component/i.test(message)
);
if (reactErrors.length > 0) {
    console.error("检测到 React 运行时错误：");
    for (const message of reactErrors.slice(0, 10)) console.error("  -", message);
    throw new Error(`React 运行时错误 ${reactErrors.length} 条`);
}

console.log(`\nDND E2E PASS：${ROUNDS} 轮真实拖拽，无 React #185，取消回滚/保存退出均正常。`);
try {
    site.close();
} catch {
    // 已关闭
}
done(0);
