// src/API/mock/stubs.ts
// 演示模式里**没有后端可对齐、只能回空态/成功**的几个域：
//   · vault（方案 B 保险库）：演示模式没有已建的保险库，加解密在 VaultDialog 里做，
//     这里只对齐方法名与返回形状（tests/apiMockParity 盯）；
//   · 登录设备（会话）：演示模式不发真实令牌，没有「设备」可列，回空列表后
//     界面上那一段会直接不显示（与真实接口拿不到时一致）。
//
// 它们不碰任何状态、也没有 `this`，所以直接做成工厂返回对象，
// 由 mock.ts 在装配时 Object.assign 混回原型（R-04 按领域拆分）。
import type { SessionInfo, VaultEntryInput, VaultEntryRecord, VaultKeysInput, VaultKeysRecord } from "../http";

export function createStubImpl() {
    return {
        // ---- vault（方案 B 保险库，演示模式：无后端，回空态，仅为与真客户端同形）----
        async getVaultKeys(): Promise<VaultKeysRecord | null> {
            return null;
        },
        async saveVaultKeys(_input: VaultKeysInput): Promise<boolean> {
            return true;
        },
        async listVaultEntries(): Promise<VaultEntryRecord[]> {
            return [];
        },
        async saveVaultEntry(input: VaultEntryInput): Promise<VaultEntryRecord> {
            return { id: Date.now(), ciphertext: input.ciphertext, iv: input.iv, site_id: input.site_id ?? null };
        },
        async deleteVaultEntry(_id: number): Promise<boolean> {
            return true;
        },

        // ============ 登录设备（会话） ============
        async getSessions(): Promise<SessionInfo[]> {
            await new Promise(resolve => setTimeout(resolve, 60));
            return [];
        },
        async revokeSession(_jti: string): Promise<{ success: boolean; message?: string }> {
            await new Promise(resolve => setTimeout(resolve, 60));
            return { success: true };
        },
        async revokeOtherSessions(): Promise<{
            success: boolean;
            revoked: number;
            message?: string;
        }> {
            await new Promise(resolve => setTimeout(resolve, 60));
            return { success: true, revoked: 0 };
        },
    };
}

/** 空态域的对外签名（声明合并回 MockNavigationClient 用） */
export type StubApi = ReturnType<typeof createStubImpl>;
