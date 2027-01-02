# Short-Video Growth Workbench

[简体中文](README.md) · **English** · [Project page](https://a279679426.github.io/en/ai-video-lead-workbench.html)

## Which audience questions should become your next video or client brief?

Review video leads, Douyin comments, comparable creators and post results together. Build a daily shortlist for your own channel or use separate workspaces for client briefs and deliverables.

### Start from the questions people ask

For a weekend coffee workshop, set an audience, offer and filming format. Import examples from Douyin, Xiaohongshu, Bilibili or Kuaishou. Compare age, audience size and engagement, then check the creator’s recent posts to see if the topic holds up.

![Start from the questions people ask](docs/pool.png)

### Turn a comment into a script

“Can I use a regular kettle?” gives you a specific demonstration to film. Flag a follow-up, draft a reply and compare the topic against similar accounts, audience patterns and trends. Save the idea, then send it to the writing desk.

![Turn a comment into a script](docs/ops.png)

### Keep each brief grounded in evidence

Give the coffee shop its own workspace. Record who the class is for, what can actually be demonstrated and how to book. Review the evidence behind a generated brief, edit it and print it. Settings and history stay with the right client.

![Keep each brief grounded in evidence](docs/delivery.png)

### After publishing, review the result

Review sampled frames against a question about your own clip. Record post performance and check which topics led to concrete questions. Schedule collection, morning briefs and dashboard refreshes separately. Export a Markdown report or review history and model usage by workspace.

### Ready to produce the video?

The workbench still hands a selected idea to its built-in editor. For a standalone script, voice and cover workflow, use Production Studio. For cuts, previews and rendering from recorded footage, use the post-production tool.

## Quick start

Node.js 24 · http://127.0.0.1:4317

```sh
git clone https://github.com/a279679426/ai-video-lead-workbench.git
cd ai-video-lead-workbench
npm ci
npm test
npm start
```

[操作手册](GUIDE.zh-CN.md) · [Collector](COLLECTOR.md) · `npm run test:browser` (Chrome) · `npm run test:media` (FFmpeg)

77 automated checks, two browser tests and one media test passed. Start with a manual lead. Rewriting, video diagnosis and scheduled collection require the relevant tools or service permissions. Screens use fictional data.

[Short Video Production Studio](https://github.com/a279679426/short-video-production-studio) · [Talking-Head Post-Production](https://github.com/a279679426/talking-head-video-pipeline)
