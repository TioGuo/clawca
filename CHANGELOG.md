# 更新日志（Changelog）

本项目变更记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 风格，版本号遵循 [Semantic Versioning (SemVer)](https://semver.org/lang/zh-CN/)。

---

## [Unreleased]

### Planned
- OpenClaw ↔ Orca 桥接原型（CLI / Gateway / Plugin 选型确认与最小闭环）

---

## [0.1.0] - 2026-12-20

### Added
- 导入 Clawca v1 全套品牌资产（`svg`、`png`、`web`、`cover`、`preview`）至 `assets/brand/clawca/`
- 导入 youtiaostudio 工作室品牌资产（`svg`、`png`、`gif`、`mp4`）至 `assets/brand/youtiaostudio/`
- 新增 `.gitignore` 基础忽略配置
- 新增 [`AGENTS.md`](./AGENTS.md)，定义 AI 智能体协作规则、品牌约定以及强制小功能 Git 提交与版本 Release 规范
- 新增 [`README.md`](./README.md) 与核心项目文档：
  - [`docs/architecture.md`](./docs/architecture.md)（OpenClaw × Orca 架构与集成设计）
  - [`docs/brand.md`](./docs/brand.md)（品牌视觉与色值规范）
  - [`docs/workflow.md`](./docs/workflow.md)（Git 提交与 GitHub Release 工作流）
- 初始化并关联 GitHub 仓库 `TioGuo/clawca`
