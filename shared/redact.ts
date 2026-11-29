// shared/redact.ts
// N4：错误上报脱敏的**单一真源**，前后端共用。
//
// 以前只有 worker/errorReport.ts 做模式脱敏，客户端 cleanStr 只去控制字符；
// 一旦上报端将来指向第三方收集端（errorReport.ts:235 已预留扩展位），
// 脱敏就只剩零层。把三条正则搬到这里，两端都调用。

const SECRET_TEXT_PATTERNS: Array<[RegExp, string]> = [
    // Bearer / Basic 之类的凭据头
    [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
    // key=value / key: value 形态（含 JSON 里的 "password":"xxx"）
    [
        /\b((?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization)["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi,
        "$1[redacted]",
    ],
    // JWT：三段 base64url，特征明显
    [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, "[redacted]"],
];

/** URL 里的查询串常带令牌，只留 origin + pathname */
function stripUrlQuery(value: string): string {
    return value.replace(/\bhttps?:\/\/[^\s"'<>)]+/gi, url => {
        const q = url.indexOf("?");
        return q === -1 ? url : url.slice(0, q);
    });
}

/** 抹掉字符串里的凭据（Bearer / key=value / JWT / URL query） */
export function redactSecrets(value: string): string {
    let out = stripUrlQuery(value);
    for (const [pattern, replacement] of SECRET_TEXT_PATTERNS) {
        out = out.replace(pattern, replacement);
    }
    return out;
}
