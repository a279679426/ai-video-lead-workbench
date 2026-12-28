# Short-Video Lead Workbench

[简体中文](README.md) · **English** · [Project details](https://a279679426.github.io/en/ai-video-lead-workbench.html)

## How can I score short videos for a daily content shortlist?

Prioritize short-video topics using observable engagement, audience questions and recent account activity. Review the resulting shortlist in a daily report.

```mermaid
flowchart LR
  A["Video metrics"] --> B["Scoring"] --> C["Account review"] --> D["Daily shortlist"]
```

## Test ranking in isolation

The full server is missing `lib/accounts.mjs`. Test ranking and daily reports independently with Node.js 24 and no platform login.

```sh
npm ci
node --test tests/radar.test.mjs
```

Twelve offline cases cover ranking and time handling. Start with the recent post from a small account. Change its view count and compare the `scoreCandidate` result.

## Usage notes

12 scoring tests and three speech configuration tests passed. The full service is missing a module.

Restore the module before running `npm start`. The browser extension, model service and media pipeline need separate configuration. Public engagement alone cannot establish sales.

## Files and resources

[lib/radar.mjs](lib/radar.mjs) · [tests/radar.test.mjs](tests/radar.test.mjs) · [public/index.html](public/index.html) · [COLLECTOR.md](COLLECTOR.md) · [Detailed guide (Chinese)](GUIDE.zh-CN.md)
