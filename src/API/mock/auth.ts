// src/API/mock/auth.ts
// 演示模式的**账号/认证域**（R-04 按领域拆 mock.ts）。
//
// 登录态本身（cookie 读写）是传输层核心，留在 mock.ts 的类里；
// 这里只做「假后端」的返回值，通过注入的 setToken / clearToken / isLoggedIn
// 回调去动登录态，避免反向 import mock.ts 形成值循环。
import type { LoginResponse } from "../http";

export interface AuthDeps {
    setToken: (token: string) => void;
    clearToken: () => void;
    isLoggedIn: () => boolean;
}

export function createAuthImpl({ setToken, clearToken, isLoggedIn }: AuthDeps) {
    return {
        // 登录API
        async login(username: string, password: string, _remember = false): Promise<LoginResponse> {
            await new Promise(resolve => setTimeout(resolve, 500));
            void password;
            // 这里曾经 console.log(username, password) —— 本地 mock 模式下密码会原样打进控制台。
            // 虽然是假的后端，但用户填的往往是真密码（尤其在本机调试登录流程时），
            // 截图、录屏、贴控制台输出都会把它带出去，不值得为省一行冒这个险。
            // 模拟登录验证逻辑 - 在Mock环境中任何账号密码都能登录
            const token = btoa(`${username}:${new Date().getTime()}`);
            setToken(token);

            return {
                success: true,
                token: token,
                message: "登录成功(模拟环境)",
            };
        },

        // 登出
        /**
         * ⚠️ 必须与真客户端同为 async：真机的 logout 要先通知服务端拉黑令牌（await fetch），
         * 返回 Promise<void>；这里以前是同步的 —— 调用方 `await api.logout()` 在两种模式下
         * 都能编译（await void 合法），但真机上「登出后立刻刷新」与演示模式的时序不同。
         * 现在两侧形状一致，谁改了一边 TS 立刻说。
         */
        async logout(): Promise<void> {
            clearToken();
        },

        // 用恢复令牌重置管理员密码（模拟环境仅返回成功）
        async recoverPassword(_token: string): Promise<{ success: boolean; message?: string }> {
            await new Promise(resolve => setTimeout(resolve, 300));
            return { success: true, message: "模拟环境未真正修改管理员凭据" };
        },

        // 是否已配置恢复公钥（模拟环境默认已配置）
        async getRecoveryStatus(): Promise<{ configured: boolean }> {
            return { configured: true };
        },

        // 注册（模拟环境：任何邀请码都接受，只为让界面跑通）
        async register(
            username: string,
            _password: string,
            _inviteCode: string,
            _remember = false
        ): Promise<{ success: boolean; message?: string; username?: string }> {
            await new Promise(resolve => setTimeout(resolve, 300));
            setToken(btoa(`${username}:${new Date().getTime()}`));
            return { success: true, message: "注册成功(模拟环境)", username };
        },

        // 生成邀请码（模拟环境返回固定码，方便调试）
        async createInvite(): Promise<{
            success: boolean;
            message?: string;
            code?: string;
            expiresAt?: number;
        }> {
            await new Promise(resolve => setTimeout(resolve, 200));
            return {
                success: true,
                code: "MOCKCODE",
                expiresAt: Math.floor(Date.now() / 1000) + 30 * 60,
                message: "模拟环境邀请码",
            };
        },

        // 注销账号（模拟环境只清登录态，不真删数据）
        async deleteAccount(_currentPassword: string): Promise<{ success: boolean; message?: string }> {
            await new Promise(resolve => setTimeout(resolve, 300));
            clearToken();
            return { success: true, message: "模拟环境未真正注销账号" };
        },

        // 当前身份（模拟环境固定为 owner；id 用 0 表示「无账号」这一档）
        async getMe(): Promise<{ id: number; username: string; role: "owner" | "user" } | null> {
            return { id: 0, username: "mock", role: "owner" };
        },

        // 保存恢复公钥（模拟环境仅返回成功，不真的落库）
        async setRecoveryPublicKey(
            _publicKey: string,
            _currentPassword: string
        ): Promise<{ success: boolean; message?: string }> {
            await new Promise(resolve => setTimeout(resolve, 200));
            return { success: true, message: "模拟环境未真正保存恢复公钥" };
        },

        // 检查身份验证状态
        async checkAuthStatus(): Promise<boolean> {
            await new Promise(resolve => setTimeout(resolve, 300));

            // 模拟真实环境中的行为：有登录标记则认为已认证
            if (isLoggedIn()) {
                return true;
            }

            // 开发环境中，也可以设置为总是返回true，便于开发
            // return true;

            // 没有token则需要登录
            return false;
        },

        // 修改管理员账号密码（模拟环境仅返回成功）
        async updateAuthCredentials(
            _username: string,
            _password: string,
            _currentPassword: string
        ): Promise<{ success: boolean; message?: string }> {
            await new Promise(resolve => setTimeout(resolve, 200));
            return { success: true, message: "模拟环境未真正修改管理员凭据" };
        },
    };
}

/** 认证域的对外签名（声明合并回 MockNavigationClient 用） */
export type AuthApi = ReturnType<typeof createAuthImpl>;
