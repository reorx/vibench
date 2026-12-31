# Issue 本身

- `core.ts` 只管 Issue。关闭、重开用 `closeIssue`、`reopenIssue`，保留独立的结束时间。
- `changes.ts` 用 `issueChanged` 通知订阅者，独占写入 `issue_revisions`，`issues.updatedAt` 只随 Issue 本身改变。
- 描述附件在 `attachments.ts`，随 Issue 读取。评论保留原文和作者快照。
