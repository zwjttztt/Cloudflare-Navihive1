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
