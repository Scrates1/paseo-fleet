<div align="center">
  <h1>Paseo Fleet</h1>
  <p><strong>装一次，管全网 —— 面向 <a href="https://paseo.sh">Paseo</a> 的主控中枢多机同步与可视化配置工作台。</strong></p>
  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="https://scrates1.github.io/paseo-fleet/"><strong>官网与在线体验工作台 ↗</strong></a>
  </p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2563EB?style=flat-square" alt="Apache 2.0 License"></a>
    <a href="https://paseo.sh"><img src="https://img.shields.io/badge/Paseo-%3E%3D0.15.2-6366F1?style=flat-square" alt="Paseo >= 0.15.2"></a>
    <a href="https://github.com/Scrates1/paseo-fleet/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Scrates1/paseo-fleet/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status"></a>
    <img src="https://img.shields.io/badge/Platforms-Linux%20%7C%20Windows%20%7C%20macOS-0F766E?style=flat-square" alt="Linux, Windows, macOS">
  </p>
  <br />
  <a href="https://scrates1.github.io/paseo-fleet/">
    <img src="docs/assets/paseo-fleet-demo.webp" alt="Paseo Fleet 产品演示 — Pure Hub-First E2EE 拓扑、异构模型自动适配、分屏 Markdown 技能编辑与两阶段原子发布" width="100%" />
  </a>
  <p>
    <sub>
      <a href="https://scrates1.github.io/paseo-fleet/#studio">直接在浏览器试用交互式 Studio 工作台</a> ·
      <a href="https://scrates1.github.io/paseo-fleet/#demo">观看 1080p 高清产品演示片</a>
    </sub>
  </p>
</div>

---

在**你自己的单个私有 Git 仓库**中统一维护 Agent 角色（`profiles.json`）、系统提示词指令与复合技能包（`skills/<name>/`）——或通过声明式 `extends` **直接继承上游工程套件**（默认支持 [`Scrates1/paseo-engineering`](https://github.com/Scrates1/paseo-engineering)），未改动项自动跟随上游更新，任意角色与技能随时可按 Copy-on-Write **转为私有覆写**。只需在 **1 台常驻主控中枢机（Hub）** 安装 **Paseo Fleet**，即可经 Paseo E2EE 通道自动向所有 Linux、Windows、macOS 设备（含无外网 Git 权限的公司内网开发机）推送同步——**目标机零插件、零 Git 凭据、零 Deploy Key、零 `chezmoi`、零本机定时任务**。

> [!TIP]
> **原生中英双语界面（`简体中文` & `English`）**：已接入 Paseo 官方 `defineTranslations` / `useTranslation` 多语言 API，工作台、侧边栏、命令面板与设置页自动随 Paseo 客户端语言实时切换。

---

## 为什么选择 Paseo Fleet？

- **装 1 台 Hub，管整个多机车队**：只有一台主控机需要装插件并拥有私有仓库 Git 权限；其余目标机仅需执行 `paseo pair --relay` 配对，由中枢打包 Gzip + SHA-256 校验快照流式直推。
- **声明式上游继承（`extends`）与 Copy-on-Write 私有覆写**：默认可继承 [`paseo-engineering`](https://github.com/Scrates1/paseo-engineering) 的 8 个多 Agent 角色与 4 项工程技能（`paseo-engineering`、`repo-hardening`、`oss-showcase`、`release-engineering`，自动按 Paseo 语言匹配中文或英文版）。未修改项随上游更新自动同步至全机群；编辑或冻结任意角色/技能即自动落盘为**私有覆写**（技能自动完整保留 `scripts/` 与 `references/` 伴生文件），支持一键**隐藏上游项**或**恢复跟随上游**，并内置 `maxDepth = 1` 供应链边界与上游离线缓存兜底。
- **多运行时技能同步（`skill_targets`）**：支持携带 `SKILL.md`、`references/*.md` 与自动赋可执行权限的 `scripts/*.py` / `*.sh` 复合技能包，一次推送同时同步到 **Paseo**（`~/.paseo/skills`）、**Antigravity**（`~/.gemini/config/skills`）、**Codex**（`~/.codex/skills`）和 **`.agents`**（`~/.agents/skills`），绝不误动用户本地自建技能。
- **跨机模型自动探测与无损降级**：不同机器登录的模型厂商或模型列表常不一致。中枢通过原生 RPC 自动探测每台设备可用模型，按同厂商模型族与 `fallbackModels` 自动降级适配（绝不静默跨厂商，缺厂商时提供一键应用推荐本机模型），单机覆写严格留在本地 `$HOME/.paseo-shared/host.json`，不污染共享仓库。
- **桌面 / 移动端全画布双语工作台**：支持角色新建、编辑、冻结为私有、恢复上游、隐藏、一键复制与顺序调整；全高 Markdown 技能编辑器支持桌面端实时分屏预览；通过 Delta-First CAS 乐观锁非强推提交至 Git，一键推送所有在线设备。
- **事务安全，不打断运行中的 Agent**：仅经 `paseo daemon config set/unset` 配合 OS 进程锁修改配置，技能安装至不可变 `releases/<digest>/` 快照目录，支持中断自动恢复（`--recover`）与冲突保护回滚（`--rollback`）。

### 与传统方案对比

| 能力 | 手工逐台复制 | Dotfiles / `chezmoi` + 定时任务 | **Paseo Fleet** |
| :--- | :---: | :---: | :---: |
| 适用无 Git 权限 / 无 Deploy Key 的内网机 | 否 | 否 | **是（E2EE 免 Git 快照直推）** |
| 各机模型不同自动降级且不污染 Git | 否 | 否 | **是（`fallbackModels` + 本地 `host.json`）** |
| 一次同步覆盖 Paseo / Antigravity / Codex / `.agents` | 手动 | 自写脚本 | **原生支持（`skill_targets`）** |
| 桌面与手机端可视化编辑 + CAS 乐观锁发布 | 否 | 否 | **是（全画布工作台）** |
| 原子回滚 & 不可变技能版本（不打断在跑会话） | 否 | 部分 | **是（`pending.json` + `releases/<digest>`）** |

---

## 工作原理

```mermaid
flowchart LR
  REPO["你的私有 Git 配置仓\n(profiles.json + skills/)"]
  HUB["主控中枢机 Hub\n(唯一安装 paseo-fleet\n+ 内置 sync.py 引擎)"]
  UI["任意 Paseo 客户端\n(桌面 / 手机可视化工作台)"]
  T1["Linux / 内网开发机\n(零插件 · 零 Git · 零定时任务)"]
  T2["Windows / macOS 设备\n(零插件 · 零 Git · 零定时任务)"]

  REPO <-->|"镜像拉取 & 非强推 CAS 提交"| HUB
  UI <-->|"强类型 RPC"| HUB
  HUB -->|"E2EE 只读对账 + 压缩快照直推"| T1
  HUB -->|"E2EE 只读对账 + 压缩快照直推"| T2
```

深入技术文档：[架构设计](docs/architecture.md) · [配置与接口规范](docs/interfaces.md) · [插件开发说明](plugin/README.md) · [安全边界](SECURITY.md)

---

## 前置条件

| 角色 | 环境要求 |
| :--- | :--- |
| **主控中枢机 Hub** *（仅安装 **1** 台）* | **Paseo `>= 0.15.2`**、已配置 SSH Key 或 Git Credential Helper 的 **`git`**（禁止在 HTTPS URL 中内嵌账号密码/Token）；若中枢本机也参与同步同样需 **`Python >= 3.10`**。 |
| **受管目标机** *（Linux / Windows / macOS）* | 通过 `paseo pair --relay` 配对的 **Paseo `>= 0.15.2`** + **`Python >= 3.10`**（仅用标准库，无需 `pip`）。Windows 请安装标准 Python（官网或 `winget`），不要使用微软商店 `WindowsApps` 空壳别名。 |

> [!IMPORTANT]
> 仅需在 **一台** 主控中枢机安装 `paseo-fleet`。切勿在多台管理同一批设备的机器上重复安装，以免定时推送互相竞争。

---

## 快速上手（从零开始：继承现成套件 + 自由自定义）

### 第 1 步：在一台主控机（Hub）安装插件

选一台能访问你 Git 仓库的常用电脑作为 Hub，执行：

```sh
paseo plugin install git:https://github.com/Scrates1/paseo-fleet.git:plugin
paseo plugin ls
```

安装后打开 Paseo 客户端（桌面或手机端），点击左下角侧边栏 **「共享配置」**（或命令面板搜索 **`Paseo Fleet`**）。*(后续升级插件可直接复制 **「同步设置」** 内的升级命令，如 Git 安装使用 `paseo plugin update paseo-fleet --ref vX.Y.Z` 或 `paseo plugin update paseo-fleet --yes`。)*

### 第 2 步：一键继承起步（无需手写任何 JSON）

你有两种零门槛起步方式：

- **推荐方式 — 空私有仓库 + 默认继承 [`paseo-engineering`](https://github.com/Scrates1/paseo-engineering)**：
  1. 在 GitHub（`github.com/new`）、GitLab、Gitee 或内网 Git 新建一个**空的私有仓库**（里面什么文件都不用放）。
  2. 在插件 **「同步设置」** 填入该私有仓库地址（`git@...` 或 `https://...`）并保存，然后点击 **「一键初始化配置仓库」**。
  3. 默认已勾选 **「继承 Paseo Engineering（推荐）」**（自动按你的 Paseo 语言匹配中文或英文版），一键即可获得完整的 8 个多 Agent 协作角色与 4 项工程技能（`paseo-engineering`、`repo-hardening`、`oss-showcase`、`release-engineering`，含 `scripts/flow.py` 守门员脚本）。*(纯内网/离线环境也可改选「极简独立起步」或填入内网镜像地址。)*
- **5 秒零仓库试玩**：暂时不想建 Git 仓库？直接在欢迎页点击 **「一键体验 Paseo Engineering（只读）」**，全套 8 个角色与 4 项技能立刻可用（同样支持按电脑单独调整本机模型），等你想改配置或加新角色时再绑定私有仓即可。

### 第 3 步：继承上游的同时，怎么加你自己的自定义配置？

继承上游**绝不等于只能只读用别人的配置**——你的私有仓库就像一层叠加在 `paseo-engineering` 之上的专属定制层：

| 你想做的事 | 在界面怎么操作 | 存在哪里 & 上游更新时会怎样 |
| :--- | :--- | :--- |
| **原样使用继承来的角色 / 技能** | 不用动（标题旁标为 **`上游`**） | 不占你的私有仓；**上游 `paseo-engineering` 更新时你的所有设备自动跟着升级** |
| **新增你自己独有的角色 / 技能** | 直接点 **`+ 添加角色`** 或 **`+ 添加技能`**（标为 **`私有`**） | 存入你自己的私有 Git 仓，与上游角色/技能并存，**上游怎么更新都不会覆盖它** |
| **微调某一个继承来的角色 / 技能** | 点进去直接改提示词、模型或 `SKILL.md` 并保存（自动标为 **`已覆写`**） | 仅把**你改过的这 1 项**存入你的私有仓（技能自动完整保留附属脚本与参考文档）；**其余未改项照常跟上游自动更新**，随时可一键 **`恢复跟随上游`** |
| **屏蔽用不到的某个上游项** | 点进该角色/技能，底部点 **`隐藏此上游项`** | 在私有仓记录隐藏名单，所有设备不再同步该项；列表底部随时可点 **`恢复显示`** |
| **某台电脑没开通默认模型** | 在角色右侧 **「运行在」** 或 **「同步设备」** 为该机单独选模型 | 仅保存在该电脑本地 `~/.paseo-shared/host.json`，**不改 Git 仓库，也不脱离上游更新** |

### 第 4 步：添加并同步其他电脑

1. 在你的其他电脑（Linux / Windows / macOS / 公司内网机，**无需装插件、无需配 Git**）执行：
   ```sh
   paseo pair --relay
   ```
2. 回到主控机的 **「同步设备」→「+ 添加设备」** 粘贴配对链接。设备握手上线后会自动探测可用模型并完成首次同步（后台默认每 **15 分钟**自动巡检一次，可在 `1–1440` 分钟间调整）。
   - *全新空机器首次推送？* 出于工作区安全保护，插件绝不静默打开 `~` 目录；界面会提示点一次 **「初始化目录」** 确认后再完成推送。

<details>
<summary>进阶参考：私有仓库底层的 <code>profiles.json</code> 长什么样？（无需手写，仅供对照）</summary>

当你选择「继承 Paseo Engineering」一键初始化后，你的私有仓库里只有一个极简的 `profiles.json`（无需在仓库里放 `sync.py`，插件已内置同步引擎）：

```json
{
  "version": 1,
  "extends": {
    "repository": "https://github.com/Scrates1/paseo-engineering.git",
    "branch": "main",
    "locale": "zh-CN"
  },
  "enable_paseo_tools": true,
  "profiles": []
}
```

如果后续你在界面新增了私有角色/技能，或覆写了某个上游项，只有这些差异项会写入 `profiles` 数组与 `skills/<name>/SKILL.md`。你也可以完全不使用 `extends`，独立维护完整特性的 `profiles.json`（或参考 [`examples/starter-config/`](examples/starter-config/)）：

```json
{
  "version": 1,
  "enable_paseo_tools": true,
  "append_system_prompt": "处理复杂工程任务时，先读取 {{SKILL_PATH:paseo-engineering}}（全部技能位于 {{SKILLS_DIR}}）。",
  "skill_targets": ["paseo", "antigravity", "codex", "agents"],
  "profiles": [
    {
      "id": "coordinator",
      "name": "总诊·协调官",
      "provider": "codex",
      "model": "gpt-5.4",
      "modeId": "auto-review",
      "thinkingOptionId": "high",
      "fallbackModels": ["gpt-5.3-codex", "gpt-5.2"],
      "notes": "拆分任务、派发子 Agent、回收结果并验证最终交付。"
    }
  ]
}
```

- `append_system_prompt` 支持 `{{SKILL_PATH:<技能名>}}`、`{{SKILL_PATH}}` 与 `{{SKILLS_DIR}}` 占位符，可在 **「Agent 角色」** 页顶部的 **「共享系统提示词」** 卡片中直接查看、1:1 实时预览完整 `<!-- paseo-shared:start/end -->` 生效托管块、在线编辑保存或恢复跟随上游，且在编辑角色或技能时**原样无损保留**。
- `skill_targets` 会将受管技能同时挂载到 `$PASEO_HOME/skills`、`~/.gemini/config/skills`、`~/.codex/skills`、`~/.agents/skills`（POSIX 软链，Windows 受管复制），完整保留用户本地自建技能。

</details>

---

## 推荐搭配

想立刻体验多角色 + 复合脚本技能包的全机群分发？**[Paseo Engineering](https://github.com/Scrates1/paseo-engineering)** —— 一套覆盖多 Agent 根源诊断与独立 Worktree 隔离开发（`paseo-engineering`，含守门员脚本 `scripts/flow.py`）、仓库规范与 CI 供应链加固（`repo-hardening`）、平实双语文档与交互式官网及 1080p 演示视频制作（`oss-showcase`）以及 PR 优先自动化发版验证（`release-engineering`）的 4 项完整工程技能集 —— 已内置为 Paseo Fleet 默认上游继承模板（`extends`）。连接任意空私有仓库即可一键继承初始化（自动匹配中/英语言包），也支持无需建仓直接一键只读体验；未修改项随上游自动同步升级，个性修改自动以 Copy-on-Write 私有覆写隔离保存。

---

## 安全与本地状态边界

- **进入你的私有 Git 仓库**：`profiles.json`（共享角色、默认/回退模型、说明、可选 `append_system_prompt`、可选 `skill_targets`、MCP 工具开关）与 `skills/<name>/`。
- **严格保留在各设备本地（永不上传 Git）**：
  - 各模型厂商登录凭据 / API Key、项目代码与对话记录
  - `$HOME/.paseo-shared/host.json`（本机 `expected_server_id` 身份固定与单机覆写 `profile_overrides`）
  - `$HOME/.paseo-shared/last-run.json`（最近一次中枢推送摘要）
  - `$HOME/.paseo-shared/plugin-update-state.json`（Hub 本机 `0600` 插件正式版标签缓存与已忽略版本记录；在 Hub 进程设置 `PASEO_FLEET_DISABLE_UPDATE_CHECK=1` 可完全关闭插件更新检查）
  - `$PASEO_HOME/shared-config/` *（`$PASEO_HOME` 默认 `~/.paseo`）*：`installed.json`、`pending.json` 与不可变快照 `releases/<digest>/skills/`
- **工作区锚点保护**：远端推送优先复用活跃工作区或创建临时后台工作区并在结束后自动归档；绝不静默打开 `~` 作为工作区，永久拒绝 `/` 与盘符根目录。

完整威胁模型与漏洞反馈通道见 [SECURITY.md](SECURITY.md)。

---

## 常见问题（FAQ）

<details>
<summary><strong>为什么界面提示「只读模式」？</strong></summary>

Paseo Fleet 会从 Hub 后台服务进程探测 Git 写入权限。只读模式不影响正常拉取与向所有设备同步，仅禁用 UI 在线编辑提交。如需开启在线编辑，请确认 Hub 服务运行用户具备 SSH Key（`git@...`）或 Git Credential Helper 的推送权限（严禁在 HTTPS URL 内嵌 Token），且目标分支未被保护规则禁止直推。

</details>

<details>
<summary><strong>为什么全新空设备首次推送会暂停并提示初始化目录？</strong></summary>

免 Git 快照推送需要在目标机已有工作区或项目下启动临时受控终端。如果该机器尚无任何工作区与项目，Paseo Fleet 会拦截静默打开家目录 `~` 的行为，直到你在「同步设备」点击 **「初始化目录」** 显式确认。

</details>

<details>
<summary><strong>不同电脑可用的模型或厂商不一样怎么办？</strong></summary>

可以在角色上配置同厂商的 `fallbackModels` 自动降级适配，也可以进入 **「同步设备」** 点选该设备，原地覆写任意角色的模型/厂商/模式。覆写仅保存在该设备的 `$HOME/.paseo-shared/host.json`，不会修改 Git 仓库默认值。

</details>

<details>
<summary><strong>如何查看单台设备的额度池与 DeepSeek 余额？</strong></summary>

选择已联网、已安装受管 `paseo-engineering` 技能且已有工作区的设备，打开**同步设备 → 管理 → 设备额度池**。点击**查看缓存**读取该设备的额度快照，点击**联网刷新**由设备上的 `quota_status.py` 刷新各服务商额度池与可选的本机 DeepSeek 余额。DeepSeek 余额状态来自官方 `GET /user/balance` 的 `is_available` 字段。Fleet 只接收额度池状态和时间，不接收金额和账号信息。缺少凭证、旧脚本未提供该池、数据过期或读取失败时，显示**未知**。

派单按六个角色的候选优先级在目标设备上所有已启用、可用且未归档的配置中选择，仅跳过**已耗尽**的额度池，**未知**不会阻塞选择。

</details>

<details>
<summary><strong>目标机报错 <code>PYTHON_MISSING</code> 怎么处理？</strong></summary>

目标机需要 Python 3.10+（Linux/macOS 的 `python3`，Windows 的 `py -3` 或 `python`）。Windows 下微软商店 `WindowsApps\python.exe` 空壳别名会被自动过滤，请通过 python.org 或 `winget install Python.Python.3.12` 安装标准版 Python。

</details>

<details>
<summary><strong>平时习惯本地编辑后 <code>git push</code>，会和工作台在线编辑冲突吗？</strong></summary>

不会。Paseo Fleet 原生以 Git 为唯一事实源，本地 `git push` 会在下次刷新或定时巡检自动生效；若双方并发修改，CAS 乐观锁会拒绝覆盖、绝不 `push --force`，并 100% 保留当前界面草稿供一键复制备份或重新载入远端最新内容。

</details>

---

## 路线图（Roadmap）

- [x] **原生中英双语界面（`defineTranslations` / `useTranslation`）**：桌面与移动端自动随 Paseo 语言实时切换
- [x] **声明式上游继承（`extends`）与 Copy-on-Write 私有覆写**：默认继承 `paseo-engineering` 自动跟进更新，支持转私有/冻结/隐藏/恢复与离线缓存兜底
- [x] **共享系统提示词（`append_system_prompt`）可视化查看、1:1 同构生效预览与在线覆写/恢复编辑器**（「Agent 角色」页顶部）
- [ ] **`skill_targets` 可视化配置项**：无需手改 JSON 即可在「同步设置」调整
- [ ] **设备分组与标签灰度推送**

---

## 本地开发与验证

```sh
# 1. 隐私敏感信息与架构分层/代码健康棘轮检查
python3 -B scripts/check_privacy.py --repo . --include-untracked
python3 -B scripts/check_code_health.py verify --repo .

# 2. 校验内置 sync.py 与根目录 sync.py 完全一致
node scripts/sync-embedded-sync-py.mjs --check

# 3. 校验多文件版本号与 CHANGELOG.md 元数据一致性
python3 -B scripts/release_tool.py verify --repo .

# 4. 运行 Python 目标机适配器与仓库门禁测试
python3 -B -m unittest discover -s tests -p "test_*.py" -v

# 5. 运行插件全量测试与 TypeScript 严格静态类型检查（需 Node >= 22.6）
#    `node --experimental-strip-types --test` 可零安装直接复用本机已安装的 Paseo runtime；
#    `npm --prefix plugin run typecheck`（`tsc --noEmit`）需先执行一次：
#    `npm --prefix plugin install --no-save --no-package-lock`
node --experimental-strip-types --test plugin/tests/*.test.ts
npm --prefix plugin install --no-save --no-package-lock
npm --prefix plugin run typecheck

# 6. 格式检查
git diff --check
```

贡献规范与架构红线见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [AGENTS.md](AGENTS.md)。

---

## 开源协议

基于 [Apache License 2.0](LICENSE) 开源，Copyright 2026 Scrates1。详见 [NOTICE](NOTICE)。
