// 敏感值读取 / 写入的统一守卫（审计 P2-5，2026-12-02）。
//
// 老链路把「解不开」和「本来就是空串」都返回 ""，界面看到空密码框、一保存就把
// 换密钥后解不开的旧凭据永久覆盖。这里把两件事分开：
//   - 读：解不开时照旧给 UI 空串（API 形状不变），但**记一条错误日志**（只有 label，
//     不记密文，也不记明文）；
//   - 写：库里的密文还在、但当前密钥环解不开时，**拒绝空串覆盖 / 删除**，
//     避免「用户没意识到自己清掉了什么」。
//
// 为什么要单独一个模块、而不是塞进 crypto.ts：`crypto.ts` 同时被客户端与 worker
// 引用，把 logger 引进去会让浏览器包也背一份日志依赖。这里只在服务端方法里用。
import { decryptSecretDetailed, decryptSecretDeepDetailed, isEncrypted, type SecretSource } from "../crypto";
import { logger } from "../../../shared/logger";

/** 读出来给界面显示：解不开时空串照旧，但要在服务端留一条可告警的错误 */
export async function readSecretForDisplay(
    stored: string,
    src: SecretSource,
    label: string
): Promise<string> {
    const result = await decryptSecretDeepDetailed(stored, src);
    if (!result.ok) {
        logger.error(`敏感值解密失败（密钥可能已变更）: ${label}`, { component: "secret" });
    }
    return result.value;
}

/**
 * 写空串 / 删键之前的安全检查。
 * 返回 true = 可以写；false = 库中密文解不开，拒绝这次清空（调用方返回 false）。
 */
export async function canClearStoredSecret(
    stored: string | null | undefined,
    src: SecretSource,
    label: string,
    action: "write" | "delete"
): Promise<boolean> {
    if (!stored || !isEncrypted(stored)) return true;
    const result = await decryptSecretDetailed(stored, src);
    if (result.ok) return true;
    logger.error(
        action === "write"
            ? `拒绝用空串覆盖解不开的敏感值: ${label}`
            : `拒绝删除解不开的敏感值: ${label}`,
        { component: "secret" }
    );
    return false;
}
