// src/context/UIPrefsContext.tsx
// UI 偏好的 Provider —— 这个文件现在**只导出组件**。
//
// 为什么拆：以前 context 对象、hook、存储键、纯函数跟 Provider 挤在同一个文件里，
// eslint 的 react-refresh/only-export-components 会逐条报警（一个文件混着组件与非组件导出，
// 热更新就只能退成整页刷新）。近千行的文件里那些警告没人会真去修，于是它们长期停在 10+ 条。
// 现在非组件的全部搬到 ./uiPrefsStore.ts，这边只剩 Provider 一个 export。
//
// 消费方要 hook / 常量请直接从 uiPrefsStore 引，不要再从这里 import ——
// 那会把 Provider 组件拖进它们的模块图（还顺带绕开了这次的拆分）。

import React, { useMemo, useState, useCallback, useEffect, useRef } from "react";
import { normalizeDensity } from "../utils/densityMetrics";
import {
    DENSITY_KEY,
    FAVORITES_KEY,
    FONT_SCALE_KEY,
    GLASS_KEY,
    ICON_PRIVACY_KEY,
    AUX_RAIL_KEY,
    LITE_KEY,
    OFFLINE_FULL_KEY,
    PINYIN_KEY,
    PREF_SYNC_KEY,
    PrefsContext,
    RADIUS_KEY,
    RAIL_COLLAPSED_KEY,
    SEARCH_HISTORY_MAX,
    StableContext,
    VIEW_KEY,
    VisitStat,
    VisitsContext,
    bumpVisitDay,
    emitPrefsChange,
    mergeVisitStats,
    pruneVisits,
    readSearchHistory,
    readStarred,
    readString,
    readSyncedVisits,
    readTags,
    readVisits,
    scopedSearchKey,
    scopedStarredKey,
    scopedTagsKey,
    scopedVisitsKey,
    setPrefUid,
    write,
    writeSyncedVisits,
} from "./uiPrefsStore";
import {
    UIPrefsContext,
    ViewMode,
    Density,
    RadiusStyle,
    FontScale,
} from "./uiPrefsStore";
import type { TagMap } from "../utils/tagOps";
import { readDeadLinks } from "../utils/linkHealth";
import type { LocalPrefsBackup } from "../API/http";

/**
 * 「状态 + 同步镜像 ref」三件套：`[当前值, 提交函数, ref]`。
 *
 * 为什么需要它（B3，2026-11-29）：
 * 星标 / 标签 / 访问统计 / 搜索历史这四份数据以前全靠 `setX(prev => …)` 的函数式更新
 * 读「最新值」，并且**在 updater 内部直接写 localStorage**。两个问题：
 *
 *  1. updater 在 React 里被约定为**纯函数** —— `main.tsx` 有 `<StrictMode>`，
 *     开发态会把 updater 调两次；并发渲染下还可能「算完但整轮被丢弃」。
 *     现在能跑是因为这些写都是「整份覆盖 + 幂等」，哪天改成累加就立刻翻倍，
 *     而且只在开发态 / 特定调度下复现。
 *  2. `markVisitsSynced` 甚至把 `setVisits` 当成「读最新 state 的通道」
 *     （`prev => { writeSyncedVisits(prev); return prev; }`），等于把正确性押在
 *     「React 一定会调用这个 updater」这个内部细节上。
 *
 * 提交函数**同步**写 ref，所以「同一轮事件里连点两次」第二次就能读到第一次的结果，
 * 不再需要 updater；副作用（写盘）由调用方在提交之后自己做，updater 保持纯净。
 */
function useSyncedState<T>(init: () => T): [T, (next: T) => void, React.MutableRefObject<T>] {
    const [value, setValue] = useState<T>(init);
    const ref = useRef<T>(value);
    const commit = useCallback((next: T) => {
        ref.current = next;
        setValue(next);
    }, []);
    return [value, commit, ref];
}

export function UIPrefsProvider({ children }: { children: React.ReactNode }) {
    const [viewMode, setViewModeState] = useState<ViewMode>(() => {
        const v = readString(VIEW_KEY, "card");
        return v === "list" || v === "wall" ? v : "card";
    });
    const [density, setDensityState] = useState<Density>(() =>
        // ⚠️ 必须是白名单而不是 `=== "compact" ? … : …`：加第三档之后，
        // 二元判断会把 "ultra" 悄悄压回 comfortable（刷新一次设置就丢）。
        normalizeDensity(readString(DENSITY_KEY, "comfortable"))
    );
    const [favoritesEnabled, setFavoritesState] = useState<boolean>(
        () => readString(FAVORITES_KEY, "1") !== "0"
    );
    // 拼音搜索默认关闭：词典是按需加载的，不打开就不进包
    const [pinyinSearch, setPinyinState] = useState<boolean>(
        () => readString(PINYIN_KEY, "0") === "1"
    );
    // 毛玻璃默认开：关掉只是「换一种更省的合成方式」，本机偏好，不进数据库
    const [glassEffects, setGlassState] = useState<boolean>(
        () => readString(GLASS_KEY, "1") !== "0"
    );
    // 清爽模式默认关：多数设备跑得动完整效果，需要省电/老机器的人自己开
    const [liteMode, setLiteState] = useState<boolean>(
        () => readString(LITE_KEY, "0") === "1"
    );
    // 离线增强默认关：按需加载的意义就是「不点的功能不下载」，
    // 默认全预下来等于把那层优化白做了。要断网也能用全部功能，由用户自己打开。
    const [offlineFull, setOfflineFullState] = useState<boolean>(
        () => readString(OFFLINE_FULL_KEY, "0") === "1"
    );
    // 图标隐私模式默认关：默认行为不变（图标照常取），想要「不为图标访问外站」的人自己开
    const [iconPrivacy, setIconPrivacyState] = useState<boolean>(
        () => readString(ICON_PRIVACY_KEY, "0") === "1"
    );
    // 右侧辅助栏默认显示；关掉后宽屏中间列会占满，适合只要卡片的人
    const [auxRailEnabled, setAuxRailState] = useState<boolean>(
        () => readString(AUX_RAIL_KEY, "1") !== "0"
    );
    const [visits, setVisits, visitsRef] = useSyncedState<Record<string, VisitStat>>(readVisits);
    const [radius, setRadiusState] = useState<RadiusStyle>(() => {
        const v = readString(RADIUS_KEY, "soft");
        return v === "standard" || v === "sharp" ? v : "soft";
    });
    const [fontScale, setFontScaleState] = useState<FontScale>(() => {
        const v = readString(FONT_SCALE_KEY, "normal");
        return v === "compact" || v === "large" ? v : "normal";
    });
    // 失效链接存在 linkHealth 的 localStorage 里，这里只是为了让卡片能响应变化
    const [deadLinks, setDeadLinks] = useState<Record<string, number>>(() =>
        readDeadLinks()
    );
    const [searchHistory, setSearchHistory, searchHistoryRef] = useSyncedState<string[]>(readSearchHistory);
    const [starred, setStarred, starredRef] = useSyncedState<number[]>(readStarred);
    const [tags, setTags, tagsRef] = useSyncedState<Record<string, string[]>>(readTags);
    const [railCollapsed, setRailCollapsedState] = useState<boolean>(
        () => readString(RAIL_COLLAPSED_KEY, "0") === "1"
    );
    // 星标 / 标签是否同步到服务端。开关本身也只存本机：它决定的是「这份数据要不要外传」
    const [prefSync, setPrefSyncState] = useState<boolean>(
        () => readString(PREF_SYNC_KEY, "0") === "1"
    );

    const setPrefSync = useCallback((enabled: boolean) => {
        setPrefSyncState(enabled);
        write(PREF_SYNC_KEY, enabled ? "1" : "0");
    }, []);

    /** 合并服务端下发的星标 / 标签：取并集，绝不减掉本机已有的 */
    const mergeRemotePrefs = useCallback(
        (incomingStarred: number[], incomingTags: Record<string, string[]>) => {
            const cleanStarred = (Array.isArray(incomingStarred) ? incomingStarred : []).filter(
                id => typeof id === "number" && Number.isFinite(id)
            );
            if (cleanStarred.length > 0) {
                const mergedStarred = [...new Set([...starredRef.current, ...cleanStarred])];
                setStarred(mergedStarred);
                write(scopedStarredKey(), JSON.stringify(mergedStarred));
            }

            if (incomingTags && typeof incomingTags === "object") {
                const next: Record<string, string[]> = { ...tagsRef.current };
                let changed = false;
                for (const [siteId, list] of Object.entries(incomingTags)) {
                    if (!Array.isArray(list)) continue;
                    const clean = [
                        ...new Set(
                            list
                                .filter(t => typeof t === "string" && t.trim().length > 0)
                                .map(t => t.trim())
                        ),
                    ];
                    if (clean.length === 0) continue;
                    const merged = [...new Set([...(next[siteId] ?? []), ...clean])];
                    if (merged.length !== (next[siteId] ?? []).length) {
                        next[siteId] = merged;
                        changed = true;
                    }
                }
                if (changed) {
                    setTags(next);
                    write(scopedTagsKey(), JSON.stringify(next));
                }
            }
        },
        [setStarred, setTags, starredRef, tagsRef]
    );

    /**
     * 合并服务端下发的访问统计（语义见 mergeVisitStats 的说明）。
     *
     * 合完这份就是「本机与服务端一致」的状态，所以顺手记成新的同步基线 ——
     * 下次再合并时，本机多出来的那几下才是真正的增量。
     */
    const mergeRemoteVisits = useCallback((incoming: Record<string, VisitStat>) => {
        if (!incoming || typeof incoming !== "object") return;
        const next = pruneVisits(mergeVisitStats(visitsRef.current, incoming, readSyncedVisits()));
        setVisits(next);
        // 合并结果写回本机：下一秒断网也不至于把刚拉下来的丢掉
        write(scopedVisitsKey(), JSON.stringify(next));
        writeSyncedVisits(next);
    }, [setVisits, visitsRef]);

    /**
     * 上传成功之后调用：把当前这份记为「已同步」。
     *
     * 是关键的一步也是容易漏的一步：不记基线，下次合并就会把已经上传过的次数
     * 再当增量加一遍，越同步越高；反过来，上传失败时绝不能记（usePrefSync 那头
     * 只在 resolve 之后才调这个）。
     *
     * ⚠️ 以前这里写的是 `setVisits(prev => { writeSyncedVisits(prev); return prev; })` ——
     * 拿 setState 当「读最新 state」的通道。现在直接读镜像 ref：不触发任何渲染，
     * 也不依赖「React 一定会调用这个 updater」这个内部细节。
     */
    const markVisitsSynced = useCallback(() => {
        writeSyncedVisits(visitsRef.current);
    }, [visitsRef]);

    /**
     * 切换账号：把「按账号分开存」的那几份本机数据整体换成新账号的。
     *
     * 不做这件事的后果很隐蔽：星标与标签记的是站点 id，不同账号的 id 会撞号，
     * 于是 B 登录后会看到 A 加过的星标亮在自己（编号相同、实际不同）的卡片上。
     * 外观类偏好不在这里动 —— 那是这台机器的习惯，换账号不该跟着变。
     */
    const setPrefsAccountUid = useCallback((uid: number | null) => {
        setPrefUid(uid);
        setVisits(readVisits());
        setSearchHistory(readSearchHistory());
        setStarred(readStarred());
        setTags(readTags());
    }, [setVisits, setSearchHistory, setStarred, setTags]);

    // 星标 / 标签一变就通知外部（App 用它做防抖上传）。
    // 挂在这里而不是每个 setter 里调用，是因为改动的入口太多（批量加星、标签管理、导入……），
    // 监听这两个 state 才能一个不漏。
    useEffect(() => {
        emitPrefsChange();
    }, [starred, tags]);

    const setViewMode = useCallback((mode: ViewMode) => {
        setViewModeState(mode);
        write(VIEW_KEY, mode);
    }, []);

    const setDensity = useCallback((next: Density) => {
        setDensityState(next);
        write(DENSITY_KEY, next);
    }, []);

    const setFavoritesEnabled = useCallback((enabled: boolean) => {
        setFavoritesState(enabled);
        write(FAVORITES_KEY, enabled ? "1" : "0");
    }, []);

    const setPinyinSearch = useCallback((enabled: boolean) => {
        setPinyinState(enabled);
        write(PINYIN_KEY, enabled ? "1" : "0");
    }, []);

    const setGlassEffects = useCallback((enabled: boolean) => {
        setGlassState(enabled);
        write(GLASS_KEY, enabled ? "1" : "0");
    }, []);

    const setLiteMode = useCallback((enabled: boolean) => {
        setLiteState(enabled);
        write(LITE_KEY, enabled ? "1" : "0");
    }, []);

    const setIconPrivacy = useCallback((enabled: boolean) => {
        setIconPrivacyState(enabled);
        write(ICON_PRIVACY_KEY, enabled ? "1" : "0");
    }, []);

    const setAuxRailEnabled = useCallback((enabled: boolean) => {
        setAuxRailState(enabled);
        write(AUX_RAIL_KEY, enabled ? "1" : "0");
    }, []);

    // F3：通知 SW 预下载懒块的唯一出口。以前只写在 setter 里，
    // 状态从 localStorage 恢复时不重放；发版后 SW 缓存按版本换新，
    // 开关仍显示「开」却没有任何懒块被预下载，用户断网才发现失效。
    const ensureLazyPrecached = useCallback(() => {
        if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
        navigator.serviceWorker.ready
            .then(reg => reg.active?.postMessage({ type: "precache-lazy" }))
            .catch(() => {});
    }, []);

    // 挂载后按持久化状态补一次（SW ready 自带幂等，重复 postMessage 无害）
    useEffect(() => {
        if (offlineFull) ensureLazyPrecached();
    }, [offlineFull, ensureLazyPrecached]);

    const setOfflineFull = useCallback((enabled: boolean) => {
        setOfflineFullState(enabled);
        write(OFFLINE_FULL_KEY, enabled ? "1" : "0");
        if (enabled) ensureLazyPrecached();
    }, [ensureLazyPrecached]);

    const recordVisit = useCallback((siteId?: number) => {
        if (!siteId) return;
        const key = String(siteId);
        const now = Date.now();
        const prev = visitsRef.current;
        const old = prev[key];
        const next = {
            ...prev,
            [key]: {
                count: (old?.count ?? 0) + 1,
                last: now,
                // 顺带记一笔「今天访问了几次」，供访问热力图使用。
                // ⚠️ 先按保留窗口裁一遍：这个字典是**只增不删**的（见 pruneVisitDays），
                // 不裁的话它会随使用年限一路长到几万条，而每次点卡片都要整份 stringify。
                days: bumpVisitDay(old?.days, now),
            },
        };
        setVisits(next);
        write(scopedVisitsKey(), JSON.stringify(next));
    }, [setVisits, visitsRef]);

    const pushSearchHistory = useCallback((term: string) => {
        const trimmed = term.trim();
        if (!trimmed) return;
        const next = [trimmed, ...searchHistoryRef.current.filter(t => t !== trimmed)].slice(
            0,
            SEARCH_HISTORY_MAX
        );
        setSearchHistory(next);
        write(scopedSearchKey(), JSON.stringify(next));
    }, [setSearchHistory, searchHistoryRef]);

    const clearSearchHistory = useCallback(() => {
        setSearchHistory([]);
        try {
            localStorage.removeItem(scopedSearchKey());
        } catch {
            // 忽略
        }
    }, [setSearchHistory]);

    // 星标查询每次渲染要跑很多次（每张卡片一次），先转成 Set 再判断
    const starredSet = useMemo(() => new Set(starred), [starred]);
    const isStarred = useCallback(
        (siteId?: number) => (siteId ? starredSet.has(siteId) : false),
        [starredSet]
    );

    const toggleStar = useCallback((siteId?: number) => {
        if (!siteId) return;
        const prev = starredRef.current;
        const next = prev.includes(siteId) ? prev.filter(id => id !== siteId) : [...prev, siteId];
        setStarred(next);
        write(scopedStarredKey(), JSON.stringify(next));
    }, [setStarred, starredRef]);

    const setStarredMany = useCallback((siteIds: number[], starred: boolean) => {
        if (siteIds.length === 0) return;
        const set = new Set(starredRef.current);
        siteIds.forEach(id => (starred ? set.add(id) : set.delete(id)));
        const next = [...set];
        setStarred(next);
        write(scopedStarredKey(), JSON.stringify(next));
    }, [setStarred, starredRef]);

    const setSiteTags = useCallback((siteId: number, nextTags: string[]) => {
        const clean = Array.from(new Set(nextTags.map(t => t.trim()).filter(Boolean)));
        const next = { ...tagsRef.current };
        if (clean.length > 0) {
            next[String(siteId)] = clean;
        } else {
            delete next[String(siteId)];
        }
        setTags(next);
        write(scopedTagsKey(), JSON.stringify(next));
    }, [setTags, tagsRef]);

    const addTagsToMany = useCallback((siteIds: number[], addTags: string[]) => {
        const wanted = Array.from(new Set(addTags.map(t => t.trim()).filter(Boolean)));
        if (siteIds.length === 0 || wanted.length === 0) return;
        const next = { ...tagsRef.current };
        siteIds.forEach(id => {
            const key = String(id);
            const merged = Array.from(new Set([...(next[key] ?? []), ...wanted]));
            next[key] = merged;
        });
        setTags(next);
        write(scopedTagsKey(), JSON.stringify(next));
    }, [setTags, tagsRef]);

    // 标签重命名 / 合并的结果：整份 map 一次写回
    const applyTagOps = useCallback((nextTags: TagMap) => {
        setTags(nextTags);
        write(scopedTagsKey(), JSON.stringify(nextTags));
    }, [setTags]);

    // 标签管理：把一个标签从所有卡片上摘掉（某张卡摘空后连键一起删）
    const removeTagFromAll = useCallback((tag: string) => {
        const want = tag.trim();
        if (!want) return;
        let changed = false;
        const next: Record<string, string[]> = {};
        for (const [key, list] of Object.entries(tagsRef.current)) {
            if (!list.includes(want)) {
                next[key] = list;
                continue;
            }
            changed = true;
            const filtered = list.filter(t => t !== want);
            if (filtered.length > 0) next[key] = filtered;
        }
        if (!changed) return;
        setTags(next);
        write(scopedTagsKey(), JSON.stringify(next));
    }, [setTags, tagsRef]);

    // 卡片被删除：它的标签与星标已经没有宿主，一并清掉，避免标签栏出现点不出来的标签
    const forgetSites = useCallback((siteIds: number[]) => {
        if (siteIds.length === 0) return;
        const keys = new Set(siteIds.map(String));

        const next = { ...tagsRef.current };
        let tagsChanged = false;
        for (const key of keys) {
            if (key in next) {
                delete next[key];
                tagsChanged = true;
            }
        }
        if (tagsChanged) {
            setTags(next);
            write(scopedTagsKey(), JSON.stringify(next));
        }

        const prevStarred = starredRef.current;
        const nextStarred = prevStarred.filter(id => !siteIds.includes(id));
        if (nextStarred.length !== prevStarred.length) {
            setStarred(nextStarred);
            write(scopedStarredKey(), JSON.stringify(nextStarred));
        }
    }, [setTags, setStarred, tagsRef, starredRef]);

    // 标签统计：每个标签被几张卡片用着，标签栏排序与标签管理都靠它
    const tagCounts = useMemo(() => {
        const counter: Record<string, number> = {};
        for (const list of Object.values(tags)) {
            for (const tag of list) counter[tag] = (counter[tag] ?? 0) + 1;
        }
        return counter;
    }, [tags]);

    // 全部标签名：按被使用的站点数排序，标签栏里越常用的越靠前
    const allTags = useMemo(
        () =>
            Object.entries(tagCounts)
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .map(([tag]) => tag),
        [tagCounts]
    );

    const setRailCollapsed = useCallback((collapsed: boolean) => {
        setRailCollapsedState(collapsed);
        write(RAIL_COLLAPSED_KEY, collapsed ? "1" : "0");
    }, []);

    const setRadius = useCallback((next: RadiusStyle) => {
        setRadiusState(next);
        write(RADIUS_KEY, next);
    }, []);

    const setFontScale = useCallback((next: FontScale) => {
        setFontScaleState(next);
        write(FONT_SCALE_KEY, next);
    }, []);

    const clearVisits = useCallback(() => {
        setVisits({});
        try {
            localStorage.removeItem(scopedVisitsKey());
        } catch {
            // 忽略
        }
    }, [setVisits]);

    /**
     * 从备份文件恢复星标与标签。
     * replace：覆盖恢复（备份里是什么就是什么）；
     * merge：追加导入，和本机已有的取并集。
     */
    const restoreLocalPrefs = useCallback(
        (prefs: LocalPrefsBackup | undefined, mode: "replace" | "merge") => {
            const incomingStarred = Array.isArray(prefs?.starred)
                ? prefs!.starred!.filter(id => typeof id === "number" && Number.isFinite(id))
                : [];
            const incomingTags =
                prefs?.tags && typeof prefs.tags === "object" ? prefs.tags : {};

            const starredSetNext = new Set<number>(mode === "replace" ? [] : starredRef.current);
            incomingStarred.forEach(id => starredSetNext.add(id));
            const nextStarred = [...starredSetNext];
            setStarred(nextStarred);
            write(scopedStarredKey(), JSON.stringify(nextStarred));

            const nextTags: Record<string, string[]> = mode === "replace" ? {} : { ...tagsRef.current };
            for (const [siteId, list] of Object.entries(incomingTags)) {
                if (!Array.isArray(list)) continue;
                const clean = list
                    .filter(t => typeof t === "string" && t.trim().length > 0)
                    .map(t => t.trim());
                const merged =
                    mode === "replace"
                        ? Array.from(new Set(clean))
                        : Array.from(new Set([...(nextTags[siteId] ?? []), ...clean]));
                if (merged.length > 0) nextTags[siteId] = merged;
            }
            setTags(nextTags);
            write(scopedTagsKey(), JSON.stringify(nextTags));
        },
        [setStarred, setTags, starredRef, tagsRef]
    );

    // 多标签页之间同步偏好
    useEffect(() => {
        const onStorage = (e: StorageEvent) => {
            if (e.key === VIEW_KEY) {
                const v = e.newValue ?? "card";
                setViewModeState(v === "list" || v === "wall" ? v : "card");
            } else if (e.key === DENSITY_KEY) {
                setDensityState(normalizeDensity(e.newValue));
            } else if (e.key === FAVORITES_KEY) {
                setFavoritesState((e.newValue ?? "1") !== "0");
            } else if (e.key === PINYIN_KEY) {
                setPinyinState((e.newValue ?? "0") === "1");
            } else if (e.key === scopedVisitsKey()) {
                setVisits(readVisits());
            } else if (e.key === RADIUS_KEY) {
                const v = e.newValue ?? "soft";
                setRadiusState(v === "standard" || v === "sharp" ? v : "soft");
            } else if (e.key === FONT_SCALE_KEY) {
                const v = e.newValue ?? "normal";
                setFontScaleState(v === "compact" || v === "large" ? v : "normal");
            } else if (e.key === scopedSearchKey()) {
                setSearchHistory(readSearchHistory());
            } else if (e.key === scopedStarredKey()) {
                setStarred(readStarred());
            } else if (e.key === scopedTagsKey()) {
                setTags(readTags());
            } else if (e.key === RAIL_COLLAPSED_KEY) {
                setRailCollapsedState((e.newValue ?? "0") === "1");
            }
        };
        window.addEventListener("storage", onStorage);
        return () => window.removeEventListener("storage", onStorage);
        // 四个提交函数都是 useCallback([]) 的稳定引用，列进来只是为了让 exhaustive-deps 闭嘴
    }, [setVisits, setSearchHistory, setStarred, setTags]);

    // ── ① 稳定份：设置项 + 全部写操作回调 ──
    // 写操作能放进来的原因：它们读的是**镜像 ref**（不是渲染期闭包里的 state），
    // 依赖数组里全是稳定引用（提交函数 + ref），所以回调身份恒定、也不会读到过期值。
    // 于是「点一下卡片记一次访问」这种高频写入，不会让只订阅这一份的组件重渲染。
    // ⚠️ 不要把它们改回 `setX(prev => …)` 读最新值 —— 那会把副作用重新塞进 updater，
    // 且每次 visits/starred 变化都会让这一整包引用失效（B3 的由来）。
    const stableValue = useMemo(
        () => ({
            viewMode,
            setViewMode,
            density,
            setDensity,
            favoritesEnabled,
            setFavoritesEnabled,
            pinyinSearch,
            setPinyinSearch,
            glassEffects,
            setGlassEffects,
            liteMode,
            setLiteMode,
            offlineFull,
            setOfflineFull,
            iconPrivacy,
            setIconPrivacy,
            auxRailEnabled,
            setAuxRailEnabled,
            radius,
            setRadius,
            fontScale,
            setFontScale,
            searchHistory,
            pushSearchHistory,
            clearSearchHistory,
            railCollapsed,
            setRailCollapsed,
            recordVisit,
            clearVisits,
            toggleStar,
            setStarredMany,
            setSiteTags,
            addTagsToMany,
            removeTagFromAll,
            applyTagOps,
            forgetSites,
            setDeadLinks,
            restoreLocalPrefs,
            prefSync,
            setPrefSync,
            mergeRemotePrefs,
            mergeRemoteVisits,
            markVisitsSynced,
            setPrefsAccountUid,
        }),
        [
            viewMode,
            setViewMode,
            density,
            setDensity,
            favoritesEnabled,
            setFavoritesEnabled,
            pinyinSearch,
            setPinyinSearch,
            glassEffects,
            setGlassEffects,
            liteMode,
            setLiteMode,
            offlineFull,
            setOfflineFull,
            iconPrivacy,
            setIconPrivacy,
            auxRailEnabled,
            setAuxRailEnabled,
            radius,
            setRadius,
            fontScale,
            setFontScale,
            searchHistory,
            pushSearchHistory,
            clearSearchHistory,
            railCollapsed,
            setRailCollapsed,
            recordVisit,
            clearVisits,
            toggleStar,
            setStarredMany,
            setSiteTags,
            addTagsToMany,
            removeTagFromAll,
            applyTagOps,
            forgetSites,
            setDeadLinks,
            restoreLocalPrefs,
            prefSync,
            setPrefSync,
            mergeRemotePrefs,
            mergeRemoteVisits,
            markVisitsSynced,
            setPrefsAccountUid,
        ]
    );

    // ── ② 星标 / 标签 / 死链 ──
    const prefsValue = useMemo(
        () => ({ starred, isStarred, tags, allTags, tagCounts, deadLinks }),
        [starred, isStarred, tags, allTags, tagCounts, deadLinks]
    );

    // ── ③ 访问统计 ──
    const visitsValue = useMemo(() => ({ visits }), [visits]);

    // 合并版：给 useUIPrefs() 用，形状与拆分前完全一致
    const value = useMemo(
        () => ({ ...stableValue, ...prefsValue, ...visitsValue }),
        [stableValue, prefsValue, visitsValue]
    );

    return (
        <StableContext.Provider value={stableValue}>
            <PrefsContext.Provider value={prefsValue}>
                <VisitsContext.Provider value={visitsValue}>
                    <UIPrefsContext.Provider value={value}>{children}</UIPrefsContext.Provider>
                </VisitsContext.Provider>
            </PrefsContext.Provider>
        </StableContext.Provider>
    );
}
