# Test kit

`@vibench/test-kit`：后端各包测试的引入入口。测试照 Vitest 的写法写，从这里引入 `describe`、`it`、`expect`、`vi` 等，不直接 `from 'vitest'`。Vitest 下它原样转出 Vitest（`src/vitest.ts`）；`bun test` 下按 `bun` 导出条件换成 `src/bun.ts`，补上 Bun 1.4.2 缺的或行为不同的几样。为什么有它、各包怎么换运行命令，见 `kb/plans/2026-12-07-runtime-layering/server-on-bun.md` 的 B8、M10、M11。

用它的包：`protocol`、`home`、`http`、`prompts`、`work-report`、`sessions`、`coordinator`、`apps/server` 只跑 `bun test`；`connection`、`noise` 先 Vitest 再 `bun test`。Web、中转、e2e 留在 Vitest，不用它。

## 规则

- **Vitest 那一边只原样转出**，不加任何东西：Vitest 是参照，Bun 那一边照它的行为补。
- **Bun 那一边只补测试里真用到的写法**，每样一个出处（`src/` 各文件开头写着对着 Vitest 的哪种差别）：

  | 补的 | 文件 | 差别 |
  |---|---|---|
  | `vi.advanceTimersByTimeAsync`、`vi.waitFor`、`vi.stubEnv` / `unstubAllEnvs`、`vi.hoisted`、`vi.mocked`；`vi.advanceTimersByTime` 超过 2³¹−1 ms 分步 | `timers.ts` | 原地补在 Bun 自己的 `vi` 上（同一个对象），从 `vitest` 引入的 `vi` 也拿得到 |
  | `toMatchObject` 先复制、`rejects` / `resolves` 等 promise 结束再比（M10）、`expect.poll`、`expect.soft`、`toMatchFileSnapshot` | `expect.ts` | `soft` 不软：第一处失败就结束测试；`toMatchFileSnapshot` 默认只比，缺文件算失败；`VIBENCH_UPDATE_SNAPSHOTS=1` 才写文件（`bun test -u` 不进测试进程） |
  | after 钩子倒序（Vitest 的 `sequence.hooks: 'stack'`）、`afterAll` 的第二个参数 `{ tasks }` | `suite.ts` | `tasks` 是平铺的，含嵌套 suite 里的用例；`it.each` 的行在运行时登记 |
  | `each` 的行混有数组和别的值时按 Vitest 整行交给测试；`it.skipIf(…).each`、`it.runIf(…).each`、`it.skip.each` | `suite.ts` | Bun 单独展开每个数组行，`[]` 行会变成 `undefined`，测试照样通过但测的不是它 |
  | 假时钟下的真实等待 | `wait.ts` | Bun 的假时钟连 `Date`、`Bun.nanoseconds`、`performance.now` 都冻住，只有 `setImmediate`、`nextTick`、`Bun.sleepSync` 是真的：等待用 1 ms 的 `sleepSync` 加一次 `setImmediate`，超时按已睡的时间计 |
  | `NO_PROXY` 追加 `127.0.0.1,localhost` | `preload.ts`（`bunfig.toml` 的 `[test] preload`） | Bun 的 `fetch` 连 127.0.0.1 也走 `HTTP_PROXY` |

- **每补一样先有测试**（`test/`），两边都跑：`pnpm test` 先 `vitest run`、再 `bun test --isolate`。Vitest 下的结果就是期望；只在 Bun 上有意义的断言用 `it.runIf(onBun)`。改了实现，按 `kb/docs/testing.md`「新测试要见过它失败」把 Bun 那一边改坏一处看测试变红（rl-p4-testkit 的总结里有四处改坏的记录）。
- **在 Vitest 下也跑的包，`vi.mock` / `vi.hoisted` 的文件 `vi` 仍从 `vitest` 引入**（只跑 Bun 的包从本包引入即可，Bun 的 `vi.mock` 换掉已经加载的模块的导出，不用提前）：Vitest 只对从 `vitest` 引入的 `vi` 把这两种调用提到 import 之前，从别的模块引入会报 "There are some problems in resolving the mocks API"。其余名字照样从本包引入。本包自己的测试要用 `vi.hoisted` 时先把 `vi` 赋给别的名字再调。
- **Bun 下必须按文件隔离**（`--isolate` 或 `--parallel`）：顶层的钩子和用例按 `Bun.main`（当前测试文件）分组，模块级的 harness 只在第一次引入时注册钩子。
- 测试之间的清理不要靠钩子之间的顺序：资源在哪儿建，就在哪儿登记清理，按建的倒序清（Server 的 `test/support/harness.ts` 的 `removeAfter`）。

## 接一个包到 `bun test`

`bunfig.toml` 的测试 preload 和 Vitest 配置先加载 `../../scripts/test-guard.ts`。

- `bunfig.toml`：`[test]` 里 `root = "test"`、`preload = ["../../scripts/test-guard.ts", "@vibench/test-kit/preload"]`。Bun 1.4.2 的 `bunfig.toml` 认 `root`、`preload`、`pathIgnorePatterns`，**不认 `timeout`**（写了不报错也不生效），超时要写在命令行的 `--timeout`。默认超时 5 s，和 Vitest 的默认相同。
- `test` 脚本：只跑 Bun 的是 `mise exec -- node ../../scripts/test-lock.ts bun test --isolate --`；两边都跑的是 `mise exec -- node ../../scripts/test-lock.ts vitest run ::: bun test --isolate --`，`pnpm test test/<文件>` 的参数两边都拿到。`mise exec --` 不能省：`PATH` 里直接找到的 `bun` 可能是别的版本。
- `%s` 遇到布尔值、数字时 Bun 不代入，用例名里留着 `%s`；只影响名字，参数照常传入。

