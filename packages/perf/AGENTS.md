# 性能记录

- Server 和设备共用，运行时只依赖 `node:` 和 `bun:`。不写业务名称，浏览器不引入。改 `src/types.ts` 前通知使用它的 Worker。`fixtures/` 只放虚构样本。
- 每个来源一个 `Recorder`。宿主创建时用代码常量登记操作、路由模板和段的补充说明（`names`）、固定消息（`messages`）和错误码（`codes`）。不要登记请求里的值、错误正文或实际路径。`query` 只传 SQL 模板，不拼参数。采样只传程序里的函数和文件，内存只传各类对象数量。
- `begin` 返回的操作用 `run` 包住实际工作（包括 `StallWatch.begin`），结束时在 `finally` 里调 `end`。路由到最后才知道时在 `end` 给 `name`。同一时钟的 `StallWatch` 只交给一个记录器，它会自动把每次停顿和对应的查询送过来。每分钟调 `minute`，空闲也调。停机先 `close` 交出最后一段和小时样本，再等 `PerfFiles.flush()`。
- 一个目录只开一个 `owner: 'server'` 的 `PerfFiles`，Server 和页面共用它的 `write`，共 150,000,000 字节。设备另用 `owner: 'device'`，50,000,000 字节。文件层只接收包内整理好的记录。按 UTC 日期留 30 天，满 10 MB 的当天只留至少一秒的明细，分钟统计继续写。
- `readRecords(dir, {from,to})` 按时间合并，时间戳统一用 Unix 毫秒，含起点不含终点。另含所读日期的 SQL 字典，便于解析时段内的查询。`up` 用秒，容量用十进制 MB。请求分档上界含等号，最后一档无上界。报错率分母取每分钟的 `req`、`cmd` 或 `work`，含零报错分钟。停顿记录的 `at` 是发现时刻，慢操作的是开始时刻，`blocked` 是与各段重叠的占用时间。
