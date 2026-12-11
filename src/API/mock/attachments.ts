// src/API/mock/attachments.ts
// 演示模式的**图片附件域**（R-04 按领域拆 mock.ts：notes 附属批）。
//
// 工厂注入 attachments / notes 两份状态：附件列表要按正文引用数算 ref_count，
// 删除/改名只动元数据。演示模式**不存字节**，url 指向 1×1 透明占位图 ——
// 目的是让「插入图片」的交互链路能跑通，而不是让人以为上传坏了。
import type { Note, NoteAttachment, AttachmentUploadResult } from "../http";

/** 演示模式的占位图：1×1 透明 PNG。抽成常量是因为 uploadAttachment 里要用两次。 */
const PLACEHOLDER_PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export interface AttachmentsDeps {
    attachments: NoteAttachment[];
    notes: Note[];
}

export function createAttachmentsImpl({ attachments, notes }: AttachmentsDeps) {
    return {
        async uploadAttachment(file: File, noteId?: number | null): Promise<AttachmentUploadResult> {
            await new Promise(resolve => setTimeout(resolve, 200));
            const id = `mock-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
            const mime = file.type || "image/png";
            attachments.unshift({
                id,
                note_id: noteId ?? null,
                filename: file.name || `image.${(mime.split("/")[1] || "png").split("+")[0]}`,
                mime,
                size: file.size,
                storage: "kv",
                created_at: Date.now(),
            });
            // 占位图：1×1 透明 PNG（data URI 直接能进 <img src>）。
            // 演示模式没有后端存储，给一张真实可显示的图，好过让用户对着裂图困惑。
            return {
                id,
                url: PLACEHOLDER_PNG,
                filename: file.name || "image.png",
                mime,
                size: file.size,
            };
        },

        async listAttachments(): Promise<NoteAttachment[]> {
            await new Promise(resolve => setTimeout(resolve, 80));
            // ref_count 与真机同一个判据：正文里出现 `/api/notes/attachments/<id>` 就算引用
            return attachments.map(a => ({
                ...a,
                ref_count: notes.filter(n => n.content.includes(`/api/notes/attachments/${a.id}`))
                    .length,
            }));
        },

        async deleteAttachment(id: string): Promise<{ ok: boolean }> {
            await new Promise(resolve => setTimeout(resolve, 80));
            const i = attachments.findIndex(a => a.id === id);
            if (i >= 0) attachments.splice(i, 1);
            return { ok: i >= 0 };
        },

        /**
         * 重命名（2026-10-19）。演示模式同样只改元数据，id 不变。
         * ⚠️ 正文同步在 mock 里返回 0：演示模式没有服务端那套「扫正文改 label」，
         * 编一个假数字只会让人以为它真的改了。
         */
        async renameAttachment(
            id: string,
            filename: string
        ): Promise<{ id: string; filename: string; updatedNotes: number }> {
            await new Promise(resolve => setTimeout(resolve, 80));
            const att = attachments.find(a => a.id === id);
            if (!att) throw new Error("附件不存在");
            att.filename = filename;
            return { id, filename, updatedNotes: 0 };
        },

        /** 原地改写内容（2026-10-19）：演示模式只更新元数据里的 size */
        async updateAttachmentContent(
            id: string,
            text: string
        ): Promise<{ id: string; size: number; mime: string }> {
            await new Promise(resolve => setTimeout(resolve, 80));
            const att = attachments.find(a => a.id === id);
            if (!att) throw new Error("附件不存在");
            const size = new TextEncoder().encode(text).byteLength;
            att.size = size;
            return { id, size, mime: att.mime };
        },

        /** 设置→数据→维护：演示模式下所有附件都挂在示例笔记里，无未引用 → 空清理 */
        async pruneAttachments(): Promise<{ removed: number; freedBytes: number }> {
            await new Promise(resolve => setTimeout(resolve, 120));
            return { removed: 0, freedBytes: 0 };
        },
    };
}

/** 附件域的对外签名（声明合并回 MockNavigationClient 用） */
export type AttachmentsApi = ReturnType<typeof createAttachmentsImpl>;
