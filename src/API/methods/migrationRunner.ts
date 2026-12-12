// src/API/methods/migrationRunner.ts
// 迁移入口的版本判断与收尾（R-04：从 migration.ts 抽出）。
//
// 版本号由调用方传入：MIGRATION_VERSION 仍由 MIGRATION_STEPS / INDEX_STATEMENTS 派生，
// 留在主文件；runner 只消费它，不反向 import，避免循环依赖。
import type { NavigationAPI } from "../http";
import { logger } from "../../../shared/logger";
import { migrationState } from "./internals";
import { ensureNotesFtsReady } from "./migrationFts";
import { MigrationIncompleteError } from "./migrationErrors";
import {
    appendMigrationLog,
    describeMigrationError,
    type MigrationLogEntry,
} from "./migrationLog";

export async function migrateIfNeededImpl(api: NavigationAPI, version: string): Promise<void> {
    // 版本串读不到（库是空的、configs 表还没建、D1 抖动）一律按「需要迁移」处理：
    // 宁可多跑一次全量建表，也不能因为一次读失败就让站点缺表。
    if ((await api.readSchemaVersion()) === version) {
        // 版本对得上 ≠ 表真的都在。这里是正常启动的快路径，只做一次对象存在性检查
        // （不查列，省掉每张表的 PRAGMA）：如果版本号是上一次「吞错迁移」写进去的，
        // 这里就是唯一能把它揪出来的地方。
        const fastCheck = await api.verifySchema(false);
        if (!fastCheck.ok) {
            logger.warn("结构版本一致但对象缺失，强制全量重跑迁移:", {
                extra: fastCheck.problems,
                component: "migration",
            });
            // 步骤表里记的「成功」不可信，清空后全量重跑
            await api.writeMigrationSteps([]);
            await api.runMigrations(true);
            const repaired = await api.verifySchema(true);
            if (!repaired.ok) {
                throw new MigrationIncompleteError(
                    repaired.problems.map(problem => `schema:${problem}`)
                );
            }
            await api.writeSchemaVersion(version);
            await api.writeSchemaMinReader(version);
            await ensureNotesFtsReady(api);
            api.dbReady = true;
            migrationState.ready = true;
            return;
        }
        // ⚠️ 版本对得上 ≠ 索引没问题。这里是**正常启动**的路径（线上 99% 的
        // 冷启动都落在这里），ftsReady 必须来自一次真实探测，而不是「步骤跑过没跑过」。
        await ensureNotesFtsReady(api);
        // ⚠️ 两处都要写（2026-11-04，R07）：`dbReady` 是 getter，读的是
        // `dbReadyOverride ?? migrationState.ready`。实例那一份只管本请求，
        // 决定「后续请求怎么判」的模块级 ready 必须一起置上 ——
        // 漏了它，冷启动后第二个请求起又退回「未就绪」，也就是这次要修的那个 bug。
        // 老库里没有 minReader：补写上，否则回滚保护直到下次结构变化才生效
        if ((await api.readSchemaMinReader()) === null) {
            await api.writeSchemaMinReader(version);
        }
        api.dbReady = true;
        migrationState.ready = true;
        return;
    }
    await api.runMigrations();
    // 迁移步骤内部有几处「已存在就忽略」的兜底（建表 / 补列）。如果其中混进了
    // 真错误，runMigrations 仍会把步骤记成完成 —— 这里用真实结构做最后一道闸：
    // 缺表 / 缺列就不写版本号，并清空步骤表让下一次请求从头重试。
    const check = await api.verifySchema(true);
    if (!check.ok) {
        await api.writeMigrationSteps([]);
        throw new MigrationIncompleteError(check.problems.map(problem => `schema:${problem}`));
    }
    if (check.warnings.length > 0) {
        // 索引缺失只影响性能，不阻断启动；但仍要留痕，避免「悄悄变慢」。
        logger.warn("迁移后仍有索引缺失（只影响性能）:", {
            extra: check.warnings,
            component: "migration",
        });
    }
    await api.writeSchemaVersion(version);
    // minReader 与 version 一起落库：回滚到旧镜像时旧代码看得见这道闸
    await api.writeSchemaMinReader(version);
    // 全量迁移里那两个步骤也会点 ftsReady，但它们点的是「步骤跑成功了」，
    // 不是「索引现在是齐的」。这里统一再探一次，让两条路径的判据一致。
    await ensureNotesFtsReady(api);
}

export async function runMigrationsImpl(
    api: NavigationAPI,
    steps: readonly { id: string; run(api: NavigationAPI): Promise<void> }[],
    force = false
): Promise<void> {
    // force 时**不读**已完成清单：那份清单本身可能就是错的（步骤记成已做，列却没补上）
    const done = new Set(force ? [] : await api.readMigrationSteps());
    const failed: string[] = [];
    const log: MigrationLogEntry[] = [];
    for (const step of steps) {
        if (done.has(step.id)) continue;
        const startedAt = Date.now();
        try {
            await step.run(api);
            done.add(step.id);
            log.push({ step: step.id, ok: true, at: startedAt, ms: Date.now() - startedAt });
        } catch (error) {
            // 单独一步挂了不挡着其它步骤继续补（索引挂了不该挡住补列）；
            // 但**不把它记进集合** —— 下次冷启动要再试一次。
            logger.error(`迁移步骤 ${step.id} 执行失败（下次冷启动会重试）:`, { err: error, component: "migration" })
            failed.push(step.id);
            log.push({
                step: step.id,
                ok: false,
                at: startedAt,
                ms: Date.now() - startedAt,
                err: describeMigrationError(error),
            });
        }
    }
    // 成功的先落库：即便下面抛错，重试时也只要补失败的那几步
    await api.writeMigrationSteps([...done]);
    // 日志最后写，且写失败只 warn（appendMigrationLog 内部吞掉）——
    // 诊断信息不该变成新的故障点。
    await appendMigrationLog(api, log);

    // ⚠️ dbReady 的语义（D3 改了这里，原来是无条件 true）：
    //   · true  = 结构已尽力补齐 → 之后查询出错按「真·DB 异常」fail-closed 处理；
    //   · false = 还有步骤没跑成 → 按「库还没建好」fail-open 处理（见
    //     accounts.ts 的 getAccountSessionState）。
    // 原来失败也置 true，等于「迁移挂了就把全站锁在门外」—— 迁移失败时结构本来就
    // 不完整，那时候 fail-closed 只会让人连登录页都进不去，方向是错的。
    // 所以有失败就保持 false：**更宽松，不是更严**。
    // 代价：这期间一个「被停用的账号」可能靠旧令牌再过一次（窗口 = 迁移修好之前），
    // 两害相权取轻 —— 迁移失败时优先保证站点能进得来。
    //
    // ⚠️ 两条路径都要落模块级（2026-11-04，R07）：这条全量迁移的路径原先漏了
    // 模块级写入，只有版本对得上的快路径置位 —— 表现是「第一次部署/升级之后，
    // 第二个请求起就当作未就绪」，与 dbReady 存实例上那个 bug 叠加成同一个后果。
    api.dbReady = failed.length === 0;
    migrationState.ready = failed.length === 0;

    if (failed.length > 0) {
        // 往上抛是为了让 migrate() 清掉缓存的 promise —— 否则这一个 isolate 里
        // 失败的步骤再也没机会重试了。代价是本次请求拿到的结构可能不完整，
        // 但 withSchemaRetry 会在「no such column/table」时再兜一次。
        // ⚠️ 抛错不代表「拦请求」：migrate() 会吞掉它，路由照常跑（fail-open 语义不变）。
        throw new MigrationIncompleteError(failed);
    }
}
