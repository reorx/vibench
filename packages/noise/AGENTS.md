# Noise

`@vibench/noise` 只实现 `Noise_NK_25519_ChaChaPoly_SHA256`，浏览器与 Server 共用，纯 JS，只依赖 noble 2.4.0 三个库（`@noble/curves`、`@noble/ciphers`、`@noble/hashes`），不用 wasm、Node 内置模块或 `crypto.subtle`。选型与威胁见 `kb/notes/2026-10-29-noise-implementation.md`，接口与生命周期见 `kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md`「Noise 实现与生命周期」。

- **只导出窄接口**（`src/index.ts`）：`createInitiator(pinnedPublicKey)`、`createResponder(staticPrivateKey)`、`SecureTransport { seal, open, close }` 和 `NoiseError`（`INVALID_STATE|INVALID_LENGTH|HANDSHAKE_FAILED|AUTHENTICATION_FAILED|NONCE_EXHAUSTED|CLOSED`）。package exports 只有 `.`；`src/internal/` 的 CipherState、注入 ephemeral 和 nonce 只给向量测试用，生产代码不要导入。
- **失败永久关闭**：任何错误（认证失败、长度、调用顺序、nonce 耗尽）都销毁两个方向和握手材料，之后只抛 `CLOSED`，没有明文透传。上层收到错误就关 WS 和全部流，不改 pin，不把错误正文发出去或写日志。
- **固定格式**：prologue 是 UTF-8 `vibench-tunnel-bootstrap-v1`；两条握手 payload 为空，恰好 48 bytes；运输明文 0–65519、密文 16–65535 bytes，限长先于分配和改状态；nonce 用 bigint，合法 0…2^64−2，耗尽关闭，不 rekey。任一改动都会破坏已发布的托管 Web 与主机互通，按协议变更处理。
- **密钥所有权**：构造时复制输入；`destroy` 不清调用方的持久私钥；JS 下清零只是尽力。
- **调用方的责任**：同一方向的 seal 和发送必须是一个同步步骤，接收按线上顺序 open；seal 之后发送失败就销毁整条通道。

`Paseo` 派生的三个内部文件保留 Apache-2.0 头和来源 SHA；第三方许可见 `THIRD_PARTY_NOTICES.md` 和 `LICENSE.*`，托管 Web 发布时要一起带上。`fixtures/vectors.json` 是从上游固定 SHA 提取的两条向量。

`pnpm test` 在 Node 和 Playwright Chromium、WebKit 跑同一套向量与生命周期测试，两种浏览器另测 Vite 打包产物在严格 CSP（`default-src 'none'; script-src 'self'`）下的运行。再用 `bun test` 跑相同测试文件（Server 用 Bun）。首次先装浏览器（`pnpm exec playwright install chromium webkit`）。`pnpm typecheck` 做类型检查。
