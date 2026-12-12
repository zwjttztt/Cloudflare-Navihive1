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
