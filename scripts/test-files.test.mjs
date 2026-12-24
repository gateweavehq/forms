import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// A test file renamed or moved out of the place its runner looks must fail here, not quietly
// stop running. Vitest finds `*.test.ts`: in a package's `test/`, and in the app's `src/` (unit)
// and `test/` (Worker). `node --test` and `bun test` run the root's `scripts/*.test.mjs`, and the
// app's own script runs `apps/web/scripts/turnstile-smoke.test.mjs`.
const roots = [
	"scripts",
	"packages/schema",
	"packages/results",
	"packages/tally-import",
	"apps/web/src",
	"apps/web/test",
	"apps/web/scripts",
];
const files = roots.flatMap((dir) =>
	readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true })
		.map((name) => `${dir}/${name.replaceAll("\\", "/")}`)
		.filter((name) => !name.includes("node_modules/") && /\.[cm]?[jt]sx?$/.test(name)),
);
const source = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const imports = (name, module) => new RegExp(`from\\s+["']${module}["']`).test(source(name));
const vitestPlace = /^(packages\/[^/]+\/test|apps\/web\/(src|test))\/.+\.test\.ts$/;
const nodePlace = /^(scripts\/[^/]+\.test\.mjs|apps\/web\/scripts\/turnstile-smoke\.test\.mjs)$/;

test("every file that uses Vitest is where Vitest finds it", () => {
	const stray = files.filter((name) => imports(name, "vitest") && !vitestPlace.test(name));
	assert.deepEqual(stray, []);
});

test("every file that uses node:test is run by a script", () => {
	const stray = files.filter((name) => imports(name, "node:test") && !nodePlace.test(name));
	assert.deepEqual(stray, []);
});

test("each runner's files use that runner", () => {
	for (const name of files) {
		if (nodePlace.test(name)) assert.ok(imports(name, "node:test"), name);
		else if (vitestPlace.test(name)) assert.ok(imports(name, "vitest"), name);
	}
});
