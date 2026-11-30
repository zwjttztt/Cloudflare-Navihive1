// src/hooks/useImportPreviewBridge.ts
// 导入前差异预览的 promise 桥（39.3.2）。
//
// 只保留「一个 state + 一个 resolve ref + 两个函数」，刻意留在首屏：
// 预览框挂在 App 的 ChunkBoundary 里（断网时单独报错，不能把整站换掉），
// 而重得多的备份控制器已经搬进设置懒块。若把这段也搬走，ChunkBoundary 会被
// 提升成一个新的首屏共享块 —— 首屏 JS 块 8→9，多一次往返（实测）。
import { useRef, useState } from "react";
import type { ExportData } from "../API/http";

export interface ImportPreviewState {
    data: ExportData;
    /** 覆盖模式下预览要列「将删除」清单（值本身仍以确认导入时的调用为准） */
    overwrite?: boolean;
}

export function useImportPreviewBridge() {
    const [importPreview, setImportPreview] = useState<ImportPreviewState | null>(null);
    const resolveRef = useRef<((result: ExportData | null) => void) | null>(null);

    const requestImportPreview = (data: ExportData, overwrite: boolean) => {
        setImportPreview({ data, overwrite });
        return new Promise<ExportData | null>(resolve => {
            resolveRef.current = resolve;
        });
    };

    const closeImportPreview = (result: ExportData | null) => {
        setImportPreview(null);
        const resolve = resolveRef.current;
        resolveRef.current = null;
        resolve?.(result);
    };

    return { importPreview, requestImportPreview, closeImportPreview };
}
