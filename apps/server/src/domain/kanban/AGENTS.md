# 看板

- **类别与状态分开**。类别归看板，行为只看固定 `type`，不看显示名。仅 `kanban/follow.ts` 按 Issue 状态和执行状态联动换列。
- 仅本模块写 `kanban_placements`。撤队恢复前确认 `previousCategoryId` 仍属于同一项目且类型允许。看板不引用 `issue-views/`。
