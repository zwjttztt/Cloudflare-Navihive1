// shared/ogMeta.ts：社交卡片元信息绝对化（2026-12-17 P2-M3）
import { test } from "node:test";
import assert from "node:assert/strict";
import { absoluteSocialMeta } from "../shared/ogMeta";

const HTML = `<!doctype html><html><head><title>Navihive 导航站</title>
<meta property="og:image" content="/icons/icon-512.png" />
<meta name="twitter:image" content="/icons/icon-512.png" />
</head><body><div id="root"></div></body></html>`;

test("相对社交图片 URL 改成请求 origin 的绝对地址", () => {
    const out = absoluteSocialMeta(HTML, "https://myhp.zwjttzt.com/");
    assert.ok(out.includes('content="https://myhp.zwjttzt.com/icons/icon-512.png"'));
    assert.equal((out.match(/myhp\.zwjttzt\.com\/icons\/icon-512\.png/g) ?? []).length, 2);
    assert.ok(!out.includes('content="/icons/icon-512.png"'));
});

test("补齐 og:url 与 canonical，且重复调用不会插第二条", () => {
    const once = absoluteSocialMeta(HTML, "https://home.zwjttzt.com");
    assert.ok(once.includes('<meta property="og:url" content="https://home.zwjttzt.com/" />'));
    assert.ok(once.includes('<link rel="canonical" href="https://home.zwjttzt.com/" />'));
    const twice = absoluteSocialMeta(once, "https://home.zwjttzt.com");
    assert.equal((twice.match(/property="og:url"/g) ?? []).length, 1);
    assert.equal((twice.match(/rel="canonical"/g) ?? []).length, 1);
    assert.ok(!twice.includes("https://home.zwjttzt.com//icons"));
});

test("已经绝对化的图片原样保留；没有 head 时不硬造标签", () => {
    const abs = HTML.replace(/content="\/icons/g, 'content="https://cdn.example.com/icons');
    const out = absoluteSocialMeta(abs, "https://myhp.zwjttzt.com");
    assert.ok(out.includes('content="https://cdn.example.com/icons/icon-512.png"'));
    assert.equal(absoluteSocialMeta("no head here", "https://x.example"), "no head here");
});
