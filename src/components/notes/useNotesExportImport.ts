// src/components/notes/useNotesExportImport.ts
// 记事本「整库导出 / 导入」三个回调（2026-12 大文件拆分，从 useNotesPageModel.tsx 原样搬出）。
// ⚠️ 只做搬家，注释 / 文案 / 行为一字未改：导出前按本次真正导出的 full 现算站点指纹。
import { useCallback } from "react";
import type { Note, NoteImportProgress, NotesImportPayload } from "../../API/types";
import type { ExportFolderTags } from "./exportNotes";
import { exportAllNotesJson, exportAllNotesZip } from "./exportNotes";
import { importNotesFile as runImportNotesFile } from "./importNotesFile";
import type { NotesPageProps } from "./notesPageCtx";

export interface NotesExportImportDeps {
    notes: Note[];
    onLoadFullNotes?: NotesPageProps["onLoadFullNotes"];
    folderTags?: ExportFolderTags;
    uploadApi?: NotesPageProps["uploadApi"];
    onNotify?: NotesPageProps["onNotify"];
    siteLinkApi?: NotesPageProps["siteLinkApi"];
    shareApi?: NotesPageProps["shareApi"];
    onDatasetChanged?: NotesPageProps["onDatasetChanged"];
}

export function useNotesExportImport({
    notes,
    onLoadFullNotes,
    folderTags,
    uploadApi,
    onNotify,
    siteLinkApi,
    shareApi,
    onDatasetChanged,
}: NotesExportImportDeps) {
    const exportAllData = useCallback(async () => {
        const full = onLoadFullNotes ? await onLoadFullNotes() : notes;
        // 站点指纹按这次真正导出的 full 现算，不能用组件顶层的 notes：
        // 没写 boundSites 时服务端会把 notes[].site_id 全部置 null（删笔记再导入就丢绑定）。
        const ids = new Set(full.map(n => n.site_id).filter((id): id is number => typeof id === "number"));
        const boundSites = (siteLinkApi?.list() ?? [])
            .filter(s => typeof s.id === "number" && ids.has(s.id))
            .map(s => ({ id: s.id!, name: s.name || "", url: s.url || "" }));
        exportAllNotesJson({ notes: full, folderTags, uploadApi, onNotify, boundSites });
    }, [notes, onLoadFullNotes, folderTags, uploadApi, onNotify, siteLinkApi]);

    const exportAllZip = useCallback(async () => {
        const full = onLoadFullNotes ? await onLoadFullNotes() : notes;
        const ids = new Set(full.map(n => n.site_id).filter((id): id is number => typeof id === "number"));
        const boundSites = (siteLinkApi?.list() ?? [])
            .filter(s => typeof s.id === "number" && ids.has(s.id))
            .map(s => ({ id: s.id!, name: s.name || "", url: s.url || "" }));
        await exportAllNotesZip({ notes: full, folderTags, uploadApi, onNotify, boundSites });
    }, [notes, onLoadFullNotes, folderTags, uploadApi, onNotify, siteLinkApi]);

    const importNotesFile = useCallback(
        (file: File, onProgress?: (p: NoteImportProgress) => void) =>
            runImportNotesFile(
                {
                    // ⚠️ 包一层箭头函数：importNotes 是类方法（内部用 this.request），
                    // 直接传 `shareApi.importNotes` 会把这个引用 detached，this 变 undefined
                    importNotes: shareApi?.importNotes
                        ? (payload: NotesImportPayload) => shareApi.importNotes!(payload)
                        : undefined,
                    uploadApi,
                    onNotify,
                    onDatasetChanged,
                },
                file,
                onProgress
            ),
        [shareApi, uploadApi, onNotify, onDatasetChanged]
    );

    return { exportAllData, exportAllZip, importNotesFile };
}
