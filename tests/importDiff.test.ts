// tests/importDiff.test.ts
// 导入前差异计算 + 勾选裁剪的单测。
// 这块逻辑的特点：一旦算错，用户会以为「备份把数据弄丢了」，而且没法当场发现。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    applyImportSelection,
    computeImportDiff,
    computeImportRemovals,
    defaultSelection,
    diffSiteFields,
    summarizeFieldDiff,
} from "../src/utils/importDiff";
import type { ExportData, Site } from "../src/API/http";
import type { GroupWithSites } from "../src/types";

const site = (over: Partial<Site> = {}): Site => ({
    id: 1,
    group_id: 1,
    name: "",
    url: "",
    icon: "",
    description: "",
    notes: "",
    username: "",
    password: "",
    order_num: 0,
    ...over,
});

const current: GroupWithSites[] = [
    {
        id: 1,
        name: "常用工具",
        order_num: 0,
        sites: [
            site({ id: 11, group_id: 1, name: "云设", url: "https://yunso.net" }),
            site({ id: 12, group_id: 1, name: "示例二", url: "https://example.com" }),
        ],
    },
    {
        id: 2,
        name: "开发",
        order_num: 1,
        sites: [site({ id: 21, group_id: 2, name: "示例三", url: "https://example.org" })],
    },
];

const incoming: ExportData = {
    groups: [
        { id: 1, name: "常用工具", order_num: 0 },
        { id: 3, name: "新增分组", order_num: 2 },
    ],
    sites: [
        // 内容与现有的一模一样 -> 无变化
        site({ id: 11, group_id: 1, name: "云设", url: "https://yunso.net" }),
        // 改了名字 -> 更新
        site({ id: 12, group_id: 1, name: "示例二（改过）", url: "https://example.com" }),
        // 新链接 -> 新增
        site({ id: 31, group_id: 3, name: "新卡片", url: "https://new.example.com" }),
    ],
    configs: {},
    version: "1.2",
    exportDate: "2026-09-26T00:00:00.000Z",
};

test("按 id 认得出「无变化 / 更新 / 新增」", () => {
    const diff = computeImportDiff(current, incoming);
    assert.equal(diff.groupEntries[0].status, "unchanged");
    assert.equal(diff.groupEntries[1].status, "added");
    assert.equal(diff.siteEntries[0].status, "unchanged");
    assert.equal(diff.siteEntries[1].status, "updated");
    assert.equal(diff.siteEntries[2].status, "added");
});

test("预览里没有「将删除」这一档了：增量导入不清任何本地条目", () => {
    const diff = computeImportDiff(current, incoming);
    // 这是硬约束的可见面：以前的 diff 会列出「覆盖后会清掉哪些」，那份名单已经下线：本地多出来的分组与卡片原地保留，不进任何删除清单。
    assert.equal(
        "removed" in diff.counts,
        false,
        "DiffStatus 里不该再有 removed 这个状态"
    );
    assert.equal(
        Object.hasOwn(diff, "removedSites") || Object.hasOwn(diff, "removedGroups"),
        false,
        "diff 不该再算删除清单"
    );
});

test("合并导入：默认勾选跳过「无变化」，但不是全空", () => {
    const diff = computeImportDiff(current, incoming);
    const selected = defaultSelection(diff);
    assert.ok(selected.size > 0, "默认不应一个都不勾");
    assert.equal(selected.has(diff.siteEntries[0].key), false, "无变化的条目默认不勾");
    assert.equal(selected.has(diff.siteEntries[2].key), true);
});

test("不勾选 ≠ 删除：默认勾选里没有「全选」这条铁律了", () => {
    const diff = computeImportDiff(current, incoming);
    // 以前覆盖模式必须全选（没勾的会被当成「备份里没有」清掉）。
    // 现在没勾就是原地不动，所以「默认不勾无变化」在任何情况下都是安全的。
    const selected = defaultSelection(diff);
    assert.ok(
        selected.size < diff.groupEntries.length + diff.siteEntries.length,
        "默认不再全选 —— 无变化的条目不写第二遍"
    );
});

test("合并导入：老分组下内容有改动的卡片不会被连带丢掉", () => {
    // 「示例二（改过）」挂在已有的「常用工具」下，而那个分组本身没变化、默认不勾。
    // 它必须照样能导进来 —— 之前会被「分组没勾」这条规则连带过滤掉。
    const diff = computeImportDiff(current, incoming);
    const selected = defaultSelection(diff);
    const trimmed = applyImportSelection(incoming, diff, selected);
    assert.deepEqual(trimmed.sites.map(s => s.name).sort(), ["新卡片", "示例二（改过）"].sort());
    // 且它所属的分组条目要一起带上：服务端靠 incoming.groups 的 id 建 groupIdMap 找归属，
    // 少了这一条，恢复出来的卡片会掉进兜底分组「导入的站点」（2026-12-18 真实浏览器回归抓到）
    assert.deepEqual(
        trimmed.groups.map(g => g.name).sort(),
        ["常用工具", "新增分组"].sort()
    );
});

test("裁剪结果里：被选中站点的已有归属分组必须保留（即使分组本身无变化且未勾选）", () => {
    const diff = computeImportDiff(current, incoming);
    const selected = defaultSelection(diff);
    const trimmed = applyImportSelection(incoming, diff, selected);
    const oldGroup = trimmed.groups.find(g => g.id === 1);
    assert.ok(oldGroup, "新增/更新的卡片挂在已有分组 id=1 下，裁剪后分组条目不能丢");
    assert.equal(oldGroup!.name, "常用工具");
});

test("全都没变化时默认全选（否则用户会以为出错了）", () => {
    const sameData: ExportData = {
        ...incoming,
        groups: [{ id: 1, name: "常用工具", order_num: 0 }],
        sites: [site({ id: 11, group_id: 1, name: "云设", url: "https://yunso.net" })],
    };
    const diff = computeImportDiff(current, sameData);
    const selected = defaultSelection(diff);
    assert.equal(selected.size, diff.groupEntries.length + diff.siteEntries.length);
});

test("取消勾选分组时，它下面的卡片一起不导入", () => {
    const diff = computeImportDiff(current, incoming);
    // 分组（第二个分组是新增的，本例刻意不选它）：只勾它下面的卡片、不勾分组本身
    const siteKey = diff.siteEntries[2].key;
    const selected = new Set([siteKey]); // 只勾卡片、不勾分组

    const trimmed = applyImportSelection(incoming, diff, selected);
    assert.equal(trimmed.sites.length, 0, "分组没勾，卡片不该进来");
    assert.equal(trimmed.groups.length, 0);
});

test("勾选结果与输出一一对应（顺序不被打乱）", () => {
    const diff = computeImportDiff(current, incoming);
    const selected = defaultSelection(diff);
    const trimmed = applyImportSelection(incoming, diff, selected);

    // 备份里有 3 张卡，其中 1 张无变化被跳过
    assert.equal(trimmed.sites.length, 2);
    assert.deepEqual(
        trimmed.sites.map(s => s.name),
        ["示例二（改过）", "新卡片"]
    );
    // 分组带「常用工具」（被选中卡片 示例二（改过）的归属分组，服务端要靠它建 id 映射）
    // 与「新增分组」（新卡片 的归属）；无变化的卡片本身不重复提交。
    assert.deepEqual(
        trimmed.groups.map(g => g.name),
        ["常用工具", "新增分组"]
    );
});

// —— 字段级差异 ——
// 只看「新增 / 更新」两个字，用户还是不知道备份会把自己的卡片改成什么样；
// 更新项必须能说出「名称、链接已改」，展开还能看到具体从什么改成什么。
// 唯一例外是账号与密码：预览是要摆在屏幕上的，凭据原文不能出现。

test("更新项给出字段级差异：改了哪些字段、从什么改成什么", () => {
    const incoming: ExportData = {
        version: "1",
        exportDate: "",
        configs: {},
        groups: [{ id: 1, name: "常用工具", order_num: 0 }],
        sites: [
            site({
                id: 12,
                group_id: 1,
                name: "示例二改名",
                url: "https://example.com/changed",
                description: "顺手改了描述",
            }),
        ],
    };
    const diff = computeImportDiff(current, incoming);
    const entry = diff.siteEntries[0];
    assert.equal(entry.status, "updated");
    assert.ok(entry.fields, "更新项应带字段差异");
    const labels = entry.fields!.map(f => f.label);
    assert.ok(labels.includes("名称"), `应标出名称变了，实际 ${labels}`);
    assert.ok(labels.includes("链接"), `应标出链接变了，实际 ${labels}`);
    const nameField = entry.fields!.find(f => f.field === "name");
    assert.equal(nameField?.before, "示例二");
    assert.equal(nameField?.after, "示例二改名");
});

test("账号与密码只说「有变化」，取值不进预览", () => {
    const incoming: ExportData = {
        version: "1",
        exportDate: "",
        configs: {},
        groups: [{ id: 1, name: "常用工具", order_num: 0 }],
        sites: [
            site({
                id: 11,
                group_id: 1,
                name: "云设",
                url: "https://yunso.net",
                password: "new-secret",
                username: "new-user",
            }),
        ],
    };
    const diff = computeImportDiff(current, incoming);
    const entry = diff.siteEntries.find(e => e.key === "site:11");
    assert.equal(entry?.status, "updated");
    const dumped = JSON.stringify(entry?.fields ?? []);
    for (const secret of ["old-secret", "new-secret", "old-user", "new-user"]) {
        assert.ok(!dumped.includes(secret), `差异里不该出现凭据原文：${secret}`);
    }
    const pwd = entry?.fields?.find(f => f.field === "password");
    assert.equal(pwd?.sensitive, true);
    assert.equal(pwd?.before, null);
    assert.equal(pwd?.after, null);
});

test("changeSummary：三处以内列全，超过三项只点前三并给出总数", () => {
    const many = diffSiteFields(
        site({ id: 1, name: "a", url: "https://a.com", description: "d", notes: "n", username: "u" }),
        site({ id: 1, name: "b", url: "https://b.com", description: "D", notes: "N", username: "U" })
    );
    assert.ok(many.length > 3, "这个用例需要超过三项变化");
    const summary = summarizeFieldDiff(many);
    assert.match(summary, /等 \d+ 项已改/);
    const two = diffSiteFields(site({ id: 1, name: "a" }), site({ id: 1, name: "b", url: "https://b.com" }));
    assert.equal(summarizeFieldDiff(two), "名称、链接已改");
});

test("无变化的条目不带字段差异，新增条目也不带（没有可比的对象）", () => {
    const same: ExportData = {
        version: "1",
        exportDate: "",
        configs: {},
        groups: [{ id: 1, name: "常用工具", order_num: 0 }],
        sites: [site({ id: 11, group_id: 1, name: "云设", url: "https://yunso.net" })],
    };
    const diff = computeImportDiff(current, same);
    assert.equal(diff.siteEntries[0].status, "unchanged");
    assert.equal(diff.siteEntries[0].fields, undefined);

    const brandNew: ExportData = {
        version: "1",
        exportDate: "",
        configs: {},
        groups: [{ id: 1, name: "常用工具", order_num: 0 }],
        sites: [site({ id: 99, group_id: 1, name: "新站", url: "https://new.com" })],
    };
    const diff2 = computeImportDiff(current, brandNew);
    assert.equal(diff2.siteEntries[0].status, "added");
    assert.equal(diff2.siteEntries[0].fields, undefined);
});

test("分组改名 / 改排序也算更新，并给出字段差异", () => {
    const incoming: ExportData = {
        version: "1",
        exportDate: "",
        configs: {},
        groups: [{ id: 1, name: "常用工具（改名）", order_num: 3 }],
        sites: [],
    };
    const diff = computeImportDiff(current, incoming);
    const entry = diff.groupEntries[0];
    assert.equal(entry.status, "updated");
    const labels = entry.fields?.map(f => f.label) ?? [];
    assert.deepEqual(labels, ["名称", "排序"], `实际 ${labels}`);
    assert.equal(entry.fields?.[0].before, "常用工具");
    assert.equal(entry.fields?.[0].after, "常用工具（改名）");
});

// ==================== 覆盖导入的「将删除」清单 ====================

test("computeImportRemovals：本地有、备份里没有的分组与卡片都列出来", () => {
    const removals = computeImportRemovals(current, incoming);
    // incoming 里没有「开发」分组 → 整组删除，它下面的示例三跟着走，不重复列
    assert.deepEqual(removals.groups, ["开发"]);
    // 「示例二」虽然改了名，但同 id 同链接还在备份里 → 保 id 不删
    assert.deepEqual(removals.sites, []);
});

test("computeImportRemovals：链接不在备份里的卡片单独列（分组还在）", () => {
    const removals = computeImportRemovals(current, {
        ...incoming,
        sites: incoming.sites.filter(s => s.url !== "https://example.com"),
    });
    assert.deepEqual(removals.groups, ["开发"]);
    assert.deepEqual(removals.sites, ["示例二"], "这张卡的链接备份里没有，覆盖时要删");
});

test("computeImportRemovals：备份里的分组在本地不存在时，它的卡片不会连累任何现有卡片", () => {
    const removals = computeImportRemovals(current, {
        ...incoming,
        groups: [{ id: 9, name: "全新分组", order_num: 0 }],
        sites: [site({ id: 91, group_id: 9, name: "新卡片", url: "https://new.example.com" })],
    });
    assert.deepEqual(removals.groups, ["常用工具", "开发"], "两个本地分组都不在备份里");
    assert.deepEqual(removals.sites, [], "新分组的卡片落不进任何现有分组，不构成删除依据");
});

test("defaultSelection：覆盖导入默认全选（没勾的会被删，默认值必须保守）", () => {
    const diff = computeImportDiff(current, incoming);
    const selected = defaultSelection(diff, true);
    assert.equal(selected.size, diff.groupEntries.length + diff.siteEntries.length);
    // 合并导入维持原样：只勾新增与更新
    const mergeSelected = defaultSelection(diff, false);
    assert.ok(!mergeSelected.has(diff.groupEntries[0].key), "无变化的分组合并不勾");
    assert.ok(mergeSelected.has(diff.groupEntries[1].key), "新增的要勾");
});
