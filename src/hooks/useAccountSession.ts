// 认证与账号治理：注册 / 登录 / 登出 / 恢复密钥、邀请码、会话踢线、注销账号。
// 原来内联在 App 里（约 465 行），连它自己的一组 state 一起搬出来；App 只剩一次调用。
// 搬迁是原样搬运（只做整词改名）。
// 「注销账号」只对普通账号开放（2026-10-17 用户要求：站点所有者本人不提供入口，
// 后端 deleteAccount 对 owner 也一律拒绝）；「沉睡治理」的清单与手动扫描在 v3.1.1
// 恢复给所有者可见（仅只读 + 重新启用，改阈值的入口统一在「设置 → 全站设置 → 数据保留」），
// 后端扫描保留、继续对普通账号生效。
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { NavigationClient } from "../API/client";
import type { MockNavigationClient } from "../API/mock";
import type { AccountInfo, SessionInfo } from "../API/http";
import {
    INACTIVE_DISABLE_DAYS_KEY,
    INACTIVE_DELETE_GRACE_DAYS_KEY,
} from "../API/configKeys";
import { setAccountUid } from "../API/offlineQueue";
import { setUndoAccountUid } from "../utils/undoPersist";
import { clearSessionBoundary } from "../utils/sessionBoundary";
import { clearBootstrapCache } from "../utils/firstPaintCache";
// ⚠️ 恢复密钥那组工具（utils/recoveryKey，**约 3 KB**）不要在这里静态 import：
// 本文件在首屏块里，静态 import 会把整块拖进首屏，而它只有「账号管理 → 生成恢复密钥」
// 这一条路径用得到（登录页那份已经是 lazy）。改成调用时才拉 —— 它和登录页共用，
// rolldown 会把它并进 LoginForm 那个块（约 9 KB），所以连多一个请求都没有，
// 只是已登录用户点这一下时多下 9 KB；首屏则实打实少 3 KB。
import { clearRememberedLogin, saveRememberedLogin } from "../utils/rememberedLogin";
import {
    classifyAuthFailure,
    cookieRejectedMessage,
    readSweepResult,
    resolveInactivePolicy,
} from "../utils/authFlow";
import { parseApiError } from "../API/apiError";
import { reportError } from "../utils/errorReporter";
import type { NotifySeverity } from "./useNotify";
import type { GroupWithSites } from "../types";
import { formatUserError } from "../API/apiError";

type AuthApi = NavigationClient | MockNavigationClient;

/**
 * 等浏览器真的联网（最多 maxMs 毫秒）。
 *
 * 为什么需要它（2026-10-24，用户第二次报「电脑开机后第一次打开还是要登录」）：
 * 开机那一刻浏览器往往先起来、网卡后连上，`fetch` 会在几十毫秒内直接抛
 * `net::ERR_INTERNET_DISCONNECTED` —— 后面的重试再密也等不到网。
 * `navigator.onLine === false` 时先在 `online` 事件上挂一会儿，通常网卡一
 * 连上事件就来了，比固定 sleep 快得多，也不用猜要等多久。
 *
 * ⚠️ `navigator.onLine` 只表示「有没有网络接口」，有接口但连不上外网时它照样是
 *    true —— 那种情况交给后面的重试兜。这里只解决最常见的那一半。
 */
async function waitForOnline(maxMs: number): Promise<void> {
    const nav = globalThis.navigator as Navigator | undefined;
    if (!nav || nav.onLine !== false) return;
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            window.removeEventListener("online", finish);
            resolve();
        };
        window.addEventListener("online", finish);
        setTimeout(finish, maxMs);
    });
}

type UseAccountSessionParams = {
    api: AuthApi;
    notify: (text: string, level?: NotifySeverity) => void;
    /** 统一的错误提示（App 里是 notify + reportError） */
    onError: (message: string) => void;
    /** 登出前先收起「设置」菜单，否则菜单会失去锚点跑到左上角 */
    onMenuClose: () => void;
    // ⚠️ 这里原来有个 onDataError（App 传的是 useSites 的 setError）。2026-10-29 拆掉：
    // 它既装「流程提示」（已注销 / 已登出 / 被踢回登录页），而同一个 error 又被 App
    // 当作「站点列表加载失败」的判据 —— 注销时会把整个列表换成一片空白且不带任何文字。
    // 现在流程提示一律走 notify，error 只剩「真的加载失败」一个语义。
    /** 重新拉一次全量数据（silent=true 时不显示全屏 loading、不弹错误提示） */
    fetchData: (opts?: { silent?: boolean }) => Promise<unknown>;
    /** 登录 / 注册成功后把可能还开着的提示条收掉 */
    onCloseSnackbar: () => void;
    /** 换账号时统一收拾本地状态（离线队列 / 撤销快照 / 偏好 / 撤销栈 / 折叠态） */
    onSwitchAccount: (uid: number | null) => void;
    onExitMultiSelect: () => void;
    clearHistory: () => void;
    onResetCollapsed: () => void;
    setGroups: Dispatch<SetStateAction<GroupWithSites[]>>;
    setPrefsAccountUid: (uid: number | null) => void;

    /** 这两个开关留在 App：useSites 的鉴权失败回调比本 hook 更早用到它们的 setter */
    isAuthenticated: boolean;
    setIsAuthenticated: Dispatch<SetStateAction<boolean>>;
    setIsAuthRequired: Dispatch<SetStateAction<boolean>>;

    /**
     * bootstrap?full=1 有没有把「我是谁」一起带回来。
     * 带回来了就不用再发一次 auth/me（这条链路上每次请求都是 1~3 秒的固定往返）。
     * 本 hook 每次开查前要把它归零：拿不到就还是得自己问一次。
     */
    identityFromBootstrap: { current: boolean };
    /** 同上，针对 auth/recovery-status */
    recoveryFromBootstrap: { current: boolean };
};

export function useAccountSession({
    api,
    notify,
    onError,
    onMenuClose,
    fetchData,
    onCloseSnackbar,
    onSwitchAccount,
    onExitMultiSelect,
    clearHistory,
    onResetCollapsed,
    setGroups,
    setPrefsAccountUid,
    isAuthenticated,
    setIsAuthenticated,
    setIsAuthRequired,
    identityFromBootstrap,
    recoveryFromBootstrap,
}: UseAccountSessionParams) {
    // 新增认证状态
    const [isAuthChecking, setIsAuthChecking] = useState(true);
    const [loginError, setLoginError] = useState<string | null>(null);
    const [loginLoading, setLoginLoading] = useState(false);
    // 是否已配置恢复公钥（未登录也能查，决定是否在登录页显示「用恢复密钥找回账号」）
    const [recoveryConfigured, setRecoveryConfigured] = useState(false);
    // 当前登录账号（多账号后要能显示「我是谁」）。
    // id 是本地存储（离线队列 / 撤销快照 / 偏好）分账号的依据，改名或换人都靠它分辨。
    const [currentUser, setCurrentUser] = useState<{
        id: number;
        username: string;
        role: "owner" | "user";
    } | null>(null);
    // 生成的邀请码（含过期时间），只留在内存里，刷新页面即消失
    const [invite, setInvite] = useState<{ code: string; expiresAt: number } | null>(null);
    // 注销账号：二次确认弹窗 + 确认密码。⚠️ 只对普通账号开放（站点所有者不传入口，
    // 后端也拒 owner）—— 见 App.tsx 的 onDeleteAccount 与 accounts.ts 的 deleteAccount。
    const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
    const [deleteAccountPassword, setDeleteAccountPassword] = useState("");
    const [deleteAccountBusy, setDeleteAccountBusy] = useState(false);

    // 账号清单（仅 owner 拿得到）：每个账号的沉睡治理状态，给「账号管理」里那份列表用
    const [accountList, setAccountList] = useState<AccountInfo[]>([]);
    /** 沉睡治理阈值（天）：owner 在「账号管理」里可改，读不到就按服务端默认显示 */
    const [inactivePolicy, setInactivePolicy] = useState<{
        disableDays: number;
        graceDays: number;
    } | null>(null);

    // 登录设备（当前账号自己的会话）：有了它才能只踢某一台设备，
    // 不用靠改密把自己其它设备一起踢掉
    const [sessions, setSessions] = useState<SessionInfo[]>([]);

    /**
     * 用邀请码注册。成功后服务端已经下发会话 cookie，
     * 这里直接切进应用、拉一次数据即可，不用再回登录页输一遍。
     */
    const handleRegister = async (
        username: string,
        password: string,
        inviteCode: string
    ): Promise<{ success: boolean; message?: string }> => {
        try {
            setLoginLoading(true);
            setLoginError(null);
            const result = await api.register(username, password, inviteCode);
            if (result.success) {
                setIsAuthenticated(true);
                setIsAuthRequired(false);
                // 服务端已经建号并发下会话，账号 id 要问一次才拿得到：
                // 本地数据分账号靠的是这个 id，不能拿账号名凑（改名就对不上了）
                const me = await api.getMe();
                setCurrentUser(
                    me ?? { id: 0, username: result.username || username, role: "user" }
                );
                // 新账号是另一个身份：本地数据从这一刻起归新账号
                onSwitchAccount(me ? me.id : 0);
                onCloseSnackbar();
                await fetchData();
                // 新账号是干净的：上一个账号生成的邀请码、配置过的恢复密钥都不能跟着带过来
                setInvite(null);
                refreshRecoveryStatus();
                // 不再弹「注册成功，已自动登录」：注册完直接进入页面，本身就是结果，
                // 多一个 toast 反而把界面挡住
                return { success: true };
            }
            return { success: false, message: result.message || "注册失败" };
        } catch (error) {
            reportError(error, { source: "auth-register" });
            return {
                success: false,
                message: "注册失败：" + (error instanceof Error ? error.message : "未知错误"),
            };
        } finally {
            setLoginLoading(false);
        }
    };

    /** 生成邀请码（30 分钟有效）。只在这个会话里显示，不落库也不缓存。 */
    const handleCreateInvite = async (): Promise<{
        success: boolean;
        message?: string;
        code?: string;
        expiresAt?: number;
    }> => {
        try {
            const result = await api.createInvite();
            if (result.success && result.code) {
                setInvite({ code: result.code, expiresAt: result.expiresAt || 0 });
            }
            return result;
        } catch (error) {
            return {
                success: false,
                message: "生成邀请码失败：" + (error instanceof Error ? error.message : "未知错误"),
            };
        }
    };

    /** 拉账号清单（仅 owner）：打开「账号管理」时调一次，用来看哪些账号快被停用/清除 */
    const fetchAccountList = useCallback(async () => {
        if (currentUser?.role !== "owner") return;
        try {
            const res = await fetch("/api/users", { credentials: "same-origin" });
            if (!res.ok) return;
            const data = (await res.json()) as { success?: boolean; users?: AccountInfo[] };
            if (data.success) setAccountList(data.users || []);
        } catch {
            // 拉不到就当没有：账号管理里那一段直接不显示，不打扰正常功能
        }
        // 顺带把治理阈值读回来 —— 没配过就用服务端默认值，界面上显示的数字要和实际跑的一致
        const [disableRaw, graceRaw] = await Promise.all([
            api.getConfig(INACTIVE_DISABLE_DAYS_KEY),
            api.getConfig(INACTIVE_DELETE_GRACE_DAYS_KEY),
        ]);
        setInactivePolicy(resolveInactivePolicy(disableRaw, graceRaw));
    }, [api, currentUser?.role]);

    /**
     * 保存沉睡治理阈值。这两个键属于全站配置，服务端只放 owner 写
     * （configs/batch 里非 webdav. 前缀的键都会校验 owner），普通账号调不动。
     */
    const handleSaveInactivePolicy = useCallback(
        async (policy: { disableDays: number; graceDays: number }) => {
            try {
                const ok = await api.setConfigs({
                    [INACTIVE_DISABLE_DAYS_KEY]: String(policy.disableDays),
                    [INACTIVE_DELETE_GRACE_DAYS_KEY]: String(policy.graceDays),
                });
                if (!ok) return { success: false, message: "保存失败，请重试" };
                setInactivePolicy(policy);
                await fetchAccountList(); // 清单里的「约 N 天后停用」要跟着新阈值重算
                return { success: true };
            } catch (error) {
                return {
                    success: false,
                    message: "保存失败：" + (error instanceof Error ? error.message : "未知错误"),
                };
            }
        },
        [api, fetchAccountList]
    );

    /** 重新启用某个账号 = 给它豁免沉睡治理（服务端会顺带把活跃时间刷成现在） */
    const handleExemptUser = useCallback(
        async (uid: number) => {
            try {
                const res = await fetch(`/api/users/${uid}/status`, {
                    method: "POST",
                    credentials: "same-origin",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ status: "active" }),
                });
                const data = (await res.json()) as { success?: boolean; message?: string };
                if (data.success) {
                    notify("已重新启用该账号", "success");
                    await fetchAccountList();
                } else {
                    // 服务端迁移后失败体是 { error: { code, message } }，data.message 会没
                    notify(parseApiError(data, res.status)?.message || "操作失败", "error");
                }
            } catch (error) {
                notify("操作失败：" + formatUserError(error), "error");
            }
        },
        [fetchAccountList, notify]
    );

    /**
     * 手动跑一次沉睡账号扫描（仅 owner）：等不及每周 cron 时用。
     * 扫完一定重拉清单 —— 有人刚被停用/清除，界面还停在扫描前的状态会让人以为没生效。
     */
    const handleSweepInactive = useCallback(async () => {
        try {
            const res = await fetch("/api/users/sweep", {
                method: "POST",
                credentials: "same-origin",
            });
            const data = (await res.json().catch(() => ({}))) as {
                success?: boolean;
                message?: string;
                disabled?: number;
                deleted?: number;
            };
            const result = readSweepResult(res.ok, data, res.status);
            if (result.success) await fetchAccountList();
            return result;
        } catch (error) {
            return {
                success: false,
                message: "扫描失败：" + (error instanceof Error ? error.message : "未知错误"),
            };
        }
    }, [fetchAccountList]);

    /** 拉登录设备列表（当前账号自己的）：打开「账号管理」时调一次 */
    const fetchSessions = useCallback(async () => {
        if (!isAuthenticated) return;
        try {
            setSessions(await api.getSessions());
        } catch {
            // 拉不到就当没有：界面上那一段直接不显示，不打扰正常功能
        }
    }, [api, isAuthenticated]);

    /** 把某一台设备踢下线（只吊销那张令牌，别的设备不受影响） */
    const handleRevokeSession = useCallback(
        async (jti: string) => {
            try {
                const result = await api.revokeSession(jti);
                if (result.success) {
                    notify("已将该设备踢下线", "success");
                    await fetchSessions();
                } else {
                    notify(result.message || "操作失败", "error");
                }
            } catch (error) {
                notify(
                    "操作失败：" + (error instanceof Error ? error.message : "未知错误"),
                    "error"
                );
            }
        },
        [api, fetchSessions, notify]
    );

    /** 退出其它设备：除当前这台之外全部吊销 */
    const handleRevokeOthers = useCallback(async () => {
        try {
            const result = await api.revokeOtherSessions();
            if (result.success) {
                notify(`已退出 ${result.revoked} 台其它设备`, "success");
                await fetchSessions();
            } else {
                notify(result.message || "操作失败", "error");
            }
        } catch (error) {
            notify("操作失败：" + formatUserError(error), "error");
        }
    }, [api, fetchSessions, notify]);

    /** 注销账号：确认密码 → 服务端删号删数据 → 本地回到登录页。
     *  ⚠️ 只对普通账号：站点所有者在界面上没有入口；后端对 owner 的请求也一律拒绝。 */
    const handleDeleteAccount = async (): Promise<{ success: boolean; message?: string }> => {
        if (!deleteAccountPassword) {
            return { success: false, message: "请输入当前密码以确认注销" };
        }
        try {
            setDeleteAccountBusy(true);
            const result = await api.deleteAccount(deleteAccountPassword);
            if (result.success) {
                setDeleteAccountOpen(false);
                setDeleteAccountPassword("");
                setInvite(null);
                // 账号都没了，本地数据必须一起清空，否则会看到上一个账号的残留
                clearRememberedLogin();
                setGroups([]);
                setIsAuthenticated(false);
                setIsAuthRequired(true);
                setCurrentUser(null);
                clearBootstrapCache();
                // 走提示通道（不是数据层 error）：账号确实注销成功了，
                // 这时把站点列表判成「加载失败」反而更糟
                notify(result.message || "账号已注销", "success");
            }
            return result;
        } catch (error) {
            return {
                success: false,
                message: "注销失败：" + (error instanceof Error ? error.message : "未知错误"),
            };
        } finally {
            setDeleteAccountBusy(false);
        }
    };

    /**
     * 重新问一次「当前账号有没有配恢复密钥」。
     * 公钥是每个账号自己的，换账号（登录 / 注册 / 退出）后必须重新取，
     * 否则上一个账号的「已配置」会串到新账号的设置页上。
     */
    const refreshRecoveryStatus = () => {
        api
            .getRecoveryStatus()
            .then(status => setRecoveryConfigured(status?.configured === true))
            .catch(() => setRecoveryConfigured(false));
    };

    // 检查认证状态
    // 优化点：不再单独发一次 checkAuthStatus 请求，直接拉 bootstrap
    // —— 拿得到数据即已登录，401 就是未登录/令牌失效，整个启动过程只花 1 次请求
    const checkAuthStatus = async () => {
        try {
            setIsAuthChecking(true);
            // 每次开查都当作「这次可能拿不到」：只有 bootstrap 真的把这两个字段
            // 带回来（applyRemoteExtras 里置真）才省掉下面那两个请求。
            identityFromBootstrap.current = false;
            recoveryFromBootstrap.current = false;

            // ⚠️ 2026-10-21：开机后第一次打开要重试。
            //
            // 「电脑开机后第一次打开这个网站」恰恰是网络最冷的时刻：DNS 缓存是空的、
            // TLS 要重新握手、Cloudflare 到这个边缘节点可能还没握过手。老逻辑
            // **一次失败就下结论**，于是用户看到一个还好好的会话被按在登录页上
            // （用户原话：「每次电脑开机后第一次打开这个网站还是需要登录」）。
            //
            // 前两次静默重试（间隔 900ms，够冷启动的那一两跳缓过来），
            // 仍然拿不到才走下面的结论。真的会话失效（401）不会因为重试变好，
            // 所以这不影响「令牌过期该回登录页」那条正确路径。
            // 冷启动先等网络：`fetch` 在断网时是**立刻**失败的，下面的重试再密也
            // 等不到网卡连上（见 waitForOnline 的注释）
            await waitForOnline(6000);

            let ok = await fetchData();
            // 两次静默重试（合计约 1.8s）。
            // ⚠️ 不要为了「开机更耐心」把这里拉长：真 401 也走这条路，而
            //    未登录的人会对着转圈干等 —— 2 秒内必须落到登录页。
            //    冷启动真正缺的是「等网卡连上」，那件事交给上面的 waitForOnline，
            //    比在这里空转划算得多。
            for (const gap of [900, 900]) {
                if (ok) break;
                await new Promise(resolve => setTimeout(resolve, gap));
                ok = await fetchData({ silent: true });
            }

            // 顺带确认是否配置了恢复公钥（未登录也能查，失败就当作未配置，不影响登录）。
            // bootstrap?full=1 已经带回来的话就不用再问一趟（老服务端不带，照旧）。
            if (!recoveryFromBootstrap.current) refreshRecoveryStatus();

            if (ok) {
                setIsAuthenticated(true);
                setIsAuthRequired(false);
                // 拿得到数据 = 已登录，顺带把「我是谁」取回来（失败不影响正常使用）。
                // id 同时用来给本地数据划账号边界：换账号 / 换浏览器存档都要靠它分辨。
                // ?full=1 已经在 bootstrap 里带回来了就跳过这一趟。
                if (identityFromBootstrap.current) return;
                api.getMe()
                    .then(me => {
                        setCurrentUser(me);
                        onSwitchAccount(me ? me.id : null);
                    })
                    .catch(() => setCurrentUser(null));
            } else {
                // 标记没了也**不代表**会话没了（2026-10-24 改）。
                //
                // 那个 JS 可读的 navihive_session 只是「刷新后立刻知道已登录」的附属物，
                // 真正的会话在 httpOnly 的 navihive_token 里。两者一旦不同步 ——
                // 隐私工具只清非 HttpOnly 的那条、两条 cookie 的写入差一拍、换浏览器配置
                // —— 老逻辑会走进「标记都没了 → 会话确实不在了」，把一个**还有效**的
                // 会话直接按在登录页上。用户看到的就是「开机第一次又让我登录」。
                //
                // 但判据不能是 `checkAuthStatus`（它读的是 /api/configs，那是登录页
                // 也读的公开端点，成功什么也说明不了）。唯一可信的判据是
                // `/api/auth/me`：拿得到「我是谁」就是还活着，401 才回登录页。
                const me = await api.getMe().catch(() => null);
                if (me) {
                    setIsAuthenticated(true);
                    setIsAuthRequired(false);
                    setCurrentUser(me);
                    onSwitchAccount(me.id);
                } else {
                    setIsAuthenticated(false);
                    setIsAuthRequired(true);
                }
            }
        } catch (error) {
            reportError(error, { source: "auth-check" });
            // 令牌失效 / 账号已注销：退回登录页；
            // 账号被停用（403）也是一个道理 —— 停在这里只会看到一片空白，
            // 把服务端那句「可以怎么用恢复密钥找回」原样带过去。
            // 分类只做一次：classifyAuthFailure 内部就是 isAuthError 的判据
            // （ApiError 的 code，不再拿 message 做 includes 匹配）。
            const failure = classifyAuthFailure(error);
            if (failure.backToLogin) {
                setIsAuthenticated(false);
                setIsAuthRequired(true);
                // 走提示通道：这是「为什么被踢回登录页」的说明，不是站点数据加载失败
                if (failure.message) notify(failure.message, "error");
            }
        } finally {
            setIsAuthChecking(false);
        }
    };

    // 登录功能
    const handleLogin = async (username: string, password: string, remember = false) => {
        try {
            setLoginLoading(true);
            setLoginError(null);

            // 调用登录接口（返回的是 LoginResponse 对象，必须判断 success 字段）
            const result = await api.login(username, password, remember);

            if (result && result.success) {
                // 令牌是 httpOnly cookie，浏览器可能在服务端返回 200 之后仍然没把它存上：
                // 站点若经过反代，Worker 看到的是回源用的 https 于是下发带 Secure 的 cookie，
                // 而当前页面是 http —— 浏览器按规范直接丢弃，于是「登录成功」后第一个接口
                // 就 401，界面立刻弹回登录页。先确认一次再切换界面，
                // 确认不了就明说原因，别让人对着闪退干瞪眼。
                const sessionOk = await api.checkAuthStatus();
                if (!sessionOk) {
                    setLoginError(cookieRejectedMessage(location.protocol === "https:"));
                    setIsAuthenticated(false);
                    setIsAuthRequired(true);
                    return;
                }

                // 只记账号名；持续登录使用服务端 HttpOnly Cookie。
                if (remember) {
                    saveRememberedLogin({ username });
                } else {
                    clearRememberedLogin();
                }
                // 登录成功
                setIsAuthenticated(true);
                setIsAuthRequired(false);
                setLoginError(null);
                // 关掉可能残留的全局提示（比如上一次输错密码时弹出的「用户名或密码错误」）
                onCloseSnackbar();
                // 首次部署的凭据来自部署变量（等同半公开），服务端会拦住其它操作直到改密
                if (result.mustChangePassword) {
                    notify("请先到「设置 → 账号与安全」修改密码", "info");
                }
                // 加载数据（一次 bootstrap 请求）
                await fetchData();
                // 登录成功也要确认「我是谁」：换账号时本地数据要跟着换一份
                const me = await api.getMe();
                if (me) {
                    setCurrentUser(me);
                    onSwitchAccount(me.id);
                }
                // 换账号了：恢复密钥状态要按新账号重新问一次
                refreshRecoveryStatus();
            } else {
                // 登录失败：账号或密码不对
                // 只在登录表单内提示，不再弹全局 Snackbar——否则提示会残留到下一次成功登录之后
                const message = result?.message || "用户名或密码错误";
                setLoginError(message);
                setIsAuthenticated(false);
                setIsAuthRequired(true);
            }
        } catch (error) {
            reportError(error, { source: "auth-login" });
            onError("登录失败: " + (error instanceof Error ? error.message : "未知错误"));
            setIsAuthenticated(false);
        } finally {
            setLoginLoading(false);
        }
    };

    // 用恢复令牌重置管理员密码（登录页「用恢复密钥找回账号」入口）
    const handleRecover = async (
        token: string
    ): Promise<{ success: boolean; message?: string }> => {
        try {
            const result = await api.recoverPassword(token);
            if (result?.success) {
                onCloseSnackbar();
                notify(result.message || "密码已重置，请用新密码登录", "success");
                clearRememberedLogin();
            }
            return result;
        } catch (error) {
            reportError(error, { source: "auth-recover" });
            return {
                success: false,
                message: "恢复失败：" + (error instanceof Error ? error.message : "未知错误"),
            };
        }
    };

    /**
     * 生成恢复密钥对（设置 → 账号与安全）。
     * 密钥在浏览器里生成：公钥交给服务器保存，私钥直接下载到本地，全程不上传。
     * 服务端要求校验当前密码，所以这里必须把用户填的当前密码一起传过去。
     */
    const handleGenerateRecoveryKey = async (
        currentPassword: string
    ): Promise<{ success: boolean; message?: string }> => {
        try {
            // 见本文件顶部注释：这一组只在用户真的点了「生成恢复密钥」时才需要
            const { algLabel, checkWebCryptoSupport, downloadRecoveryKeyFile, generateRecoveryKeyPair } =
                await import("../utils/recoveryKey");
            const notSupported = checkWebCryptoSupport();
            if (notSupported) {
                return { success: false, message: notSupported };
            }

            const { alg, publicKey, privateKey } = await generateRecoveryKeyPair();
            const result = await api.setRecoveryPublicKey(publicKey, currentPassword);
            if (!result?.success) {
                return { success: false, message: result?.message || "保存恢复公钥失败" };
            }

            // 公钥落库成功才下载私钥：否则会出现「私钥存了但服务器不认」的情况
            const filename = downloadRecoveryKeyFile(alg, publicKey, privateKey);
            setRecoveryConfigured(true);
            return {
                success: true,
                message: `私钥已下载为 ${filename}（${algLabel(alg)}），请离线妥善保管；旧私钥已失效`,
            };
        } catch (error) {
            reportError(error, { source: "auth-recovery-key" });
            return {
                success: false,
                message: "生成恢复密钥失败：" + (error instanceof Error ? error.message : "未知错误"),
            };
        }
    };

    // 登出功能
    const handleLogout = () => {
        // 不阻塞退出流程：logout 内部已吞掉网络失败并在响应后清本机 token；
        // 紧接着的 clearSessionBoundary 同步把本地状态归零。
        void api.logout();
        // 账号边界归零（与换账号共用同一条清单，见 utils/sessionBoundary.ts）：
        // 撤销栈、撤销快照、离线队列全部解绑当前账号。队列不删 —— 那可能是还没
        // 同步出去的编辑，等本人下次登录接着重放；但绝不能留在「任何人都能重放」
        // 的全局键里。首屏缓存也在这一步清掉，退出后不该再把上一个人的数据画出来。
        clearSessionBoundary({
            setQueueAccount: setAccountUid,
            setUndoAccount: setUndoAccountUid,
            setPrefsAccount: setPrefsAccountUid,
            clearHistory,
            resetCollapsed: () => onResetCollapsed(),
        });
        setIsAuthenticated(false);
        setIsAuthRequired(true);

        // 清空数据
        setGroups([]);
        onMenuClose();

        // 上一个账号的痕迹一并清掉：邀请码是「当前会话刚生成的那枚」，
        // 换个账号登录后不该还在设置页里露出来；恢复密钥状态同理，下次登录重新问
        setInvite(null);
        setCurrentUser(null);
        setRecoveryConfigured(false);

        // 多选模式是 App 本地 state，登出时不卸载组件，不会自动复位——
        // 不在这里清掉，重登后还会停在「批量多选」态。退出时连勾选一并清空。
        onExitMultiSelect();

        // 显示提示信息（走提示通道：登出是正常流程，不是站点数据加载失败）
        notify("已退出登录，请重新登录", "info");
    };
    return {
        isAuthChecking,
        loginError,
        loginLoading,
        recoveryConfigured,
        // 导出 setter：bootstrap?full=1 把「恢复密钥配没配」一起带回来时，
        // App 那边的 applyRemoteExtras 要能直接落地，省掉启动那一次 auth/recovery-status。
        setRecoveryConfigured,
        currentUser,
        setCurrentUser,
        invite,
        setInvite,
        deleteAccountOpen,
        setDeleteAccountOpen,
        deleteAccountPassword,
        setDeleteAccountPassword,
        deleteAccountBusy,
        accountList,
        sessions,
        inactivePolicy,
        handleRegister,
        handleCreateInvite,
        fetchAccountList,
        handleSaveInactivePolicy,
        handleExemptUser,
        handleSweepInactive,
        fetchSessions,
        handleRevokeSession,
        handleRevokeOthers,
        handleDeleteAccount,
        refreshRecoveryStatus,
        checkAuthStatus,
        handleLogin,
        handleRecover,
        handleGenerateRecoveryKey,
        handleLogout,
    };
}
