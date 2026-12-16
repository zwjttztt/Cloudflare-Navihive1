// tests/settingsDialog.dom.test.tsx
// 全站设置弹窗 756 行，之前零覆盖。这里盯的是「改坏了没人会发现、但用户会很难受」的几条：
// 非站点所有者的权限降级（数据保留三项禁用 + 两处说明）、预设壁纸的选中 / 再点取消、
// 毛玻璃总开关关掉后强度滑块跟着失效、保存中按钮防连点、以及输入框是否带对了 name。
//
// 组件是受控的（值全在 tempConfigs 里，点保存才落库），所以这里用一个 Harness
// 组件持有状态，尽量贴近 App 里的真实用法，而不是直接喂死值。

import { test } from "node:test";
import assert from "node:assert/strict";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    ConfigPanel as ConfigPanelBody,
} from "../src/components/ConfigPanelBody";
import type { FontScale, RadiusStyle } from "../src/context/uiPrefsStore";

if (typeof globalThis.localStorage === "undefined") {
    Object.defineProperty(globalThis, "localStorage", {
        value: window.localStorage,
        configurable: true,
        writable: true,
    });
}

type Calls = {
    /** 输入框改动：原样转发自组件，用来核对 name 有没有带对 */
    configChanges: Array<{ name: string; value: string }>;
    accents: string[];
    radius: RadiusStyle[];
    fontScale: FontScale[];
    glassEffects: boolean[];
    offlineFull: boolean[];
    iconPrivacy: boolean[];
    saves: number;
    linkChecks: number;
};

function baseConfigs(over: Record<string, string> = {}): Record<string, string> {
    return {
        "site.title": "我的导航",
        "site.name": "导航站",
        "site.primaryColor": "#1976d2",
        "site.backgroundImage": "",
        "site.backgroundMaskOpacity": "0.3",
        "site.iconApi": "",
        "site.thumbApi": "",
        "site.customCss": "",
        "retention.days": "7",
        "inactive.disableDays": "90",
        "inactive.deleteGraceDays": "14",
        ...over,
    };
}

type Opts = {
    isSiteOwner?: boolean;
    /** 死链巡检 cron 失败留痕（应显示在「检测」页签） */
    linkSweepError?: { task: string; message: string; at?: string } | null;
    saving?: boolean;
    onRunLinkCheck?: (force?: boolean) => void;
    glassEffects?: boolean;
    radius?: RadiusStyle;
    fontScale?: FontScale;
    configs?: Record<string, string>;
    /** 渲染哪一段（默认 appearance）；两种取值都无 Tabs、无 Dialog 外壳 */
    section?: "appearance" | "data";
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let calls: Calls = emptyCalls();
/** 当前弹窗里的临时配置副本，用例里改完要断言的话从这里读 */
let configs: Record<string, string> = {};

function emptyCalls(): Calls {
    return {
        configChanges: [],
        accents: [],
        radius: [],
        fontScale: [],
        glassEffects: [],
        offlineFull: [],
        iconPrivacy: [],
        saves: 0,
        linkChecks: 0,
    };
}

function Harness(o: Opts) {
    const [state, setState] = useState<Record<string, string>>(baseConfigs(o.configs));
    const [glass, setGlass] = useState(o.glassEffects ?? true);
    const [radius, setRadius] = useState<RadiusStyle>(o.radius ?? "soft");
    const [fontScale, setFontScale] = useState<FontScale>(o.fontScale ?? "normal");
    const [pinyin, setPinyin] = useState(false);
    const [offlineFull, setOfflineFull] = useState(false);
    const [iconPrivacy, setIconPrivacy] = useState(false);
    const [liteMode, setLiteMode] = useState(false);
    const [syncHealth, setSyncHealth] = useState(false);
    const [syncPrefs, setSyncPrefs] = useState(false);
    const [, setMaskOpacity] = useState(0.3);
    const [glassBlur, setGlassBlur] = useState(8);
    configs = state;
    // 业务本体只做中心内嵌面板：section 必填（默认 appearance），没有 Dialog 外壳、
    // 也没有页签栏 —— 分段导航在中心左栏。
    return (
        <ConfigPanelBody
            section={o.section ?? "appearance"}
            onSave={() => calls.saves++}
            tempConfigs={state}
            setTempConfigs={setState}
            onConfigInputChange={e =>
                calls.configChanges.push({ name: e.target.name, value: e.target.value })
            }
            onMaskOpacityChange={(_e, v) => setMaskOpacity(Array.isArray(v) ? v[0] : v)}
            onPickAccent={c => calls.accents.push(c)}
            radius={radius}
            onRadiusChange={v => {
                calls.radius.push(v);
                setRadius(v);
            }}
            fontScale={fontScale}
            onFontScaleChange={v => {
                calls.fontScale.push(v);
                setFontScale(v);
            }}
            glassBlur={glassBlur}
            onGlassBlurChange={(_e, v) => setGlassBlur(Array.isArray(v) ? v[0] : v)}
            glassEffects={glass}
            onGlassEffectsChange={v => {
                calls.glassEffects.push(v);
                setGlass(v);
            }}
            offlineFull={offlineFull}
            onOfflineFullChange={v => {
                calls.offlineFull.push(v);
                setOfflineFull(v);
            }}
            iconPrivacy={iconPrivacy}
            liteMode={liteMode}
            onLiteModeChange={setLiteMode}
            onIconPrivacyChange={v => {
                calls.iconPrivacy.push(v);
                setIconPrivacy(v);
            }}
            saving={o.saving ?? false}
            pinyinSearch={pinyin}
            onPinyinSearchChange={setPinyin}
            syncHealth={syncHealth}
            onSyncHealthChange={setSyncHealth}
            syncPrefs={syncPrefs}
            onSyncPrefsChange={setSyncPrefs}
            onRunLinkCheck={o.onRunLinkCheck ? (force?: boolean) => { calls.linkChecks += 1; o.onRunLinkCheck?.(force); } : undefined}
            isSiteOwner={o.isSiteOwner ?? true}
            linkSweepError={o.linkSweepError ?? null}
        />
    );
}

function render(o: Opts = {}, { persistTabs = false } = {}) {
    // 页签持久化（usePersistedTab）会把上个用例停的页签带过来 —— 默认每个用例
    // 都从「无存储」开始；要测「记住」的用例显式传 persistTabs。
    if (!persistTabs) sessionStorage.clear();
    calls = emptyCalls();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
        root!.render(<Harness {...o} />);
    });
}

function cleanup() {
    if (root) act(() => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    document.body.innerHTML = "";
}

const button = (text: string) =>
    [...document.querySelectorAll("button")].find(b => (b.textContent ?? "").includes(text));

const byLabel = (label: string) =>
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

const inputById = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`);

const alerts = () =>
    [...document.querySelectorAll(".MuiAlert-root")].map(el => (el.textContent ?? "").trim());

/** 切到外观段的某个页签（基础 / 视觉 / 搜索与高级） */
function switchAppearanceTab(label: string) {
    const t = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(el =>
        (el.textContent || "").includes(label)
    );
    assert.ok(t, `找不到页签「${label}」`);
    click(t!);
}

function click(el: Element) {
    act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
}

/** 给受控输入赋值：必须走原生 value setter 再派发 input，直接改 el.value 会被 React 吞掉 */
function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
        setter.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

/** 多行字段（自定义 CSS 的 multiline TextField 渲染成 textarea）赋值：同上，换原型 */
function setTextareaValue(ta: HTMLTextAreaElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
        setter.call(ta, value);
        ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

/** 两个滑块：0 是背景蒙版透明度、1 是毛玻璃强度（按 DOM 顺序，别按文案找） */
const sliders = () => [...document.querySelectorAll(".MuiSlider-root")];

test.afterEach(cleanup);

test("设置：站点所有者看不到「外观按账号保存」提示；数据保留已迁「数据与维护」", () => {
    // 所有者（外观段）：不该看到「按账号保存」的说明
    render({ isSiteOwner: true });
    assert.equal(
        alerts().some(t => t.includes("外观按账号保存")),
        false,
        "所有者不该看到这条按账号保存的说明"
    );
    // 数据段：数据保留三项已迁「数据安全」面板，这里不该再有它们
    cleanup();
    render({ section: "data" });
    assert.equal(
        inputById("retention-days"),
        null,
        "数据保留不走 ConfigPanelBody，真源在中心「数据与维护」"
    );
});

test("设置：非所有者看得到「外观按账号保存」说明，外观项照常可改", () => {
    render({ isSiteOwner: false });
    assert.ok(
        alerts().some(t => t.includes("外观按账号保存")),
        "非所有者得说清楚改的是谁的样式"
    );
    // 外观类字段不受影响：非所有者照样能改自己那份（默认的「外观与搜索」页）
    assert.equal(inputById("site-title")?.disabled, false, "标题这类外观项非所有者也能改");
});

test("设置：输入框改动带上配置键名（name），保存才落库靠的就是它", () => {
    render();
    // A+B 后两条都在「外观与搜索」页，不用切页签；自定义 CSS 是 multiline
    // TextField（渲染成 textarea），赋值要走 HTMLTextAreaElement 的原生 setter。
    // 数据保留三项已迁「数据安全」，别在这里找它们。
    setInputValue(inputById("site-title")!, "新标题");
    switchAppearanceTab("搜索与高级");
    setTextareaValue(document.querySelector<HTMLTextAreaElement>("#site-custom-css")!, "body { color: red }");
    assert.deepEqual(calls.configChanges, [
        { name: "site.title", value: "新标题" },
        { name: "site.customCss", value: "body { color: red }" },
    ]);
});

test("设置：点预设配色回调该颜色，「恢复默认」回调空串", () => {
    render();
    const picked = byLabel("使用配色 #2e7d32");
    assert.ok(picked, "应该有绿色预设的取色按钮");
    assert.equal(picked!.getAttribute("aria-pressed"), "false", "#2e7d32 不是当前色");
    assert.equal(
        byLabel("使用配色 #1976d2")?.getAttribute("aria-pressed"),
        "true",
        "当前主色是 #1976d2，对应按钮应呈选中态"
    );
    click(picked!);
    click(button("恢复默认")!);
    assert.deepEqual(calls.accents, ["#2e7d32", ""]);
});

test("设置：预设壁纸点一下写入背景、再点一下清空（同一个按钮来回切）", () => {
    render();
    switchAppearanceTab("视觉");
    const preset = byLabel("使用壁纸 极光")!;
    assert.ok(preset);
    click(preset);
    assert.ok(
        configs["site.backgroundImage"].startsWith("linear-gradient"),
        `应写入渐变背景，实际：${configs["site.backgroundImage"]}`
    );
    const applied = configs["site.backgroundImage"];
    click(byLabel("使用壁纸 极光")!);
    assert.equal(
        configs["site.backgroundImage"],
        "",
        `再点一次应取消（之前写入的是 ${applied}）`
    );
});

test("设置：毛玻璃总开关关掉后，强度滑块跟着失效，蒙版滑块不受影响", () => {
    render({ glassEffects: true });
    switchAppearanceTab("视觉");
    assert.equal(sliders().length, 2, "页面上应该有且只有两个滑块");
    assert.equal(
        sliders().filter(s => s.classList.contains("Mui-disabled")).length,
        0,
        "开关开着时两个滑块都该能用"
    );

    const toggle = byLabel("毛玻璃特效") as HTMLInputElement;
    assert.ok(toggle, "没找到毛玻璃开关");
    click(toggle);
    assert.deepEqual(calls.glassEffects, [false]);

    assert.equal(
        sliders()[1].classList.contains("Mui-disabled"),
        true,
        "第二个滑块（毛玻璃强度）应该变成禁用"
    );
    assert.equal(
        sliders()[0].classList.contains("Mui-disabled"),
        false,
        "背景蒙版透明度跟毛玻璃无关，不该一起禁用"
    );
});

test("设置：保存中按钮禁用且文案变「保存中…」，防连点重复提交", () => {
    render();
    const save = button("保存设置")!;
    assert.ok(save);
    assert.equal(save.disabled, false);
    click(save);
    assert.equal(calls.saves, 1);

    cleanup();
    render({ saving: true });
    const busy = button("保存设置");
    assert.equal(busy, undefined, "保存中不该还显示「保存设置」");
    const btn = button("保存中…")!;
    assert.ok(btn);
    assert.equal(btn.disabled, true, "保存中必须禁用，否则能连点出多次提交");
});

test("设置：数据段——不传 onRunLinkCheck 就不显示失效检测按钮", () => {
    // 失效检测在「数据与维护」段的「维护」区。独立弹窗已退场，不再有「取消」按钮
    //（关闭由中心统一提供），所以这条只盯这个按钮的显隐。
    render({ section: "data" });
    assert.equal(button("检测失效链接"), undefined, "没传回调时不该出现这个按钮");

    cleanup();
    render({ section: "data", onRunLinkCheck: () => {} });
    const check = button("检测失效链接")!;
    assert.ok(check, "传了回调就该显示");
    click(check);
    assert.equal(calls.linkChecks, 1);
});

test("设置：圆角 / 字号切换回调对应档位；再点已选中的档位不会回传 null", () => {
    render({ radius: "soft", fontScale: "normal" });
    click(byLabel("锐利圆角")!);
    click(byLabel("宽松字号")!);
    assert.deepEqual(calls.radius, ["sharp"]);
    assert.deepEqual(calls.fontScale, ["large"]);

    // 分组是 exclusive 的，点已选中的那一档 MUI 会给 null —— 组件里有 `value &&` 挡着，
    // 这条就是盯那个护栏：回调不该收到 null
    click(byLabel("锐利圆角")!);
    assert.deepEqual(calls.radius, ["sharp"], "点已选中的档位不该再回调一次");
});

test("数据与维护：清理/检测/离线同步三页签，全部内容归入页签", () => {
    render({ section: "data", onRunLinkCheck: () => {} });
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
    assert.equal(tabs.length, 3, "应有清理 / 检测 / 离线同步三页签");
    assert.ok(tabs.some(t => t.textContent?.includes("清理")));
    assert.ok(tabs.some(t => t.textContent?.includes("检测")));
    assert.ok(tabs.some(t => t.textContent?.includes("离线同步")));
    // 检测动作与离线开关都还挂在 DOM（隐藏而非卸载），页签外不再有常显块
    assert.ok(button("检测失效链接"), "检测动作在「检测」页签内");
    assert.ok(button("保存设置"), "保存按钮仍在 —— 共用同一份草稿");
    assert.ok(
        document.querySelector('input[aria-label="离线增强"]'),
        "离线增强开关在「离线同步」页签内"
    );
});

test("页签选择在本会话内记住：卸载重挂仍停在上次页签", () => {
    render();
    switchAppearanceTab("视觉");
    cleanup();
    // persistTabs：不清存储，模拟「去别的面板逛一圈再回来」的重挂载
    render({ section: "appearance" }, { persistTabs: true });
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
    const active = tabs.find(t => t.getAttribute("aria-selected") === "true");
    assert.ok(active?.textContent?.includes("视觉"), "重挂载后应回到上次的「视觉」页签");
});

test("恢复默认外观：确认后主色/圆角/字号/毛玻璃/壁纸/CSS 回默认", async () => {
    cleanup();
    render({
        configs: baseConfigs({
            "site.customCss": "body{}",
            "site.backgroundImage": "https://example.com/bg.jpg",
            "site.primaryColor": "#ed6c02",
        }),
        radius: "sharp",
        fontScale: "large",
        glassEffects: false,
    });
    // ConfirmDialogGate 是 lazy + Suspense：打开后要给 chunk 一拍时间
    await act(async () => {
        button("重置外观")!.click();
        await new Promise(r => setTimeout(r, 40));
    });
    assert.ok(
        (document.body.textContent || "").includes("恢复默认外观？"),
        "重置是整组动作，必须先确认"
    );
    // 确认按钮用 data-confirm-action 精确定位：页面上「外观」小节里还有一个
    // 同名「恢复默认」（主色专用），按文字找会点到它 —— 详见 ConfirmDialog 注释。
    const confirm = document.querySelector<HTMLButtonElement>('[data-confirm-action="confirm"]');
    assert.ok(confirm, "确认弹窗缺「恢复默认」按钮");
    await act(async () => {
        confirm!.click();
        await new Promise(r => setTimeout(r, 40));
    });
    assert.deepEqual(calls.radius, ["soft"], "圆角回默认 soft");
    assert.deepEqual(calls.fontScale, ["normal"], "字号回默认 normal");
    assert.deepEqual(calls.glassEffects, [true], "毛玻璃回默认开");
    assert.deepEqual(calls.accents, [""], "主色清空（= 默认蓝）");
    // CSS / 背景图在另外两枚页签上（条件渲染不挂 DOM），草稿从 Harness 状态断言
    assert.equal(configs["site.customCss"], "", "自定义 CSS 清空");
    assert.equal(configs["site.backgroundImage"], "", "背景图清空");
    assert.equal(configs["site.backgroundMaskOpacity"], "0.15", "蒙版回默认 0.15");
    assert.equal(configs["site.glassBlur"], "", "毛玻璃强度回默认（空 = 14）");
});

test("摊平模式（B1+A+B）：section=appearance 含说明、表单与自定义 CSS", () => {
    render({ section: "appearance" });
    assert.ok(inputById("site-title"), "基本信息在第一段直接可见");
    assert.equal(
        document.querySelectorAll('[role="tab"]').length,
        3,
        "外观段拆成 基础 / 视觉 / 搜索与高级 三页签"
    );
    assert.ok(
        (document.body.textContent || "").includes("这里改的是"),
        "作用域说明随第一段出现"
    );
    assert.ok(
        (document.body.textContent || "").includes("需点「保存设置」"),
        "草稿语义的说明也随第一段出现"
    );
    switchAppearanceTab("搜索与高级");
    assert.ok(inputById("site-custom-css"), "自定义 CSS 在第三页签");
});

test("数据与维护：即时生效标记齐全，全部重测必须先确认", async () => {
    cleanup();
    const calls = { linkChecks: 0, force: 0 };
    render({
        section: "data",
        onRunLinkCheck: (force?: boolean) => {
            calls.linkChecks += 1;
            if (force) calls.force += 1;
        },
    });
    const text = () => document.body.textContent || "";
    assert.equal(
        (text().match(/即时生效/g) || []).length >= 3,
        true,
        "离线/同步开关都要有即时生效标记"
    );

    const forceBtn = [...document.querySelectorAll<HTMLElement>("button")].find(b =>
        (b.textContent || "").includes("全部重新检测")
    );
    assert.ok(forceBtn, "缺少全部重新检测按钮");
    await act(async () => {
        forceBtn!.click();
        await new Promise(r => setTimeout(r, 40));
    });
    assert.ok(text().includes("全部重新检测？"), "打开确认弹窗");
    assert.equal(calls.linkChecks, 0, "确认前不许直接跑");

    const confirm = [...document.querySelectorAll<HTMLElement>("button")].find(b =>
        (b.textContent || "").includes("开始重测")
    );
    assert.ok(confirm, "确认按钮缺失");
    await act(async () => {
        confirm!.click();
        await new Promise(r => setTimeout(r, 80));
    });
    assert.equal(calls.force, 1, "确认后应以 force 跑一次");
});

test("外观段：页签在独立吸顶头里，不随内容滚动", () => {
    render({ section: "appearance" });
    const head = document.querySelector<HTMLElement>(".config-sticky-tabs");
    assert.ok(head, "缺少 config-sticky-tabs");
    assert.equal(getComputedStyle(head!).position, "sticky");
    assert.equal(head!.querySelectorAll('[role="tab"]').length, 3);
});

test("数据与维护跨页签交互：检测动作在「检测」页可用，保存条常驻只在「清理」页可用", async () => {
    cleanup();
    render({ section: "data", onRunLinkCheck: () => {} });
    const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
    const pick = async (label: string) => {
        const t = tabs().find(el => (el.textContent || "").includes(label));
        assert.ok(t, `找不到页签「${label}」`);
        await act(async () => {
            t!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await new Promise(r => setTimeout(r, 30));
        });
    };
    // 「检测」页（2026-12-16 P1）：保存条保留位置但禁用（不跳动），左侧说明本页即时生效
    await pick("检测");
    const saveOnDetect = button("保存设置") as HTMLButtonElement | undefined;
    assert.ok(saveOnDetect, "检测页保存按钮位置保留（切页签底部不跳）");
    assert.equal(saveOnDetect!.disabled, true, "检测页没有草稿，保存按钮应为禁用态");
    assert.ok((document.body.textContent || "").includes("本页设置即时生效，无需保存"), "要说明为什么保存按钮不可点");
    await act(async () => {
        button("检测失效链接")!.click();
        await new Promise(r => setTimeout(r, 30));
    });
    assert.equal(calls.linkChecks, 1, "切页签后检测动作仍可用");
    // 「清理」页：草稿字段（回收站/保留）在这里，保存按钮恢复可用
    await pick("清理");
    const saveOnClean = button("保存设置") as HTMLButtonElement | undefined;
    assert.ok(saveOnClean, "清理页有草稿字段，保存按钮要在");
    assert.equal(saveOnClean!.disabled, false, "清理页保存按钮应可用");
});

test("数据与维护：页签在统一吸顶头里，切换不报错", () => {
    render({ section: "data", onRunLinkCheck: () => {} });
    const head = document.querySelector<HTMLElement>(".config-sticky-tabs");
    assert.ok(head, "缺少统一吸顶头");
    assert.equal(head!.querySelectorAll('[role="tab"]').length, 3);
    const tabs = [...head!.querySelectorAll<HTMLElement>('[role="tab"]')];
    click(tabs.find(t => t.textContent?.includes("清理"))!);
    click(tabs.find(t => t.textContent?.includes("检测"))!);
    click(tabs.find(t => t.textContent?.includes("离线同步"))!);
    // 本用例直接挂业务体，recycle/retention 节点为空；能切过去且检测节仍在即可
    assert.ok(document.getElementById("cfg-maintenance"), "检测节仍在 DOM（隐藏而非卸载）");
});

test("死链巡检失败提示只在「检测」页：清理页隐藏，切到检测页才可见", async () => {
    cleanup();
    render({
        section: "data",
        onRunLinkCheck: () => {},
        linkSweepError: {
            task: "linkSweep",
            message: "巡检超时",
            at: "2026-12-15T02:00:00.000Z",
        },
    });
    // 数据与维护用 display:none 切页签（内容都在 DOM 里）：按计算样式判可见性
    const sweepAlert = () =>
        [...document.querySelectorAll(".MuiAlert-root")].find(el =>
            (el.textContent || "").includes("死链巡检未成功")
        );
    const isHidden = (el: Element) => {
        let cur: Element | null = el;
        while (cur && cur !== document.body) {
            if (getComputedStyle(cur).display === "none") return true;
            cur = cur.parentElement;
        }
        return false;
    };
    const alertEl = sweepAlert();
    assert.ok(alertEl, "组件应渲染死链巡检失败 Alert（数据保留在 DOM 里）");
    assert.equal(isHidden(alertEl!), true, "清理页签不该显示死链巡检失败提示");
    const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(el =>
        (el.textContent || "").includes("检测")
    );
    assert.ok(tab, "缺少检测页签");
    await act(async () => {
        tab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await new Promise(r => setTimeout(r, 30));
    });
    assert.equal(isHidden(sweepAlert()!), false, "切到检测页后应显示死链巡检失败");
    const text = document.body.textContent || "";
    assert.ok(text.includes("巡检超时"), "失败原因要原样显示");
});
