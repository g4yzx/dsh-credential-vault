# 凭据管理 · dsh-credential-vault

给 DeepSeek Harness 用的本地加密凭据库：可视化面板管理网站、服务器、API 的账号密码，会话需要时按需投递，明文不进对话、不落日志。

> [交互 Demo（虚构示例数据）](docs/index.html) · [在线试用](https://g4yzx.github.io/dsh-credential-vault/) — 不用安装就能点一遍面板、授权弹窗、引导卡和设置。

## 安装

在 DSH 插件市场搜索「凭据管理」点安装，或用命令行：

```bash
dsh plugin --profile desktop add dsh-credential-vault
```

安装后在侧栏点「🔑 凭据管理」打开面板。首次使用会自动在「我的文档\password」下建库。

## 能做什么

- **傻瓜化点击操作**：列表 → 只读详情 → 点「编辑」改字段；搜索、分组、类型、标签、收藏、Ctrl+K 命令面板。
- **实时编辑保存**：表单按字段卡片编辑，可加行、改名、换显示类型、标机密、调顺序，点保存即加密落盘。
- **按需给会话用**：密码只投递到系统剪贴板（默认 30 秒清空），「显示」20 秒自动重打码；写入/删除要主人点「允许」，拒绝或超时库不变。
- **加密与迁移**：AES-256-GCM 加密，本机 DPAPI 或主密码保护；支持备份、回收站、导入导出、多库切换与单条分享。
- **会话与外部 Agent**：内置 9 个 `vault_*` 工具，可开会话放权与外部 MCP 接入，供其他会话或 Codex 等 Agent 共用同一个库。

<details>
<summary>面板怎么点（折叠）</summary>

| 想做的事 | 点哪里 |
| --- | --- |
| 新建 / 改一条 | 顶栏「＋ 新建」／详情右上「✏️ 编辑」→ 改完点「保存」 |
| 复制密码或验证码 | 字段右侧「复制」；「显示」20 秒后自动打码 |
| 禁止会话读取某条 | 详情「会话可用」→「改为只许人看」 |
| 生成强密码 | 编辑表单里点「🎲 随机生成」，默认 20 位字母+数字 |
| 找东西 | 顶栏搜索框，或 `Ctrl+K` 命令面板 |
| 设置 / 锁定 / 备份 | 顶栏「⚙ 设置」/「🔒 锁定」/「🗂 备份」 |

详情页所有字段只读，不会因误点直接改动条目。

</details>

<details>
<summary>会话怎么读凭据（折叠）</summary>

会话工具只有名称、掩码与摘要可见，密码明文只进系统剪贴板：

| 工具 | 用途 |
| --- | --- |
| `vault_list` | 按标题 / 账号 / 标签 / 备注找条目（返回掩码） |
| `vault_copy` | 把指定字段投进剪贴板，返回长度与过期秒数 |
| `vault_otp` | 取当前 TOTP 验证码 |
| `vault_types` | 查凭据类型模板与字段名 |
| `vault_guide` | 缺凭据时弹「凭据引导」卡，主人只填密码 |
| `vault_save` / `vault_update` / `vault_delete` / `vault_field` | 新建 / 修改 / 删进回收站 / 字段行编辑，均需主人点「允许」 |

- **授权弹窗**：显示名称、改动摘要与 5 分钟倒计时，不含明文密码；只有点「允许」才写入。
- **会话放权**：默认关闭；打开后仅允许 AI 自动生成随机密码并直接入库（明文不回给 AI），普通含密码的修改仍需授权。
- **外部 Agent（MCP）**：设置里一键开启并「一键写入 Codex 配置」，令牌等同本机库权限，不要贴到聊天里。

</details>

<details>
<summary>安全与数据（折叠）</summary>

- 静态加密：AES-256-GCM；密钥默认交给本机 DPAPI 保管，也可在设置里「换成主密码」（库拷到别的电脑解不开，代价是每次打开面板输一遍）。
- 防泄露：剪贴板只清本插件投递的内容，不动主人自己复制的东西；「显示」自动回打码；审计记录操作时间与条目名，不记明文。
- 备份：每次盘前留一份，默认保留最近 20 份，可一键恢复。
- 安全核对：弱口令、复用、久未更新、未开二次验证；泄露比对只发 SHA-1 前 5 位（k-匿名），明文与完整哈希不出本机。
- 数据位置：`我的文档\password`，可新建或切换多个库。

</details>

<details>
<summary>导入、导出、迁移（折叠）</summary>

- 导入：支持目录扫描（`txt` / `md` / `csv` / `json` / `yaml` / `.env` / SSH config / ini），自动识别类型与字段，重复条目可跳过或覆盖；导入前预览。
- 导出：`.dshvault` 为口令加密的完整归档（迁移到另一台电脑用），`.dshshare` 为单条分享包；另有明文 CSV 仅在主动选择时生成。
- 回收站：删除先进回收站，可恢复，最多保留 50 条。

</details>

<details>
<summary>命令面板与命令行 CLI（折叠）</summary>

`Ctrl+K` 打开命令面板，搜动作直接回车执行。终端也可调用 `cv`：

```bash
cv list                    # 列条目（掩码）
cv copy "示例条目"          # 复制密码到剪贴板
cv otp "示例条目"           # 取验证码
cv export --out backup.dshvault
cv import ./notes          # 扫描目录导入
```

</details>

<details>
<summary>项目结构（折叠）</summary>

```
lib/                  # 插件后端、加密、导入导出、会话工具、MCP 服务
locale/               # 中英文文案
cordis.patch.yml      # DSH 插件清单
icon.svg              # 图标
docs/index.html       # 交互 Demo（虚构数据，单文件）
```

</details>

## 链接

- [更新日志](CHANGELOG.md) · [开源许可](LICENSE) · [署名](NOTICE.md)
- 提交问题或建议：[Issues](https://github.com/g4yzx/dsh-credential-vault/issues)

MIT License · 本地运行，不上传凭据。
