// tests/searchFacets.test.ts
// 搜索分面纯计算（src/utils/searchFacets.ts）的口径用例。
//
// 钉住的规则（写进文件头的那些，改口径必须先改这里）：
//   · 计数只来自「当前查询的命中集合」（入参 groups 就是 semanticGroups）；
//     星标 / 标签 / 失效 / 分组 facet 的选择**不参与** —— 函数签名里根本收不到它们；
//   · 分组 facet：按命中站点数降序取前 N（默认 6），空组不进；
//   · 标签 facet：层级用 tagTree（隐式父节点补齐 + tagMatches 前缀匹配），
//     父 chip 的计数 = 带它或其任何子标签的命中站点数，且同一站点只算一次；
//   · 状态 facet：星标数 / 失效数，失效判据与列表筛选一致（normalizeKey(url) 查表）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    buildSearchFacets,
    GROUP_FACET_LIMIT,
    TAG_FACET_LIMIT,
} from "../src/utils/searchFacets";
import type { GroupWithSites } from "../src/types";
import type { Site } from "../src/API/http";
import { normalizeKey } from "../src/utils/linkHealth";

const site = (id: number, groupId: number, name: string, url?: string): Site =>
    ({
        id,
        group_id: groupId,
        name,
        url: url ?? `https://${name}.example.com`,
        description: "",
        icon: "",
        notes: "",
        order_num: id,
    }) as unknown as Site;

function sampleGroups(): GroupWithSites[] {
    return [
        {
            id: 1,
            name: "开发",
            order_num: 0,
            sites: [
                site(10, 1, "GitHub"),
                site(11, 1, "GitLab"),
                site(12, 1, "Gitee", "https://gitee.example.com/path"),
            ],
        },
        { id: 2, name: "设计", order_num: 1, sites: [site(20, 2, "Figma")] },
        // 空组（查询没命中任何站点）不该出现在 facet 里
        { id: 3, name: "阅读", order_num: 2, sites: [] },
    ];
}

test("分组 facet：按命中站点数降序、空组不进、计数就是各组命中数", () => {
    const f = buildSearchFacets({
        groups: sampleGroups(),
        tags: {},
        starred: [],
        deadLinks: {},
    });
    assert.equal(f.total, 4, "total = 各命中分组的站点数之和");
    assert.deepEqual(
        f.groups.map(g => [g.id, g.name, g.count]),
        [
            [1, "开发", 3],
            [2, "设计", 1],
        ],
        "开发 3 条排前、设计 1 条随后、空组阅读不出现"
    );
});

test("分组 facet 超过上限按数量取前 N（默认 6）", () => {
    // 8 个分组，命中数故意打乱：3,1,7,2,6,4,8,5
    const counts = [3, 1, 7, 2, 6, 4, 8, 5];
    const groups: GroupWithSites[] = counts.map((n, i) => ({
        id: i + 1,
        name: `G${i + 1}`,
        order_num: i,
        sites: Array.from({ length: n }, (_, k) => site(100 + i * 10 + k, i + 1, `s${i}-${k}`)),
    }));
    const f = buildSearchFacets({ groups, tags: {}, starred: [], deadLinks: {} });
    assert.equal(f.groups.length, GROUP_FACET_LIMIT);
    assert.deepEqual(
        f.groups.map(g => g.count),
        [8, 7, 6, 5, 4, 3],
        "降序取前 6；1、2 两条的组被截掉"
    );
    // 显式传上限也认
    const two = buildSearchFacets({ groups, tags: {}, starred: [], deadLinks: {}, groupLimit: 2 });
    assert.deepEqual(two.groups.map(g => g.count), [8, 7]);
});

test("标签 facet：层级用 tagMatches —— 父标签计数含子标签站点，同一站点只算一次", () => {
    const f = buildSearchFacets({
        groups: sampleGroups(),
        tags: {
            "10": ["工作", "工作/项目A"], // 同一站点同时带父与子
            "11": [" 工作/项目A "], // 历史脏数据（带空格）也要归一到同一路径
            "20": ["设计/灵感"],
            "12": ["学习"],
        },
        starred: [],
        deadLinks: {},
    });
    const byTag = new Map(f.tags.map(t => [t.tag, t]));
    // 「工作」没被任何站点**直接**打过，但它是「工作/项目A」的父级（tagTree 补隐式父节点）
    assert.equal(byTag.get("工作")?.count, 2, "点「工作」会命中 10、11 两张卡（父级含子级）");
    assert.equal(byTag.get("工作/项目A")?.count, 2);
    assert.equal(byTag.get("工作")?.label, "工作");
    assert.equal(byTag.get("工作/项目A")?.label, "项目A", "子标签显示末段");
    assert.equal(byTag.get("工作/项目A")?.depth, 2);
    assert.equal(byTag.get("学习")?.count, 1);
    assert.equal(byTag.get("设计")?.count, 1, "「设计」同样由子标签补成父节点");
    assert.equal(byTag.get("设计/灵感")?.count, 1);
    // 10 号站点同时有「工作」与「工作/项目A」：两个 chip 的计数里它都只算一次
    assert.equal(f.total, 4);
});

test("标签 facet 按计数降序取前 8", () => {
    // 10 个命中站点、9 个标签：a 出现 3 次、b 出现 2 次、c..i 各 1 次 → 取前 8 只丢掉一个
    const sites = Array.from({ length: 9 }, (_, i) => site(200 + i, 1, `n${i}`));
    const tags: Record<string, string[]> = {
        "200": ["a", "b"],
        "201": ["a", "b"],
        "202": ["a"],
        "203": ["c"],
        "204": ["d"],
        "205": ["e"],
        "206": ["f"],
        "207": ["g"],
        "208": ["h", "i"],
    };
    const f = buildSearchFacets({
        groups: [{ id: 1, name: "G", order_num: 0, sites }],
        tags,
        starred: [],
        deadLinks: {},
    });
    assert.equal(f.tags.length, TAG_FACET_LIMIT);
    assert.equal(f.tags[0]?.tag, "a");
    assert.equal(f.tags[0]?.count, 3, "出现 3 次的标签排最前");
    assert.equal(f.tags[1]?.count, 2);
    const counts = f.tags.map(t => t.count);
    assert.deepEqual(counts, [...counts].sort((a, b) => b - a), "计数单调不增");
    // 9 个标签只留 8 个：计数为 1 的 7 个里必有一个被截掉
    assert.ok(f.tags.filter(t => t.count === 1).length === TAG_FACET_LIMIT - 2);
});

test("状态 facet：星标数 / 失效数只数命中站点（失效判据与列表筛选同源）", () => {
    const groups = sampleGroups();
    const f = buildSearchFacets({
        groups,
        tags: {},
        starred: [10, 20, 999], // 999 不在命中集合里，不计数
        deadLinks: {
            // 与列表筛选一致：键是 normalizeKey(url) 之后的值
            [normalizeKey("https://gitee.example.com/path")]: 1700000000000,
            [normalizeKey("https://not-in-hits.example.com")]: 1700000000000,
        },
    });
    assert.equal(f.starred, 2, "命中里只有 10、20 是星标（999 不在命中集合）");
    assert.equal(f.dead, 1, "只有 Gitee 这一条命中被判失效（不在命中的键不算）");
});

test("没有命中时各 facet 为空，不会凭空造选项", () => {
    const f = buildSearchFacets({ groups: [], tags: {}, starred: [1], deadLinks: {} });
    assert.deepEqual(f, { total: 0, groups: [], tags: [], starred: 0, dead: 0 });
});
