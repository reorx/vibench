# 工作报告

- Node、浏览器和 Bun 共用的纯函数。只从 `@vibench/http` 引入类型，不依赖应用、DOM 或文件系统。
- Web 负责模板页面、绘图和下载。本包负责统计、公开转换、填入模板和文件名。
- 测试从 `@vibench/test-kit` 引入，在包目录跑 `pnpm test`（只跑 `bun test`）。
