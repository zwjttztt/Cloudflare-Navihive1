import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeDescription } from "../src/utils/description";

test("空描述给空态文案", () => {
    assert.equal(summarizeDescription(""), "暂无描述");
    assert.equal(summarizeDescription("   "), "暂无描述");
});

test("短描述原样保留", () => {
    assert.equal(summarizeDescription("一个在线游戏平台"), "一个在线游戏平台");
});

test("优先保留第一个完整分句，不切半句", () => {
    assert.equal(
        summarizeDescription("Steam 是全球最大的 PC 游戏平台。提供购买、下载和社区功能。"),
        "Steam 是全球最大的 PC 游戏平台"
    );
    assert.equal(
        summarizeDescription("一个直播平台，提供多种类型的直播内容，包括体育、娱乐等。"),
        "一个直播平台"
    );
});

test("第一句超长时退到第一个分句，不加省略号", () => {
    const result = summarizeDescription(
        "Majestic Soul 是一个在线游戏平台，提供多种类型的游戏、社区和活动。",
        24
    );
    assert.equal(result, "Majestic Soul 是一个在线游戏平台");
});

test("没有标点的超长句才按字数截断并加省略号", () => {
    const result = summarizeDescription("一二三四五六七八九十一二三四五六七八九十一二三四五", 12);
    assert.equal(result, "一二三四五六七八九十一二…");
});

test("英文尽量不切在单词中间", () => {
    const result = summarizeDescription("Cloudflare Dashboard Analytics Overview", 20);
    assert.ok(result.endsWith("…"));
    assert.ok(!result.includes("Over…"), result);
});

test("自定义上限生效", () => {
    const result = summarizeDescription("短描述", 2);
    assert.equal(result, "短描述");
});
