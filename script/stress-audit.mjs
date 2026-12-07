// 500 站点压力审计：只在本地/手动跑，不进默认 CI。
// 用法：node script/stress-audit.mjs [站点数]
process.env.AUDIT_STRESS_SITES = process.argv[2] || "500";
const { openBrowser, startSiteServer, findChrome } = await import("./auditEnv.mjs");
const site = await startSiteServer(0);
const browser = await openBrowser({ cdpPort: 9586, windowSize: "1745,1000" });
const wait = ms => new Promise(r => setTimeout(r, ms));
try {
    const t0 = Date.now();
    await browser.evaluate(`location.href=${JSON.stringify(site.url + "/?stress=1")}`);
    await wait(1800);
    // GroupCard 是按 IntersectionObserver + 600px 预挂载的；直接跳到页底会跳过中间分组，
    // 所以按视口逐步滚，才能把 500 张卡真正挂载出来。
    let y = 0;
    let cards = 0;
    const target = Number(process.env.AUDIT_STRESS_SITES);
    for (let i = 0; i < 60; i++) {
        const h = await browser.evaluate(`document.documentElement.scrollHeight`);
        y = Math.min(h, y + 700);
        await browser.evaluate(`scrollTo(0, ${y})`);
        await wait(300);
        cards = await browser.evaluate(`document.querySelectorAll("[data-site-id]").length`);
        if (cards >= target) break;
    }
    const elapsed = Date.now() - t0;
    const metrics = await browser.evaluate(`(() => {
        const cards = document.querySelectorAll("[data-site-id]").length;
        const first = performance.getEntriesByType("navigation")[0];
        const grid = document.querySelector("[data-site-id]")?.parentElement;
        return {
            cards,
            overflowX: document.documentElement.scrollWidth > innerWidth + 1,
            scrollHeight: document.documentElement.scrollHeight,
            navMs: first ? Math.round(first.domContentLoadedEventEnd) : null,
            gridWidth: grid ? Math.round(grid.getBoundingClientRect().width) : null,
            buttons: document.querySelectorAll("button").length,
        };
    })()`);
    // 搜索引擎：在首页搜索框里查最后一个压力站点
    const search = await browser.evaluate(`(() => {
        const input = document.querySelector('input[type="search"], input[placeholder*="搜索"]');
        if (!input) return { ok: false, reason: "no-search" };
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        setter.call(input, "压力站点 500");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return { ok: true };
    })()`);
    await wait(700);
    const searchResult = await browser.evaluate(`(() => {
        const cards = [...document.querySelectorAll("[data-site-id]")];
        return { visible: cards.length, has500: cards.some(c => (c.textContent || "").includes("压力站点 500")) };
    })()`);
    console.log(JSON.stringify({ chrome: findChrome(), elapsedMs: elapsed, metrics, search, searchResult }, null, 2));
} finally {
    try { site.close(); } catch {}
    browser.done(0);
}
