# Issue 合成读取

- `issue.ts` 统一合成详情、列表、Workbench 和 `issue.updated`，独占事件构造。同一事务内等执行和看板处理完再读。
- `refs.ts` 供只引用 Issue 的页面取列表（`GET /api/projects/:projectId/issues/refs`），只取 Issue 表部分列，不合成。
- 整份视图用 `revision`，执行字段取 `run`，类别取 `board`。`agent-api.ts` 保持 `/agent/v1` 的执行状态和列表更新时间语义。
