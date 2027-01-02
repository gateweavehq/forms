import { afterAll, beforeAll, expect, it } from "vitest";
import { type Forms, startForms } from "./forms-worker";

let forms: Forms;
beforeAll(async () => {
	forms = await startForms();
	await forms.scheduled();
});
afterAll(() => forms?.dispose());

it("reports an incomplete setup even with fresh jobs", async () => {
	const unset = await startForms({ settings: { BETTER_AUTH_SECRET: "" } });
	try {
		const response = await unset.fetch("/health/jobs");
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ ok: false, jobs: [] });
	} finally {
		await unset.dispose();
	}
});

it("checks writes without changing job records", async () => {
	const records = () => forms.db.prepare("SELECT * FROM cron_run ORDER BY job").all();
	const before = (await records()).results;
	expect((await forms.fetch("/health/jobs")).status).toBe(200);
	expect((await records()).results).toEqual(before);
	await forms.db
		.prepare(
			"CREATE TRIGGER stop_write BEFORE INSERT ON cron_run BEGIN SELECT RAISE(ABORT, 'private'); END",
		)
		.run();
	try {
		const response = await forms.fetch("/health/jobs");
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ ok: false, jobs: [] });
	} finally {
		await forms.db.prepare("DROP TRIGGER stop_write").run();
	}
});

async function begin() {
	const response = await forms.fetch("/api/forms/home-baking/responses", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ device: "phone", consent: true }),
	});
	expect(response.status).toBeLessThan(300);
	return (await response.json()) as { id: string; secret: string };
}

it("records a refused save by form and reason, never by person", async () => {
	const { id, secret } = await begin();
	const start = forms.logs.length;
	const response = await forms.fetch(`/api/responses/${id}/progress`, {
		method: "POST",
		headers: { Authorization: `Bearer ${secret}`, "Content-Type": "text/plain" },
		body: "private answer",
	});
	expect(response.status).toBe(415);
	for (const [action, body, status] of [
		["progress", "private answer", 400],
		["progress", "x".repeat(64001), 413],
	] as const) {
		const path = `/api/responses/${id}/${action}`;
		const headers = { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" };
		const refused =
			status === 413
				? await forms.refusedUpload(path, headers, body)
				: await forms.fetch(path, { method: "POST", headers, body });
		expect(refused.status).toBe(status);
	}
	const messages = forms.logs
		.slice(start)
		.map((log) => log.message)
		.join("\n");
	expect(messages).toContain("responses: progress 415 media-type form=home-baking");
	expect(messages).toContain("responses: progress 400 invalid-body form=home-baking");
	expect(messages).toContain("responses: progress 413 too-large form=home-baking");
	for (const value of [id, secret, "private answer"]) expect(messages).not.toContain(value);
	expect((await forms.fetch("/health/jobs")).status).toBe(200);
});

it("makes a recent server failure visible without exposing response details", async () => {
	const { id, secret } = await begin();
	await forms.db.prepare("ALTER TABLE response RENAME TO gone").run();
	try {
		const failed = await forms.fetch(`/api/responses/${id}`, {
			headers: { Authorization: `Bearer ${secret}` },
		});
		expect(failed.status).toBe(500);
	} finally {
		await forms.db.prepare("ALTER TABLE gone RENAME TO response").run();
	}
	const response = await forms.fetch("/health/jobs");
	expect(response.status).toBe(503);
	const body = await response.text();
	expect(body).toContain('"name":"respondent-api"');
	for (const value of [id, secret, "home-baking"]) expect(body).not.toContain(value);
	await forms.db.prepare("UPDATE cron_run SET ran_at=0 WHERE job='respondent-api'").run();
	expect((await forms.fetch("/health/jobs")).status).toBe(200);
});
