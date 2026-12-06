# Negative guarantees (pinned by test titles)

This plugin owns the user's `KANBAN.json`. The rows below are the promises that
must not drift: **no data loss**, **fail loud instead of silently repairing**,
and **no silent write outside the documented files**. The third column is the
test title that pins each row — `scripts/check-guarantees.mjs` fails `npm test`
when a title disappears, so a guarantee cannot be quietly dropped.

| id | guarantee | pinned by |
|---|---|---|
| G1 | 卡片**永不因归档被删除**：超出 `MAX_DONE_CARDS`（100）的 done 卡被**归档**到 `.agents/notes/archive.json`，最旧优先 | `done cards beyond MAX_DONE_CARDS are archived to .agents/notes/archive.json` |
| G2 | 结构损坏的 `KANBAN.json` **fail loud**，绝不静默修复（手改出错不会悄悄丢数据） | `readBoard fails loud on a structurally broken file` |
| G3 | 非法 JSON 同样 **fail loud**（不覆盖、不清空） | `readBoard fails loud on invalid JSON` |
| G4 | 空标题 / 纯空白标题的建卡被**拒绝** | `addCard rejects empty or whitespace-only titles` |
| G5 | 未知状态被**拒绝**（不会写出非法 status） | `addCard rejects unknown statuses` |
| G6 | 未知 id 的更新被**拒绝**（不会误建一张新卡） | `updateCard rejects unknown ids` |
| G7 | `updateCard` **至少要求一个字段**（不接受空操作写盘） | `updateCard requires at least one field` |
| G8 | 工作区路径**必须是绝对路径**（不会把看板写到相对位置） | `boardPath requires an absolute workspace` |
| G9 | 标签被**归一**：trim、丢弃空项、去重（同一标签不会重复出现） | `addCard normalizes tags (trim, drop empties, dedupe)` |
| G10 | 三字段（what/why/rejected）的**形状校验**会拒绝非法值 | `shape guards accept valid values and reject invalid ones` |
| G11 | 没有 staged 会话时（如全局面板打开）`currentSessionId` 为 **undefined**，不会误判工作区 | `currentSessionId is undefined with no staged session (global panel open)` |
| G12 | 空的 legacy `current` 字段被**忽略**（不被当成 staged） | `currentSessionId ignores an empty legacy` |
| G13 | 目标文件被短暂占用（Windows EPERM 竞态）时 `renameWithRetry` **重试成功**，不丢写入 | `renameWithRetry succeeds when the target is briefly held open (Windows EPERM race)` |
| G14 | 同一进程/跨会话的并发写入被串行化，**不会丢失更新** | `concurrent addCard calls keep every card (board lock prevents lost updates)` |
| G15 | 变更失败时锁被释放（不会留下永久占用） | `a failed mutation releases the board lock` |
| G16 | 崩溃写者的锁在其进程结束后可被接管（不会永久卡死后续写入） | `a crashed writer lock is taken over when its process is gone` |
| G17 | 释放锁只删除**自己持有**的锁（绝不删除他人的锁） | `release never deletes a lock it does not own` |
| G18 | 结构无法识别的 archive 文档**绝不覆盖**（fail loud） | `an unrecognized archive document is never overwritten` |
| G19 | 模型可见的卡片行**必须携带精确 id**（否则 board_update 不可调用） | `renderCardLine carries the exact card id and missing-field flags` |
| G20 | 非 ASCII 主题的笔记文件名**不会互相碰撞** | `two non-ASCII topics that differ only in punctuation never collide` |
| G21 | 纯标点主题也能得到基于哈希的唯一文件名 | `an all-punctuation topic still gets a hash-based name` |
| G22 | 已完成列**按 `updatedAt` 降序**：最近完成的卡永远在顶部（不受 `createdAt` 影响） | `done column is ordered by updatedAt: the most recently completed card is first` |
| G23 | 搜索/标签过滤命中的卡**绝不会被已完成列的分页窗口藏起来**（过滤时取消 20 张窗口） | `a narrowing filter lifts the done window so a search hit is never hidden` |
| G24 | 任何一张卡在 108 卡看板上**最多 1 次搜索操作**即可到达（0 次操作 = 首屏） | `every card is reachable in at most two operations` |
| G25 | 卡片描述在页面上**最多两行**（省略号），全文只在详情弹窗展开 | `the card description is clamped to two lines by its CSS rule` |
| G26 | `/kanban/*` 路由在 **DSH 0.2.x**（`Connection.requestRejection` 已移除）上照常工作，不再 400 空响应 | `kanban routes answer on a DSH 0.2.x host that removed Connection.requestRejection` |
| G27 | 既无 Peer 也无 Connection 围栏时路由**fail closed**（401，绝不读板） | `an unauthenticated request with no Peer and no fence fails closed` |
| G28 | DSH 0.1.x 的 Connection 围栏**保留**（不可信请求仍 403） | `a DSH 0.1.x host keeps the Connection trust fence (403 for an untrusted request)` |
| G29 | 损坏的归档文件（坏 JSON）在读取/编辑时 **fail loud 且绝不覆盖** | `readArchive fails loud on invalid JSON and leaves the archive untouched` |
| G30 | 无法识别的归档文档形状**绝不静默修复或覆盖** | `readArchive fails loud on an unrecognized archive shape and never repairs it` |
| G31 | 归档卡编辑**只改目标卡**，其余归档卡内容不变（时间戳按既有规则归一为数字） | `updateArchivedCard changes only the target card and preserves every other card` |
| G32 | 归档卡编辑**不得修改 status/id/createdAt**（updatedAt 由编辑自身更新） | `updateArchivedCard rejects status, id and createdAt changes` |
| G33 | 归档写入与实时看板**共用同一把锁**（并发编辑不丢更新） | `updateArchivedCard waits for the live board lock before writing` |
| G34 | 归档卡编辑**永不删卡、不重新归档、不写 KANBAN.json** | `updateArchivedCard never deletes cards, never re-archives and never writes KANBAN.json` |
| G35 | 归档卡编辑拒绝空标题，且失败时归档不变 | `updateArchivedCard rejects an empty title and leaves the archive untouched` |
| G36 | 归档为空 / 筛选无结果时，同一时刻**只有一个** polite live region 播报（不会双重播报） | `the empty archive announces through exactly one live region` |
| G37 | 修改状态导致卡片换列时，打开的详情弹窗**不关闭**（编辑状态保持，焦点回到 Edit） | `the live detail is owned by the page so a status change keeps it mounted` |
| G38 | GUI 编辑验收只在**自己创建的 fixture workspace** 写入，绝不写真实 `KANBAN.json` | `the edit verifier runs in a workspace it created, not the real one` |
| G39 | 跨宿主租约被接管后，失去锁的写者**在提交（rename）前复核锁令牌并中止**：关闭已知的丢失窗口，可重试且不留临时文件。这是 **advisory 文件锁而非原子 CAS**——复核读与 rename 之间若恰好发生接管，旧快照仍会覆盖新提交（极小窗口，已知残余，不是“绝不覆盖”） | `a cross-host lock takeover makes the stale writer abort without a lost update` |
| G40 | 常驻 polite live region 为空时**仍留在无障碍树**（视觉裁到 1px，绝不用 `display:none`），首次文案插入可被播报 | `mounted polite live regions stay in the accessibility tree while empty` |
| G41 | **归档写入与实时看板共用同一把锁与同一 fence**：跨宿主租约被接管后，失去锁的归档写者在提交前中止，不覆盖更新的归档编辑（与 G39 同受“复核→rename 极小窗口”限制） | `a cross-host lock takeover makes the stale archive writer abort without a lost archive update` |
