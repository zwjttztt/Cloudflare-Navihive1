// 首屏启动期的纯副作用（阶段 1 从 App.tsx 纯提取）：
//   1. 真实用户性能采集（挂一次，页面隐藏时发一次；失败静默）；
//   2. 站点列表 → 模块级索引（记事本 [[站名]] 双向绑定的站点侧）；
//   3. 登录页 chunk 预热（本地没有可用令牌时与认证检查并行下载）；
//   4. 图标批量取候选登记（把首屏十几个 <img> 的 /api/icon 合成一次请求）。
import { useEffect } from "react";
import { installRum } from "../utils/rum";
import { setSiteIndex } from "../utils/siteIndex";
import { iconCandidates } from "../utils/iconCache";
import { queueIconWarmup } from "../utils/iconBatch";
import type { GroupWithSites } from "../types";

export function useAppBootEffects(
    api: { isLoggedIn(): boolean },
    groups: GroupWithSites[],
    iconPrivacy: boolean,
    configs: Record<string, string>
): void {
    useEffect(() => installRum(), []);

    // 只存 id / name / url 三个字段的最小快照 —— 索引只用于「名字/网址匹配」，
    // 存整个 Site 对象会让这份模块级引用拖住整棵 groups 树不释放。
    useEffect(() => {
        const flat = groups.flatMap(g =>
            (g.sites ?? []).map(s => ({ id: s.id, name: s.name || "", url: s.url || "" }))
        );
        setSiteIndex(flat);
    }, [groups]);

    // 只在挂载时判断一次：这是「本次启动要不要预热」的问题，不是跟着状态变的
    useEffect(() => {
        if (!api.isLoggedIn()) void import("../components/LoginForm");
        // api 是模块级单例，列进依赖也不会重跑；避免 exhaustive-deps 警告
    }, [api]);

    // 只在数据真的换代时才补一批（putIconBlob 会跳过本地已有的）；
    // 隐私模式下一条都不发 —— 那个开关的意思就是「别让第三方知道有人在访问」。
    useEffect(() => {
        if (iconPrivacy) return;
        const iconApi = configs["site.iconApi"] || "";
        const candidates: string[] = [];
        for (const group of groups) {
            for (const site of group.sites) {
                for (const c of iconCandidates({ icon: site.icon, url: site.url }, iconApi)) {
                    candidates.push(c);
                }
            }
        }
        queueIconWarmup(candidates);
    }, [groups, iconPrivacy, configs]);
}
