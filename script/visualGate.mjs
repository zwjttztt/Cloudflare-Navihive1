// script/visualGate.mjs
// 视觉回归 CI 门禁判定（纯函数，单测见 tests/visualGate.test.ts）。
//
// 背景（2027-01-01 阶段 0）：视觉回归自 2026-10-24 起以 continue-on-error 观察期
// 接入 CI；2026-12-16 保险库迁到顶栏、2026-12-13 回收站迁到「数据与维护」后，
// 旧脚本还在点设置左栏 / 备份面板 —— 两处场景直接中断，却被 continue-on-error
// 吞成了「整条流水线绿灯」。2027-01-01 修好入口并重录基线后，CI 实跑又确认了
// 原始注释说的跨机器字体差异：27 个用例里 20 个（首页/记事本/设置/分享）一致，
// 7 个 MUI 对话框表单场景（vault/recycle/audit × 3 视口）按钮宽度 / 文本框高度
// 差 10~22px —— 全部来自文本度量，不是布局回归。
//
// 结论口径（写入 ci.yml）：
//   · 几何/样式「有差异」(status=diff) 与「无基线」属于观察项，不阻断；
//   · 脚本/场景中断 (error)、页面自身报错 (page-errors)、缺证据/损坏/0 用例 → 阻断。
//     「假绿」正来自这一类被吞掉的失败，必须先堵死。
//   · 统一容器重录基线后再评估把 diff 升级为阻断（复核日 2027-04-01，见 ci.yml 注释）。

/**
 * @param {unknown} summary visual-regression.mjs 落盘的 summary.json 内容
 * @returns {{ ok: boolean, kind: "success" | "diff" | "blocked", message: string }}
 */
export function decideVisualGate(summary) {
    if (!summary || typeof summary !== "object") {
        return { ok: false, kind: "blocked", message: "summary.json 缺失或不是 JSON 对象" };
    }
    const s = /** @type {Record<string, unknown>} */ (summary);
    if (s.schema !== 1) {
        return { ok: false, kind: "blocked", message: `summary.schema=${String(s.schema)}，不认识的格式` };
    }
    if (s.mode !== "compare") {
        return {
            ok: false,
            kind: "blocked",
            message: `summary.mode=${String(s.mode)}：CI 只允许比对模式（--update 录基线不该进门禁）`,
        };
    }
    const cases = Array.isArray(s.cases) ? s.cases : [];
    if (cases.length === 0) {
        return { ok: false, kind: "blocked", message: "summary.cases 为空：一个用例都没跑" };
    }
    const errored = cases.filter(c => c && typeof c === "object" && c.error);
    if (errored.length > 0) {
        const first = /** @type {{ case?: string, error?: unknown }} */ (errored[0]);
        return {
            ok: false,
            kind: "blocked",
            message: `有 ${errored.length} 个用例带错误（如 ${String(first.case)}：${String(first.error)}）`,
        };
    }
    if (s.status === "success") {
        return { ok: true, kind: "success", message: `全部 ${cases.length} 个用例一致` };
    }
    if (s.status === "diff") {
        const diffCases = cases
            .filter(c => c && typeof c === "object" && c.status === "有差异")
            .map(c => /** @type {{ case?: string }} */ (c).case);
        if (diffCases.length === 0) {
            return { ok: false, kind: "blocked", message: "status=diff 但没有任何「有差异」用例" };
        }
        return {
            ok: true,
            kind: "diff",
            message:
                `${diffCases.length} 个用例与基线有几何差异（观察项，不阻断；证据见 artifact visual-regression）：` +
                diffCases.slice(0, 12).join("、") +
                (diffCases.length > 12 ? " 等" : ""),
        };
    }
    const detail = typeof s.error === "string" && s.error ? `：${s.error.split("\n")[0]}` : "";
    return {
        ok: false,
        kind: "blocked",
        message: `视觉回归未完成（status=${String(s.status)}${detail}）—— 脚本/场景中断或页面报错，必须修复`,
    };
}
