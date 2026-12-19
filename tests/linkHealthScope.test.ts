// tests/linkHealthScope.test.ts
// linkHealth 本地存储的账号边界（P1 回归）。
//
// 背景：deadLinks / linkProbe / linkWhitelist / linkSuspect / 迁移基线这五份
// 本机证据原先躺在全局键里。同一台浏览器 A 登出、B 登入之后，A 标死的链接
// 会挂在 B 的卡片上；开了 healthSync 的设备更会把 A 的证据整体上传进 B 的
// 云端 configs（exportLinkHealth 读的就是当前会话的键）。所以这五份全部走
// accountScope 的 scopedKey 分桶 —— 与 notesSync / siteSync / undoPersist /
// offlineQueue 同一套机制。
//
// 这组用例的职责就是钉死这件事：哪天有人把 scopedKey 拿掉（键又变回全局的），
// 第一条「A 标死、B 读不到」立刻红。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
    exportLinkHealth,
    isLinkWhitelisted,
    markLink,
    markLinkAlive,
    mergeLinkHealth,
    readDeadLinks,
    readSuspectTimes,
} from "../src/utils/linkHealth";
import { readActiveAccount, setActiveAccount } from "../src/utils/accountScope";

const URL_A = "https://a.com/page";
const URL_B = "https://b.com/page";

beforeEach(() => {
    localStorage.clear();
});

afterEach(() => {
    setActiveAccount(null);
    localStorage.clear();
});

test("账号 A 标死的链接，切到账号 B 读不到；B 标的也进不了 A 的表", () => {
    setActiveAccount(1);
    markLink(URL_A, false); // A 人工标失效
    assert.ok(readDeadLinks()[URL_A], "前提：A 自己要能看到");

    setActiveAccount(2);
    assert.deepEqual(readDeadLinks(), {}, "B 不能继承 A 的失效标记 —— 键没分桶这条就红");
    markLink(URL_B, false);
    assert.ok(readDeadLinks()[URL_B]);

    setActiveAccount(1);
    assert.deepEqual(Object.keys(readDeadLinks()), [URL_A], "切回 A 只看到 A 自己的");
    // 探测 / 疑似两张表同样分桶：B 表里的时间戳不能出现在 A 这边
    assert.equal(readSuspectTimes()[URL_B], undefined);
});

test("白名单（误判纠偏）也按账号分桶", () => {
    setActiveAccount(1);
    markLinkAlive(URL_A);
    assert.ok(isLinkWhitelisted(URL_A), "前提：A 标过可访问");

    setActiveAccount(2);
    assert.equal(isLinkWhitelisted(URL_A), false, "B 不能继承 A 的白名单");
});

test("healthSync 导出的快照只含当前账号条目；合并只落进当前账号的表", () => {
    setActiveAccount(1);
    markLink(URL_A, false);
    const snapA = exportLinkHealth();
    assert.deepEqual(Object.keys(snapA.dead), [URL_A]);

    setActiveAccount(2);
    // B 的会话里导出的快照绝不能带着 A 的证据 —— usePrefSync / useBackupController
    // 上传用的就是这一份
    assert.deepEqual(exportLinkHealth().dead, {}, "B 导出为空：A 的证据没有混进来");
    markLink(URL_B, false);
    const snapB = exportLinkHealth();
    assert.deepEqual(Object.keys(snapB.dead), [URL_B]);
    assert.equal(snapB.dead[URL_A], undefined);

    // 合并写进的是「当前会话」名下的分桶表（快照本身不带账号归属，归属由
    // 服务端按登录会话下发来保证）。这里故意把 B 的快照喂给 A 的会话：
    // 就算真的发生了，污染也只能停在 A 自己的表里 —— 绝不能写进全局键，
    // 否则 B 下次一读就读到了（scopedKey 被拿掉时这条立刻红）。
    setActiveAccount(1);
    mergeLinkHealth(snapB);
    setActiveAccount(2);
    assert.equal(readDeadLinks()[URL_A], undefined, "合并绝不能落到 B 的表 / 全局键里");
    assert.ok(readDeadLinks()[URL_B], "B 自己的记录不受影响");
});

test("分桶前的全局键被当前账号一次性认领，且不会被第二个账号继承", () => {
    // 老版本（≤45.1.1）的数据躺在无后缀全局键里
    localStorage.setItem(
        "navihive:deadLinks",
        JSON.stringify({ [URL_A]: 12345 })
    );
    setActiveAccount(1);
    assert.deepEqual(readDeadLinks(), { [URL_A]: 12345 }, "老数据要搬到当前账号名下，不能凭空消失");
    assert.equal(
        localStorage.getItem("navihive:deadLinks"),
        null,
        "全局键必须删掉 —— 不删的话第二个账号登录时会把同一份当成自己的"
    );

    setActiveAccount(2);
    assert.deepEqual(readDeadLinks(), {}, "B 从零开始：老数据只认领给当时在线的那个人");

    setActiveAccount(1);
    assert.ok(readDeadLinks()[URL_A], "第一个账号的数据还在");
});

test("读不到 activeAccount（未记录过）归到 anon 档，与已登录账号互不可见", () => {
    // 不写 activeAccount：readActiveAccount() 返回 null → :anon
    assert.equal(readActiveAccount(), null);
    markLink(URL_A, false);
    assert.ok(readDeadLinks()[URL_A], "anon 档要能正常读写");

    setActiveAccount(3);
    assert.deepEqual(readDeadLinks(), {}, "登录后不能用 anon 的表");
    setActiveAccount(null);
    assert.ok(readDeadLinks()[URL_A], "登出回 anon，数据还在");
});
