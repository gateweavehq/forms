import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TallyBuilder } from "./tally-builder";

let directory: string;

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "forms-tally-"));
});

afterEach(() => {
	rmSync(directory, { recursive: true, force: true });
});

function run(...args: string[]) {
	// Like the package script, run from the package with paths relative to the caller.
	const result = spawnSync("node", ["--import", "tsx", "src/cli.ts", ...args], {
		cwd: join(import.meta.dirname, ".."),
		env: { ...process.env, INIT_CWD: directory },
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	expect(result.stderr).not.toMatch(/^\s+at /m);
	return result;
}

function saveForm() {
	const form = new TallyBuilder();
	form.title("Do you bake?");
	form.multipleChoice(["Yes", "No"]);
	writeFileSync(join(directory, "form.json"), JSON.stringify(form.pageData("Bread at home")));
}

it("shows the inputs and options on request without needing a file", () => {
	const { status, stdout, stderr } = run("--help");
	expect(status).toBe(0);
	expect(stderr).toBe("");
	expect(stdout).toContain("bun run import:tally <page-data.json | saved-page.html>");
	for (const flag of ["--out", "--id", "--no-fold", "--accept-differences", "--detach-email"]) {
		expect(stdout).toContain(flag);
	}
});

it("names an unknown option on one line before the usage", () => {
	const { status, stdout, stderr } = run("--unknown");
	expect(status).toBe(2);
	expect(stdout).toBe("");
	expect(stderr).toMatch(/^[^\n]*--unknown[^\n]*\nUsage: bun run import:tally/);
});

it("explains a missing option value", () => {
	const { status, stderr } = run("form.json", "--out");
	expect(status).toBe(2);
	expect(stderr).toContain("--out");
	expect(stderr).toContain("Usage:");
});

it("asks for the input when none was given", () => {
	const { status, stderr } = run();
	expect(status).toBe(2);
	expect(stderr).toContain("Which file?");
});

it("names the missing file in one line", () => {
	const { status, stdout, stderr } = run("missing file.json");
	expect(status).toBe(2);
	expect(stdout).toBe("");
	expect(stderr.trim()).toMatch(/^[^\n]*missing file\.json[^\n]*$/);
	expect(stderr).toContain(join(directory, "missing file.json"));
});

it("keeps a form the importer refuses distinct from a command error", () => {
	writeFileSync(join(directory, "invalid.json"), "{}");
	const { status, stderr } = run("invalid.json");
	expect(status).toBe(1);
	expect(stderr).toContain("This form cannot be imported:");
});

it("writes a definition relative to the caller", () => {
	saveForm();
	const { status, stderr } = run("form.json", "--id", "bread", "--out", "my form.json");
	expect(status).toBe(0);
	expect(stderr).toBe("");
	expect(JSON.parse(readFileSync(join(directory, "my form.json"), "utf8")).id).toBe("bread");
});

it("names an output file that cannot be written", () => {
	saveForm();
	const { status, stderr } = run("form.json", "--out", "missing/definition.json");
	expect(status).toBe(2);
	expect(stderr.trim()).toMatch(/^[^\n]*missing\/definition\.json[^\n]*$/);
});
