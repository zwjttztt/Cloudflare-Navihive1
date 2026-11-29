// src/utils/notesBackupNaming.ts
// R1-3：备份 zip 里附件条目名的**唯一真源**。
//
// 恢复端按 `<旧id>__<文件名>` 把正文里的附件引用换成新 id，所以生成端
// （客户端导出 zip）与消费端（worker 的 WebDAV 备份 zip）必须用同一条规则。
// 以前两边各写一遍 `attachments/${id}__${filename||"file"}`，且 worker 的注释
// 还指向已迁走的函数名；任何一侧改格式（含 fallback）都会让恢复静默断链。

/** zip 内附件条目路径：attachments/<旧id>__<文件名> */
export function attachmentZipEntryPath(id: number | string, filename: string): string {
    return `attachments/${id}__${filename || "file"}`;
}
