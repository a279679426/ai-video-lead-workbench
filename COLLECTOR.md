# 真实平台采集说明

## 历史实测记录

以下为 2026-07-23 的实测记录，当前可用性请以各平台最近一次采集结果为准。

- 抖音：已连接；
- 小红书：已连接；
- 快手：已连接，首轮真实搜索已写入 20 条作品。
- B站：已连接，公开搜索无需登录。

新版工作台把各空间的实采数据和运行记录存入 `data/workbench.sqlite`。原 JSON 文件仅用于首次迁移。

## 抖音运营

入口在左侧「抖音运营」，也可用顶部「找功能」（Mac 上按 ⌘K）直接打开评论、选题、对标或旧版制作页面。
在「账号与连接」打开工作台专用 Chrome。Playwright 使用本机独立浏览器配置，首次使用时在该窗口登录抖音。
遇到平台验证时，工作台保留该搜索标签页。在专用 Chrome 完成验证后，重新提交同一个关键词即可读取原页。
站内搜索只记录页面可见内容。搜索或评论不可读时，可以从「选题收藏」批量粘贴链接，再从「评论工作台」导入可用的评论正文。

如果普通 Chrome 已能打开对应页面，可在「账号与连接」绑定本项目的 Chrome 扩展。
在普通 Chrome 的扩展程序页加载 `mvp/browser-extension/`，复制工作台的绑定码给扩展。
打开搜索结果或展开作品评论，点击扩展里的「采集当前页面」。扩展按点击临时读取当前页面，结果只发送给本机工作台。
看板可以手动刷新，并可在「账号与连接」启用定时更新自己主页和最近五条作品的评论。默认关闭。

官方 CLI 在「账号与连接」单独扫码，可同步自己的视频 ID 和收藏，也可读取平台实际提供的口播文本。
「对标分析」支持对比 1–5 个作品，生成报告后可以导出或带入口播生产线。
「站内分身」保存本地人设、场景和音色记录，抖音端的分身状态和评论发送在原页面处理。

运营数据按空间保存在 `data/workbench.sqlite`。专用 Chrome 配置在 `data/douyin-browser-profile/`，目录含浏览器登录数据。
新入口的本地测试可用 `npm test`，浏览器采集要求本机安装 Chrome 并安装工作台依赖。

## 抖音视频搜索

在抖音开放平台为应用开通 [抖音视频垂搜](https://developer.open-douyin.com/product/search) 后，
把 `DOUYIN_SEARCH_CLIENT_KEY`、`DOUYIN_SEARCH_CLIENT_SECRET` 和接口要求的
`DOUYIN_SEARCH_DEVICE_ID` 填进本机 `.env.local`，然后重启工作台。应用密钥仅由服务端使用。

在「监控配置」启用抖音，保存今日和近期关键词，点击「扫描抖音」。每轮按最新发布扫描
今日列表的首词和最多两个轮值词，再按点赞量扫描最多两个近期轮值词。每词请求一页，
结果按作品 ID 合并进线索池，页面会显示本轮新增、更新和失败信息。缺少的互动指标
和作者信息保留为空，只有符合现有评分条件的作品才进入推荐。

其他本机程序可直接触发同一条搜索链路，不需要打开控制界面。

```sh
curl --fail-with-body -sS http://127.0.0.1:4317/api/radar/collector/douyin/search \
  -H 'Content-Type: application/json' --data '{}'
```

官方 CLI 1.0.12 提供作品文本查询。口播生产线优先使用搜索结果已提供的原文，再尝试
本机 CLI 的 `video text`，必要时走本机转写。CLI 授权需要本人扫码，可运行
`~/.local/bin/douyin-open-cli auth login`。非默认安装位置可通过 `DOUYIN_OPEN_CLI_BIN` 指定。
关键词搜索所需的应用权限与 CLI 扫码授权各自独立。
接口字段参见[抖音视频搜索文档](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/douyin-search-capability/aweme-dy-video-search/)。

### 旧版抖音浏览器导入记录

搜索入口：

```text
https://www.douyin.com/search/{关键词}?type=general
```

已验证的页面字段：

- `div[id^="waterfall_item_"]` 中的作品 ID；
- 时长、点赞数、标题、作者和发布时间；
- 封面；
- “筛选 → 最新发布”；
- 详情页精确发布时间；
- 点赞、评论、收藏和分享；
- 作者主页和“粉丝…获赞…”公开数据；
- 页面提供的章节概要。

图文卡片首行显示“图文”，当前视频雷达会跳过。数据未知时保持为空。

## 小红书采集

搜索入口：

```text
https://www.xiaohongshu.com/search_result?keyword={关键词}&source=web_search_result_notes
```

已验证的页面字段：

- `section.note-item`；
- 笔记链接、标题、作者主页；
- 发布时间、点赞数和封面；
- “筛选 → 最新”；
- 作者页 `.user-interactions` 中的关注、粉丝、获赞与收藏；
- 作者页当前加载的笔记数量。

小红书搜索卡不稳定展示播放、评论、收藏，因此这些字段不能猜测。

## 快手采集

搜索入口：

```text
https://www.kuaishou.com/search/video?searchKey={关键词}
```

已验证的页面字段：

- `.photo-card` 搜索结果卡；
- 标题、作者、点赞数和封面；
- 封面地址中的 `clientCacheKey` 可还原为作品 ID，并已用作品详情页验证；
- 封面公开路径中的发布日期；
- 可直接打开的 `/short-video/{作品ID}` 原作品链接。

快手搜索卡当前不稳定展示粉丝数、评论数和分享数，这些字段保持为空。公开页面结构变化、登录失效或出现验证码时，采集器会记录失败并等待人工恢复，不会绕过平台风控。

## B站采集

搜索入口：

```text
https://search.bilibili.com/all?keyword={关键词}&order=pubdate
```

已验证的页面字段：

- `.bili-video-card` 搜索结果卡；
- BV号和可直接打开的作品链接；
- 标题、UP主、UP主主页和发布日期；
- 播放量、弹幕数、时长和封面；
- “最新发布”排序，无需登录即可读取公开结果。

B站在当前雷达中定位为“长内容信号源”：5分钟以内的内容可以进入“今天拍”候选，超过5分钟的内容只进入观察池，用于拆选题和内容结构，避免十小时课程直接挤占短视频 Top 3。搜索卡不展示的点赞、收藏和UP主粉丝数保持为空。

## 可替换数据源

统一写入接口支持 `provider`：

- `browser`：当前登录态浏览器实采；
- `official-api`：未来接平台授权账号自己的数据；
- `licensed-api`：未来接合规数据服务商；
- `import`：人工导入兜底。

查看当前数据源能力：

```text
GET /api/radar/collector/providers
```

## 写入接口

```text
POST /api/radar/collector/ingest
```

请求：

```json
{
  "platform": "douyin",
  "keyword": "AI获客",
  "provider": "browser",
  "items": [],
  "collectedAt": "ISO时间",
  "analyze": true
}
```

服务端负责：

1. 解析平台卡片；
2. 日期和中文数值标准化；
3. 用平台作品 ID 去重；
4. 保留已有详情数据；
5. 在启用分析且已配置模型时，调用当前模型计算业务适配分；
6. 更新采集日志；
7. 重新生成晨报。

失败或登录失效：

```text
POST /api/radar/collector/failure
```

## 定时任务

新版请使用侧栏「定时任务」。设置方法和备份说明见 [README](./README.md)。工作台运行时，按北京时间采集当前空间的抖音关键词、生成本地晨报，可另行设置看板刷新。不同空间独立启用。

### 旧版任务记录

旧版“每日对标雷达实采”任务的计划时间为每天 06:00。任务是否启用以 Codex 自动化设置为准。工作台保存的扫描时间不会启动此任务。以下是原计划的步骤。

1. 读取 `data/radar-config.json`；
2. 今日线从 `todayKeywords` 扫描最新内容，默认窗口为 48 小时；
3. 近期线从 `recentKeywords` 轮换扫描综合/热门内容，默认窗口为 180 天；
4. 结合账号档案的 `mediaTypes` 区分短视频、图文、长视频，形式不匹配只作为市场信号；
5. 抖音、小红书、快手每个关键词最多读取首屏 15–20 条；
6. 尝试补充每个平台、每条时间线最多 3 条详情数据；
7. 写入本地接口；
8. 遇到登录墙、验证码或页面异常时记录失败；
9. 清理研究标签页并保留本地晨报。

自动任务不会导出 Cookie、绕过验证码或采集私密内容。
