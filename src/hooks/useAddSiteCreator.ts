// 新建卡片域（从 useSiteCreator 拆出，阶段 1 随新增弹窗一起懒加载）：
// 表单草稿、图标生成、重复链接闸门、连点防抖与离线排队提示都只服务新增弹窗。
// App 首屏只保留一个「打开请求」（groupId + prefill），由懒块挂载时据此初始化草稿。
import { useCallback, useRef, useState } from "react";
import type { Site } from "../API/http";
import { applySiteInputChange, emptySiteDraft, nextSiteOrderNum } from "../utils/siteForm";
import { resolveIconApiUrl } from "../utils/iconApi";
import { normalizeFailureText, normalizeUrl } from "../utils/url";
import { reportError } from "../utils/errorReporter";
import {
    OfflineQueueFullError,
    OfflineQueueUnserializableError,
    OfflineQueuedError,
    QueuePayloadTooLargeError,
} from "../API/offlineQueue";
import type { GroupWithSites } from "../types";
import type { NotifySeverity } from "./useNotify";

/** 站外带进来的初值（浏览器扩展的「一键收藏」走 `?add-site=` 深链） */
export interface AddSiteRequest {
    groupId: number;
    prefill?: Partial<Site>;
}

/** 本域用到的后端方法，单测里可以塞假实现 */
export interface AddSiteCreatorApi {
    createSite(input: Site): Promise<Site | undefined>;
}

export interface UseAddSiteCreatorParams {
    api: AddSiteCreatorApi;
    groupsRef: { current: GroupWithSites[] };
    /** 新建成功后把服务端回显插进本地列表（来自 useSites） */
    upsertSiteLocally: (site: Site) => void;
    /** 重复链接闸门：没重复就直接跑、有重复则弹确认（确认后才会调 run） */
    guardDuplicate: (
        url: string | undefined,
        excludeId: number | undefined,
        run: () => void | Promise<void>
    ) => boolean;
    iconApi: string;
    onError: (message: string) => void;
    onNotify: (message: string, level?: NotifySeverity) => void;
    /** 懒挂载时的初始打开请求；直接调用 handleOpenAddSite 的用例可不传 */
    initialRequest?: AddSiteRequest | null;
    /** 关闭或创建成功时同步通知外层卸载懒块（App 的 openAddSite 开关） */
    onClose?: () => void;
}

/** 按分组当前最大排序号生成一份空草稿，并叠上外部 prefill */
export function buildSiteDraft(
    groups: GroupWithSites[],
    groupId: number,
    prefill?: Partial<Site>
): Partial<Site> {
    const group = groups.find(g => g.id === groupId);
    return {
        ...emptySiteDraft(),
        group_id: groupId,
        order_num: nextSiteOrderNum(group),
        ...prefill,
    };
}

export function useAddSiteCreator({
    api,
    groupsRef,
    upsertSiteLocally,
    guardDuplicate,
    iconApi,
    onError,
    onNotify,
    initialRequest,
    onClose,
}: UseAddSiteCreatorParams) {
    const [openAddSite, setOpenAddSite] = useState(initialRequest != null);
    const [newSite, setNewSite] = useState<Partial<Site>>(() =>
        initialRequest
            ? buildSiteDraft(groupsRef.current, initialRequest.groupId, initialRequest.prefill)
            : emptySiteDraft()
    );
    // 新增卡片时是否明文显示密码
    const [showNewSitePassword, setShowNewSitePassword] = useState(false);
    // 正在创建：按钮置灰 + 防连点
    const [creatingSite, setCreatingSite] = useState(false);
    // setState 要等下一次渲染才生效，连点两下时用 ref 同步兜住
    const creatingSiteRef = useRef(false);

    const handleOpenAddSite = useCallback(
        (groupId: number, prefill?: Partial<Site>) => {
            setNewSite(buildSiteDraft(groupsRef.current, groupId, prefill));
            // 每次打开都从「密码隐藏」状态开始，并清掉上一次的提交锁
            setShowNewSitePassword(false);
            creatingSiteRef.current = false;
            setCreatingSite(false);
            setOpenAddSite(true);
        },
        [groupsRef]
    );

    const handleCloseAddSite = useCallback(() => {
        setOpenAddSite(false);
        onClose?.();
    }, [onClose]);

    const handleSiteInputChange = useCallback(
        (e: { target: { name: string; value: string } }) => {
            const { name, value } = e.target;
            setNewSite(prev => applySiteInputChange(prev, iconApi, name, value));
        },
        [iconApi]
    );

    // 新增站点时：按配置的图标 API 一键生成图标 URL
    const handleFetchNewSiteIcon = useCallback(() => {
        const resolved = resolveIconApiUrl(iconApi, newSite.url || "");
        if (!resolved) {
            onError("请先填写有效的站点URL，再获取图标");
            return;
        }
        setNewSite(prev => ({ ...prev, icon: resolved }));
        onNotify("已根据站点链接生成图标URL", "success");
    }, [iconApi, newSite.url, onError, onNotify]);

    const handleCreateSite = useCallback(() => {
        // 连点「创建」只提交一次，避免创建出多张重复卡片
        if (creatingSiteRef.current) return;
        creatingSiteRef.current = true;
        setCreatingSite(true);

        const release = () => {
            creatingSiteRef.current = false;
            setCreatingSite(false);
        };

        if (!newSite.name || !newSite.url) {
            onError("站点名称和URL不能为空");
            release();
            return;
        }

        // 网址规范化：补上 https://、挡掉 javascript: 这类危险协议。
        // <input type="url"> 拦得住 baidu.com 却放行 javascript:alert(1)（实测 Chrome 行为），
        // 而卡片是 href={site.url} 直出的，所以入库前必须自己过一道。
        const urlCheck = normalizeUrl(newSite.url || "");
        if (!urlCheck.ok) {
            onError(normalizeFailureText(urlCheck.reason));
            release();
            return;
        }
        const siteToCreate = { ...newSite, url: urlCheck.url } as Site;

        const doCreate = async () => {
            try {
                const created = await api.createSite(siteToCreate);
                // 服务端返回新建站点，直接插入本地列表，界面立即出现新卡片（无需刷新页面）
                if (created && created.id !== undefined) {
                    upsertSiteLocally(created);
                }
                setOpenAddSite(false);
                onClose?.();
                onNotify("卡片已添加", "success");
            } catch (error) {
                // 离线：卡片已经排队，本地先显示出来（占位 id），联网重放后换成真实 id。
                // 分组是离线新建的时候，这里的 group_id 也是占位 id —— 重放时由队列翻译成真实号。
                if (error instanceof OfflineQueuedError && typeof error.tempId === "number") {
                    upsertSiteLocally({ ...siteToCreate, id: error.tempId });
                    setOpenAddSite(false);
                    onClose?.();
                    onNotify("网络已断开：卡片已暂存本地，联网后自动创建", "info");
                    return;
                }
                // 带 data:URL 图标的批量建站是真实会撞上限的那条路（见 MAX_PAYLOAD_BYTES）：
                // 队列排满（MAX_QUEUE_BYTES）是「排了很多条小操作」那条路；
                // 内容无法序列化（图片被塞成循环引用之类）是第三条路。三者都
                // 说清「没保存」比笼统的「创建站点失败」有用。
                if (
                    error instanceof QueuePayloadTooLargeError ||
                    error instanceof OfflineQueueFullError ||
                    error instanceof OfflineQueueUnserializableError
                ) {
                    onError(error.message);
                    return;
                }
                reportError(error, { source: "site-create" });
                onError("创建站点失败: " + (error as Error).message);
            } finally {
                release();
            }
        };

        // 同一条链接已经加过就先问一句，用户确认「仍然添加」才真的写库
        if (!guardDuplicate(siteToCreate.url, undefined, doCreate)) release();
    }, [api, guardDuplicate, newSite, onClose, onError, onNotify, upsertSiteLocally]);

    return {
        openAddSite,
        setOpenAddSite,
        newSite,
        setNewSite,
        showNewSitePassword,
        setShowNewSitePassword,
        creatingSite,
        handleOpenAddSite,
        handleCloseAddSite,
        handleSiteInputChange,
        handleFetchNewSiteIcon,
        handleCreateSite,
    };
}
