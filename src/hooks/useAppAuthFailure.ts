// 认证失败的唯一处置口 + bootstrap 顺带带回的身份/恢复密钥标记（阶段 1 从 App.tsx 纯提取）。
// 行为与抽取前一致：401 广播与 bootstrap 鉴权失败都收口到 handleAuthFailure，
// 只有「这一轮会话真的登录过」才去吊销服务端会话，避免访客 401 再制造一条 401。
import { useEffect, useRef, useState, type SetStateAction } from "react";
import { UNAUTHORIZED_EVENT } from "../API/transport";
export function useAppAuthFailure(api: { logout(): Promise<void> }) {
    // 新增认证状态（这两个开关留在认证域：useSites 的鉴权失败回调比账号 hook 更早用到它们的 setter）
    const [isAuthRequired, setIsAuthRequired] = useState(false);
    const [isAuthenticated, setIsAuthenticated] = useState(false);

    // 「这一轮会话里到底有没有登录过」。
    const hadSessionRef = useRef(false);

    // bootstrap?full=1 有没有顺带把「我是谁」「恢复密钥配没配」带回来。
    // 写它们的是 applyRemoteExtras（useSites 那一侧），读它们的是 useAccountSession —— 两边看同一个引用。
    const identityFromBootstrapRef = useRef(false);
    const recoveryFromBootstrapRef = useRef(false);
    const setIsAuthenticatedTracked = (value: SetStateAction<boolean>) => {
        // 没法从 updater 里判断登录态，但函数式更新必然发生在「当前已登录」的前提下
        if (value !== false) hadSessionRef.current = true;
        setIsAuthenticated(value);
    };

    // 「界面已经停在登录页了吗」的同步镜像：给 401 处置函数当幂等判据用。
    const authRequiredRef = useRef(false);
    useEffect(() => {
        authRequiredRef.current = isAuthRequired;
    }, [isAuthRequired]);

    /**
     * 认证失败的**唯一**处置口：bootstrap 加载失败（useSites 的 onAuthFail）与
     * 任意接口的 401 广播（见下面的监听器）都走这里。
     *
     * 幂等：已经在登录页就什么都不做 —— 否则并发 401 会重复 setState，
     * 还会重复发 logout（那条请求带着已失效的令牌，必然又是一条 401）。
     */
    function handleAuthFailure() {
        if (authRequiredRef.current) return;
        authRequiredRef.current = true;
        // 只有登录过的人才需要吊销会话；没登录过的那次 401 本来就是正常答复
        // 登出是网络请求，认证已失败的收尾流程不等它（内部自带失败兜底）
        if (hadSessionRef.current) void api.logout();
        setIsAuthRequired(true);
        setIsAuthenticatedTracked(false);
    }

    useEffect(() => {
        window.addEventListener(UNAUTHORIZED_EVENT, handleAuthFailure);
        return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleAuthFailure);
        // 只在挂载时注册：handleAuthFailure 每次渲染都是新函数，进 deps 会反复摘挂监听器
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return {
        isAuthRequired,
        setIsAuthRequired,
        isAuthenticated,
        setIsAuthenticatedTracked,
        identityFromBootstrapRef,
        recoveryFromBootstrapRef,
        handleAuthFailure,
    };
}
