/**
 * 迁移模块源码聚合（静态守卫用）。
 *
 * R-04 把 migration.ts 拆成 migration*.ts 后，守卫如果只读主文件就会假通过。
 * 这里按「主文件 + src/API/methods/migration*.ts」聚合，以后再拆新文件守卫自动跟上。
 * ⚠️ 不剥注释：有些断言拿注释里的说明文字当锚点。
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { projectDir, readSrcFile } from "./source";

const DIR = join("src", "API", "methods");
const MAIN = join(DIR, "migration.ts");

export function migrationSource(from?: string): string {
    const dir = join(projectDir(from), DIR);
    const parts: string[] = [readSrcFile(MAIN, from)];
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch {
        return parts.join("\n");
    }
    for (const name of entries.sort()) {
        if (name === "migration.ts" || !/^migration.*\.ts$/.test(name)) continue;
        parts.push(readSrcFile(join(DIR, name), from));
    }
    return parts.join("\n");
}
