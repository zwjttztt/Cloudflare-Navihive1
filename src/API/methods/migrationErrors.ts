// src/API/methods/migrationErrors.ts
// 迁移未完成错误（R-04：从 migration.ts 抽出，供 runner 与主文件共用，避免循环依赖）。
/**
 * 迁移没跑完时抛的错误（D3）。
 *
 * 为什么要有类型而不是裸 Error：调用方（migrate / withSchemaRetry / 未来的健康检查）
 * 需要能分辨「结构没补齐」与「其它异常」。**它只表示「结构可能不完整」，
 * 不表示请求必须被拦下** —— 收尾会把 `dbReady` 置 false，仍不改变任何路由的放行语义。
 *
 * ⚠️ 2026-11-04（R07）：「dbReady=false」**不再等于 fail-open**。它只让
 * accounts.ts 的 getAccountSessionState 在「错误明确是缺表 / 缺列」时补跑一次迁移
 * 再重试；其余情况一律 unavailable（鉴权回 503）。原来的「false 就放行」是那条
 * 永久生效的豁免，等于把停用 / 清除账号的校验关掉了。
 */
export class MigrationIncompleteError extends Error {
    /** 本次没跑成功的步骤 id */
    readonly failed: readonly string[];

    constructor(failed: readonly string[]) {
        super(`迁移步骤未全部完成: ${failed.join(", ")}`);
        this.name = "MigrationIncompleteError";
        this.failed = [...failed];
    }
}
