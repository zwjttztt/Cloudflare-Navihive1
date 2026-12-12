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

/** 读任意源码文件（相对项目根，如 "src/API/methods/migration.ts"） */
export function readSrcFile(rel: string, from?: string): string {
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
