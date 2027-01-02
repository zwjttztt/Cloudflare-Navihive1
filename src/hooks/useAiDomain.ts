// AI 助手 + 语义搜索 / 标签建议域（阶段 1 从 App.tsx 纯提取）。
// 默认关、配置不全时 ready 为 false，界面上所有 AI 入口都只是置灰并写清原因。
import { useMemo, useState } from "react";
import { useAiAssistant, useSiteAiMeta } from "./useAiAssistant";
import { useSemanticSearch, type SemanticSearchDeps } from "./useSemanticSearch";
import type { AiConfigClient } from "../components/AiAssistantDialog";

type AiApi = Parameters<typeof useAiAssistant>[0]["api"];

export interface AiDomainInput extends Omit<SemanticSearchDeps, "ai" | "query"> {
    api: AiApi &
        Pick<AiConfigClient, "getConfigs"> & {
            getConfig(key: string): Promise<string | null>;
            setConfigs(configs: Record<string, string>): Promise<boolean>;
        };
    searchQuery: string;
}

export function useAiDomain({
    api,
    searchQuery,
    groups,
    tags,
    applyTagOps,
    notify,
}: AiDomainInput) {
    const ai = useAiAssistant({ api });
    const aiStatusText = useMemo(() => {
        const st = ai.status;
        if (!st) return "";
        if (!st.enabled) return "未启用";
        if (st.problem) return st.problem;
        const provider = st.provider === "workers-ai" ? "Workers AI" : "OpenAI 兼容接口";
        return `已就绪（${provider} · ${st.textModel}）· 已建语义索引 ${st.embedded} 条`;
    }, [ai.status]);

    // ⚠️ 必须 memo：AI 弹窗的「打开时读一次配置」effect 把 api 放进依赖数组，
    // 每次渲染新建对象会让任何一次 App 重渲染都重跑一遍（/api/configs 被打爆）。
    const aiConfigClient: AiConfigClient = useMemo(
        () => ({
            // 只给读写配置这两个方法：AI 弹窗不该摸到别的 API
            getConfigs: () => api.getConfigs(),
            // 加密键按需单条取（服务端不再随 getConfigs 批量下发密钥明文）
            getConfig: (key: string) => api.getConfig(key),
            setConfigs: (configs: Record<string, string>) => api.setConfigs(configs),
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- api 是模块级单例，列进来是为了 api 被整体替换时能重算 —— 删掉反而会掩盖替换
        [api]
    );

    // 语义搜索用原始输入（不小写、不拆词）：模型见到的是用户真正打的那句话
    const aiQuery = searchQuery.trim();
    // 往下传给卡片的那份：只含「能不能补全」三个字段，引用稳定
    const siteAi = useSiteAiMeta(ai);
    const [aiSuggestOpen, setAiSuggestOpen] = useState(false);

    const {
        openAiAssistant,
        setOpenAiAssistant,
        aiSuggestSites,
        semanticSearch,
        setSemanticSearch,
        semanticHits,
        semanticNote,
        semanticBusy,
        buildSemanticIndex,
        applyAiTagSuggestions,
    } = useSemanticSearch({
        ai,
        query: aiQuery,
        groups,
        tags,
        applyTagOps,
        notify,
    });

    return {
        ai,
        aiStatusText,
        aiConfigClient,
        siteAi,
        aiSuggestOpen,
        setAiSuggestOpen,
        openAiAssistant,
        setOpenAiAssistant,
        aiSuggestSites,
        semanticSearch,
        setSemanticSearch,
        semanticHits,
        semanticNote,
        semanticBusy,
        buildSemanticIndex,
        applyAiTagSuggestions,
    };
}
