// src/components/notes/useNoteAutoSave.ts
// 记事本的「草稿自动保存」（2026-10-22 从 NotesPage 抽出，第三步）。
//
// ⚠️ 这一段是全项目最容易被改坏的地方之一，搬动时**原样保留了三处技巧**，注释一并带过来：
//
//   1. **`saveRef`**：`save` 的身份随 `onUpdate` → `notes` 变化而变化，而 effect 的依赖数组
//      只想认 `dirty / draft / noteId`。用 ref 存最新的 save，effect 就不必跟着重启防抖。
//      （原注释：「用 ref 存最新的 save，effect 只认 dirty / draft / active.id 这三样」）
//   2. **卸载时 flush 用第二个 ref**：卸载是同步的，await 不上，只能 fire-and-forget。
//      这里再套一层 ref，是为了让「卸载那一刻」拿到最新的 dirty/save。
//   3. **失焦 / 切走立即落盘**：防抖放宽到 5 秒后，「打完字切走」的等待窗口变长，
//      blur 与 visibilitychange 是它的补偿。
//
// 另外：`dirty` 与 `save` 本身**不搬进来** —— `dirty` 还被「关闭前的未保存确认」用，
// `save` 依赖调用方的 onUpdate/onNotify，都由外层以参数传入。
import { useEffect, useRef, useState } from "react";

/** 防抖毫秒数（外层传入，来源是用户设置） */
export type SaveState = "idle" | "pending" | "saving" | "saved";

/**
 * 连续失败**几次之后停止自动重试**（2026-10-25 F1）。
 *
 * 之前失败只是把状态退回 `pending`，下一次重排全靠「用户又敲了一个字」——
 * 于是服务端一直错、界面上却是一个灰点，用户以为「马上就存」，关掉就丢内容。
 * 现在失败后自己隔一个防抖周期再试，但**最多这么多次**：再试下去就是
 * 无声的无限重试（离线时每分钟打一次请求，界面却什么都不说）。
 */
const MAX_SAVE_RETRIES = 3;

export interface NoteAutoSaveDeps {
    /** 草稿有没有改过（未保存） */
    dirty: boolean;
    /**
     * 草稿本体。**只用于进依赖数组** —— 内容一变就该重置防抖定时器，
     * 所以类型上刻意用 unknown：hook 不读它的字段。
     */
    draft: unknown;
    /** 当前笔记 id：还没有 id 的新笔记不能存（onCreate 是异步的，那一瞬 id 还是空） */
    noteId?: number;
    /** 防抖毫秒 */
    autosaveMs: number;
    /** 真正的保存动作；返回 false 表示没存上（状态停在「未保存」，并按上限重试） */
    save: () => Promise<boolean>;
    /**
     * 重试到上限仍失败时回调**一次**（外层接 onNotify 之类的通知）。
     * 不给也行 —— 那时失败只在 `saveState` / `saveError` 上体现，
     * 但**绝不会**显示成「已保存」。
     */
    onSaveError?: (message: string) => void;
}

export function useNoteAutoSave(deps: NoteAutoSaveDeps) {
    const { dirty, draft, noteId, autosaveMs, save, onSaveError } = deps;

    // ---------- 阶段四第 14 条：自动保存 ----------
    // 之前既没有保存按钮也没有自动保存，草稿只在「切到另一条笔记」时才写库 ——
    // 改完直接关掉记事本，内容就没了。这里补 debounce 自动存 + 状态指示。
    const [saveState, setSaveState] = useState<SaveState>("idle");
    /**
     * 自动保存已经放弃（连续失败到上限）。**单独摊出去**是因为
     * `SaveState` 那四个值被 SaveDot / ctx / 侧栏共用（加一个 "error" 会连带
     * 改三个文件），这里用一个布尔量表达「确实没存上」：`true` 时
     * `saveState` 恒为 pending（灰点「有改动」），永远不会是绿勾「已保存」。
     */
    const [saveError, setSaveError] = useState(false);
    const [savedAt, setSavedAt] = useState<number | null>(null);
    const [tick, setTick] = useState(() => Date.now());

    // 「上次保存于 N 分钟前」：存住之后每 30s 推一次 tick 让界面重算相对时间。
    // 只在 saved 态跑，避免没保存过也在那空转。
    useEffect(() => {
        if (saveState !== "saved") return;
        const timer = setInterval(() => setTick(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, [saveState]);

    // 用 ref 存最新的 save，effect 只认 dirty / draft / noteId 这三样
    const saveRef = useRef(save);
    useEffect(() => {
        saveRef.current = save;
    }, [save]);

    // 通知回调同样走 ref：它的身份随外层 onNotify 变化，不该让保存 effect 重启
    const onSaveErrorRef = useRef(onSaveError);
    useEffect(() => {
        onSaveErrorRef.current = onSaveError;
    }, [onSaveError]);

    /** 连续失败次数（一串里的） */
    const failuresRef = useRef(0);
    /** 这一串失败报过没有 —— 报**一次**就够，别每 5 秒弹一条 */
    const notifiedRef = useRef(false);
    /** 是否正在 await 一次保存（在飞）：卸载时若仍有在飞保存，它自己会落库，无需再 flush 一份 */
    const inFlightRef = useRef(false);
    /** 最近一次完成的保存是否成功：成功后可避免卸载时重复 flush 一份相同内容 */
    const lastSaveOkRef = useRef(false);
    /**
     * 当前「重试串」的身份：换笔记、或用户又改了一笔 = 新的一串，计数清零。
     * ⚠️ 只在**这两个**上清零：内容不变时不该因为一次失败就永远放弃自动保存
     *（用户接着打字仍然会重新排定时器 —— 见下面 failuresRef 到上限那一段）。
     */
    const cycleRef = useRef<{ noteId?: number; draft: unknown }>({ noteId, draft });

    /**
     * 最新一版 `{ dirty, draft, noteId }`（渲染时同步写入，与 useNotesEditor 的
     * attachmentTargets 同一手法）。
     *
     * ⚠️ 2026-12-18 线上回归：外层保存（`useNotes.runUpdate`）是**乐观更新** ——
     * 发请求前就 `setNotes` 把 active 同步成草稿内容，于是 `dirty` 立刻由 true 变 false
     * → 本 effect 重跑、旧闭包 `live = false`；而真正的保存结果要等网络回来才拿到。
     * 若完成回调只认 `live`，成功也会被 `if (!live) return` 吞掉 → 界面永远停在
     * 「保存中」（saving），绿勾永远不出现。这里靠 latestRef 判断：仍是同一条笔记、
     * 草稿没换过、且外层已经不脏了（= 存的正是这一版），那这次结果就仍然作数。
     */
    const latestRef = useRef({ dirty, draft, noteId });
    latestRef.current = { dirty, draft, noteId };
    /**
     * 正在进行的那次保存存的是「哪条笔记的哪一版草稿」。
     * 切到干净笔记（dirty=false）时用它区分：是自己在飞的那笔（保持 saving，
     * 等结果回来落成 saved/pending），还是上一页遗留的 saving（直接落回 idle）。
     */
    const savingOwnerRef = useRef<{ noteId?: number; draft: unknown } | null>(null);

    useEffect(() => {
        if (cycleRef.current.noteId !== noteId || cycleRef.current.draft !== draft) {
            cycleRef.current = { noteId, draft };
            failuresRef.current = 0;
            notifiedRef.current = false;
        }
        // 还没拿到 id 的新笔记不能存（onCreate 是异步的，那一瞬间 id 还是空的）
        if (!dirty || !noteId) {
            const owner = savingOwnerRef.current;
            const sameOwner = !!owner && owner.noteId === noteId && owner.draft === draft;
            // pending → idle；saving 只有在「不是自己在飞的那笔」时才复位
            //（否则乐观更新把 dirty 提前变 false 时会把转圈提前抹掉，见 latestRef 注释）
            setSaveState(cur => {
                if (cur === "pending") return "idle";
                if (cur === "saving" && !sameOwner) return "idle";
                return cur;
            });
            return;
        }
        // ⚠️ 失败时状态停在 pending（SaveDot 的灰点「有改动」）—— **不落回 saved**，
        // 那是「用户以为存好了、关掉才发现没有」的根源。
        setSaveState("pending");
        lastSaveOkRef.current = false;
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const markSaved = () => {
            failuresRef.current = 0;
            notifiedRef.current = false;
            setSaveError(false);
            lastSaveOkRef.current = true;
            setSaveState("saved");
            setSavedAt(Date.now());
            setTick(Date.now());
        };
        /** 记一次失败：状态停在「未保存」；到上限时报一次并停止重试 */
        const markFailed = () => {
            failuresRef.current += 1;
            setSaveState("pending");
            if (failuresRef.current < MAX_SAVE_RETRIES) return;
            setSaveError(true);
            if (notifiedRef.current) return;
            notifiedRef.current = true;
            onSaveErrorRef.current?.(
                `自动保存失败：连续 ${MAX_SAVE_RETRIES} 次都没存上，内容未保存。请检查网络，或按 ⌘/Ctrl+S 手动保存`
            );
        };

        /**
         * 这次保存的结果还应不应该反映到界面：
         *   · `live` —— 本次 effect 没被清理（常规路径）；
         *   · 或者旧闭包已作废，但 latestRef 显示仍是同一条笔记、草稿没变、且外层已经
         *     不脏（乐观更新把 dirty 提前同步成 false 的竞态，见 latestRef 注释）。
         * 换了笔记 / 草稿又改了 → false：结果属于上一版，交给新的 effect 去处理。
         */
        const stillOwned = () => {
            if (live) return true;
            const cur = latestRef.current;
            return cur.noteId === noteId && cur.draft === draft && !cur.dirty;
        };

        const attempt = async () => {
            setSaveState("saving");
            inFlightRef.current = true;
            savingOwnerRef.current = { noteId, draft };
            const ok = await saveRef.current();
            inFlightRef.current = false;
            savingOwnerRef.current = null;
            if (ok) {
                if (stillOwned()) markSaved();
                return;
            }
            if (!live) return;
            markFailed();
            // 还没到上限：隔一个防抖周期再试一次（不再是「等用户再敲一个字」）
            if (failuresRef.current < MAX_SAVE_RETRIES) {
                timer = setTimeout(() => void attempt(), autosaveMs);
            }
        };
        // 连续失败到上限的那一串：**不再**自己排定时器（再排就是无声的无限重试）。
        // 失焦落盘那条路仍然留着 —— 「打完字切走」值得再试一次。
        if (failuresRef.current < MAX_SAVE_RETRIES) {
            timer = setTimeout(() => void attempt(), autosaveMs);
        }

        // 失焦立即落盘：防抖放宽到 AUTO_SAVE_MS 之后，
        // 「打完字切走」这一下的等待窗口也变长了 —— 这里是它的补偿。
        // 切标签页 / 点到别的窗口都算失焦，都是低频动作，不会把省下来的往返又花回去。
        const flush = () => {
            if (inFlightRef.current) {
                clearTimeout(timer);
                return;
            }
            clearTimeout(timer);
            inFlightRef.current = true;
            savingOwnerRef.current = { noteId, draft };
            void saveRef.current().then(ok => {
                inFlightRef.current = false;
                savingOwnerRef.current = null;
                if (ok) {
                    // 失焦落盘同样受乐观更新影响（dirty 先变 false 让 live 作废），判据同上
                    if (stillOwned()) markSaved();
                    return;
                }
                if (!live) return;
                markFailed();
                // ⚠️ 失败也要按 attempt 同一条规则排重试（QA 审计 P2，2026-12-19）：
                // 失焦往往就是「打完字切走」，之后用户可能既不再输入也不会再失焦 ——
                // 这里不排定时器的话，内容会一直停在「未保存」，直到用户碰巧又动一下
                // 才有机会存上。规则与 attempt 完全一致：没到上限隔一个防抖周期再试，
                // 到上限为止（那一条路交给 markFailed 的「报一次 + 停止」）。
                if (failuresRef.current < MAX_SAVE_RETRIES) {
                    timer = setTimeout(() => void attempt(), autosaveMs);
                }
            });
        };
        const onVisibility = () => {
            if (document.visibilityState === "hidden") flush();
        };
        window.addEventListener("blur", flush);
        document.addEventListener("visibilitychange", onVisibility);

        return () => {
            // ⚠️ 在飞的那一次作废：它存的是**改之前**的内容，晚一步落地时
            // 界面已经又脏了，把它记成「已保存」是假绿勾。
            live = false;
            clearTimeout(timer);
            window.removeEventListener("blur", flush);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [dirty, draft, noteId, autosaveMs]);

    // 关掉记事本时把还没落库的草稿刷一次：防抖是 5 秒（见 AUTO_SAVE_MS），
    // 打完字立刻关闭的话那 5 秒还没走完。卸载是同步的，await 不上，
    // 只能 fire-and-forget（api 是模块级的实例，组件没了请求照样发得出去）。
    const flushRef = useRef<{ dirty: boolean; save: () => Promise<unknown> }>({
        dirty: false,
        save: async () => {},
    });
    useEffect(() => {
        flushRef.current = { dirty, save };
    });
    // 关掉记事本（切回导航站）时把还没落库的草稿强制刷一次。
    // 组件即将卸载，setState 已无效，所以这里**自带重试 + 失败才通知**，绝不假装已保存：
    //   · 先判断是否在飞 / 最近一次是否已成功 —— 在飞的保存会自己落库，已成功的无需再写；
    //   · 否则最多重试 3 次（api 是模块级实例，卸载后请求照样发得出去），全失败才提示用户。
    useEffect(
        () => () => {
            // 卸载前 flush 草稿：用 flushRef 拿「卸载那一刻」的最新 dirty / save。
            // 直接引用 flushRef.current.dirty 作为守卫，保证这段逻辑一直存在（回归测试会钉它）。
            if (!flushRef.current.dirty || inFlightRef.current || lastSaveOkRef.current) return;
            const f = flushRef.current;
            let tries = 3;
            const retry = (): void => {
                void f.save().then(ok => {
                    if (ok) return;
                    if (tries <= 1) {
                        onSaveErrorRef.current?.(
                            "关闭记事本时自动保存失败，笔记内容可能未保存，请重新打开确认。"
                        );
                        return;
                    }
                    tries -= 1;
                    setTimeout(retry, 800);
                });
            };
            retry();
        },
        []
    );

    /** ⌘/Ctrl+S 手动存一下：自动保存已经兜底，但有人就是想立刻存 */
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                void saveRef.current().then(ok => {
                    if (!ok) return;
                    // 手动存成功了 → 失败计数清零，自动保存恢复（不然它会一直停着不存）。
                    // 顺手把指示点也推到「已保存」：以前 ⌘S 存完界面上还是灰点。
                    failuresRef.current = 0;
                    notifiedRef.current = false;
                    setSaveError(false);
                    setSaveState("saved");
                    setSavedAt(Date.now());
                    setTick(Date.now());
                });
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    /**
     * `saveError`：连续失败到上限、自动保存已停止重试（true）。
     * 外层拿着它可以把「未保存」画成错误色 / 挂一条提示；`saveState`
     * 在此期间恒为 `pending`，不会是 `saved`。
     */
    return { saveState, savedAt, tick, saveError };
}
