/**
 * OpenCode Go plan usage in the footer status line.
 *
 * Reads GET https://opencode.ai/zen/go/v1/usage (the only place the Go plan's three
 * meter windows are published) and shows what is LEFT of each window:
 *   5h rolling · weekly · monthly
 * Green while ≥30% remains, yellow ≥10%, red below.
 *
 * Only active when the current model's provider points at the Go endpoint.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const GO_ENDPOINT_HINT = "opencode.ai/zen/go";
const STATUS_KEY = "opencode-go-usage";
const REFRESH_MS = 120_000;

export type UsageWindow = { status: string; percent: number; resetsAt: string };
export type Usage = { rolling?: UsageWindow; weekly?: UsageWindow; monthly?: UsageWindow };

export function parseUsage(raw: unknown): Usage | undefined {
	const usage = (raw as { usage?: unknown } | null)?.usage;
	if (!usage || typeof usage !== "object") return undefined;
	const pick = (value: unknown): UsageWindow | undefined => {
		if (!value || typeof value !== "object") return undefined;
		const w = value as Record<string, unknown>;
		if (typeof w.percent !== "number" || !Number.isFinite(w.percent)) return undefined;
		return {
			status: typeof w.status === "string" ? w.status : "ok",
			percent: w.percent,
			resetsAt: typeof w.resetsAt === "string" ? w.resetsAt : "",
		};
	};
	const u = usage as Record<string, unknown>;
	const out: Usage = { rolling: pick(u.rolling), weekly: pick(u.weekly), monthly: pick(u.monthly) };
	return out.rolling || out.weekly || out.monthly ? out : undefined;
}

/** The API reports usage; show what is left. */
export function remainingPercent(w: UsageWindow | undefined): number | undefined {
	if (!w) return undefined;
	return Math.min(100, Math.max(0, Math.round(100 - w.percent)));
}

export function formatRemaining(usage: Usage): string {
	const parts: string[] = [];
	const add = (label: string, w?: UsageWindow) => {
		const left = remainingPercent(w);
		if (left !== undefined) parts.push(`${label} ${left}%`);
	};
	add("5h", usage.rolling);
	add("周", usage.weekly);
	add("月", usage.monthly);
	return parts.join(" · ");
}

/** Lowest remaining window, used for the color. */
export function worstRemaining(usage: Usage): number {
	const values = [usage.rolling, usage.weekly, usage.monthly]
		.map(remainingPercent)
		.filter((v): v is number => v !== undefined);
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

function isGoPlan(ctx: ExtensionContext): boolean {
	return typeof ctx.model?.baseUrl === "string" && ctx.model.baseUrl.includes(GO_ENDPOINT_HINT);
}

async function fetchUsage(ctx: ExtensionContext): Promise<Usage | undefined> {
	if (!ctx.model) return undefined;
	const apiKey = await ctx.modelRegistry.getApiKeyForProvider(ctx.model.provider);
	if (!apiKey) return undefined;
	const res = await fetch(USAGE_URL, {
		headers: { Authorization: `Bearer ${apiKey}` },
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return parseUsage(await res.json());
}

export default function (pi: ExtensionAPI) {
	let usage: Usage | undefined;
	let fetchedAt = 0;
	let inFlight: Promise<Usage | undefined> | undefined;

	function paint(ctx: ExtensionContext) {
		if (!usage) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		const left = worstRemaining(usage);
		const color = left >= 30 ? "success" : left >= 10 ? "warning" : "error";
		ctx.ui.setStatus(
			STATUS_KEY,
			`${ctx.ui.theme.fg("dim", "OpenCode Go")} ${ctx.ui.theme.fg(color, formatRemaining(usage))}`,
		);
	}

	async function refresh(ctx: ExtensionContext, force = false): Promise<Usage | undefined> {
		if (!isGoPlan(ctx)) return undefined;
		if (!force && Date.now() - fetchedAt < REFRESH_MS) return usage;
		inFlight ??= fetchUsage(ctx)
			.then((next) => {
				if (next) {
					usage = next;
					fetchedAt = Date.now();
				}
				return usage;
			})
			.catch(() => usage) // keep the last good numbers; never block a turn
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
		description: "查询 OpenCode Go 套餐剩余额度",
		handler: async (_args, ctx) => {
			if (!isGoPlan(ctx)) {
				ctx.ui.notify("当前模型不是 OpenCode Go 套餐（baseUrl 不含 opencode.ai/zen/go）", "warning");
				return;
			}
			const next = await refresh(ctx, true);
			if (!next) {
				ctx.ui.notify("查询失败：没有可用的 OpenCode API key 或接口无响应", "error");
				return;
			}
			const line = (label: string, w?: UsageWindow) => {
				const left = remainingPercent(w);
				if (left === undefined) return undefined;
				const countdown = formatCountdown(w?.resetsAt ?? "");
				const head = w?.status && w.status !== "ok" ? `（${w.status}）` : "";
				return `${label}：剩 ${left}%${head}${countdown ? ` · ${countdown} 后重置` : ""}`;
			};
			ctx.ui.notify(
				[
					line("滚动 5 小时", next.rolling),
					line("本周", next.weekly),
					line("本月", next.monthly),
				]
					.filter(Boolean)
					.join("\n"),
				"info",
			);
		},
	});
}
