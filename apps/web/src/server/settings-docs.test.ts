import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";

it("keeps the self-hosted settings table and example aligned with the declared names", () => {
	const root = new URL("../../../../", import.meta.url);
	const declared = readFileSync(new URL("env.d.ts", import.meta.url), "utf8");
	const configPath = fileURLToPath(new URL("wrangler.jsonc", root));
	const config = unstable_readConfig({ config: configPath }, { hideWarnings: true });
	const demo = unstable_readConfig({ config: configPath, env: "demo" }, { hideWarnings: true });
	const names = new Set([
		...Array.from(declared.matchAll(/^\s+([A-Z][A-Z0-9_]+)\??:\s*\S[^;]*;/gm), (match) => match[1]),
		...(config.secrets?.required ?? []),
		...(demo.secrets?.required ?? []),
	]);

	// Vite enables the example catalog for local development and the test build.
	// The demo's deployment supplies the environment mode.
	const managed = ["FORMS_EXAMPLES", "GATEWEAVE_ENVIRONMENT"];
	for (const name of managed) expect(names.delete(name)).toBe(true);

	const example = readFileSync(new URL(".dev.vars.example", root), "utf8");
	const guide = readFileSync(new URL("docs/self-hosting.md", root), "utf8");
	const settings = guide.split(/^## Settings\s*$/m)[1]?.split(/^#{2,3} /m, 1)[0];
	const table = settings?.match(/^\|\s*Name\s*\|[^\r\n]*\r?\n(?:^\|[^\r\n]*(?:\r?\n|$))+/m)?.[0];
	expect(table, "Self-hosting settings table").toBeDefined();
	const exampleNames = new Set(
		Array.from(example.matchAll(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]+)\s*=/gm), (match) => match[1]),
	);
	const documentedNames = new Set(
		Array.from((table ?? "").matchAll(/^\|\s*`([A-Z][A-Z0-9_]+)`\s*\|/gm), (match) => match[1]),
	);
	for (const name of managed) {
		exampleNames.delete(name);
		documentedNames.delete(name);
	}
	expect.soft(exampleNames, ".dev.vars.example").toEqual(names);
	expect(documentedNames, "Self-hosting settings table").toEqual(names);
});
