import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Difference, type ImportReport, importTally } from "./index";

const usage = `Usage: bun run import:tally <page-data.json | saved-page.html> [options]

Read the JSON from a Tally page's __NEXT_DATA__ script or the saved page itself.
Print a report of what the form became.

  --out definition.json  Write the form definition to this file.
  --id my-form           Use this form id instead of one made from the title.
  --no-fold              Keep repeated pages separate.
  --accept-differences   When folding, use what most copies have.
  --detach-email         Keep email answers apart from the response.
  --help                 Show this help.`;

function parseCommand() {
	try {
		return parseArgs({
			allowPositionals: true,
			options: {
				help: { type: "boolean" },
				out: { type: "string" },
				id: { type: "string" },
				"no-fold": { type: "boolean", default: false },
				"accept-differences": { type: "boolean", default: false },
				"detach-email": { type: "boolean", default: false },
			},
		});
	} catch (error) {
		// The first sentence names the offending option. The rest suggests other ways to parse it.
		console.error(
			error instanceof Error ? error.message.split(/(?<=\.)\s|[\r\n]/, 1)[0] : "Invalid options.",
		);
		console.error(usage);
		process.exit(2);
	}
}

const { values, positionals } = parseCommand();
if (values.help) {
	console.log(usage);
	process.exit(0);
}

// Bun runs a package's script from the package, so a relative path is taken from where the
// command was typed.
const from = process.env.INIT_CWD ?? process.cwd();
const [input] = positionals;
if (!input) {
	console.error("Which file? Pass the JSON of a Tally form page's __NEXT_DATA__ script.");
	process.exit(2);
}

function differences(list: Difference[]): string[] {
	return list.map(
		({ item, where, found, expected }) =>
			`    - "${item}", ${where}: ${JSON.stringify(found)} where most have ${JSON.stringify(expected)}`,
	);
}

function describe(report: ImportReport): string[] {
	const { pages, blocks, rules } = report.source;
	const lines = [
		report.title,
		`Source: ${pages} ${pages === 1 ? "page" : "pages"}, ${blocks} ${blocks === 1 ? "block" : "blocks"}, ${rules} ${rules === 1 ? "rule" : "rules"}`,
		`Consent before the questions: ${report.hasConsent ? "yes" : "no"}`,
		"Sections:",
	];
	report.sections.forEach((section, index) => {
		if (section.type === "questions") {
			lines.push(`  ${index + 1}. questions "${section.id}": ${section.questions} questions`);
			return;
		}
		const groups = section.groups ?? [];
		const items = groups.reduce((count, group) => count + group.items, 0);
		lines.push(
			`  ${index + 1}. repeat "${section.id}": ${items} items in ${groups.length} groups (${groups.map((group) => group.items).join(", ")})`,
		);
		for (const answers of section.status ?? []) {
			lines.push(`     status, ${answers.length} answers: ${answers.join(" | ")}`);
		}
		lines.push(`     follow-ups: ${section.followUps ?? 0}`);
	});
	for (const fold of report.folded) {
		lines.push(
			`Folded pages ${fold.pages.join(", ")} into "${fold.section}" (${fold.items} items).`,
		);
		if (fold.settled.length > 0) {
			lines.push(`  ${fold.settled.length} differences settled by what most copies have:`);
			lines.push(...differences(fold.settled));
		}
	}
	for (const refusal of report.refused) {
		lines.push(
			`Not folded: pages ${refusal.pages.join(", ")} (${refusal.items} items) look like one block of questions repeated, but the copies differ in more than the item's name.`,
		);
		if (refusal.reason) lines.push(`  ${refusal.reason}`);
		lines.push(...differences(refusal.differences));
		if (!refusal.reason) {
			lines.push(
				"  Fix them in the source, or pass --accept-differences to take what most copies have.",
			);
		}
	}
	if (report.notes.length > 0) {
		lines.push("Notes:");
		lines.push(...report.notes.map((note) => `  - ${note}`));
	}
	return lines;
}

const inputPath = resolve(from, input);
let source: string;
try {
	source = readFileSync(inputPath, "utf8");
} catch {
	console.error(`Cannot read "${inputPath}". Check the path and read permissions.`);
	process.exit(2);
}

const result = importTally(source, {
	...(values.id ? { id: values.id } : {}),
	fold: !values["no-fold"],
	acceptDifferences: values["accept-differences"],
	detachEmail: values["detach-email"],
});

if (!result.ok) {
	console.error("This form cannot be imported:");
	for (const problem of result.problems) console.error(`  ${problem}`);
	process.exit(1);
}

console.log(describe(result.report).join("\n"));
if (values.out) {
	const out = resolve(from, values.out);
	try {
		writeFileSync(out, `${JSON.stringify(result.definition, null, "\t")}\n`);
	} catch {
		console.error(`Cannot write "${values.out}". Check the folder and write permissions.`);
		process.exit(2);
	}
	console.log(`Wrote ${out}`);
}
