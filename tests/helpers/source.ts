/**
 * 源码读取的通用助手（静态守卫用）。
 *
 * R-12：守卫一度各自写 `readFileSync(join(findProjectDir(), "src", ...))`，
 * 文件一拆就假红/假绿（R-04 期间 noteSql / schemaMigration / copyBlockRemoved
 * 连续踩了三次）。根目录解析集中到这里，按模块聚合的读取放在各自 helper。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 从任意文件往上找项目根目录（package.json 所在层） */
export function projectDir(from: string = dirname(fileURLToPath(import.meta.url))): string {
    let dir = from;
    for (let i = 0; i < 6; i++) {
        try {
            readFileSync(resolve(dir, "package.json"), "utf-8");
            return dir;
        } catch {
            dir = dirname(dir);
        }
    }
    throw new Error("找不到项目根目录");
}

/**
 * 读「浏览器最终看到的整份 index.css」。
 *
 * 2026-12-19：src/index.css 从 2211 行单文件按域拆到 src/styles/*.css，
 * 入口只剩 @import 列表。守卫要守的是整份样式（选择器/变量/媒体查询），
 * 所以这里按 @import 顺序拼接；入口若又变回单文件（没有 @import）则原样返回。
 */
export function readIndexCss(from?: string): string {
    const entry = resolve(projectDir(from), "src/index.css");
    const raw = readFileSync(entry, "utf-8").replace(/\r\n/g, "\n");
    const importRe = /^@import\s+["']([^"']+)["']\s*;/gm;
    const parts: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(raw))) {
        parts.push(readFileSync(resolve(dirname(entry), m[1]), "utf-8").replace(/\r\n/g, "\n"));
    }
    return parts.length > 0 ? parts.join("\n") : raw;
}

function isIndexCss(rel: string): boolean {
    const norm = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    return norm === "index.css" || norm === "src/index.css";
}

/** 读任意源码文件（相对项目根，如 "src/API/methods/migration.ts"） */
export function readSrcFile(rel: string, from?: string): string {
    if (isIndexCss(rel)) return readIndexCss(from);
    return readFileSync(join(projectDir(from), rel), "utf-8");
}

/** 剥掉 // 行注释与块注释（避免拿注释里的中文当锚点） */
export function stripComments(src: string): string {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .filter(line => !line.trim().startsWith("//"))
        .join("\n");
}
