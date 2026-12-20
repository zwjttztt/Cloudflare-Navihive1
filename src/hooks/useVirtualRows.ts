// src/hooks/useVirtualRows.ts
// 分组卡片长列表的**行窗口**状态（2026-12-20）。窗口边界全部来自
// utils/virtualWindow 的 computeWindow / computeRowWindow / shouldVirtualize ——
// 这里只负责「量高度、听滚动、算列数、钉焦点」，不另写一套阈值或边界算法。
//
// 为什么是「行」而不是「卡片」：卡片是 flex-wrap 网格，一行 2/3/5/6/8/10 张取决于
// 视口宽（与 GroupCard 的列宽百分比同一套断点）。按行开窗 → 上下占位是整行高度的
// 整数倍，不会出现「半行露头」的错位。
//
// 高度从哪来（量不到怎么办）：
//   1. 刚进来（rowHeight = 0）只渲染**种子**：前两行（最多两行）按自然高度排版；
//   2. layout effect 里量每一行 `[data-vrow]` 的 getBoundingClientRect().height，
//      取最大值当 rowHeight；
//   3. 以后每渲染一批窗口行都再量一次：有行比 rowHeight 高（标签换行 / 长标题）就把
//      rowHeight 顶上去 —— 行上写的是 `minHeight` 而不是死高度，所以内容永不被裁。
//   4. 量不到（jsdom、祖先 display:none、被折叠隐藏）：首轮全 0 → 标记失败 →
//      调用方回退**全量渲染**（老路径）。绝不停在空窗 / 只画两行。
//
// 焦点：卡片带 `data-vindex`，focusin 记下下标；若焦点所在行被滚出窗口，只要离窗口
// 边缘不超过 OVERSCAN_ROWS 行就把它钉住（否则卸载会把焦点丢到 body —— 静默失焦）。
// 再远就按原生虚拟列表的语义释放（焦点随卸载释放），DOM 不会被钉成无限长。

import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type FocusEvent,
    type RefObject,
} from "react";
import {
    columnsForView,
    computeRowWindow,
    shouldVirtualize,
    type VirtualViewMode,
} from "../utils/virtualWindow";

/** 视口上下各多渲染几行：快速滚动不露白；也留给方向键导航几行余量 */
export const VIRTUAL_OVERSCAN_ROWS = 4;

export interface VirtualRowSlice {
    /** 行号（0 基） */
    row: number;
    /** 该行覆盖的条目下标区间 [start, end) */
    start: number;
    end: number;
}

export interface UseVirtualRowsOptions {
    /** 业务闸门（排序 / 筛选 / 多选等已排除）；还要过 shouldVirtualize 的条数阈值 */
    enabled: boolean;
    /** 条目（卡片 / 笔记）总数 */
    count: number;
    view: VirtualViewMode;
    /** 这串变了就丢掉已量到的行高重新量（换分组 / 切密度 / 换数据版本…） */
    resetKey: string;
}

export interface VirtualRows {
    /**
     * full   —— 不虚拟化：调用方按原样渲染全部（或原有分批）
     * seed   —— 首次量高度：只渲染 rows 给的前两行
     * window —— 虚拟窗口生效：渲染 rows + 上下占位
     */
    mode: "full" | "seed" | "window";
    cols: number;
    rows: VirtualRowSlice[];
    padTop: number;
    padBottom: number;
    rowHeight: number;
    /** 挂在外层容器上（量滚动位置 / 收 focusin / 找 [data-vrow]） */
    containerRef: RefObject<HTMLDivElement | null>;
    onFocusCapture: (e: FocusEvent<HTMLElement>) => void;
    onBlurCapture: (e: FocusEvent<HTMLElement>) => void;
}

function viewportSize(): { width: number; height: number } {
    if (typeof window === "undefined") return { width: 0, height: 0 };
    return {
        width: window.innerWidth || 0,
        height: window.innerHeight || 0,
    };
}

export function useVirtualRows({
    enabled,
    count,
    view,
    resetKey,
}: UseVirtualRowsOptions): VirtualRows {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [vp, setVp] = useState(() => viewportSize());
    const cols = columnsForView(view, vp.width);

    const [rowHeight, setRowHeight] = useState(0);
    const [measureFailed, setMeasureFailed] = useState(false);
    const [scrollTop, setScrollTop] = useState(0);
    const [focusIndex, setFocusIndex] = useState<number | null>(null);

    const candidate = enabled && shouldVirtualize(count);

    // 视口变化（列数 / 可视高度都会跟着变）→ 更新快照；列数变了下面会重新量行高
    useEffect(() => {
        if (!candidate) return;
        const onResize = () => {
            const next = viewportSize();
            setVp(prev =>
                prev.width === next.width && prev.height === next.height ? prev : next
            );
        };
        window.addEventListener("resize", onResize, { passive: true });
        return () => window.removeEventListener("resize", onResize);
    }, [candidate]);

    // 换组 / 切视图 / 切密度 / 列数变化：行高作废，重新走种子量一次
    // 首次挂载不重置：初次状态本来就是 0，而下面的量高 layout effect 会在同一轮里
    // 把实测值写进来 —— 这里再 setRowHeight(0) 会把它盖回去，列表永远停在种子态。
    // 真正换组/切密度/列数变化时才清状态；用 layout effect 且排在量高之前，保证顺序。
    const lastResetRef = useRef<string | null>(null);
    useLayoutEffect(() => {
        const key = `${resetKey}|${cols}|${view}`;
        if (lastResetRef.current === null) {
            lastResetRef.current = key;
            return;
        }
        if (lastResetRef.current === key) return;
        lastResetRef.current = key;
        setRowHeight(0);
        setMeasureFailed(false);
        setScrollTop(0);
        setFocusIndex(null);
    }, [resetKey, cols, view]);

    // 行高来自实际渲染测量：种子行 / 窗口行渲染后都量；量不到首轮就回退全量
    useLayoutEffect(() => {
        if (!candidate || measureFailed) return;
        const root = containerRef.current;
        if (!root) return;
        const rows = root.querySelectorAll<HTMLElement>("[data-vrow]");
        if (rows.length === 0) return;
        let max = 0;
        rows.forEach(el => {
            const h = el.getBoundingClientRect?.().height ?? 0;
            if (Number.isFinite(h) && h > max) max = h;
        });
        if (max <= 0) {
            // 种子阶段就量不到：环境没有布局（jsdom）或祖先被隐藏 → 回退全量渲染
            if (rowHeight <= 0) setMeasureFailed(true);
            return;
        }
        if (rowHeight <= 0) {
            setRowHeight(max);
            return;
        }
        // 有行比当前行高更高（换行 / 长标题）：把统一行高顶上去；行是 minHeight，不会裁内容
        if (max > rowHeight + 0.5) setRowHeight(max);
        // 量的是「这次渲染出来的行」：凡是影响渲染出哪些行（以及重置）的状态都在依赖里。
        // 每次量到的 max 一旦与 rowHeight 相等就不再 setState（收敛，不会死循环）。
    }, [candidate, measureFailed, rowHeight, count, cols, scrollTop, vp.width, vp.height, focusIndex, resetKey, view]);

    // 滚动 / 尺寸变化 → 只更新一个数（scrollTop）；窗口区间在渲染期纯计算得出。
    // passive + rAF 节流：滚动每帧最多算一次，不阻塞合成线程。
    useEffect(() => {
        if (!candidate || measureFailed || rowHeight <= 0) return;

        const measure = () => {
            const el = containerRef.current;
            if (!el) return;
            const rect = el.getBoundingClientRect();
            // 容器顶边滚出视口上方多少 px = 已滚进容器内容的 scrollTop
            const next = Math.max(0, -(rect?.top ?? 0));
            setScrollTop(prev => (Math.abs(prev - next) < 0.5 ? prev : next));
        };
        measure();

        let raf = 0;
        const rafFn: (cb: FrameRequestCallback) => number =
            typeof requestAnimationFrame === "function"
                ? cb => requestAnimationFrame(cb)
                : cb => setTimeout(() => cb(Date.now()), 16) as unknown as number;
        const cancelFn: (id: number) => void =
            typeof cancelAnimationFrame === "function"
                ? id => cancelAnimationFrame(id)
                : id => clearTimeout(id);
        const schedule = () => {
            if (raf) return;
            raf = rafFn(() => {
                raf = 0;
                measure();
            });
        };
        const onResize = () => {
            const next = viewportSize();
            setVp(prev =>
                prev.width === next.width && prev.height === next.height ? prev : next
            );
            schedule();
        };
        // capture：滚动事件不冒泡，但捕获阶段能从任意滚动容器（window / 内层 overflow）收到
        window.addEventListener("scroll", schedule, { passive: true, capture: true });
        window.addEventListener("resize", onResize, { passive: true });
        return () => {
            window.removeEventListener("scroll", schedule, true);
            window.removeEventListener("resize", onResize);
            if (raf) cancelFn(raf);
        };
    }, [candidate, measureFailed, rowHeight]);

    const onFocusCapture = useCallback((e: FocusEvent<HTMLElement>) => {
        const target = e.target as HTMLElement | null;
        const host = target?.closest?.("[data-vindex]") as HTMLElement | null;
        if (!host) return;
        const idx = Number(host.getAttribute("data-vindex"));
        if (!Number.isFinite(idx)) return;
        setFocusIndex(prev => (prev === idx ? prev : idx));
    }, []);
    const onBlurCapture = useCallback((e: FocusEvent<HTMLElement>) => {
        const next = e.relatedTarget as Node | null;
        // 焦点还在本容器里只是换了一张卡：不算离开
        if (next && e.currentTarget.contains(next)) return;
        setFocusIndex(null);
    }, []);

    if (!candidate || measureFailed) {
        return {
            mode: "full",
            cols,
            rows: [],
            padTop: 0,
            padBottom: 0,
            rowHeight,
            containerRef,
            onFocusCapture,
            onBlurCapture,
        };
    }

    // 种子：还没量到行高，先按自然高度画前两行（量完立刻切 window；量不到退回 full）
    if (rowHeight <= 0) {
        const totalRows = Math.ceil(count / cols);
        const rows: VirtualRowSlice[] = [];
        for (let r = 0; r < Math.min(2, totalRows); r++) {
            rows.push({ row: r, start: r * cols, end: Math.min(count, (r + 1) * cols) });
        }
        return {
            mode: "seed",
            cols,
            rows,
            padTop: 0,
            padBottom: 0,
            rowHeight: 0,
            containerRef,
            onFocusCapture,
            onBlurCapture,
        };
    }

    const win = computeRowWindow({
        count,
        cols,
        rowHeight,
        scrollTop,
        viewportHeight: vp.height,
        overscan: VIRTUAL_OVERSCAN_ROWS,
    });
    let start = win.start;
    let end = win.end;
    // 焦点行钉住（有界）：被滚出窗口但离边缘不超过 overscan 行时，把它那一行钉住，
    // 否则卡片一卸载 focus 就掉到 body（静默失焦）。离得太远则不钉（避免 DOM 被拖长）。
    if (focusIndex !== null && focusIndex >= 0 && focusIndex < count && win.rows > 0) {
        const row = Math.min(win.rows - 1, Math.floor(focusIndex / cols));
        if (row < start && start - row <= VIRTUAL_OVERSCAN_ROWS) start = row;
        else if (row >= end && row - end < VIRTUAL_OVERSCAN_ROWS) end = row + 1;
    }
    const rows: VirtualRowSlice[] = [];
    for (let r = start; r < end; r++) {
        rows.push({ row: r, start: r * cols, end: Math.min(count, (r + 1) * cols) });
    }
    return {
        mode: "window",
        cols,
        rows,
        padTop: start * rowHeight,
        padBottom: Math.max(0, (win.rows - end) * rowHeight),
        rowHeight,
        containerRef,
        onFocusCapture,
        onBlurCapture,
    };
}
