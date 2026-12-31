# 工作报告

- Node、浏览器、Bun 共用纯函数。仅引 `@vibench/http` 类型，不依赖应用、DOM 或文件系统。
- Web 管模板页、绘图、下载。本包管统计、公开转换、填模板和文件名。
- 测试引 `@vibench/test-kit`，包内跑 `pnpm test`（只跑 `bun test`）。
