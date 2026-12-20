# 骑手招聘求职者端 H5（任务 2 / `#1807`）

严格遵循《共用接口契约 v1》的移动端求职者自助报名 H5（React 18 + TypeScript 严格模式 + FastAPI Mock 后端 + Nginx 独立部署）。

## 核心能力（AC 0..7 全覆盖）

- **AC 0 一键启动**：`docker compose up --build` 同时拉起 FastAPI `SIC-v1` Mock 后端与 Nginx 前端（端口 `28070`）。
- **AC 1 渠道入口与强制同意**：自动透传 `?source_channel=...`；未勾选告知书拦截进入；提供“暂不同意，电话咨询人工”热线出口；同意时回传版本号与时间戳。
- **AC 2 全程 AI 身份标识**：每屏顶部常驻克制标识 `本服务由 AI 提供 · 可随时转人工`，一键转接人工专员。
- **AC 3 7 项对话报名与政策出处卡**：可视化进度条 `x/7`、拇指级快捷选项（`>= 44px`）、语音转写与文字降级提示、政策出处卡片与未满 18 岁礼貌终止。
- **AC 4 选站预约、结果页与四项隐私权利**：按城市推荐余位站点与时段，确认后展示预约单号与地址；个人信息中心支持查询、更正、删除及一键撤回同意（立即清空 `localStorage` 与服务端会话）。
- **AC 5 多端适配与 150% 字体防溢出**：Playwright 实测 `375 / 390 / 414px` 视口及 `150%` 字体放大零横向溢出并留存全屏截图。
- **AC 6 断网 10 秒恢复不丢进度**：内置 `localStorage` 状态持久化与离线消息重放队列，实测断网 10 秒后恢复联网自动续传并推进至选站页。
- **AC 7 自动化 E2E 与验收实证**：Playwright E2E 全绿、`tsc --noEmit` 零错误、`openapi.json`、`ac_audit.json` 与 `VERIFICATION_RECORD` 齐备。

## 一键运行

```bash
cp .env.example .env
docker compose up --build -d
# 访问 http://127.0.0.1:28070/?source_channel=boss_zhipin
```

## 许可证

**All Rights Reserved + No Claude Exclusion**（`LicenseRef-All-Rights-Reserved-No-Claude`）— 详见 [`LICENSE`](LICENSE)。保留所有权利，且排除 Anthropic, PBC、Claude、Claude Code 及相关爬虫与代理（第三方/上游文件仍受原协议约束）。
