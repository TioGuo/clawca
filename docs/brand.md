# 品牌与视觉规范（Brand Guide）

> **Where claws meet fins. / 当龙虾钳遇见虎鲸鳍。**  
> **Clawca by youtiaostudio 🦞🐋**

---

## 1. 品牌基础信息

- **项目英文名**：`Clawca`
- **中文昵称**：`爪卡`（标志设计代号：`鲸钳`）
- **英文标语**：`Where claws meet fins.`
- **中文标语**：`当龙虾钳遇见虎鲸鳍。`
- **标准署名**：`Clawca by youtiaostudio 🦞🐋`
- **标志寓意**：虎鲸身姿卷成字母 `C`，以红龙虾钳替代尾鳍，象征 OpenClaw 与 Orca 的融合。标准字为自绘矢量路径，不依赖系统字体。

---

## 2. 色彩系统

### 2.1 Clawca 主品牌色

| 主题色称呼 | 视觉色名 | Hex | 主要用途 |
| --- | --- | --- | --- |
| **虎鲸黑** | 深海蓝 | `#0A2038` | 主背景、深色表面、虎鲸主体与标准字 |
| **海洋蓝** | 浅海蓝 | `#68D9FF` | 链接、高亮、连接态、海洋氛围装饰 |
| **龙虾红** | 珊瑚红 | `#FF493E` | 龙虾钳标识、核心 CTA、强调与状态提醒 |
| **纯白** | 白 | `#FFFFFF` | 深底反白字标、高对比前景文字 |

### 2.2 youtiaostudio 工作室色

| 色名 | Hex | 说明 |
| --- | --- | --- |
| **麦芽金** | `#F4A323` | 工作室主强调色 |
| **烤棕** | `#40271F` | 工作室深色字标/轮廓色 |
| **奶油白** | `#FFF9ED` | 工作室浅底背景色 |

---

## 3. 资产目录清单

### 3.1 Clawca 项目资产（`assets/brand/clawca/`）

原始说明见 [`assets/brand/clawca/README.md`](../assets/brand/clawca/README.md)。

| 路径 | 用途 |
| --- | --- |
| `svg/clawca-horizontal.svg` / `*-on-dark.svg` | 横版主标（浅底 / 深底），适合 README 与文档页眉 |
| `svg/clawca-stacked.svg` / `*-on-dark.svg` | 竖版主标（浅底 / 深底），适合海报与方形卡片 |
| `svg/clawca-mark.svg` / `*-on-dark.svg` | 独立图形图标（浅底 / 深底） |
| `svg/clawca-wordmark.svg` / `*-on-dark.svg` | 独立字标（浅底 / 深底） |
| `svg/clawca-mono*.svg`、`svg/clawca-symbol-mono*.svg` | 单色版，适合水印、印章与单色印刷 |
| `png/clawca-avatar.png`（1024×1024） | 蓝底头像，可直接裁圆用于 GitHub / 社交账号 |
| `png/clawca-cover.png`（1280×640） | GitHub Social Preview 与分享封面图 |
| `web/favicon.svg`、`web/favicon.ico`、`web/icon-*.png` | 小尺寸简化版（16/32/48/180/192/512px），适合 Web 与应用图标 |
| `Clawca-preview.png` | 全套品牌资产总览图 |

### 3.2 youtiaostudio 工作室资产（`assets/brand/youtiaostudio/`）

原始说明见 [`assets/brand/youtiaostudio/README.txt`](../assets/brand/youtiaostudio/README.txt)。

| 文件 | 用途 |
| --- | --- |
| `youtiaostudio.svg` | 透明背景，适合浅色底 |
| `youtiaostudio-dark-bg.svg` | 透明背景，适合深色底 |
| `youtiaostudio-icon.svg` | 正方形独立图标 |
| `youtiaostudio-motion.svg` | 矢量动效版（遵循 `prefers-reduced-motion`） |
| `youtiaostudio.png`（2064×408） | 高清透明位图 |
| `youtiaostudio.gif`（800×300） | 循环预览动图 |
| `youtiaostudio.mp4`（1280×720, 30fps, 3.2s） | 无声片头视频 |

---

## 4. 使用守则

1. **安全留白**：Clawca 标记四周至少留出图标宽度的 `1/8` 空白区域，避免紧贴边缘或其他文字。
2. **深浅适配**：在 Markdown/HTML 中优先使用 `<picture>` 配合 `prefers-color-scheme: dark` 自动切换浅底与 `on-dark` 版本。
3. **小尺寸优先 `web/`**：渲染尺寸小于 `32px` 时，优先使用 `assets/brand/clawca/web/` 中的简化版本以保证清晰度。
4. **保持原生比例**：不得拉伸、压扁、擅自换色或遮挡标志主体。
