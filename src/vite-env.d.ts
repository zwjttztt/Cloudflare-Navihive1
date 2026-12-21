/// <reference types="vite/client" />

// 只用于**动态** import 的样式（目前只有公式的 katex.min.css）。
// 静态 import 的样式走 Vite 的内置处理，不需要声明；动态那一种 TS 认不了模块。
declare module "*.css" {
    const css: string;
    export default css;
}

// katex 的 package.json 用 exports 限死了子路径，`*.css` 的通配声明兜不住它，
// 所以这一条要走具体模块名（MathNode 里是故意动态引入的，别改成静态 import）。
declare module "katex/dist/katex.min.css";

// markdown-it-footnote 4.x 不带类型声明，上游的 @types/markdown-it-footnote 依赖的是
// 旧的 @types/markdown-it（markdown-it 15 起已自带类型，官方要求移除旧类型包）。
// 这里本地声明它：就是一个往 md 实例上挂规则的插件，签名与 markdown-it 15 的
// `use(plugin)` 一致 —— 不用 cast，也不再把旧类型包拉回来。
declare module "markdown-it-footnote" {
    import type { MarkdownIt } from "markdown-it";
    const footnote: (md: MarkdownIt) => void;
    export default footnote;
}
