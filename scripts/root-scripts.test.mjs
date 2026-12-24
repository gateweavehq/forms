import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));

test("import:tally reads a relative path from the repository root, not from its package", async () => {
	// pnpm set INIT_CWD; Bun does not, so the root script passes it on.
	const name = "no-such-page-data.json";
	await assert.rejects(
		exec("bun", ["run", "import:tally", name], { cwd: root, windowsHide: true }),
		(error) =>
			error.stderr.includes(join(root, name)) && !error.stderr.includes(join("tally-import", name)),
	);
});
