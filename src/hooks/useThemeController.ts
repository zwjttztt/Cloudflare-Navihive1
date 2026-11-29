import { useEffect, useMemo, useState } from "react";
import { createTheme } from "@mui/material/styles";
import type { ThemeMode } from "../components/ThemeToggle";
import { MQ_BELOW_600 } from "../theme/mediaQueries";

/**
 * 主题控制器：把「深浅模式状态 + 跟随系统监听 + 切换逻辑 + MUI 主题对象创建」
 * 从 App.tsx 抽出。原 App 里 themeMode/systemDark/darkMode/toggleTheme/theme
 * 这五个名字直接解构自本 hook，引用点无需改动。
 *
 * accent 由 App 计算后传入：只允许合法的 #rgb / #rrggbb，避免脏数据把主题搞坏。
 */
/**
 * 读 / 写 localStorage 的安全包装。
 *
 * 为什么连 get 都要包：这段代码跑在 **useState 的初始化函数里**，也就是首次渲染的同步
 * 路径上。浏览器在「阻止本站 Cookie / 站点数据」、Safari 无痕模式、以及部分嵌入式
 * WebView 里，`localStorage` 这个属性存在但**一访问就抛 SecurityError** —— 抛在渲染期
 * 就是整页白屏，连错误边界都只是在事后擦屁股。这里吞掉异常退化成默认值，主题最多是
 * 回到「跟随系统」，比白屏划算得多。
 */
function safeGet(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function safeSet(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // 隐私模式 / 配额满：忽略，本次会话内状态仍然生效
    }
}

export function useThemeController(accent: string) {
    // 主题模式状态（默认跟随系统；老用户存过的 light/dark 依然兼容）
    const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
        const saved = safeGet("theme");
        return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
    });
    // 系统当前的深浅偏好
    const [systemDark, setSystemDark] = useState(() =>
        window.matchMedia("(prefers-color-scheme: dark)").matches
    );

    useEffect(() => {
        const mq = window.matchMedia("(prefers-color-scheme: dark)");
        const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    }, []);

    const darkMode = themeMode === "system" ? systemDark : themeMode === "dark";

    // 切换主题：每一档点下去都要有可见变化
    // 浅色 → 深色 → 跟随系统（系统深时则先给浅色，保证「点一下就有反应」）
    const toggleTheme = () => {
        const next: ThemeMode =
            themeMode === "light"
                ? "dark"
                : themeMode === "dark"
                ? "system"
                : systemDark
                    ? "light"
                    : "dark";
        setThemeMode(next);
        safeSet("theme", next);
    };

    // 创建 Material UI 主题（放在 configs 之后，才能读到自定义主色）
    const theme = useMemo(
        () =>
            createTheme({
                palette: {
                    mode: darkMode ? "dark" : "light",
                    // 未设置主色时保持默认（亮/暗各一套，暗色下自动换成更亮的蓝）
                    ...(accent ? { primary: { main: accent } } : {}),
                    // 次级文字（caption/说明文案）默认 rgba(0,0,0,.6)，在带底色的面板上
                    // 对比度 4.59 压线 AA（4.5）。各提半档留安全余量，视觉上几乎无差别
                    // （harness/contrast-audit.mjs 守着这条）
                    // M7 尝试过改读 var(--text-secondary)，但那个 token 亮色是
                    // rgba(15,23,42,0.68)，压在记事本暖白底上只有 4.34:1 < AA 4.5，
                    // contrast-audit 的 0 处预算被打破。保持 MUI 原值（4.59+），
                    // 三套色值统一留作独立改动：要统一就先把 token 本身调到达标。
                    text:
                        darkMode
                            ? { secondary: "rgba(255,255,255,0.76)" }
                            : { secondary: "rgba(0,0,0,0.66)" },
                    // 凭据警告等 warning.dark 文案：MUI 亮色默认 orange[900]（#e65100）
                    // 在白底上只有 ~3.8:1，低于 AA(4.5)。main 保持默认只加深 dark，
                    // 暗色用 MUI 默认（contrast-audit 无不合格）
                    ...(!darkMode && { warning: { main: "#ed6c02", dark: "#9c4f00" } }),
                },
                typography: {
                    // 跟随全局字体栈（index.css 的 --font-sans）
                    fontFamily: "var(--font-sans)",
                    h1: { fontWeight: 700, letterSpacing: "-0.02em" },
                    h2: { fontWeight: 600, letterSpacing: "-0.01em" },
                    h3: { fontWeight: 700, letterSpacing: "-0.02em" },
                    h4: { fontWeight: 600 },
                    h5: { fontWeight: 600 },
                    button: { fontWeight: 500, textTransform: "none" },
                },
                shape: {
                    // 统一放大圆角，观感更柔和。
                    // ⚠️ shape.borderRadius 是 number，MUI 会拿它做乘法（1.5 → 21px），
                    // 不能塞 CSS 变量。H5 的跟随改在 index.css 用带前缀的选择器覆盖。
                    borderRadius: 14,
                },
                components: {
                    // 弹层（菜单/对话框/抽屉/下拉）一律不锁背景滚动。MUI 的滚动锁会
                    // 把 body 的滚动条收走再补 padding，开合之间有效宽度进出 10px ——
                    // 页面缩放时这 10px 刚好能跨过 900px 断点，顶栏字号档位跟着跳，
                    // 「导航站」一开菜单就从一行挤成两行。禁掉后滚动条从头到尾都在，
                    // 加上 index.css 的 scrollbar-gutter: stable，开合弹层零重排。
                    // 代价是弹层开着时背景还能滚 —— 菜单/弹窗跟随锚点重定位，无碍。
                    MuiPopover: { defaultProps: { disableScrollLock: true } },
                    MuiDrawer: { defaultProps: { disableScrollLock: true } },
                    // 键盘焦点环：index.css 里那条全局 :focus-visible 只对原生元素管用，
                    // MUI 组件的样式是运行时由 emotion 注入的，排在意料之外的位置把它压掉了 ——
                    // 实测 Tab 到搜索框 / 设置 / 视图切换时，computed outline 与 boxShadow 全是 none，
                    // 键盘用户过了左侧分组栏就彻底看不到自己在哪。这里按组件补回来。
                    MuiButtonBase: {
                        styleOverrides: {
                            root: {
                                "&:focus-visible": {
                                    outline: "2px solid var(--accent)",
                                    outlineOffset: 2,
                                },
                            },
                        },
                    },
                    // ⚠️ **不要**给 Chip 单独补 focus-visible：2026-10-20 评估时以为
                    // 「只看星标 / 各标签」这些 chip 没有焦点环，实测是**测量方法错了** ——
                    // 老 a11y 脚本用 el.focus()，而它不触发 :focus-visible，量出来恒为
                    // 「outlineWidth 0 + boxShadow none」，看着像全员不可见。真 Tab 键
                    // （CDP Input.dispatchKeyEvent）一量，index.css 的全局
                    // `:focus-visible { outline: 2px solid var(--accent) }` 对 Chip
                    // 一直有效。补了也验不出区别（反向验证过：移除后审计照样绿），
                    // 所以不加。真出问题的话 a11y 的 Tab 判据会立刻红。
                    // 所有弹窗默认走同一套毛玻璃面板：半透明底 + 模糊 + 细边框 + 柔和投影，
                    // 单个弹窗自己写了 paper sx 的话会覆盖这里（比如确认弹窗、命令面板）
                    MuiDialog: {
                        defaultProps: {
                            disableScrollLock: true,
                        },
                        styleOverrides: {
                            paper: {
                                // token 名与取值都和 components/dialogShell.ts 的
                                // dialogPaperTokens 保持一致（同一套玻璃面板语义 token）。
                                // 这里是站内**全部 32 个弹窗**的材质产出方：单个弹窗用 sx
                                // 覆盖的只是叠加，底座永远是这一份。
                                borderRadius: "var(--card-radius)",
                                backdropFilter: "blur(var(--glass-blur)) saturate(1.4)",
                                WebkitBackdropFilter: "blur(var(--glass-blur)) saturate(1.4)",
                                border: "1px solid var(--glass-panel-border)",
                                boxShadow: "var(--glass-shadow-hover)",
                                // ⚠️ 底色必须走 token，别再写回硬编码 rgba：
                                // 之前这里是 rgba(255,255,255,0.94) / rgba(23,27,38,0.94)，
                                // 与 --surface-modal（index.css:93 / :262）取值恰好相同，
                                // 但改 token 改不动它 —— 于是「换肤只改一处」这个承诺
                                // 在弹窗上是假的。改成 var() 后取值不变（零像素回归），
                                // 且从此跟着 .dark class 走，与其它面板同一个开关。
                                backgroundColor: "var(--surface-modal)",
                                // 小屏普通弹窗别贴边；但 fullScreen 必须真的全屏 ——
                                // 之前这里对所有 paper 一律 margin:12，MUI 的 fullScreen
                                // 被它盖成 top:-12、左右各留 12，设置中心首行被裁出视口。
                                [MQ_BELOW_600]: {
                                    margin: 12,
                                    "&.MuiDialog-paperFullScreen": { margin: 0 },
                                },
                            },
                        },
                    },
                    // 移动端触控尺寸：以前写在 App.css 里用 !important 全站强压
                    // （button/a/[role=button] padding 12px + min-height 36px），
                    // 结果是连左侧分组栏、卡片右上角的图标按钮都被撑成 32×36 的长方形。
                    // 改成按组件在断点里给尺寸后，组件自己写的 sx 优先级更高、可以覆盖，
                    // 只有没特别声明的按钮才拿到这套保底尺寸。
                    MuiButton: {
                        styleOverrides: {
                            root: {
                                // H5：跟用户选的圆角档位走（shape.borderRadius 是
                                // number、MUI 会拿它做乘法，不能塞变量；这里在
                                // styleOverrides 用字符串值，运行时由 CSS 解析）。
                                borderRadius: "var(--card-radius, 14px)",
                                [MQ_BELOW_600]: {
                                    minHeight: 36,
                                    paddingInline: 12,
                                },
                            },
                            // 悬停态的文字色（2026-11-01）。
                            //
                            // MUI 给 text / outlined 按钮的悬停态压一层 4% 强调色淡底，
                            // 而 `--accent`(#1976d2) 压纯白本来就只有 **4.61:1** ——
                            // 只比小字线 4.5 高 0.11，这层淡底直接把它压到 **4.37:1**，
                            // 低于 AA。这不是某一颗按钮写错了，是这套配色的固有属性：
                            // 顶栏「记事本」「菜单」两颗 outlined 按钮全中。
                            //
                            // 修法：悬停时把文字按当前色再压暗一点（88% + 黑 → 约 5.4:1）。
                            // ⚠️ 用 currentColor 派生，**不能**写死 `--accent-on-wash`：
                            //    `--accent` 会被记事本根节点换成用户自选强调色（NotesPageShell
                            //    注入 `--accent: var(--notes-accent)`），写死令牌等于把按钮
                            //    悬停色钉在蓝色上，换主题就花。currentColor 自动跟着走。
                            // ⚠️ 只挂 text / outlined，**不要挂 root**：contained 是「实强调底 +
                            //    白字」，把白字压暗 12% 后压在 --accent 上只有 3.5:1，反而制造缺陷。
                            text: { "&:hover": { color: "color-mix(in srgb, currentColor 88%, black)" } },
                            outlined: { "&:hover": { color: "color-mix(in srgb, currentColor 88%, black)" } },
                        },
                    },
                    MuiIconButton: {
                        styleOverrides: {
                            root: {
                                borderRadius: "var(--card-radius, 14px)",
                                [MQ_BELOW_600]: {
                                    padding: 6,
                                    minWidth: 36,
                                    minHeight: 36,
                                },
                            },
                        },
                    },
                    MuiInputBase: {
                        styleOverrides: {
                            root: {
                                [MQ_BELOW_600]: {
                                    "& .MuiInputBase-input": { padding: "10px 12px" },
                                },
                                // 输入框**不**补外圈 outline：
                                // outlined 输入框自己就有聚焦指示（边框 1px 灰 → 2px 主色），
                                // 之前额外给 root 补一圈 outline 后，两者叠成两道同心环——
                                // 点一下搜索框就看到「双红圈」。
                                // 统一交给 MUI 的边框后，任何主题、带不带 label 都只有一圈，
                                // 顺带也不再需要「带 label 的输入框单独排除 outline」那条例外
                                // （label 骑在边框线上、外圈横穿文字的问题一并消失）。
                                // ⚠️ a11y 审计因此对 INPUT 单独判据：量的是「MUI 聚焦边框
                                // 有没有真的出现」（.Mui-focused + fieldset 边框加粗到 2px），
                                // 而不是 outline/boxShadow —— 见 script/a11y-audit.mjs 第 4 节。
                            },
                        },
                    },
                    MuiDivider: {
                        styleOverrides: {
                            root: { [MQ_BELOW_600]: { margin: "8px 0" } },
                        },
                    },
                    // 弹窗遮罩统一（2026-10-25）：以前走 MUI 默认 rgba(0,0,0,.5)，
                    // 而笔记抽屉用的是 --scrim(82%) —— 同一产品两种遮罩深度。
                    // 现在用语义 token 区分：抽屉 = --scrim（要盖死下面整页导航），
                    // 弹窗 = --scrim-modal（只压一层）。任何弹窗都别再自己改遮罩色。
                    MuiBackdrop: {
                        styleOverrides: {
                            root: { backgroundColor: "var(--scrim-modal)" },
                        },
                    },
                    MuiMenu: {
                        defaultProps: { disableScrollLock: true },
                        styleOverrides: {
                            paper: { [MQ_BELOW_600]: { minWidth: 200 } },
                        },
                    },
                },
            }),
        [darkMode, accent]
    );

    return { themeMode, setThemeMode, systemDark, darkMode, toggleTheme, theme };
}
