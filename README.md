# 短视频获客工作台

**简体中文** · [English](README.en.md)

从候选视频的公开指标中挑出值得跟进的选题，再结合评论和账号近期表现整理成每日研究清单。

```mermaid
flowchart LR
  A["视频指标"] --> B["候选评分"] --> C["账号核对"] --> D["每日选题"]
```

## 独立运行评分测试

完整服务缺少 `lib/accounts.mjs`。用 Node.js 24 单独验证候选评分和日报逻辑，无需平台账号。

```sh
npm ci
node --test tests/radar.test.mjs
```

12 个离线用例覆盖候选识别与时间处理。可以先看低粉账号的新作品样本，修改其播放量，再观察 `scoreCandidate` 的结果。

## 使用说明

补齐模块后再用 `npm start` 启动工作台。采集扩展、模型服务和媒体处理需要单独配置。公开互动指标不能直接证明成交效果。

## 相关文件

[lib/radar.mjs](lib/radar.mjs) · [tests/radar.test.mjs](tests/radar.test.mjs) · [public/index.html](public/index.html) · [COLLECTOR.md](COLLECTOR.md) · [详细使用说明](GUIDE.zh-CN.md)
