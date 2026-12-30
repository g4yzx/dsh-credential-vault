# 更新记录

## 0.5.3 — 修复会话读取不到凭据内容：字段目录 + 智能取字段

### 问题
会话里 `vault_copy` 默认只取主密码（`password`）。但不少条目主密码为空、机密值放在别的行里（SSH 私钥在 `private`、多库备注里是各库自己的 `*_pw`、纯备注条目只有非机密行），调用就会报「没有 password 这个值」；`vault_list` 又只给账号掩码、不给字段清单，会话不知道该传什么 `field`。

### 修复
1. `vault_list`（`lib/tools.js`）每条新增 `fields` 字段目录：`key`、`label`、`kind`、`secret`、`hasValue`，只有元数据、没有任何值；渲染文本同步列出「字段：private(私钥·机密)、password(口令·机密·空)…」，会话一眼看清能取什么、哪些是空的。宿主会话工具与外部 MCP 同源，一并生效。
2. `vault_copy` 不传 `field`（或传 `password`）时：主密码有值取主密码；主密码为空自动取第一个有值的机密字段（SSH 私钥的 `private`、多库条目的 `login_server_pw` 等）。要别的字段传 `field`，字段 `key` 或标签都行（忽略大小写与首尾空白，如 `sudo`、`端口`、`登录服 · 密码`）；`notes` / `url` 取备注与登录地址，`otp` 取 TOTP 密钥。返回值新增 `label`，回执显示实际取的是哪个字段。
3. 出错信息更清楚：没有可默认复制的机密值、字段不存在、字段为空时，都列出该条目的字段目录（只列名字与是否有值，绝不带值），并提示改用哪个字段或请主人到面板补全。
4. `lib/mcp.js`：外部 Agent 说明同步更新，`SERVER_VERSION` 升到 `0.5.3`；`lib/tools.js` 的 `vaultPromptSection()` 会话提示同步更新。

### 测试
- 新增 `test/copy-field-selftest.mjs`（14 项）：临时金库覆盖 SSH 私钥、普通登录、多库备注、纯备注、网站条目；验证字段目录、默认回退、按 key/标签/notes/url 取用、空字段/不存在字段/只许人看报错，以及 `vault_list` 输出不含任何机密值。`test/mcp-selftest.mjs` 回归通过。
- 对真实金库只读核对 35 条：31 条默认即可取到（含 2 条 SSH 私钥自动取 `private`、多库条目自动取 `login_server_pw`），其余 4 条本身没有任何机密值（纯备注/账号提示类），报错会列出字段与空值状态；字段目录不含任何机密值。

## 0.5.2 — 写凭据时随时核对密码与手工加字段

### 新增
1. `lib/client.js` 新增共用 `SecretInput` 组件：密码框默认掩码，点「👁」看明文、再点「🙈」隐藏；覆盖会话引导卡、面板新建/编辑表单、换密钥保护方式 / 强化锁定 / 单条分享 / 加密备份 / 解锁等所有密码输入。
2. 会话引导卡新增「＋ 手工加输入框」：可现场追加任意字段的名称与内容，点「🔓」标机密、点「🔒 / 🙈」逐行核对、点「×」删除；保存时由 `lib/guide.js` 的 `submitGuide` 合并 `draft.fields` 与 `body.fields`，同名 key 以主人填写为准，一起加密入库。
3. 新建/编辑表单：机密行头新增逐行「👁 / 🙈」，`cv-rowsHead` 新增整表「👁 显示密码 / 🙈 隐藏密码」，字段区新增「＋ 手工加一行」直接追加空白自定义行。
4. `test/cdp35.mjs` 真浏览器验收：引导卡密码显隐、手工字段标机密并核对后入库、编辑表单显隐与手工行、主密码弹窗眼睛开关全部通过；`cdp32.mjs` / `cdp33.mjs` 回归通过。

## 0.5.1 — 随机密码默认只含字母+数字（特殊符号改为可选），避免应用提示「非法字符」

### 问题
旧版随机密码（表单密码生成器、会话引导卡「🎲 随机生成」、AI `autoPassword` 自动生成）固定带 `!@#$%^&*-_=+?` 里的特殊符号，不少网站/应用把这些字符判为「非法字符」直接拒绝。

### 新增
1. `lib/store.js` 的 `generatePassword()` 增加 `charset` 参数：`'alnum'`（默认，大小写字母 + 数字）与 `'symbols'`（额外含 `!@#$%^&*-_=+?`）；旧的 `symbols: true/false` 仍兼容。无论哪种字符集，仍然保证至少各有一个小写、大写、数字（及符号，若启用），长度默认 20，系统 `crypto.randomInt` 安全随机并洗牌。
2. 会话引导卡（`lib/client.js` GuideDock）：「🎲 随机生成」默认生成 20 位仅字母+数字强密码；下方新增「含符号（部分应用不支持）」勾选项，默认不勾，目标应用明确要求特殊字符时勾上再点随机生成。`autoPassword` 引导申请默认也按字母+数字生成。
3. 凭据面板的新建/编辑表单密码生成器（`renderGenerator`）：默认不再勾选「符号」，并显示说明「默认只用大小写字母和数字…应用明确要求特殊字符时再勾选『符号』」。
4. 会话工具 `vault_guide / vault_save / vault_update` 新增可选参数 `passwordCharset`（`'alnum'` 默认 / `'symbols'`），`autoPassword: true` 时控制 AI 让金库自动生成的密码字符集；`vault_guide` 未放权时由主人在卡片上决定（勾选含符号再提交，或在卡片点随机生成）。外部 MCP 接入与宿主会话工具同源，自动生效。
5. `lib/guide.js`：`AUTO_PASSWORD_OPTIONS` 默认 `symbols: false`；`buildGuideDraft()` 输出 `passwordCharset`（默认 `'alnum'`）；`submitGuide()` 接受请求体里的 `passwordCharset`（只认 `'alnum'` / `'symbols'`）。`lib/mcp.js` 的外部 Agent 说明同步更新。

### 测试
- `test/selftest.mjs`：默认生成断言为纯字母数字且含大小写/数字，另测 `charset: 'symbols'` 与旧 `symbols: true` 均带特殊符号。
- `test/tools-selftest.mjs`：默认 `autoPassword` 密码为 20 位字母数字；放权下 `passwordCharset: 'symbols'` 的 `vault_guide / vault_save` 带符号；未放权时卡片默认 `alnum`，提交 `passwordCharset:'symbols'` 生成带符号密码。
- `test/cdp33.mjs`：真浏览器验证卡片默认随机生成纯字母数字、默认「含符号」未勾选；勾选后重新生成才带特殊符号且保存入库一致；`autoPassword` 留空保存默认无特殊符号。
- 真实库未在测试中读写。

## 0.5.0 — 外部 Agent 接入（MCP）：Codex 等支持 MCP 的客户端可以调用同一个凭据库

### 新增
1. `lib/mcp.js`：在本机 DSH 的 webServer 上挂独立路由 `/api/credential-vault-mcp`（MCP Streamable HTTP / JSON-RPC 2.0，只支持 POST 与 DELETE；GET 的 SSE 返回 405）。协议版本按 `2025-06-18 / 2025-03-26 / 2024-11-05` 协商，支持 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`。工具清单复用 `registerVaultTools` 的同一套定义，暴露与宿主会话完全相同的九个 `vault_*` 工具。
2. 外部接入配置保存在当前库目录的 `mcp.json`（`version / enabled / token / origin / createdAt / updatedAt`，仅本机用户可读，原子写）：首次启用随机生成 32 字节（base64url）令牌；停用时保留令牌，重新启用沿用；「重新生成令牌」立即让旧令牌失效。请求可用 `Authorization: Bearer <令牌>` 或 `?token=` 鉴权；未启用返回 403，缺/错令牌返回 401，方法或路径不符返回 405。文件只在需要时创建，不含任何凭据。
3. 设置弹窗新增「外部 Agent 接入（MCP）」区块：显示 `○ 未启用 / ● 已启用` 与令牌尾号 4 位；按钮有「启用外部接入」「停用」「重新生成令牌」「复制通用 JSON 配置」「一键写入 Codex 配置」。完整令牌不显示在面板、对话或工具结果里，只经剪贴板（30 秒后清除）或写入客户端配置文件。
4. 「一键写入 Codex 配置」在 `~/.codex/config.toml` 中 upsert `[mcp_servers.credential_vault]` 节（`url` 指向当前端口并带令牌），不动其余内容、不重复追加；原文件存在时先备份为带时间戳的 `config.toml.bak-*`。路径可用环境变量 `CREDENTIAL_VAULT_CODEX_CONFIG` 覆盖（测试用），须先启用接入。
5. 外部请求带来源标签：`lib/pending.js` / `lib/guide.js` 借助 AsyncLocalStorage 记录 `clientInfo.name`（如 `codex`），会话引导卡显示「外部 Agent 需要一个凭据」与「来源：外部 Agent（…）」；授权弹窗标题为「外部 Agent 请求保存凭据」（按 kind 区分保存/修改/删除）并加「来源」行，拒绝提示为「已拒绝外部 Agent 的请求，凭据库未发生变更」。
6. 安全边界与宿主会话一致：读取只回掩码；密码只经 `vault_copy` 投进系统剪贴板；`vault_save / vault_update / vault_delete / vault_field` 仍需主人在会话页授权弹窗点「允许」；会话放权打开时 `autoPassword: true` 的 `vault_save / vault_update / vault_guide` 由金库直接生成 20 位强密码加密入库，明文不回给 Agent；「只许人看」条目照样拒绝复制/改删。

### 验收
- `test/selftest.mjs`、`test/tools-selftest.mjs`、`test/mcp-selftest.mjs` 全部通过（含无令牌/错误令牌/停用/旧令牌、协议协商、九个工具的列表与调用、外部来源标签、放权前后 `autoPassword`、Codex 配置写入/备份/替换）。
- 隔离实例真浏览器 `test/cdp35.mjs` 全部通过：设置区块初始未启用 → 启用后显示尾号与按钮组、DOM 无完整令牌、`mcp.json` 落盘 → 真实 MCP 握手与调用 → 复制配置 → 写入隔离 Codex 配置 → 轮换令牌旧令牌 401 → 停用 403、再启用恢复 → 外部 Agent 发起 `vault_guide` 弹引导卡并保存入库 → 外部 Agent 发起 `vault_save` 弹授权弹窗并拒绝。
- 回归 `test/cdp32.mjs`、`test/cdp33.mjs`、`test/cdp34.mjs` 全部通过。截图 `docs/v050-mcp-settings-off.png`、`docs/v050-mcp-settings-on.png`、`docs/v050-guide-external.png`、`docs/v050-auth-external.png`。schema 仍为 3。

## 0.4.2 — 会话里的授权弹窗：AI 操作凭据时主人当场看得见、点得到

### 问题
AI 调 `vault_save / vault_update / vault_delete / vault_field` 时，确认框原本只在「凭据管理」面板里渲染；
主人在会话页看不到请求，AI 干等 5 分钟超时，看起来像卡死。

### 改法
1. `conversation.input.dock` 新增 `AuthDock`（id `credential-vault-auth`，order 5，排在引导卡之前）：挂载即轮询 pending，
   有请求时在会话页弹出全屏授权窗口（`role=alertdialog`、`aria-modal=true`），无需打开凭据管理面板。
2. 标题/按钮按 kind 区分：save「会话请求保存凭据 / 允许写入」、update「会话请求修改凭据 / 允许修改」、
   field「会话请求修改凭据字段 / 允许修改」（同时修正面板原先把 field 当保存的问题）、delete「会话请求删除凭据 / 允许删除」；
   窗口展示「名称」「摘要」与「AI 正在等你的回应 · 剩余 mm:ss」实时倒计时（`lib/pending.js` 摘要新增 `expiresAt`）。
3. 多条请求排队时显示「另有 N 条请求排队…」，处理完一条后自动弹出下一条；按钮防连点；结果经 decide 回传 AI，
   提示「已拒绝，凭据库未发生变更」/「已允许写入…会话 AI 已继续操作」；过期请求提示已失效并继续下一条。
4. 面板已打开（DOM 有 `.cv-root`）时 AuthDock 自动让位，由面板自己的确认框接管，不重复弹。
5. `lib/server.js` 的 devPending 允许 `kind='field'`。

### 验收
`selftest.mjs`、`tools-selftest.mjs` 通过；`test/cdp34.mjs` 在隔离实例真浏览器全部通过（无面板弹窗/语义/文案/倒计时递减/拒绝库不变/允许落库/排队/小屏/面板接管）；
回归 `test/cdp32.mjs`、`test/cdp33.mjs`。截图 `docs/v042-auth-update.png`、`docs/v042-auth-queue.png`、`docs/v042-auth-small.png`。schema 仍为 3。

## 0.4.1 — 随机密码按钮 + 会话放权：AI 也能让金库自动生成强密码

### 要解决的问题
主人不想自己一个个想密码：在会话引导卡里输入密码时，希望能一键让金库随机生成一个强密码直接填进去；
而当主人把权限交给 AI（会话放权）时，AI 申请的新凭据或要改的密码也应由金库随机生成、直接加密入库，
而不是让 AI 编一个弱密码、或者主人每次手动点确认。

### 改法
1. **引导卡上的「🎲 随机生成」按钮**（`lib/client.js` GuideDock）：密码框改为「掩码输入框 + 按钮」一行（`.cv-guidePwdRow`）。
   点按钮调 Host 现有 `generate`（系统安全随机数，20 位，含大小写、数字、符号），把结果直接填进密码框；
   框仍是 `type=password` 掩码显示，可以连续点换到满意，也可以手动改；点「保存到凭据库」才真正落库。
   生成的值只活在当前页面的 React 状态里，不进会话、不进工具结果、不写日志。
2. **自动生成通道 `autoPassword`**：`vault_guide / vault_save / vault_update` 新增可选布尔参数 `autoPassword`；
   金库用统一常量 `AUTO_PASSWORD_OPTIONS = { length: 20, upper: true, digits: true, symbols: true }` 调用 `generatePassword()` 生成密码，
   模型的参数里不再需要（也会被忽略）密码值。工具结果新增 `generated: true`，明文仍只在库里。
   - `vault_guide`：草稿带 `autoPassword` 时，附加行里的 `password/username` 会被过滤（由模板统一播种，密码由金库填）；
     引导卡显示「本次会话申请由金库自动生成随机强密码：密码框留空直接点保存即可；也可以自己填，或点随机生成换一个」。
     主人留空保存 → 提交时金库生成密码并入库（`generated: true`）；主人自己填了（或点了随机生成）→ 以主人填的为准。
   - `vault_save / vault_update` 带 `autoPassword: true`：忽略调用方给的密码与密码行，由金库生成后写入。
3. **设置 → 会话放权开关**（`agentDelegate`，默认 `false`，落盘在库的 `config.json`）：
   设置弹窗新增「会话放权」一节：「允许 AI 自动随机生成密码并直接入库」。
   关闭时，带 `autoPassword` 的请求和普通写入一样要主人在面板点允许（或引导卡点保存）；
   打开后，只有带 `autoPassword: true` 的 `vault_guide / vault_save / vault_update` 可以跳过逐次确认，
   由金库直接生成 20 位强密码加密入库；**普通写入（包括 AI 自己给的密码）仍每次弹确认**，明文始终不返回给 AI。
   审计记录区分 `delegated-auto-password` / `confirmed-auto-password` / `guide-save auto-generated` 等。
   开关随时可关，不影响已存的凭据。

### 验收
`node test/selftest.mjs` 全绿（新增「会话放权默认关、开了落盘、只认布尔 true、可随时关」）；
`node test/tools-selftest.mjs` 全绿（第 8.8 段：未放权时引导卡/保存/改密的自动生成都要确认或主人保存；
放权后三者直接生成强密码入库、结果不含明文；放权下普通写入与不带 autoPassword 的引导仍要确认）；
`test/cdp33.mjs`（隔离第二实例 4788 + headless Edge）全部通过：
「🎲 随机生成」填进 20 位强密码且仍是掩码、再点换新值、保存入库等于该值；`autoPassword` 引导卡出现说明、留空保存后入库是强密码；
设置弹窗出现「会话放权」开关并保存后接口读回 true/false。
回归 `test/cdp32.mjs`（0.4.0 引导卡）全部通过。
截图：`docs/v041-guide-roll.png`、`docs/v041-settings-delegate.png`。schema 仍为 3，老库无需迁移（`agentDelegate` 缺省即 false）。

## 0.4.0 — 会话引导卡：主人只填密码，其余信息会话备好

### 要解决的问题
会话里缺某个网站的密码时，之前只能让主人把密码贴在聊天里再用 `vault_save` 存——
密码会进会话记录、工具参数和摘要，等于白加密了。主人要的是：会话需要凭据时弹一张引导卡，
主人只管输密码点一下保存，AI 负责把标题、类型、地址、账号、分组、备注等其余信息预填好，
密码从输入框直接加密进库，**不进对话、不进工具结果**。

### 改法
1. 新模块 `lib/guide.js`：一条「引导请求」只活在进程内存里（不落盘、不写日志），
   带 5 分钟超时（`GUIDE_TIMEOUT_MS = 300000`）。导出 `listGuides / requestGuide / buildGuideDraft /
   submitGuide / cancelGuide / cancelAllGuides`。
   - `buildGuideDraft(store, args)`：用现有类型模板 + 归一化规则，把会话给的 `type / url / username /
     folder / tags / notes / fields` 补齐成保存草稿；不存密码的类型（纯备注等）拒绝引导，提示改用 `vault_save`。
   - `submitGuide(id, draft, store)`：草稿交给 `store.save()`，密码只在这一步从 UI 进来并直接加密落库；
     返回 `{status:'saved', id, title, rev}`，重复提交以 `/已失效/` 拒绝。
2. 会话工具新增第 9 个 `vault_guide`：参数 `title`（必填）/`reason`/`type`/`url`/`username`/`folder`/
   `tags`/`notes`/`fields`；调用后阻塞等主人在卡片上操作，结果只告诉会话 `saved / cancelled / timeout`
   与条目标题、id，**永远拿不到密码**。工具说明与系统提示段都写清：缺凭据时用 `vault_guide`，
   不要让主人把密码贴聊天里，也不要自己在 `vault_save` 里填密码。
3. Host 路由新增 `guideList`（当前挂着哪些引导卡）、`guideSubmit`（提交草稿）、`guideCancel`（主人取消）；
   另有只给隔离测试用的 `devGuide`（仅 `DSH_CREDENTIAL_VAULT_DEV=1` 时可用，用于不依赖模型弹出演示卡）。
4. 客户端新增 `GuideDock`，注册到 DSH 的 `conversation.input.dock` 插槽
   （id `credential-vault-guide`，order 10）——就在会话输入框上方。每 1.5 秒拉一次 `guideList`，
   有新请求就出现引导卡：标题「这个会话需要一个凭据」、类型徽标、原因、已备好的分组/标签/附加行，
   可改的 名称 / 地址（或主机）/ 账号 / 密码（`type=password`、`autocomplete=new-password`、自动聚焦）/
   备注，以及「取消」「保存到凭据库」和「密码只在你这里加密送进金库，不会出现在会话记录里」的提示。
   保存成功卡片消失并闪一条「已加密存进金库」，5 秒后自动隐去；取消则回给会话 `cancelled`。
5. `store.onLock` 与插件卸载时调用 `cancelAllGuides('cancelled')`，锁定即作废所有挂起请求。

### 两个真机坑
1. 引导卡挂在 `.cv-root` 外面，面板的 CSS 作用不到它 → 裸元素。`GuideDock` 自带一份 `<style>` 与 `.cv-guideWrap`。
2. `.cv-input { width: 100% }` 在无 border-box 时溢出小屏 → box-sizing 选择器扩到 `.cv-guideWrap` 及其后代。

### 验收
`selftest.mjs` 全绿；`tools-selftest.mjs` 全绿（9 个工具，新增第 8.7 段：SSH 草稿预填、列表不含密码、
提交入库后明文只出现在条目里、工具结果不含密码、取消后库不变、重复提交被拒、纯备注类型被拒、锁定时待处理被作废）；
`test/cdp32.mjs`（隔离第二实例 4788 + headless Edge）全部通过：卡片出现在输入框上方、类型/预填/原因/附加行正确、
密码框为空且类型 password、保存后卡消失且条目字段完整且备注是主人改后的版本、取消不动库、900×620 小屏不越界。
真机截图：`docs/v040-guide-card.png`、`docs/v040-guide-filled.png`、`docs/v040-guide-saved.png`、
`docs/v040-guide-idle.png`、`docs/v040-guide-small.png`。schema 不变（仍为 3），老库无需迁移。

## 0.3.0 — 所有字段都可以编辑，不再有「固定」字段

### 问题
账号、密码这两行之前是写死在条目列（`item.username` / `item.password`）上的：
编辑表单里它们单独画成两张 `.cv-frow.fixed` 卡片，只读详情里归到「主要」分区，
名字用模板的 `usernameLabel` / `passwordLabel` 硬套，不能改名、不能换格式、不能调位置、不能删。
其余行却能随便改 —— 同一张表单里两套规则。

### 改法（schema 3）
1. `item.fields[]` 成为唯一定义：账号 / 密码也是一行（`origin: 'main'`，`key` 仍是 `username` / `password`）。
   `item.username` / `item.password` 降级成**镜像列**，每次归一、改行、迁移后由 `syncMirrors()` 重算，
   继续给 `vault_list` 掩码账号、`health()` / 泄露比对 / `vault_copy` 这些旧接口用。
2. `templateFields()` 把主行（用户名、密码）排在附加行前面；`normalizeField` 认 `origin: 'main'`。
   新建时 `save()` 播种出的初始行就带账号、密码，`raw.username` / `raw.password` 填进对应行。
3. 读老库（`schema < 3`）时一次性把账号 / 密码列**提升成行**：`promoteMainRows()` 按模板补行，
   值是列里的值，次序在前；只改内存，下次保存落盘成 schema 3。回收站条目一起迁。
4. `update()`：传了 `fields` 就以它为准（先清掉镜像列，再由行重算）；只传 `username` / `password`
   列的旧调用（会话工具 `vault_save` / `vault_update`）会被 `setRowValue()` 落到对应的行里 ——
   `vault_update(id, { username })` 改的是那一行，`password` 行被删过则会按模板补一行。
5. 掩码回写保护不变：客户端送回来的 `••••••••` 行保留库里原值。
6. 客户端：
   - 编辑表单删掉 `accountCard` / `passwordCard`，所有行用同一个 `fieldCard`：改名、换格式、🔒、↑ ↓ ×、拖拽。
   - 密码行（`key === 'password'`）旁边保留「✨ 生成」；`applyGenerated()` 直接写那一行的值。
   - 行摘要从「共 N 项 · 固定 2 项 · 模板… · 自定义…」改成「共 N 项 · 模板… · 自定义…」。
   - 换类型时主行保留；称呼没被改过的跟着新模板改名；「↺ 补回模板字段」也能把删掉的账号 / 密码找回来。
   - 只读详情只剩一个「字段」分区，按存储顺序显示所有行（TOTP 仍是虚拟行，不落库）。

### 验证
- `node test/selftest.mjs`：新增「全字段可编辑」段（默认带主行、旧列 → 行、改行不改列、删账号后 username 镜像清空、
  `update` 传列落到行、掩码不写回）与「老库迁移」段（schema 2 → 3 时主行补回、值不变、被删的自定义行不被复活）。
- `node test/tools-selftest.mjs`：八个工具全通过。
- `node test/cdp31.mjs <url>`（真浏览器，隔离库）：5 个模板行都是普通行、无 `.fixed`、无「固定」字样；
  密码行改名 + 换值、端口行 text → multiline、sudo 密码上移、删掉用户名行 → 保存 → 接口读回
  `fields` 顺序 / label / kind / secret 全对、`username` 镜像为 `''`；刷新后删除仍生效；「补回模板字段」只补回缺的「用户名」。

### 真库整理（`tools/tidy-vault-v3.mjs`）
旧版导入器留下的乱账按行模型梳了一遍，只动形状（标签 / 顺序 / secret / kind / origin / 类型别名 / 空占位行），
非空的值一个没动：写前手工备份 `backups/manual-pre-tidy-*.enc`，写后重读核对「标题 / 地址 / 备注 / OTP 不变、
非空值多重集一个不少、镜像列一致」通过，`vault rev 1093 → 1120`。
- 类型别名归一：`cloud-ssh` server→ssh、`ikuai` web→login、`yzxhome-workbuddy` api→apikey；两条没有账号密码的占位记录改成 note。
- 游戏账号 admin / testuser / gmuser：原文的「账号」列（被导入器漏掉、成了标题）补回 `username` 行；角色、说明两行改好标签。
- RO2026 数据库：21 行统一成「库 · 列」标签（登录服 / IP 封禁库 / 角色服 / 地图服 × 地址 / 端口 / 账号 / 密码 / 库名），四个密码行标为机密。
- `deepseek api`：Secret Key 行里的真 Key 归位到「API Key」行并删掉空占位；腾讯云 API Token 去掉「待补」标签。
- SSH：port、sudo 改非机密；`note` 行并进统一的「备注」行并挪到末尾；key 型的 f1/f2 改成 private / public 多行字段（私钥机密、公钥明文）。
- Lucky OpenToken：service / scope 是接口说明与权限范围，改非机密；workbuddy 的 LoginURL 改 url 类型；openwrt 归入「家庭网络」分组；删掉所有空占位行。

## 0.2.5 — 解锁一次之后不再自己锁回去

### 问题
默认配置里 `autoLockMinutes: 10`：面板解锁后只要主人 10 分钟没点面板，
空闲守护就会 `lock('idle')`。此后所有会话工具（`vault_list` / `vault_copy` /
`vault_otp` / `vault_save` / `vault_update` / `vault_delete` / `vault_field`）
首行就是 `if (store.state !== 'unlocked') throw ...`，于是长任务跑到一半突然
「凭据库已锁定」，而且没有任何自动恢复路径 —— 只能人工回面板再点一次。

### 改法
1. `autoLockMinutes` 默认值 `10` → `0`（0 = 不自动锁，解锁一次就一直可用）。
2. `config.json` 的 `schema` 1 → 2，`loadConfig()` 做一次性迁移：只有「还留着
   旧默认 10」的库会被改成 0 并写回磁盘；主人自己填过的分钟数原样保留。
3. 新增 `VaultStore.ensureUnlocked()`：工具调用前调用。已解锁就直接用；
   未解锁时**本机密钥模式静默重读**（密钥本来就在盘上，同账户任何进程随时能解，
   静默重读不降低任何安全性），**主密码模式仍抛 `PASSPHRASE_REQUIRED` 要求人工输入**。
4. `lib/tools.js` 八个工具的解锁守卫全部从「抛错」改成 `await store.ensureUnlocked()`。
5. 设置面板的空闲锁定说明改写：写明「默认 0 = 不自动锁」。

### 为什么不直接静默解开主密码模式的库
主密码模式的全部价值就是「密钥不在盘上」。能自己解开就等于把主密码降级成一个
摆设，所以那一档坚持要人输；两档行为差异在 README 安全段被写清楚。

### 验证
- `test/selftest.mjs` 新增一段：默认 0 分钟、空闲 999 分钟不锁、`lock('idle')` 后
  `ensureUnlocked()` 能回来且数据完好、主密码模式抛 `PASSPHRASE_REQUIRED` 且保持
  locked、`schema:1 + autoLockMinutes:10` 的旧库迁成 0、`autoLockMinutes:45` 不被覆盖。
- `test/tools-selftest.mjs` 第 9 段重写：本机密钥模式锁上后 `vault_list` 仍能跑通并
  使库回到 unlocked；主密码模式锁上后所有工具报「主密码」且不产生待确认请求。

## 0.2.4 — 「体检」改名安全核对 + 设置面板 + 泄露比对

### 改名
「🩺 体检」这个说法像医学检查，跟凭据卫生没关系。全面改成：

| 旧 | 新 |
| --- | --- |
| 体检（顶栏/命令面板） | 安全核对 |
| 体检得分 | 安全评分 N / 100 |
| 去修 | 去处理 |
| 没有发现问题 ✅ | 无需处理 ✅ |

页面副标也写清口径：`共 N 条 · 回收站 N 条 · 评分只看本机静态项`——评分不掺在线比对结果，
两者是两件事，混在一句话里会让人以为「没泄露就等于分高」。

### 设置面板（新增）
顶栏「⚙ 设置」+ 命令面板「⚙ 设置」都可打开，弹窗宽档 `w-lg`，保存后**不关窗**（方便连着调几项）。

| 项 | 范围 | 默认 |
| --- | --- | --- |
| 自动锁定 | 0–240 分钟，0 = 不锁 | 10（0.2.5 起改为 **0**） |
| 剪贴板清除 | 5–600 秒 | 30 |
| 明文显示 | 3–300 秒 | 20 |
| 备份保留 | 1–200 份 | 20 |
| 允许查询在线泄露库 | 开/关 | **关** |
| 本地泄露库路径 | 文件路径 | 空 |
| 代理 | `http://host:port` | 空（直连） |

数值越界一律夹到区间内而不是报错（`saveSettings` 里的 `clamp`），未知字段直接丢弃——
前端多传一个键不该让整次保存失败。写入 `config.json`（明文，不含机密）并记一条 `settings` 审计。

### 泄露比对（新增 `lib/breach.js`）
两档来源，都在「安全核对」页的下半块：

1. **在线源**（k-匿名）：只把每个密码的 SHA-1 前 5 位十六进制发给 `api.pwnedpasswords.com`，
   带 `Add-Padding: true`，拿回同前缀下的全部后缀与出现次数，本地比对。10 分钟内存缓存，
   同一前缀只发一次请求。
2. **本地泄露库**：设置里填一个文本文件，一行一条，支持 40 位 SHA-1 / 5 位前缀 / 明文三种写法。
   流式按行读，不整文件进内存。

**不出本机的**：明文、完整 SHA-1、哈希后缀、条目名称。比对结果只有「哪一条、命中几次、来自哪个源」，
这些进审计但不含任何密码材料；`breachCheck()` 的返回值里做了断言级的保证——
`entry.plain` 在比对完成后立刻置 null。

### 修掉的一个真 bug（`parseCorpusLine`）
本地库解析原来按 `split(/[,;\t|]/)[0]` 取第一列，于是 pwned 风格的 `HASH:4321` 整行被当成
**明文密码**收进 `plains`——那条哈希永远不命中，而一条真·明文恰好等于那串哈希时又会误命中。
改成有优先级的判定：整行 40 位哈希 → 整行 5 位前缀 → 冒号左边是 40 位 → 冒号左边是 5 位 →
其它分隔符第一列是 40 位 → 最后才当明文。**明文里可能有冒号，只有冒号左边本身是十六进制哈希时才算 `hash:count`。**

### 测试
- `selftest.mjs` 新增「泄露比对」段：本地库命中、返回值不含明文与完整哈希、换库后结果跟着变、
  本地库缺失只记 `corpusError` 不炸、`saveSettings` 的夹取与未知字段丢弃、锁定后两个接口都 423。
- `cdp29.mjs`（新增真机脚本）：顶栏改名、安全评分页、四个静态分区、泄露比对区块三个按钮、
  只用本地库时命中 2 条且面板无明文无完整哈希、设置弹窗字段齐全、改自动锁定并落盘且不关窗、
  真在线源命中次数、锁定后拒绝。

### 三个 cdp29 的脚本教训
1. **分区断言别数数量**：分区头是 `弱口令 (0)` 这种「标题 + 数量」，全绿时某些节照样渲染，
   但取样时机不同会抓不全。改成按**标题名**断言。
2. **种子数据别互相污染**：第一版让「强口令」和「重复使用」共用一个密码，又把这个密码的哈希写进本地库，
   于是三条全命中、断言集体走偏。对照组必须真的不命中。
3. **`hash:count` 与明文混在一份样本里**才能测出解析优先级——只放明文时那个 bug 一直藏着。

## 0.2.3 — 说明字段全面改成产品口径

0.2.2 清了面板里的大部分口语，但另一半说明文字在**别处**：内置类型的简介（`lib/types.js` 的
`hint`）、后端返回的错误提示（`lib/store.js` / `lib/server.js`）、以及编辑表单里字段块的
标题与摘要。这一版把它们统一成同一套口径，并且改掉三处「说的是行、指的其实是字段」的措辞。
**依旧没有改动任何字段名、API 方法名、数据结构。**

### 界面

- 编辑表单的字段块标题从 `自定义字段` 改成 `字段`，右侧摘要改成
  `共 N 项 · 固定 N 项 · 模板 N 项 · 自定义 N 项` —— 这一块里本来就有账号、密码这种固定字段，
  也叫「自定义」会让人以为它们是自建的。
- 「＋ 添加字段」弹窗标题从 `＋ 添加一行` 改成 `＋ 添加字段`，副标题写清「选择字段格式，或自定义
  名称。添加后可改名、改格式、调整顺序。」
- 空态、占位、tooltip 一并改成书面语：`请先选择条目`、`点击选择`、`可拖至左侧分组`、
  `支持多行文本`、`点击可跳转至该条目`、`模板字段已全部包含`、`拖动可调整顺序`、
  `释放至临时目录，到期自动删除`。
- 类型弹窗里 16 个内置类型的简介全部重写，例如
  `一个网址配一套账号密码，最通用` → `单站点账号密码，覆盖绝大多数网站登录`，
  `不放密码，只记事` → `不含账号密码，仅记录文字信息`。

### 后端提示

- `这个库用主密码保护：请先在面板里输入主密码` → `该凭据库受主密码保护，请先在面板中输入主密码`
- `主密码不对，这个库解不开` → `主密码不正确，无法解开该凭据库`
- `金库已锁定，请在面板点击解锁` → `凭据库已锁定，请在面板中解锁`
- `这个库被另一个进程改过（…）。已拒绝覆盖——请先点「锁定」再解锁，重新读盘`
  → `该凭据库已被其他进程修改（磁盘版本 N，当前版本 M）。已拒绝写入；请先「锁定」再解锁以重新读取`
- `这是内置类型，删不掉；不想要的话换个类型就行` → `内置类型不可删除；如需更换可改用其他类型`
- `选中的条目都不在了，先刷新一下` → `选中的条目已不存在，请刷新后重试`
- `文件超过 512 KB，放进金库不合适` → `文件超过 512 KB，不支持纳入凭据库`
- `这条没有挂文件` → `该条目没有挂载文件`；`回收站里没有这一条` → `回收站中不存在该条目`
- 服务端：`只接受 POST` → `仅支持 POST 请求`、`拒绝跨站请求` → `已拒绝跨站请求`、
  `这条没有可复制的值` → `该条目没有可复制的内容`、`这条请求已经不在了（可能已超时）`
  → `该请求已失效（可能已超时）`。

### 测试

- `test/selftest.mjs:167` 的冲突断言从只认「另一个进程」放宽成 `/(其他|另一个)进程/`，
  因为文案已改成「其他进程」。
- `test/shot-022.mjs`（新增，只截不测）一次出 7 张图：概览、只读详情、编辑表单、添加字段、
  类型弹窗、锁定强度、批量。它顺带修掉了两个 CDP 静默失败的坑（挑错标签页、`evaluate` 少了 `return`）。
- `node test/selftest.mjs` → `全部自测通过 ✅`；`node test/tools-selftest.mjs` → `会话工具自测通过 ✅`。

## 0.2.2 — 说明文案改成产品口径

界面上的解释性文字原来偏口语（「只看不改」「再想想」「就加上」「用这个」），
这一版把 200 余处说明按产品文档的口径重写，同时修掉一处「换类型不补字段」的真问题。
**没有改动任何字段名、API 方法名或数据结构**，老条目、老备份、老分享包都不受影响。

### 用词统一

- 一律叫「字段」，不再混用「行」：`＋ 添加字段`、`↺ 补回模板字段`、`模板 N 项 · 自定义 M 项`。
- 只读详情顶部改成：「只读视图，共 N 个字段。修改请点击右上「✏️ 编辑」，保存后生效。」
- 分区名：`主要`（账号、密码与一次性验证码）/ `模板字段`（来自「X」）/ `自定义字段`（仅属于本条凭据）/ `备注` / `分组与权限`。
- 确认类按钮去掉哄劝语气：`确认移动` / `确认添加` / `确认移除` / `确认导出`；
  冲突弹窗改成 `放弃本地修改，载入磁盘版本` / `覆盖磁盘版本` / `稍后处理` / `重新加载`。
- 锁定弹窗标题 `🔒 选择锁定强度`，两个选项 `仅锁定界面` / `设置主密码并锁定`，
  正文如实写明两种锁各自挡得住谁；保护方式弹窗标题 `🔐 更换密钥保护方式`。
- 会话请求框标题 `会话请求保存凭据 / 修改凭据 / 删除凭据`，排队数写 `另有 N 条请求排队`。
- 提示语统一成书面语：`已移动至「X」`、`已设为仅本人可见`、`已释放 X 至 <路径>，N 秒后自动删除`、`共 N 条`、`条未找到`。

### 修掉的问题

- **换类型不补字段**（面板侧真 bug）：在编辑表单里把类型从「网站登录」换成「服务器 SSH」时，
  以前只改 `type` 字段，SSH 模板自带的「端口 / sudo 密码 / 私钥位置」不会出现，得手动一行行加。
  现在换类型会：收走旧模板里**空着**的行 → 补上新模板缺的行 → **填过值的行和自定义行一律留着**。
  这样换类型既不丢已填内容，也不会把一堆空行带进新条目。
- 测试脚本跟着文案一起改（`test/cdp21`/`cdp22`/`cdp24`/`cdp25`/`cdp26`/`cdp27`/`cdp28`），
  并给 `cdp26` 补了「重置演示数据」段 —— 它也学会自己造出断言需要的那几条，不再依赖上一条脚本的残留状态。

### 验证

- `node test/selftest.mjs` → `全部自测通过 ✅`（文件型凭据 / 分享导出 / 类型模板 / 行模型 / 硬锁 / 多库六段全绿）。
- `node test/tools-selftest.mjs` → `会话工具自测通过 ✅`（8 个工具）。
- 真机（第二实例 + headless Edge）：`cdp21` 生成器位置、`cdp22` 批量/命令面板/拖拽/otpauth/挂文件/单条分享、
  `cdp24` 18 个弹窗 0 溢出（含 900×620 小窗）、`cdp25` 类型模板、`cdp26` 只读详情、`cdp27` 行模型、`cdp28` 锁定对话框 —— 全部通过。

## 0.2.1 — 「锁定」真的锁上了

以前点锁定，只是把面板里的明文从内存抹掉：库还是免输密码模式，钥匙在 `kek.dpapi` 里躺着，
**同一台电脑上的其他程序（另一个 dsh 实例、`cv` 命令行、随手写的脚本）照样解得开**。
这一版把这件事挑明，并给出真正锁得住的锁法。

### 锁上之前先问一句

- 免输密码的库点「锁定」，先弹「锁上之前，先定锁多硬」：
  - **设主密码并锁上**：整库重封成主密码信封，`kek.dpapi` 从磁盘删掉，然后清内存。
    之后重启 dsh、开 `cv`、写脚本直连 `vault.enc`，都得先交出主密码。
  - **只锁界面**：仍然只清本进程内存，弹窗里如实写明「别的程序仍能解开它」。
- 主密码至少 10 位；两次输入不一致会被拦下。已经用主密码保护的库，点锁定直接走硬锁。
- 锁屏那张卡会写明「这个库用主密码保护，输入主密码才能打开」，不再让人以为「锁了就是安全的」。

### 顺手堵掉的第二个洞

- 锁着的时候 `switchVault` / `createVault` 会被拒绝（`VAULT_LOCKED`）。以前这两个操作会重新走
  `init()`，等于绕开锁把另一个库解出来。
- 守卫加在 `VaultStore` 层（`switchTo` / `createVault` 开头 `requireUnlocked()`），
  面板、命令行、会话工具都拦得到。

### 验证

- `node test/selftest.mjs` 新增「硬锁」段：短口令被拒 → 硬锁后 `kek.dpapi` 不存在、信封变 `passphrase`
  → 另起一个 `VaultStore` 必须是 `locked`、错口令 `BAD_PASSPHRASE`、锁着时换库被拒。
- `node test/probe-lock2.mjs <token>`（第二实例）：拿真 HTTP 走一遍，并打印旧行为的洞作对照 ——
  「另一个进程仍能自动解锁 → READABLE」，硬锁后同样的探针变成 `locked`。
- `node test/cdp28.mjs`：面板上点锁定 → 弹窗两个密码框、短密码/不一致都拦、锁上后另一个进程打不开、
  输主密码能解开；截图 `docs/b8-lock-dialog.png`、`docs/b8-locked-screen.png`。

## 0.2.0 — 每个数据行都是自己的

这一版动的是「显示太乱」的根子：以前一行数据长什么样，是由「凭据类型」的模板定死的，模板里没有的东西只能塞进备注；
现在每一行都是一张卡片，名字、格式、是不是机密、排第几，都能单独改，也能随时加一行、删一行。

### 数据层（schema 2）

- 条目的 `fields[]` 现在自己带 `label`（这一行叫什么）、`kind`（怎么显示：一行字 / 多行 / 网址 / 邮箱 / 日期 / 开关 / 文件）、
  `secret`（要不要打码）、`origin`（`type` = 类型模板给的，`custom` = 自己加的）。
- 老库打开时自动升级：缺的字段按类型模板补齐，只改内存，下一次保存才落盘，不动原文件。
- 会话工具只写标题 + 账号 + 密码时，模板该有的行会自动播种，不会出现「表单是空的」。
- 新增 `mutateFields()`：加行 / 改行 / 删行 / 排序一次落盘，返回只给 key，**不回传行内容**，免得明文经 HTTP 回显。
- 面板拿到的是打码值：没动的那一行保存时保留库里原值，不会把 `••••••••` 写进去。
- 行编辑同样走条目级乐观锁（`REV_CONFLICT`）。

### 面板

- 编辑表单：固定字段（账号 / 密码）和自定义行用同一种卡片；卡片上能改名、换显示格式、切换机密、`↑ ↓` 或拖拽排序、`×` 删掉。
- 「＋ 添加一行」先问这一行是干什么的：八种常见形状点一下就好，也可以自己起名。
- 「↺ 补回模板行」把类型模板里该有、但现在没了的行加回来。
- 只读详情按「主要 / 模板行 / 自己加的 / 备注 / 归置」分区，行内按钮只在鼠标移上去时出现。
- 行数说明分来源显示（「模板 2 行 · 自己加 1 行」），名字输入退成次要样式，值输入才是主角。

### 会话工具

- 新增 `vault_field`：让会话逐行加 / 改 / 删 / 排序，写之前照样要点确认。
- `vault_save` 的 `fields` 支持带 `label` 和 `kind`。

### 工程

- 版本号 0.1.0 → 0.2.0，`package.json` 的 `files` 补上 `lib/types.js`。
- 自测新增「行模型」一段；会话工具自测补 `vault_field`（工具数 7 → 8）。
- 真机脚本 `test/cdp27.mjs`：加行 / 改名 / 换类型 / 排序 / 删行 / 补回模板行，全部对着真浏览器跑。

## 0.1.0 — 第一版

- 本地加密金库（AES-256-GCM 单文件信封，密钥被 Windows DPAPI 包裹），面板在侧栏「凭据管理」。
- 条目增删改查、分组 / 标签 / 搜索 / 收藏、复制走宿主剪贴板、TOTP、密码生成器、体检、审计、回收站、备份轮转。
- 导出 / 导入整库（口令 ≥10 位）、单条分享、文件型凭据、多库、`cv` 命令行。
- 16 个内置凭据类型 + 自定义类型；只读详情 + 「✏️ 编辑」表单。
- 会话工具：`vault_list` / `vault_use` / `vault_copy` / `vault_save` / `vault_update` / `vault_delete` / `vault_otp` / `vault_types`。
