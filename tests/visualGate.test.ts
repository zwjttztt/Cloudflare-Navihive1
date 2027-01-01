// tests/visualGate.test.ts
// 视觉回归 CI 门禁判定（script/visualGate.mjs）的表驱动守卫。
//
// 背景（2027-01-01）：vault/recycle 两处陈旧入口让视觉回归在 CI 里中断了数周，
// 却被 continue-on-error 吞成绿灯（假绿）。新口径：几何差异（diff）继续观察
// （CI 实测 7 个 MUI 对话框场景跨机器字体差 10~22px），但脚本/页面中断、缺证据、
// 缺基线、损坏、0 用例必须阻断。本测试钉死「哪些放行、哪些阻断」。
import test from "node:test";
import assert from "node:assert/strict";
import { decideVisualGate } from "../script/visualGate.mjs";

const CASE = { case: "desktop-home-light", status: "一致", diffCount: 0, error: null };
const base = {
    schema: 1,
    mode: "compare",
    status: "success",
    exitCode: 0,
    error: null,
    cases: [CASE],
};

test("全部一致 → 放行", () => {
    const r = decideVisualGate(base);
    assert.equal(r.ok, true);
    assert.equal(r.kind, "success");
});

test("只有几何/样式差异 → 放行（观察项），并列出差异用例", () => {
    const r = decideVisualGate({
        ...base,
        status: "diff",
        exitCode: 1,
        error: "1 个用例与基线不一致",
        cases: [
            CASE,
            { case: "desktop-vault", status: "有差异", diffCount: 3, error: null },
        ],
    });
    assert.equal(r.ok, true);
    assert.equal(r.kind, "diff");
    assert.match(r.message, /desktop-vault/);
});

test("脚本中断（status=error）→ 阻断（这正是 v46.5.0 之前被 continue-on-error 吞掉的假绿）", () => {
    const r = decideVisualGate({
        ...base,
        status: "error",
        exitCode: 1,
        error: 'desktop-vault: 左栏没有 data-workspace-nav="vault"',
        cases: [
            CASE,
            { case: "desktop-vault", status: "中断", diffCount: 0, error: '左栏没有 data-workspace-nav="vault"' },
        ],
    });
    assert.equal(r.ok, false);
    assert.equal(r.kind, "blocked");
    assert.match(r.message, /带错误|status=error/);
    assert.match(r.message, /desktop-vault/);
});

test("页面自身报错（page-errors）→ 阻断", () => {
    const r = decideVisualGate({ ...base, status: "page-errors", exitCode: 1, error: "页面自身 2 条报错" });
    assert.equal(r.ok, false);
});

test("缺基线（no-baseline）→ 阻断并提示重录", () => {
    const r = decideVisualGate({
        ...base,
        status: "no-baseline",
        cases: [{ case: "desktop-new", status: "无基线", diffCount: 0, error: null }],
    });
    assert.equal(r.ok, false);
    assert.match(r.message, /no-baseline/);
});

test("证据/形状异常一律阻断：缺失、损坏、错 schema、update 模式、0 用例、case 带 error", () => {
    assert.equal(decideVisualGate(null).ok, false);
    assert.equal(decideVisualGate("oops").ok, false);
    assert.equal(decideVisualGate({ ...base, schema: 2 }).ok, false);
    assert.equal(decideVisualGate({ ...base, mode: "update" }).ok, false);
    assert.equal(decideVisualGate({ ...base, cases: [] }).ok, false);
    assert.equal(
        decideVisualGate({
            ...base,
            status: "diff",
            cases: [{ case: "x", status: "有差异", diffCount: 1, error: "采集失败" }],
        }).ok,
        false
    );
    // status=diff 但根本没有差异用例 → 结构自相矛盾，阻断
    assert.equal(decideVisualGate({ ...base, status: "diff" }).ok, false);
});
