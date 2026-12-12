/**
 * 把 Cloudflare Vite 插件（2.x）的客户端产物同步回 dist/client。
 *
 * 背景：插件 2.x 强制把产物写到 `.cloudflare/output/v1/workers/default/assets`，
 * 且不认 vite 的 `build.outDir`。而本站的运行时、Dockerfile、体积门禁、预缓存清单、
 * 静态守卫全都以 `dist/client` 为契约（`_headers` 也从这里读）。
 *
 * 与其把六处消费方逐个改路径，不如在构建末尾做一次拷贝，保持既有契约不变。
 * 失败必须硬失败：静默留下旧产物会让体积门禁量到上一版，比构建失败更危险。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(".cloudflare", "output", "v1", "workers", "default", "assets");
const DEST = join("dist", "client");

if (!existsSync(join(SRC, "index.html"))) {
    console.error(`[sync-client-dist] 找不到插件产物：${SRC}/index.html`);
    process.exit(1);
}

rmSync(DEST, { recursive: true, force: true });
mkdirSync(DEST, { recursive: true });

/**
 * 逐层拷贝。不用 fs.cpSync：本机 Windows 上它会无输出地退出 127（实测），
 * 且不抛异常，构建会留下空目录 —— 比报错更难查。
 */
function copyDir(src, dest) {
    for (const entry of readdirSync(src, { withFileTypes: true })) {
        const from = join(src, entry.name);
        const to = join(dest, entry.name);
        if (entry.isDirectory()) {
            mkdirSync(to, { recursive: true });
            copyDir(from, to);
        } else {
            copyFileSync(from, to);
        }
    }
}

copyDir(SRC, DEST);

const count = readdirSync(DEST).length;
if (count < 5 || !existsSync(join(DEST, "index.html")) || !existsSync(join(DEST, "precache-manifest.json"))) {
    console.error(`[sync-client-dist] 拷贝后产物不完整：${DEST}（${count} 项）`);
    process.exit(1);
}

const kb = (p) => Math.round(statSync(join(DEST, p)).size / 1024);
console.log(`[sync-client-dist] ${SRC} -> ${DEST}（index.html ${kb("index.html")} KB）`);
