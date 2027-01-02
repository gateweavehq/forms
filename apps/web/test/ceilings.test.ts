import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Forms, startForms, waitForRateLimitWindow } from "./forms-worker";

let forms: Forms;

beforeAll(async () => {
	forms = await startForms({ startsPerMinute: 3, detachedPerMinute: 2 });
	await waitForRateLimitWindow();
});
afterAll(() => forms.dispose());

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
	return forms.fetch(path, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(body),
	});
}

async function count(table: string): Promise<number> {
	const row = await forms.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
	return row?.n ?? 0;
}

describe("the ceilings on the addresses that need no secret", () => {
	it("stop a flood of new responses to one form, and store none of the refused", async () => {
		const start = () => post("/api/forms/home-baking/responses", { device: "desk", consent: true });
		const statuses: number[] = [];
		for (let tries = 0; tries < 6; tries++) statuses.push((await start()).status);
		expect(statuses).toEqual([201, 201, 201, 429, 429, 429]);
		expect(await count("response")).toBe(3);
		const refused = await start();
		expect(await refused.json()).toEqual({
			error: "Many people are starting this form right now. Try again in a minute.",
		});
	});

	it("count each form by itself", async () => {
		const other = await post("/api/forms/quick-feedback/responses", { device: "desk" });
		expect(other.status).toBe(201);
	});

	it("count one network's starts by itself, without trusting a forwarding header", async () => {
		const limited = await startForms({ startsPerMinute: 100, senderStartsPerMinute: 2 });
		try {
			await waitForRateLimitWindow();
			const start = (sender: string, forwarded = sender) =>
				limited.fetch("/api/forms/home-baking/responses", {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"CF-Connecting-IP": sender,
						"X-Forwarded-For": forwarded,
					},
					body: JSON.stringify({ device: "desk", consent: true }),
				});
			expect((await start("203.0.113.9")).status).toBe(201);
			expect((await start("203.0.113.9", "198.51.100.4")).status).toBe(201);
			const held = await start("203.0.113.9", "198.51.100.5");
			expect(held.status).toBe(429);
			expect(await held.json()).toEqual({
				error: "Too many starts are coming from this network. Wait a minute and try again.",
				limit: "network",
			});
			expect((await start("203.0.113.10", "203.0.113.9")).status).toBe(201);
		} finally {
			await limited.dispose();
		}
	});

	it("count one IPv6 network by its first 64 bits", async () => {
		const limited = await startForms({ startsPerMinute: 100, senderStartsPerMinute: 2 });
		try {
			await waitForRateLimitWindow();
			const start = (sender: string) =>
				limited.fetch("/api/forms/home-baking/responses", {
					method: "POST",
					headers: { "Content-Type": "application/json", "CF-Connecting-IP": sender },
					body: JSON.stringify({ device: "desk", consent: true }),
				});
			expect((await start("2001:db8:aaaa:bbbb::1")).status).toBe(201);
			expect((await start("2001:db8:aaaa:bbbb:cccc::1")).status).toBe(201);
			expect((await start("2001:db8:aaaa:bbbb:dddd::1")).status).toBe(429);
			expect((await start("2001:db8:aaaa:bbbc::1")).status).toBe(201);
		} finally {
			await limited.dispose();
		}
	});

	it("count one network's detached sends by itself", async () => {
		const limited = await startForms({ detachedPerMinute: 100, senderDetachedPerMinute: 1 });
		try {
			await waitForRateLimitWindow();
			const send = (sender: string) =>
				limited.fetch("/api/forms/home-baking/detached", {
					method: "POST",
					headers: { "Content-Type": "application/json", "CF-Connecting-IP": sender },
					body: JSON.stringify({ answers: { email: "one@example.test" } }),
				});
			expect((await send("203.0.113.20")).status).toBe(201);
			const held = await send("203.0.113.20");
			expect(held.status).toBe(429);
			expect(await held.json()).toEqual({
				error: "Too many sends are coming from this network. Wait a minute and try again.",
				limit: "network",
			});
			expect((await send("203.0.113.21")).status).toBe(201);
		} finally {
			await limited.dispose();
		}
	});

	it("stop a flood of detached answers, and store none of the refused", async () => {
		const send = (name: string) =>
			post("/api/forms/home-baking/detached", { answers: { email: `${name}@example.test` } });
		const statuses = [
			(await send("one")).status,
			(await send("two")).status,
			(await send("three")).status,
		];
		expect(statuses).toEqual([201, 201, 429]);
		expect(await count("detached_answer")).toBe(2);
	});

	it("do not count what was refused for another reason", async () => {
		// Not JSON, an unknown form, a body of the wrong shape: none of these is a start.
		const forms2 = await startForms({ startsPerMinute: 1 });
		try {
			const bad = await forms2.fetch("/api/forms/quick-feedback/responses", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ device: "watch" }),
			});
			expect(bad.status).toBe(400);
			const good = await forms2.fetch("/api/forms/quick-feedback/responses", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ device: "desk" }),
			});
			expect(good.status).toBe(201);
		} finally {
			await forms2.dispose();
		}
	});

	it("stop one response that saves without end, and no other", async () => {
		const narrow = await startForms({ savesPerMinute: 3 });
		try {
			await waitForRateLimitWindow();
			const json = { "Content-Type": "application/json" };
			const start = async () => {
				const started = await narrow.fetch("/api/forms/quick-feedback/responses", {
					method: "POST",
					headers: json,
					body: JSON.stringify({ device: "desk" }),
				});
				return (await started.json()) as { id: string; secret: string };
			};
			const save = ({ id, secret }: { id: string; secret: string }) =>
				narrow.fetch(`/api/responses/${id}/progress`, {
					method: "POST",
					headers: { ...json, Authorization: `Bearer ${secret}` },
					body: JSON.stringify({ position: "q:found" }),
				});
			const first = await start();
			const statuses: number[] = [];
			for (let saves = 0; saves < 5; saves++) statuses.push((await save(first)).status);
			expect(statuses).toEqual([200, 200, 200, 429, 429]);
			expect(await (await save(first)).json()).toEqual({
				error: "Too many saves for this response. Wait a minute and try again.",
			});
			expect((await save(await start())).status).toBe(200);
		} finally {
			await narrow.dispose();
		}
	});

	it("leave a person's saves alone: a response gets far more than its answers take", async () => {
		const started = await post("/api/forms/quick-feedback/responses", { device: "desk" });
		expect(started.status).toBe(201);
		const { id, secret } = (await started.json()) as { id: string; secret: string };
		for (let saves = 0; saves < 8; saves++) {
			const saved = await post(
				`/api/responses/${id}/progress`,
				{ position: "q:found" },
				{ Authorization: `Bearer ${secret}` },
			);
			expect(saved.status).toBe(200);
		}
	});
});
