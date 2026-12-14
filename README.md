# pi-plan-usage

Remaining quota of your AI coding plans in the [Pi](https://pi.dev) footer status line.

```bash
pi install git:github.com/Change-Dora/pi-plan-usage
```

```
OpenCode Go 5h 100% · 周 88% · 月 94%
```

Remaining percentages for each of the plan's meter windows. Green while ≥30% remains, yellow ≥10%, red below. Only shown while the active model bills against a plan this extension knows; hidden otherwise.

## Supported providers

| Provider | Detected by | Windows |
|---|---|---|
| OpenCode Go | model `baseUrl` contains `opencode.ai/zen/go` | 5h rolling · weekly · monthly |
| Alibaba Cloud Token Plan | — | planned |
| DeepSeek API | — | planned |

Adding a provider means adding one adapter object in `extensions/plan-usage.ts`:

```ts
const myProvider: ProviderAdapter = {
  id: "my-plan",
  label: "My Plan",           // status-line prefix
  matches: (model) => model?.baseUrl?.includes("example.com/v1") ?? false,
  read: async (ctx) => [       // UsageWindow[]: id, label, status, percent (used), resetsAt
    { id: "daily", label: "日", status: "ok", percent: 12, resetsAt: "..." },
  ],
};
```

then add it to `ADAPTERS`. Nothing else changes: status line, coloring, `/usage`, throttling and error handling are shared.

## Behavior

- OpenCode Go reads `GET https://opencode.ai/zen/go/v1/usage`, which returns `rolling` / `weekly` / `monthly` with `status`, `percent` (used) and `resetsAt`. Displayed values are `100 - percent`.
- Refreshes on session start and after turns, throttled to once per 2 minutes with in-flight de-duplication. Failures keep the last good numbers and never block a turn.
- API keys come from `ctx.modelRegistry.getApiKeyForProvider()`, so any provider config pointing at the plan's endpoint works (built-in `opencode-go` or your own `models.json` entry).
- Switching to a model without a known plan clears the meter instead of leaving stale numbers.
- `/usage` forces a refresh and lists every window with a reset countdown.

## Notes

Quota is account-wide, so several sessions or tools share the same numbers.
