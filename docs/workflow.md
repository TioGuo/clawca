# Git 提交与版本发布规范（Workflow）

> **核心纪律：每一个小功能写完必须立即 Git 提交；每完成一个版本里程碑，必须推送至 GitHub 仓库并发布 Release。**

---

## 1. 日常开发：小功能即时提交

每完成一个独立、可验证的小改动（单个功能点、一个 Bug 修复、一篇文档、一项配置），立即执行提交：

1. 检查变更范围，确认无敏感信息与临时文件：
   ```bash
   git status
   git diff --stat
   ```
2. 仅暂存与当前小功能相关的文件：
   ```bash
   git add <files>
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

## 2. 版本号约定（SemVer）

格式为 `vMAJOR.MINOR.PATCH`：

- `v0.1.0`：项目初始化、品牌资产与规范文档
- `v0.x.0`：早期迭代，每完成一组明确的小里程碑递增次版本号
- `v0.x.y`：针对已发布版本的缺陷修复或小幅文档修正
- `v1.0.0`：OpenClaw ↔ Orca 核心链路稳定可用

---

## 3. 版本发布流程（推送 GitHub + 创建 Release）

每当一个版本里程碑收口时，按以下步骤执行：

1. **确认状态干净且验证通过**：
   ```bash
   git status
   ```
2. **更新 `CHANGELOG.md`**：
   将 `[Unreleased]` 中的条目整理到新版本章节（如 `## [0.2.0] - YYYY-MM-DD`），并提交：
   ```bash
   git add CHANGELOG.md
   git commit -m "chore(release): prepare v0.2.0"
   ```
3. **打注释标签并推送到 GitHub**：
   ```bash
   git tag -a v0.2.0 -m "Clawca v0.2.0"
   git push origin main --follow-tags
   ```
4. **发布 GitHub Release**：
   ```bash
   gh release create v0.2.0 \
     --title "Clawca v0.2.0" \
     --notes "简明列出本版本新增功能、修复与破坏性变更（或使用 --notes-file）"
   ```
   - 如本版本产出二进制包、压缩包或插件包，可在命令末尾附上文件路径一并上传。
   - 若本机网络需要代理（如本地 `127.0.0.1:7890`），在执行 `gh` / `git push` 前设置 `HTTPS_PROXY` 环境变量即可。

---

## 4. 仓库归属迁移说明

- 当前仓库：`https://github.com/TioGuo/clawca`
- 未来在 GitHub 创建 `youtiaostudio` 组织后，可在 GitHub Settings 中直接 Transfer 到 `youtiaostudio/clawca`，并在本地更新远程地址：
  ```bash
  git remote set-url origin https://github.com/youtiaostudio/clawca.git
  ```
