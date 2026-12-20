// src/components/notes/useNotesLightbox.ts
// 图片灯箱的两个全局 effect（2026-12 大文件拆分，从 useNotesPageModel.tsx 原样搬出）：
//   ① Esc 关闭 / + - 0 缩放；② 打开时锁 body 滚动 + 焦点陷阱 + 关闭时还原焦点。
// ⚠️ 只做搬家，键盘行为与焦点还原一字未改。
import { useEffect, useRef } from "react";

export interface NotesLightboxDeps {
    lightbox: { src: string; alt: string } | null;
    setLightbox: (v: null) => void;
    setImageScale: (updater: (prev: number) => number) => void;
}

export function useNotesLightbox({ lightbox, setLightbox, setImageScale }: NotesLightboxDeps) {
    useEffect(() => {
        if (!lightbox) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                setLightbox(null);
                return;
            }
            // 输入类按键不要抢：万一将来灯箱里加了输入框
            const target = e.target as HTMLElement | null;
            if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
            const zoom = (delta: number | "reset") => {
                e.preventDefault();
                setImageScale(s =>
                    delta === "reset" ? 1 : Math.max(0.3, Math.min(6, s + delta))
                );
            };
            if (e.key === "+" || e.key === "Add" || e.code === "Equal") zoom(0.25);
            else if (e.key === "-" || e.key === "Subtract" || e.code === "Minus") zoom(-0.25);
            else if (e.key === "0") zoom("reset");
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [lightbox, setImageScale, setLightbox]);

    const lightboxRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!lightbox) return;
        const opener = document.activeElement as HTMLElement | null;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        // 焦点交给容器本身（tabIndex=-1 可编程聚焦），Tab 的起点就定了
        lightboxRef.current?.focus();
        const trap = (e: KeyboardEvent) => {
            if (e.key !== "Tab") return;
            const root = lightboxRef.current;
            if (!root) return;
            const focusable = [
                ...root.querySelectorAll<HTMLElement>(
                    "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"
                ),
            ].filter(el => !el.hasAttribute("disabled"));
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (!first || !last) {
                e.preventDefault();
                return;
            }
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        };
        window.addEventListener("keydown", trap);
        return () => {
            window.removeEventListener("keydown", trap);
            document.body.style.overflow = prevOverflow;
            opener?.focus?.();
        };
    }, [lightbox]);

    return { lightboxRef };
}
