/**
 * Plan quota in the footer status line.
 *
 * One adapter per provider; each returns the plan's meter windows, and the footer shows
 * what is LEFT of each one:
 *   OpenCode Go 5h 100% · 周 89% · 月 95%
 * Green while ≥30% remains, yellow ≥10%, red below.
 *
 * Supported today: OpenCode Go. Add an adapter for Alibaba Cloud Token Plan or the
 * DeepSeek API when their quota endpoints are known — nothing else in this file changes.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "plan-usage";
const REFRESH_MS = 120_000;

/** One meter window, e.g. a rolling 5-hour window. `percent` is USED, 0-100. */
export type UsageWindow = {
	id: string;
	label: string;
	status: string;
	percent: number;
	resetsAt: string;
};

export type ProviderAdapter = {
	id: string;
	/** Shown in the status line, e.g. "OpenCode Go". */
	label: string;
	/** True when the active model bills against this plan. */
	matches(model: ExtensionContext["model"]): boolean;
	read(ctx: ExtensionContext): Promise<UsageWindow[] | undefined>;
};

// --- OpenCode Go -------------------------------------------------------------

const OPENCODE_GO_URL = "https://opencode.ai/zen/go/v1/usage";
const OPENCODE_GO_ENDPOINT = "opencode.ai/zen/go";

const OPENCODE_GO_WINDOWS: { key: string; id: string; label: string; long: string }[] = [
	{ key: "rolling", id: "5h", label: "5h", long: "滚动 5 小时" },
	{ key: "weekly", id: "weekly", label: "周", long: "本周" },
	{ key: "monthly", id: "monthly", label: "月", long: "本月" },
];

/** `{usage:{rolling,weekly,monthly:{status,percent,resetsAt}}}` → windows. */
export function parseOpencodeUsage(raw: unknown): UsageWindow[] | undefined {
	const usage = (raw as { usage?: unknown } | null)?.usage;
	if (!usage || typeof usage !== "object") return undefined;
	const windows: UsageWindow[] = [];
	for (const { key, id, label } of OPENCODE_GO_WINDOWS) {
		const value = (usage as Record<string, unknown>)[key];
		if (!value || typeof value !== "object") continue;
		const w = value as Record<string, unknown>;
		if (typeof w.percent !== "number" || !Number.isFinite(w.percent)) continue;
		windows.push({
			id,
			label,
			status: typeof w.status === "string" ? w.status : "ok",
			percent: w.percent,
			resetsAt: typeof w.resetsAt === "string" ? w.resetsAt : "",
		});
	}
	return windows.length ? windows : undefined;
}

const opencodeGo: ProviderAdapter = {
	id: "opencode-go",
	label: "OpenCode Go",
	matches: (model) => typeof model?.baseUrl === "string" && model.baseUrl.includes(OPENCODE_GO_ENDPOINT),
	async read(ctx) {
		if (!ctx.model) return undefined;
		const apiKey = await ctx.modelRegistry.getApiKeyForProvider(ctx.model.provider);
		if (!apiKey) return undefined;
		const res = await fetch(OPENCODE_GO_URL, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: AbortSignal.timeout(10_000),
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return parseOpencodeUsage(await res.json());
	},
};

/** Add Alibaba Cloud Token Plan / DeepSeek adapters here. */
const ADAPTERS: ProviderAdapter[] = [opencodeGo];

function adapterFor(context: ExtensionContext): ProviderAdapter | undefined {
	return ADAPTERS.find((adapter) => adapter.matches(context.model));
}

// --- Shared helpers ----------------------------------------------------------

/** The API reports usage; show what is left. */
export function remainingPercent(w: UsageWindow | undefined): number | undefined {
	if (!w) return undefined;
	return Math.min(100, Math.max(0, Math.round(100 - w.percent)));
}

export function formatRemaining(windows: UsageWindow[]): string {
	return windows
		.map((w) => {
			const left = remainingPercent(w);
			return left === undefined ? undefined : `${w.label} ${left}%`;
		})
		.filter(Boolean)
		.join(" · ");
}

/** Lowest remaining window, used for the color. */
export function worstRemaining(windows: UsageWindow[]): number {
	const values = windows.map(remainingPercent).filter((v): v is number => v !== undefined);
	return values.length ? Math.min(...values) : 100;
}

export function formatCountdown(resetsAt: string, now = Date.now()): string {
	const at = Date.parse(resetsAt);
	if (Number.isNaN(at)) return "";
	const ms = at - now;
	if (ms <= 0) return "即将重置";
	const minutes = Math.floor(ms / 60_000);
	const hours = Math.floor(minutes / 60);
	const days = Math.floor(hours / 24);
	if (days > 0) return `${days}d${hours % 24}h`;
	if (hours > 0) return `${hours}h${minutes % 60}m`;
	return `${minutes}m`;
}

// --- Extension ---------------------------------------------------------------

export default function (pi: ExtensionAPI) {
	let adapter: ProviderAdapter | undefined;
	let windows: UsageWindow[] | undefined;
	let fetchedAt = 0;
	let inFlight: Promise<UsageWindow[] | undefined> | undefined;

	function paint(ctx: ExtensionContext) {
		if (!adapter || !windows?.length) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		const left = worstRemaining(windows);
		const color = left >= 30 ? "success" : left >= 10 ? "warning" : "error";
		ctx.ui.setStatus(
			STATUS_KEY,
			`${ctx.ui.theme.fg("dim", adapter.label)} ${ctx.ui.theme.fg(color, formatRemaining(windows))}`,
		);
	}

	async function refresh(ctx: ExtensionContext, force = false): Promise<UsageWindow[] | undefined> {
		const current = adapterFor(ctx);
		if (!current) {
			// Provider changed away from a plan we track: drop the stale meter.
			adapter = undefined;
			windows = undefined;
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return undefined;
		}
		if (current.id !== adapter?.id) {
			adapter = current;
			windows = undefined;
			fetchedAt = 0;
		}
		if (!force && Date.now() - fetchedAt < REFRESH_MS) return windows;
		inFlight ??= current
			.read(ctx)
			.then((next) => {
				if (next) {
					windows = next;
					fetchedAt = Date.now();
				}
				return windows;
			})
			.catch(() => windows) // keep the last good numbers; never block a turn
			.finally(() => {
				inFlight = undefined;
			});
		const next = await inFlight;
		paint(ctx);
		return next;
	}

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode === "tui" || ctx.mode === "rpc") await refresh(ctx);
	});

	pi.on("turn_end", async (_event, ctx) => {
		if (ctx.mode === "tui" || ctx.mode === "rpc") await refresh(ctx);
	});

	pi.registerCommand("usage", {
		description: "查询当前套餐剩余额度",
		handler: async (_args, ctx) => {
			const current = adapterFor(ctx);
			if (!current) {
				ctx.ui.notify(
					"当前模型没有可查询的套餐额度（已支持 OpenCode Go；阿里云 Token Plan、DeepSeek 待接入）",
					"warning",
				);
				return;
			}
			const next = await refresh(ctx, true);
			if (!next?.length) {
				ctx.ui.notify(`查询失败：没有可用的 ${current.label} API key，或接口无响应`, "error");
				return;
			}
			const lines = next.map((w) => {
				const left = remainingPercent(w) ?? 0;
				const countdown = formatCountdown(w.resetsAt);
				const flagged = w.status !== "ok" ? `（${w.status}）` : "";
				const long = OPENCODE_GO_WINDOWS.find((entry) => entry.id === w.id)?.long ?? w.label;
				return `${long}：剩 ${left}%${flagged}${countdown ? ` · ${countdown} 后重置` : ""}`;
			});
			ctx.ui.notify(`${current.label}\n${lines.join("\n")}`, "info");
		},
	});
}
