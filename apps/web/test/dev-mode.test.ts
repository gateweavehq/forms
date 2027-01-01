import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { devSecrets } from "../scripts/dev-secrets";

describe("the local development mode", () => {
	it("marks the dev server as the explicit local mode, so the demo's test keys work there", () => {
		const source = readFileSync(resolve(import.meta.dirname, "../vite.config.ts"), "utf8");
		// The dev-only branch of the environment config names the local mode; a production build
		// never passes through it.
		expect(source).toContain('if (command !== "serve") return localForms;');
		expect(source).toMatch(/vars:\s*\{\s*GATEWEAVE_ENVIRONMENT:\s*"local"/);
	});

	it("passes on every optional setting .dev.vars.example offers", () => {
		const example = readFileSync(
			resolve(import.meta.dirname, "../../../.dev.vars.example"),
			"utf8",
		);
		const offered = [...example.matchAll(/^# ([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1] ?? "");
		// Local development switches private entry on by itself (vite.config.ts).
		const wanted = offered.filter((name) => name !== "FORMS_PRIVATE_ENTRY");
		expect(devSecrets([], new Set(wanted)).sort()).toEqual([...wanted].sort());
	});

	it("lets a mode in .dev.vars through the secrets filter", () => {
		expect(devSecrets(["BETTER_AUTH_SECRET"], new Set(["GATEWEAVE_ENVIRONMENT"]))).toContain(
			"GATEWEAVE_ENVIRONMENT",
		);
		expect(devSecrets(["BETTER_AUTH_SECRET"], new Set())).not.toContain("GATEWEAVE_ENVIRONMENT");
	});
});
