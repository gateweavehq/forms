import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const helper = resolve(import.meta.dirname, "../scripts/demo-secrets.mjs");

function check(secretNames: string[] | null) {
	const source = `import { checkDemoSecrets } from ${JSON.stringify(pathToFileURL(helper).href)};
try {
	checkDemoSecrets(${JSON.stringify(secretNames)}, (message) => console.warn(message));
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}`;
	return spawnSync(process.execPath, ["--input-type=module", "--eval", source], {
		encoding: "utf8",
	});
}

describe("the demo deploy's secret check", () => {
	it("lets a first deploy happen before the Turnstile secrets can exist", () => {
		const first = check(null);
		expect(first.status).toBe(0);
		expect(first.stderr).toBe("");
	});

	it("warns, but does not stop a deploy, while an existing demo cannot yet pass people", () => {
		const result = check(["BETTER_AUTH_SECRET"]);
		expect(result.status).toBe(0);
		expect(result.stderr).toContain("TURNSTILE_SITE_KEY");
		expect(result.stderr).toContain("TURNSTILE_SECRET_KEY");
		expect(result.stderr).toContain("Start fails closed");
	});

	it.each(["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"])(
		"fails closed when only %s exists",
		(present) => {
			const result = check(["BETTER_AUTH_SECRET", present]);
			expect(result.status).toBe(1);
			expect(result.stderr).toBe(
				`The demo Worker has ${present} but not ${present === "TURNSTILE_SITE_KEY" ? "TURNSTILE_SECRET_KEY" : "TURNSTILE_SITE_KEY"}; set both Turnstile secrets or neither.\n`,
			);
		},
	);

	it("accepts a demo that has its secrets", () => {
		expect(check(["BETTER_AUTH_SECRET", "TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"]).status).toBe(
			0,
		);
	});

	it("distinguishes a bootstrap secret list from a configured Turnstile pair", () => {
		const source = `import { hasDemoTurnstileSecrets } from ${JSON.stringify(pathToFileURL(helper).href)};
console.log(JSON.stringify([hasDemoTurnstileSecrets(["BETTER_AUTH_SECRET"]), hasDemoTurnstileSecrets(["BETTER_AUTH_SECRET", "TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"])]));`;
		const result = spawnSync(process.execPath, ["--input-type=module", "--eval", source], {
			encoding: "utf8",
		});
		expect(result.status).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual([false, true]);
	});

	it("refuses to replace a demo that has lost its sign-in secret", () => {
		const result = check(["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("BETTER_AUTH_SECRET");
	});
});
