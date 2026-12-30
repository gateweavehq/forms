import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TallyBuilder } from "./tally-builder";

it("reports each source count in the singular only when it is one", ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "tally-source-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const input = join(dir, "page.json");
	const form = new TallyBuilder();
	function preview() {
		writeFileSync(input, JSON.stringify(form.pageData("Bread")));
		return execFileSync(process.execPath, ["--import", "tsx", "src/cli.ts", input], {
			cwd: new URL("../", import.meta.url),
			encoding: "utf8",
			windowsHide: true,
		}).split(/\r?\n/);
	}

	const loaves = form.input("INPUT_NUMBER", "How many loaves?");
	expect(preview()).toContain("Source: 1 page, 1 block, 0 rules");

	const more = form.uuid();
	form.logic([{ field: loaves, comparison: "IS", value: "3" }], [more]);
	form.title("Which three?", { hidden: true });
	form.input("INPUT_TEXT", "", { hidden: true, as: more });
	form.pageBreak();
	form.title("What will you bake next?");
	form.input("INPUT_TEXT");
	expect(preview()).toContain("Source: 2 pages, 7 blocks, 1 rule");
});
