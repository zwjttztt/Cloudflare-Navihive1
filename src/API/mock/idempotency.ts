// src/API/mock/idempotency.ts
// 演示模式的**幂等键域**（R-04 按领域拆 mock.ts）。
//
// 本地演示模式不发真实请求，重放也就撞不到「响应丢了又补发」那道缝。
// 这里仍然照实走一遍状态机（占位 → 完成 → 回放），让界面与调用的语义
// 跟服务端一致，而不是让每个方法都撒手不管。
//
// 记录表由调用方注入（模块级共享），不是工厂闭包：换成每个实例一份会悄悄
// 改变「同一浏览器里多个客户端看到同一份幂等记录」这个既有行为。
import {
    IDEMPOTENCY_MAX_BODY,
    IDEMPOTENCY_TTL_MS,
    type IdempotencyRecord,
} from "../methods/idempotency";

interface StoredRecord {
    state: "pending" | "done";
    status: number | null;
    body: string | null;
    created_at: number;
    expires_at: number;
}

export interface IdempotencyDeps {
    store: Map<string, StoredRecord>;
}

export function createIdempotencyImpl({ store }: IdempotencyDeps) {
    return {
        async readIdempotency(scope: string, opId: string): Promise<IdempotencyRecord | null> {
            const rec = store.get(`${scope}|${opId}`);
            if (!rec) return null;
            if (rec.expires_at <= Date.now()) return null;
            return { state: rec.state, status: rec.status, body: rec.body, createdAt: rec.created_at };
        },

        async claimIdempotency(scope: string, opId: string): Promise<boolean> {
            const key = `${scope}|${opId}`;
            const existing = store.get(key);
            if (existing && existing.expires_at > Date.now()) return false;
            store.set(key, {
                state: "pending",
                status: null,
                body: null,
                created_at: Date.now(),
                expires_at: Date.now() + IDEMPOTENCY_TTL_MS,
            });
            return true;
        },

        // 三态版只给服务端恢复锁用，前端演示客户端不调它，所以这里刻意不实现：
        // Mock 的 importData 是自己的简化实现，不走服务端那把锁。

        async completeIdempotency(
            scope: string,
            opId: string,
            result: { status: number; body: string | null }
        ): Promise<void> {
            const key = `${scope}|${opId}`;
            const existing = store.get(key);
            if (!existing) return;
            existing.state = "done";
            existing.status = result.status;
            existing.body =
                result.body !== null && result.body.length <= IDEMPOTENCY_MAX_BODY
                    ? result.body
                    : null;
            existing.expires_at = Date.now() + IDEMPOTENCY_TTL_MS;
        },

        async releaseIdempotency(scope: string, opId: string): Promise<void> {
            store.delete(`${scope}|${opId}`);
        },

        async purgeExpiredIdempotency(now = Date.now()): Promise<number> {
            let removed = 0;
            for (const [key, rec] of [...store]) {
                if (rec.expires_at <= now) {
                    store.delete(key);
                    removed++;
                }
            }
            return removed;
        },
    };
}

/** 幂等域的对外签名（声明合并回 MockNavigationClient 用） */
export type IdempotencyApi = ReturnType<typeof createIdempotencyImpl>;
