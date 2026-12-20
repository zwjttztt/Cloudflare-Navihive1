// src/hooks/useNotesRevisions.ts
// 记事本「版本历史」这一域（原 useNotes.ts 的版本历史段）：列表 / 取全文 / 恢复。
//
// 恢复也是一次写入（服务端会递增 rev），必须排进与 updateNote 同一条 per-note
// 写队列（QA 审计 P2，2026-12-19）；排队后 rev 底账要同步更新，否则紧接着的
// 下一次保存仍带着恢复前的旧 rev → 409 冲突弹窗。
import { useCallback, type RefObject } from "react";
import type { Note, NoteRevision } from "../API/http";
import { reportError } from "../utils/errorReporter";
import type { NotesApiLike } from "./useNotes";

export interface NotesRevisionsArgs {
    api: NotesApiLike;
    /** 数据集变更广播（跨标签页） */
    broadcast: () => void;
    /** 每条笔记最新已知 rev 的底账（恢复后要同步） */
    revById: RefObject<Map<number, number>>;
    /** 每条笔记的写入队列：noteId → 「上一笔写完」的 promise */
    writeQueue: RefObject<Map<number, Promise<void>>>;
    /** 把恢复后的笔记替换进列表 */
    replaceNote: (id: number, note: Note) => void;
    onError: (message: string) => void;
}

export interface NotesRevisionsResult {
    listRevisions: (noteId: number) => Promise<NoteRevision[]>;
    restoreRevision: (noteId: number, revisionId: number) => Promise<Note | null>;
    getRevision: (noteId: number, revisionId: number) => Promise<NoteRevision | null>;
}

export function useNotesRevisions({
    api,
    broadcast,
    revById,
    writeQueue,
    replaceNote,
    onError,
}: NotesRevisionsArgs): NotesRevisionsResult {
    /**
     * 拉一条笔记的历史快照。
     *
     * ⚠️ 失败必须抛给面板，不能返回空数组：空数组在 UI 里等于「还没有历史版本」，
     * 会把 500/401/网络错误伪装成「没有数据」——版本历史排查踩过这个坑。
     */
    const listRevisions = useCallback(
        async (noteId: number): Promise<NoteRevision[]> => {
            if (typeof api.listNoteRevisions !== "function") return [];
            const list = await api.listNoteRevisions(noteId);
            return Array.isArray(list) ? list : [];
        },
        [api]
    );

    /**
     * 恢复某个版本：成功后把服务端回来的正文替换进本地状态。
     * 返回恢复后的笔记（失败为 null）：调用方要拿它刷新编辑器草稿 ——
     * 草稿只认「切换了笔记」才重置，版本恢复时 id 没变，不显式塞回去界面不会动。
     */
    const restoreRevision = useCallback(
        async (noteId: number, revisionId: number): Promise<Note | null> => {
            if (typeof api.restoreNoteRevision !== "function") return null;
            // 方法引用先摘出来：下面的入队闭包隔着 await，TS 对
            // `api.restoreNoteRevision` 的可调用收窄带不进去（noUncheckedIndexedAccess 那套纪律）。
            // ⚠️ 必须 bind(api)：clientMethods 的方法体靠 `this.request` 发请求，
            // 摘出引用而不绑 this，运行时就是
            // `Cannot read properties of undefined (reading 'request')`（2026-12-19 CI 真实
            // e2e 抓到，恢复版本按钮直接失败 —— 摘引用只过了 TS，`this` 丢了它不管）。
            const restoreNoteRevision = api.restoreNoteRevision.bind(api);
            // ⚠️ 恢复也是一次写入（服务端会递增 rev），必须排进与 updateNote 同一条
            // per-note 写队列（QA 审计 P2，2026-12-19）：
            //   在飞保存还没返回时用户点了「恢复此版本」，恢复不排队就会与在飞保存
            //   在服务端交错 —— 恢复先落库（rev 递增），在飞那笔带着恢复前的旧 rev
            //   随后返回 409，runUpdate 的冲突路径会把本地状态回滚成恢复前的乐观
            //   快照（恢复后的内容被旧内容盖掉），还会误弹「有人在别处改过」。
            //   排队后：在飞保存先落定（revById 记下它的新 rev），恢复随后执行；
            //   恢复之后再排进来的写入自然带上恢复后的 rev，谁也不会撞 409。
            //   队列尾巴的吞错规则与 updateNote 相同：任何一笔失败都不能让队列
            //   永远停在 rejected 上。
            const queue = writeQueue.current;
            const queued = queue.get(noteId) ?? Promise.resolve();
            const run = queued.then(async (): Promise<Note | null> => {
                try {
                    const note = await restoreNoteRevision(noteId, revisionId);
                    broadcast();
                    if (!note) {
                        onError("该版本已不存在");
                        return null;
                    }
                    // 恢复也是一次写入（服务端会递增 rev）：rev 底账必须同步更新，
                    // 否则紧接着的下一次保存仍带着恢复前的旧 rev → 409 冲突弹窗
                    // （2026-12-18 真实浏览器回归抓到：恢复版本后继续编辑必冲突）。
                    if (typeof note.rev === "number") revById.current.set(noteId, note.rev);
                    else revById.current.delete(noteId);
                    replaceNote(noteId, note);
                    return note;
                } catch (error) {
                    reportError(error, { source: "note-revision-restore" });
                    onError("恢复失败: " + (error instanceof Error ? error.message : "未知错误"));
                    return null;
                }
            });
            const tail = run.then(
                () => undefined,
                () => undefined
            );
            queue.set(noteId, tail);
            void tail.then(() => {
                if (queue.get(noteId) === tail) queue.delete(noteId);
            });
            return run;
        },
        [api, broadcast, revById, writeQueue, replaceNote, onError]
    );

    /**
     * 拉某一个历史版本的**完整正文**（列表接口为了省流量只给空串）。
     * 版本历史面板要拿它跟当前正文做行级 diff，所以必须能单独取一份。
     */
    const getRevision = useCallback(
        async (noteId: number, revisionId: number): Promise<NoteRevision | null> => {
            if (typeof api.getNoteRevision !== "function") return null;
            // null 只表示「这一版不存在」；500/401/网络错误必须抛给面板显示，
            // 否则会显示成「这一版的正文读不到了」，把服务端故障藏掉。
            return await api.getNoteRevision(noteId, revisionId);
        },
        [api]
    );

    return { listRevisions, restoreRevision, getRevision };
}
