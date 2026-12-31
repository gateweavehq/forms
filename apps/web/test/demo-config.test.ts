import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";

const root = resolve(import.meta.dirname, "../../..");
const configPath = join(root, "wrangler.jsonc");

function config(environment?: string) {
	return unstable_readConfig({ config: configPath, env: environment });
}

describe("the demo deployment's configuration", () => {
	it("keeps the hourly cron and examples switch on the demo only", () => {
		for (const environment of [undefined, "staging"]) {
			const selected = config(environment);
			// One run a day, for sessions past their end.
			expect(selected.triggers?.crons).toEqual(["0 3 * * *"]);
			expect(selected.vars?.FORMS_DEMO).toBeUndefined();
		}
		const demo = config("demo");
		expect(demo.triggers?.crons).toEqual(["0 * * * *"]);
		expect(demo.vars?.FORMS_DEMO).toBe("1");
	});

	it("selects each environment's own Worker and database", () => {
		const staging = config("staging");
		expect(staging.name).toBe("gateweave-forms-staging");
		expect(staging.d1_databases?.[0]?.database_name).toBe("gateweave-forms-staging-eu");
		const demo = config("demo");
		expect(demo.name).toBe("gateweave-forms-demo");
		expect(demo.d1_databases?.[0]?.database_name).toBe("gateweave-forms-demo-eu");
	});

	it("leaves private entry off and disables Version URLs on every deployed environment", () => {
		for (const environment of [undefined, "staging", "demo"]) {
			const selected = config(environment);
			expect(selected.vars?.FORMS_PRIVATE_ENTRY).toBeUndefined();
			expect(selected.preview_urls).toBe(false);
		}
	});

	it("lets the demo's first deploy happen before its Turnstile secrets exist", () => {
		expect(config("demo").secrets?.required).toEqual(["BETTER_AUTH_SECRET"]);
	});

	it("runs the web package's deploy script for the demo deploy, not a bare wrangler deploy", () => {
		const workflow = readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8");
		expect(workflow).toContain("run: bun run --cwd apps/web deploy\n");
		expect(workflow).not.toMatch(/run: (pnpm|npx|bunx) .*wrangler deploy/);
	});
	it("wires the demo deploy preflight to process and Wrangler vars separately", () => {
		const deploy = readFileSync(join(root, "apps/web/scripts/deploy.mjs"), "utf8");
		expect(deploy).toMatch(
			/assertNoConfiguredTestKeys\(\{\s*TURNSTILE_SITE_KEY: process\.env\.TURNSTILE_SITE_KEY,\s*TURNSTILE_SECRET_KEY: process\.env\.TURNSTILE_SECRET_KEY,\s*\}\)/,
		);
		expect(deploy).toContain(
			"assertNoConfiguredTestKeys(configuredTurnstileKeys(deployConfig.vars))",
		);
	});
});
