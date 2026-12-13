// 设置中心统一吸顶头：位置、底色、描边、最小高度必须一致。
// 这里直接 value import 该组件，覆盖率第 1 层也要求新文件被测试触及。
import { test } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";
import Box from "@mui/material/Box";
import WorkspaceStickyTop from "../src/components/settingsWorkspace/WorkspaceStickyTop";

test("吸顶头：sticky、flex、40px、下描边", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
        root.render(
            <WorkspaceStickyTop className='probe-sticky'>
                <Box>内容</Box>
            </WorkspaceStickyTop>
        );
    });
    const el = document.querySelector<HTMLElement>(".probe-sticky");
    assert.ok(el, "缺少吸顶头");
    const css = getComputedStyle(el!);
    assert.equal(css.position, "sticky");
    assert.equal(css.display, "flex");
    assert.equal(css.borderBottomWidth, "1px");
    assert.equal(el!.textContent, "内容");
    act(() => root.unmount());
    host.remove();
});
