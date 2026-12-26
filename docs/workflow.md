# Git 提交与版本发布规范（Workflow）

> 每个小功能验证后立即在本地提交。推送前核对文档，完成版本里程碑后发布 GitHub Release。安全边界与豁免见 [AGENTS.md 第 3.4 节](../AGENTS.md)。

---

## 1. 日常开发：小功能即时提交

每完成一个独立、可验证的小改动（单个功能点、一个 Bug 修复、一篇文档、一项配置），立即执行提交：

1. 按 [AGENTS.md 第 3.5 节](../AGENTS.md) 完成验证。检查变更范围，确认无敏感信息与临时文件：
   ```bash
   git status
   git diff --stat
   ```
2. 仅暂存与当前小功能相关的文件：
   ```bash
   git add <files>
   git diff --cached
   git diff --cached --check
   ```
3. 使用 **Conventional Commits** 格式提交：
   ```bash
   git commit -m "feat(bridge): add orca status health check"
   ```

### 常用前缀一览

| 前缀 | 含义 | 示例 |
| --- | --- | --- |
| `feat` | 新功能 | `feat(plugin): add OpenClaw status panel` |
| `fix` | 缺陷修复 | `fix(cli): handle missing ORCA_CLI_COMMAND` |
| `docs` | 文档更新 | `docs(readme): update quickstart steps` |
| `refactor` | 代码重构 | `refactor(adapter): extract JSON parser` |
| `test` | 测试增改 | `test(bridge): add timeout unit tests` |
| `chore` | 脚手架/依赖/资产/发布 | `chore(release): prepare v0.2.0` |

---

## 2. 每次推送前核对文档

检查 [README](../README.md)、[项目文档](./) 和涉及的 [OpenClaw 技能模板](../skills/clawca-orca/SKILL.md)。用户可见的行为、配置和命令变更必须先单独提交对应文档。纯内部重构且文档仍准确时，在最终回复中说明「已核对 README 与项目文档，无需更新」。

---

## 3. 版本发布流程（推送 GitHub + 创建 Release）

积累一组相关改动（通常 2–5 个提交）、完成阶段目标或用户要求发版时，按以下步骤执行。下文的 `vX.Y.Z` 和说明文件路径须替换为实际值。

1. **核对工作区、测试和版本占用情况**。对当前版本和目标版本分别检查，网络或权限错误不能视为版本可用。
   ```bash
   git status
   git tag --list vX.Y.Z
   git ls-remote --tags origin refs/tags/vX.Y.Z
   gh release view vX.Y.Z
   ```
2. **单独提交版本号**。按 SemVer 升级，修复升 patch，兼容新功能升 minor，破坏性变更升 major。同步修改插件清单的 `version` 与协议中的 `CLAWCA_VERSION`，验证后提交。
   ```bash
   git add orca-plugin.json src/protocol.ts
   git commit -m "chore(release): bump version to vX.Y.Z"
   ```
3. **整理发布说明**。按新增、修复、优化等类别整理上次发布以来的变更，更新 `CHANGELOG.md`，将本版内容另存为仓库外的发布说明文件。
   ```bash
   git add CHANGELOG.md
   git commit -m "docs(release): prepare notes for vX.Y.Z"
   ```
4. **核对权限和发布条目**。确认测试通过、工作区干净、版本与提交号正确后，创建带注释标签并推送。
   ```bash
   orca plugin inspect . --json
   orca plugin release-entry . --json
   git status
   git tag -a vX.Y.Z -m "Clawca vX.Y.Z"
   git push origin main --follow-tags
   ```
5. **发布 GitHub Release**。如有自动发布工作流，确认其成功生成 Release。否则运行以下命令。
   ```bash
   gh release create vX.Y.Z --verify-tag --title "Clawca vX.Y.Z" --notes-file /path/to/release-notes.md
   ```
   - Clawca 直接从 Git 标签安装。如有额外构建产物，随 Release 上传。发布后用 `gh release view vX.Y.Z` 核对发布状态，并确认远端标签指向发布提交。
   - 若网络需要代理，在本机设置 `HTTPS_PROXY`，不要将个人配置提交到仓库。

---

## 4. 仓库归属迁移说明

- 当前仓库：`https://github.com/TioGuo/clawca`
- 未来在 GitHub 创建 `youtiaostudio` 组织后，可在 GitHub Settings 中直接 Transfer 到 `youtiaostudio/clawca`，并在本地更新远程地址：
  ```bash
  git remote set-url origin https://github.com/youtiaostudio/clawca.git
  ```
