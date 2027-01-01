// script/visualGate.d.mts
// visualGate.mjs 的类型声明。
//
// 为什么需要它：判定逻辑本身是 .mjs（node 直接跑、里面不能写 TS 标注），
// 而 tests/visualGate.test.ts 要 import 它的纯函数做表驱动断言 ——
// 没有这份声明，strict 模式下测试会报 TS7016（implicit any）。
// 逻辑与注释以 .mjs 为准，这里只描述形状。

export interface VisualGateVerdict {
    /** true = 放行（全部一致，或只有观察期的几何差异） */
    ok: boolean;
    /** success = 全部一致；diff = 有几何差异但属于观察项；blocked = 阻断 */
    kind: "success" | "diff" | "blocked";
    /** 一行可读结论（打印在 CI 日志里） */
    message: string;
}

/** 视觉回归 summary.json → 门禁结论（纯函数：不读文件、不打印、不碰 process） */
export declare function decideVisualGate(summary: unknown): VisualGateVerdict;
