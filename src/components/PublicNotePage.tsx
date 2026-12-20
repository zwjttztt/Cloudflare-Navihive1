import { useEffect, useRef, useState, type ReactNode } from "react";
import { renderMarkdownToReact } from "../utils/markdownToReact";
import { Button, TextField, Typography } from "@mui/material";
import { parseApiError } from "../API/apiError";
import { copyToClipboard } from "../utils/clipboard";
import { clipChipsToPlainText } from "../utils/markdownClipChip";
import { BrandMark } from "./BrandMark";
import { BRAND } from "../brand";

// 公开分享页（/s/:token）：无需登录，只读。
//
// 为什么单独一个页面而不是复用 NotesPage：这一页要能被聊天软件抓成预览卡片，
// 所以不能带任何登录态外壳；后端那边也明确回 noindex + no-store
// （分享链接等同于私密链接，不该被索引）。
//
// B5（2026-10-22）分享页增强：① 顶部品牌头（图标 + 站点名 + 「记事本 · 只读分享」）
// —— 分享出去首先得让人知道这是谁家的东西，而不是一块裸正文；
// ② 「复制为 Markdown」—— 收到分享的人最常见的动作就是「抄走改改用」，
// 给他原文比让他对着渲染结果手打强。阅读进度条按计划后置，先不做。
export default function PublicNotePage({ token }: { token: string }) {
    const [title, setTitle] = useState("只读分享");
    const [body, setBody] = useState<ReactNode>("正在加载…");
    /** 原始 Markdown 源码：只给「复制为 Markdown」用（渲染走的是 body） */
    const [rawContent, setRawContent] = useState("");
    const [needPw, setNeedPw] = useState(false);
    const [pw, setPw] = useState("");
    const [pwError, setPwError] = useState("");
    const [pwBusy, setPwBusy] = useState(false);
    /** 复制按钮的反馈（aria-live 播报） */
    const [copyHint, setCopyHint] = useState("");
    // 标签页标题换成笔记标题（对齐 inkstone 的 SharePage）——
    // 否则一串分享链接在浏览器里全叫「Navihive 导航站」，根本分不出是哪条笔记。
    //
    // ⚠️ 卸载时必须还原，且**只在标题还是我们设的那个时才还原**：
    // 无脑写回会冲掉这期间别人（比如主应用的 useDocumentEffects）设的新标题。
    // 进页面时的标题只在挂载那一刻取一次（effect 闭包里捕获），不读 ref ——
    // 这个 ref 挂载后再也不写，读 ref 只会招来 exhaustive-deps 的假警告。
    const appliedTitle = useRef<string | null>(null);

    const load = async (password?: string) => {
        const response = await fetch(`/api/note-shares/${encodeURIComponent(token)}`, {
            method: password ? "POST" : "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: password ? { "Content-Type": "application/json" } : undefined,
            body: password ? JSON.stringify({ password }) : undefined,
        });
        if (response.status === 401) {
            // ⚠️ 这条响应**不走** client.request（公开页没有登录态），所以得自己解析。
            // 服务端 2026-10-13 起回的是统一错误形状 { error: { code, message } }
            // （旧服务端回 { error: "需要访问口令" }）—— parseApiError 两种都认，
            // 直接读 `data.error` 的话新形状下会拿到对象、界面上显示 [object Object]。
            const data: unknown = await response.json().catch(() => null);
            setNeedPw(true);
            setPwError(parseApiError(data, 401)?.message || "需要访问口令");
            setBody("这条分享受访问口令保护。");
            return;
        }
        if (!response.ok) throw new Error("分享不存在、已过期或已撤销");
        const note = await response.json() as { title: string; content: string };
        // ⚠️ 正文里的图片路径要**改写**：存进笔记的是
        // `/api/notes/attachments/<id>`，那条挂在登录鉴权后面 —— 访客没有
        // cookie，取回来是 401，图就显示不出来。公开页走免鉴权那条通道
        // （后端只放行「属于一条当前有效分享」的附件，见 getPublicAttachment）。
        const rendered = await renderMarkdownToReact(
            note.content.replace(/\/api\/notes\/attachments\/([0-9a-z-]+)/g, (_all, id: string) => `/api/note-shares/attachments/${id}?share=${encodeURIComponent(token)}`)
        );
        const shown = note.title || "无标题";
        setTitle(shown);
        setBody(rendered);
        setRawContent(note.content);
        document.title = shown;
        appliedTitle.current = shown;
        setNeedPw(false);
        setPwError("");
    };

    useEffect(() => {
        const originalTitle = document.title;
        let live = true;
        setNeedPw(false);
        setPw("");
        void (async () => {
            try {
                await load();
            } catch (error) {
                if (live) setBody(error instanceof Error ? error.message : "无法加载分享");
            }
        })();
        return () => {
            live = false;
            if (appliedTitle.current && document.title === appliedTitle.current) {
                document.title = originalTitle;
            }
            appliedTitle.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅依赖 token；标题还原逻辑用闭包捕获，不应随渲染重跑
    }, [token]);

    const submitPw = async (e: React.FormEvent) => {
        e.preventDefault();
        setPwBusy(true);
        setPwError("");
        try {
            await load(pw);
        } catch (error) {
            setPwError(error instanceof Error ? error.message : "无法加载口令");
        } finally {
            setPwBusy(false);
        }
    };

    /** 复制为 Markdown：给「收到分享想抄走改改用」的人。空正文不给按钮 */
    const copyMarkdown = async () => {
        if (!rawContent) {
            setCopyHint("这条笔记是空的，没什么可复制");
            return;
        }
        // ⚠️ 复制出去的是「用户要的东西」而不是源码：行内复制胶囊的定界符
        //    （clip 那对花括号）在纯文本里没有意义，抄走的人只会一脸问号。
        //    这里做一次降级 —— 胶囊留下**内容**，定界符一个不带。
        const ok = await copyToClipboard(clipChipsToPlainText(rawContent));
        setCopyHint(ok ? "已复制 Markdown 原文" : "复制失败，请手动选择正文复制");
    };

    if (needPw) {
        return (
            <main style={{ maxWidth: 420, margin: "0 auto", padding: "24px", overflowWrap: "anywhere" }}>
                <BrandHeader />
                <h1>需要访问口令</h1>
                <form onSubmit={e => { void submitPw(e); }} style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 8 }}>
                    <TextField
                        type='password'
                        // 公开页口令框：阻止浏览器自动带入保存的站点密码（同 PublicGroupPage）
                        autoComplete='new-password'
                        name='share-passphrase'
                        label='访问口令'
                        value={pw}
                        autoFocus
                        disabled={pwBusy}
                        onChange={e => setPw(e.target.value)}
                        slotProps={{ input: { "aria-label": "访问口令" } }}
                    />
                    {pwError && (
                        <Typography variant='body2' color='error.main'>
                            {pwError}
                        </Typography>
                    )}
                    <Button type='submit' variant='contained' disabled={pwBusy}>
                        查看笔记
                    </Button>
                </form>
            </main>
        );
    }

    return (
        <main style={{ maxWidth: 900, margin: "0 auto", padding: "24px", overflowWrap: "anywhere" }}>
            <BrandHeader />
            <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
                <h1 style={{ margin: 0, flex: 1, minWidth: 240 }}>{title}</h1>
                <Button
                    size='small'
                    variant='outlined'
                    data-tool='copy-markdown'
                    onClick={() => void copyMarkdown()}
                    disabled={!rawContent}
                >
                    复制为 Markdown
                </Button>
            </div>
            {/* 复制反馈：aria-live 让读屏也播得到；文字同时给看得见的人 */}
            <Typography
                variant='caption'
                data-copy-hint='1'
                aria-live='polite'
                sx={{ display: "block", minHeight: 18, color: "text.secondary" }}
            >
                {copyHint}
            </Typography>
            <article>{body}</article>
        </main>
    );
}

/**
 * 品牌头图：图标 + 站点名 + 页面性质。
 * 「记事本 · 只读分享」这半句必须留着 —— 它告诉访客「这是别人分享给你的一篇
 * 笔记，不是这个网站的公开内容」，省得有人以为闯进了别人的主页。
 */
function BrandHeader() {
    return (
        <header
            data-share-brand='1'
            style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                marginBottom: 16,
                paddingBottom: 12,
                borderBottom: "1px solid var(--neutral-hairline)",
            }}
        >
            <BrandMark size={32} />
            <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14, lineHeight: 1.3 }}>{BRAND.fullName}</div>
                <div style={{ fontSize: 12, opacity: 0.65 }}>记事本 · 只读分享</div>
            </div>
        </header>
    );
}
