---
created: 2026-12-27
updated: 2026-12-27
tags:
  - relay
---

# 中转的重入、容量和限流

适用于 `apps/relay/`，路径相对此目录。管理命令、兼容要求和安全约束见[中转规则](../../apps/relay/AGENTS.md)。

## 同一台 Mac 重新加入

WS 升级头 `X-Vibench-Machine` 是主机按中转主机名和硬件标识计算的指纹。只接受 43 个 base64url 字符，格式错误当作没带。旧版忽略这个头，首条消息和子协议不变。首次兑换时记录，之后只在主机凭据通过认证且指纹变化或缺失时更新。中转只保存再做一次域分隔 SHA-256 的结果。指纹由客户端自报，不能单独用来认证，不写日志、备注或管理输出。

`Store.rejoin` 只接受已用、未撤销、主机仍有效且指纹匹配的码。成员码还要核对成员在用、当前授权和版本。七天只限制首次使用。重入在一个立即事务里撤旧建新、改指邀请、转移绑定，不调 `membership.consume` 或 `membership.revoked`，不改成员和事件。主机行只追加或标记撤销，WS 升级时记下已提交的最大 rowid，避免并发请求再次取代刚建的主机。提交后先按撤销流程关旧控制连接和配对，再回 `joined`。条件不符一律回 `invite_used`。

`host list` 的 `machineBound` 表示是否存有绑定，旧行的 `replacedBy` 指向取代它的主机。启动事务原地创建 `host_machines`，`user_version` 保持 2。可保留现库回退到带硬上限的 1.2.3 中转，回退期间无法重入或更新指纹。

## 官方硬上限与加入核对

官方实例启动带 `--host-limit <n>`：数据库没有 `capacity` 行时写入，之后以库里的值为准（`src/capacity.ts`）；没有这一行就是自建，不设上限。上限只升不降（触发器），`capacity raise --from --to` 核对现值、只增到目标值，重复确认返回 `changed:false`。DDL 写在 `src/capacity.ts`，随启动事务原地创建，不新增 SQL 文件，`user_version` 仍是 2：部署包的文件清单、快照读取器和发布冒烟都按 2 写死，改了要连同 `deploy/` 一起改。

`Store.redeem` 在立即事务里数未撤销主机，满了抛 `relay_full`（有成员关联）或 `relay_full_manual`（手工码），所以所有入口都绕不过。`Store.screen` 做同样的只读检查，`Relay.join` 先用它筛掉无效码，同机重入一撤一建，不问调查站、不比上限、不进队列，上限读不出仍回 `relay_checking`。设了上限的首次兑换进一条串行队列（`joinQueue` 个、每个最多 `joinCheckMs`）：有关联的码经 `sync.ts` 的 `createChecker` 向调查站 `POST /access/admit`，答 `admit` 才 redeem，答 `full`、旧站答 `queued` 或事务发现已满均对外回 `relay_full_manual`（任何码都不承诺排位，早期客户端降级到 `capacity`）；失败、超时、答复不合格回 `relay_checking`，不消耗码。网络等待不占数据库事务。`syncOnce` 末尾 `POST /access/capacity` 报告上限和已用数。请求体、签名和答复的样例是 `test/fixtures/admission-sync.json`，调查站侧测试读同一份；只含编号和计数。

客户端有没有带 `vibench-relay-join-outcomes-v1`（`server.ts` 的 `offered`）决定发新码还是旧通用码：没带的客户端收到 `capacity`、`service_unavailable`、`invite_expired`（`relay.ts` 的 `legacy`）。

## 准入与洪泛

安全审阅第 1、2、6 条（T18）。

- **WS 层 ping**：协议里的心跳都是 JSON（control）或隧道帧（data），客户端不需要 WS ping。`autoPong` 关着，由 `Relay.ping` 决定回不回：每连接 1/秒、突发 5，偶尔的 ping 照回；超过这个速率，或者这条 socket 还有超过 `pongBufferBytes`（512 KiB）没写出去（对端不读），就以 `rate_limited` 关这条连接（配对则两端一起关）。不要重新打开 `autoPong`：对端不读时自动回的 pong 会堆在堆里，单连接 16 MiB 的 ping 曾让堆涨到 600 MiB。
- **主机对 incoming 的回复不扣控制桶**：每发一条 `incoming`，主机多两次回复额度（reject，或晋升加一次降级），`reject`/`device_state` 先用额度，没额度才扣 30/秒、突发 60 的控制桶；设备先走、回复迟到也用额度。否则知道 hostId 的人连发必被拒的设备，就能借主机的 reject 让中转关掉主机 control 和它的全部配对。不按主机限制新建配对的速率：那会成为一个所有设备共用、攻击者能耗尽的桶，挡住主人的设备重连。
- **地址**：每地址的限额（pending、限流键、匿名名额）按 `addressKey` 计：IPv4 按单个地址，IPv6 按 /64，IPv4 映射地址按 IPv4。
- **限流键表满时**（8192 个键，被别的地址占满），主机认证跳过本地址的限额、直接验凭据：凭据对的主机总能重连，错的照样 `host_unauthorized`。设备的新地址这时被拒（`rate_limited`）。
- **门槛**（知道 hostId 的攻击者要多少个地址才挡得住，已建立的连接一律不被挤掉）：
  - 主人设备重连（新配对都先以匿名进来）：每主机匿名 16、每地址每主机 2，要 **8 个地址**同时占满一台主机，7 个及以下挡不住；占住的配对最长 60 秒，之后要重新连。主机侧匿名池同为 16，不再单设握手名额，配对后 3 秒不发首条 NK 就被主机关掉（`apps/server/src/relay/data.ts`）。
  - 整个中转的新配对：匿名全局 128、每地址跨主机 4，要 32 个地址。`anonymousGlobal` 不调低：所有新配对都先是匿名的，调低只会让更少的地址就能挡住所有人。
  - 主机 control 重连和 attach：首条消息前 pending 全局 1024、每地址 8，要 128 个地址；首条消息之前分不出角色，所以靠全局名额远大于单地址名额来留余量。`firstMessageMs` 保持 5 秒：占用是按个数的，缩短等待不减少一个地址能同时占的数量。
  - 新设备地址：限流键每地址最多 4 个（host、join、device、device+hostId），约 2048 个地址才能填满键表。
  - 持有整个 IPv6 /48 的攻击者有 65536 个 /64，上述门槛对他不成立。hostId 泄露后能做的只是 leave 再 join 换一个 hostId。

全局队列在准入时按每 pair 最大预算预留，不实际预分配 Buffer。默认 64 MiB / 512 KiB 允许最多 128 对 pending/paired；authenticatedGlobal=256 是该分类自身上限，仍受总预算限制。这一保守准入保证已有 pair 的额度不会被别的 pair 抢走；以后提升并发应一起调整内存预算并重新压测，不能只放大连接计数。
