// tests/siteSecret.test.ts
// 首屏/列表只回 hasPassword，明文密码必须走单条按需取。
import { test } from "node:test";
import assert from "node:assert/strict";

import { resetMigrationCacheForTests } from "../src/API/http";
import { makeRealApi, makeRealD1 } from "./helpers/realSqliteD1";

test("bootstrap / 站点列表不回明文密码，只回 hasPassword", async () => {
    resetMigrationCacheForTests();
    const db = makeRealD1();
    const api = makeRealApi(db);
    await api.migrate();

    const group = await api.createGroup({ name: "G", order_num: 0 } as never);
    const withPassword = await api.createSite({
        group_id: group.id!,
        name: "有密码",
        url: "https://a.example.com",
        icon: "",
        description: "",
        notes: "",
        username: "alice",
        password: "hunter2",
        order_num: 0,
    });
    await api.createSite({
        group_id: group.id!,
        name: "无密码",
        url: "https://b.example.com",
        icon: "",
        description: "",
        notes: "",
        username: "",
        password: "",
        order_num: 1,
    });

    const boot = await api.getBootstrap();
    const bootWithPassword = boot.sites.find(site => site.id === withPassword.id)!;
    assert.equal(bootWithPassword.password, "", "bootstrap 不能带明文密码");
    assert.equal(bootWithPassword.hasPassword, true);
    assert.equal(
        boot.sites.find(site => site.name === "无密码")!.hasPassword,
        false
    );

    const list = await api.getSites();
    assert.ok(list.every(site => site.password === ""), "列表同样不能带明文密码");

    // 单条按需取：仍能拿到明文（这是用户点「复制密码 / 打开设置」的路径）
    const single = await api.getSite(withPassword.id!);
    assert.equal(single?.password, "hunter2");
});

// R-09 收尾（2026-12-09）：WebDAV / AI / 备份口令不再随 bootstrap / getConfigs
// 批量下发。首屏一次拿到全部凭据 = 任一 XSS 或调试快照就能一锅端；
// 现在只回空串占位，真要值走单条 getConfig（同样解密）。
test("bootstrap / 全量配置不回 WebDAV / AI / 备份口令，单条读取仍可取", async () => {
    resetMigrationCacheForTests();
    const db = makeRealD1();
    const api = makeRealApi(db);
    await api.migrate();

    await api.setConfig("webdav.password", "dav-secret");
    await api.setConfig("webdav.backupPassword", "backup-secret");
    await api.setConfig("ai.apiKey", "sk-secret");
    await api.setConfig("webdav.url", "https://dav.example.com");

    const boot = await api.getBootstrap();
    for (const key of ["webdav.password", "webdav.backupPassword", "ai.apiKey"]) {
        assert.equal(boot.configs[key], "", `bootstrap 不能带 ${key} 的明文`);
    }
    assert.equal(boot.configs["webdav.url"], "https://dav.example.com", "非密钥配置照常下发");

    // ⚠️ 方法层的 getConfigs 是**服务端内部**读取（自动备份 / WebDAV 客户端要真口令），
    // 这里仍返回明文；给浏览器的脱敏在路由出口（见 tests/configRoutes.test.ts）。
    const internal = await api.getConfigs();
    assert.equal(internal["webdav.password"], "dav-secret", "服务端内部读取必须拿到真口令");

    assert.equal(await api.getConfig("webdav.password"), "dav-secret", "单条读取仍要能取到");
    assert.equal(await api.getConfig("ai.apiKey"), "sk-secret");
});
