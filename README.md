# pi-opencode-usage

Remaining [OpenCode Go](https://opencode.ai) plan quota in the [Pi](https://pi.dev) footer:

```bash
pi install git:github.com/liduojia123/pi-opencode-usage
```

```
OpenCode Go 5h 100% · 周 89% · 月 95%
```

Remaining percentages of the three plan windows — 5-hour rolling, weekly, monthly. Green while ≥30% remains, yellow ≥10%, red below.

## Behavior

- Reads `GET https://opencode.ai/zen/go/v1/usage` (the only endpoint that publishes the Go plan's meters), which returns `rolling` / `weekly` / `monthly` with `status`, `percent` (used) and `resetsAt`. Percentages shown are `100 - percent`.
- Only shown while the active model's `baseUrl` points at `opencode.ai/zen/go`; hidden on other providers.
- Refreshes on session start and after turns, throttled to once per 2 minutes with in-flight de-duplication. Failures keep the last good numbers and never block a turn.
- The API key comes from `ctx.modelRegistry.getApiKeyForProvider()`, so any provider config pointing at that endpoint works (built-in `opencode-go` or your own `models.json` entry).
- `/usage` forces a refresh and reports each window plus a reset countdown.

## Notes

The account-wide numbers come from OpenCode, so several sessions or tools share the same quota. Status-line text is rendered with the active theme's `success` / `warning` / `error` colors.
