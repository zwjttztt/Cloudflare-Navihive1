// tests/manifestVersion.test.ts
// 构建期改写 manifest.webmanifest 图标 URL 的纯函数（script/manifest-version.mjs）。
//
// 为什么需要它：PWA 图标 URL 不带版本号时，换图后浏览器/CDN 会继续用缓存里的旧图
// （/icons/* 是 7 天缓存）。源文件 public/manifest.webmanifest 是品牌真源、不能写死
// 版本号，所以只能在构建末尾给产物加 `?v=<版本>`。这里钉住改写规则与幂等性。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { versionManifestIcons } from "../script/manifest-version.mjs";

const here = dirname(fileURLToPath(import.meta.url));

function readProjectFile(rel: string): string {
    for (let dir = here, i = 0; i < 6; i++) {
        try {
            return readFileSync(resolve(dir, rel), "utf8");
        } catch {
            dir = dirname(dir);
        }
    }
    throw new Error(`找不到 ${rel}`);
}

const SAMPLE = JSON.stringify(
    {
        name: "Navihive 导航站",
        icons: [
            { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icons/icon-512.png?rev=1", sizes: "512x512", type: "image/png" },
            { sizes: "any", type: "image/svg+xml" },
        ],
    },
    null,
    4
);

test("图标 URL 追加 ?v= 版本号，已有查询串时用 & 连接", () => {
    const out = JSON.parse(versionManifestIcons(SAMPLE, "44.9.0"));
    assert.equal(out.icons[0].src, "/icons/icon-192.png?v=44.9.0");
    assert.equal(out.icons[1].src, "/icons/icon-512.png?rev=1&v=44.9.0");
    assert.equal(out.icons[2].src, undefined, "没有 src 的图标项原样保留");
    assert.equal(out.name, "Navihive 导航站", "其余字段与顺序不变");
});

test("已有 v= 参数时就地替换，重复调用幂等", () => {
    const once = versionManifestIcons(SAMPLE, "44.9.0");
    const twice = versionManifestIcons(once, "44.9.0");
    assert.equal(twice, once, "同一版本重复改写不应叠加出 ?v=1?v=2");
    const bumped = JSON.parse(versionManifestIcons(once, "45.0.0"));
    assert.equal(bumped.icons[0].src, "/icons/icon-192.png?v=45.0.0");
    assert.equal(bumped.icons[1].src, "/icons/icon-512.png?rev=1&v=45.0.0");
});

test("没有 icons 字段时原样返回；版本号为空时原样返回", () => {
    const plain = '{"name":"x"}';
    assert.equal(versionManifestIcons(plain, "1.0.0"), plain);
    assert.equal(versionManifestIcons(SAMPLE, ""), SAMPLE);
});

test("真实 public/manifest.webmanifest 改写后所有图标都带版本且品牌字段不丢", () => {
    const raw = readProjectFile("public/manifest.webmanifest");
    const out = JSON.parse(versionManifestIcons(raw, "44.9.0"));
    const before = JSON.parse(raw);
    assert.equal(out.name, before.name);
    assert.equal(out.short_name, before.short_name);
    assert.equal(out.icons.length, before.icons.length);
    for (const icon of out.icons) {
        assert.match(icon.src, /[?&]v=44\.9\.0$/);
    }
});
