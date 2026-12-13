// 分享页 OG 注入（P0-1）：纯函数单测。
// 真正抓取 HTML 的链路由 worker 负责，这里钉住「不泄露口令内容 / 转义 / 只插 head」三条底线。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    buildShareMetaTags,
    injectShareMeta,
    parseSharePath,
    summarizeForMeta,
} from "../worker/shareMeta";

const TOKEN = "a".repeat(64);

test("parseSharePath：只认 64 位小写 hex 的 /s/ 与 /sg/", () => {
    assert.deepEqual(parseSharePath(`/s/${TOKEN}`), { kind: "note", token: TOKEN });
    assert.deepEqual(parseSharePath(`/sg/${TOKEN}`), { kind: "group", token: TOKEN });
    assert.equal(parseSharePath(`/s/${TOKEN}/extra`), null);
    assert.equal(parseSharePath(`/s/${"A".repeat(64)}`), null);
    assert.equal(parseSharePath("/s/short"), null);
    assert.equal(parseSharePath("/notes"), null);
});

test("设了口令的分享：标题与摘要都降级，不泄露内容", () => {
    const tags = buildShareMetaTags(
        { kind: "note", title: "机密笔记标题", description: "机密摘要", passwordProtected: true },
        `https://home.example/s/${TOKEN}`,
        "https://home.example"
    );
    assert.match(tags, /property="og:title" content="受保护的分享"/);
    assert.equal(tags.includes("机密笔记标题"), false, "标题不能出现在 meta 里");
    assert.equal(tags.includes("机密摘要"), false, "摘要不能出现在 meta 里");
});

test("正常分享：包含 og:title/description/url/image 与 canonical", () => {
    const tags = buildShareMetaTags(
        { kind: "note", title: "我的笔记", description: "一段摘要" },
        `https://home.example/s/${TOKEN}#hash`,
        "https://home.example/"
    );
    assert.match(tags, /property="og:title" content="我的笔记"/);
    assert.match(tags, /property="og:description" content="一段摘要"/);
    assert.match(tags, /property="og:url" content="https:\/\/home\.example\/s\/a{64}"/);
    assert.match(tags, /property="og:image" content="https:\/\/home\.example\/icons\/icon-512\.png"/);
    assert.match(tags, /rel="canonical" href="https:\/\/home\.example\/s\/a{64}"/);
    assert.match(tags, /name="twitter:card" content="summary_large_image"/);
});

test("标题里的引号会被转义，不能把 meta 属性截断", () => {
    const tags = buildShareMetaTags(
        { kind: "group", title: '他说"你好" & <script>' },
        "https://home.example/sg/" + TOKEN,
        "https://home.example"
    );
    assert.equal(tags.includes('content="他说"你好"'), false);
    assert.match(tags, /&quot;你好&quot;/);
    assert.equal(tags.includes("<script>"), false);
});

test("summarizeForMeta：剥掉代码/图片/标题符号，收敛空白并截断", () => {
    const text = summarizeForMeta("# 标题\n\n![图](x.png)\n\n`代码` [链接](https://x) " + "长".repeat(200));
    assert.equal(text.includes("![图]"), false);
    assert.equal(text.includes("```"), false);
    assert.equal(text.startsWith("标题"), true);
    assert.ok(text.length <= 120);
    assert.equal(text.includes("\n"), false);
});

test("injectShareMeta：只插在 </head> 前", () => {
    const out = injectShareMeta("<html><head><title>x</title></head><body></body></html>", "<meta name=x>");
    assert.ok(out.indexOf("<meta name=x>") > 0, "标签没插进去");
    assert.ok(out.indexOf("<meta name=x>") < out.indexOf("</head>"), "必须插在 </head> 之前");
    assert.equal(injectShareMeta("<html><body>no head</body></html>", "<meta>").includes("<meta>"), false);
});
