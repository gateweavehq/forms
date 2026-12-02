// Builds Forms and deploys it to Cloudflare, with the D1 migrations applied before the new code
// goes live, so it never meets an old schema. The one exception is the very first deploy from
// the command line: the database does not exist until `wrangler deploy` creates it, so there the
// migrations follow. (The "Deploy to Cloudflare" button creates the database beforehand.)
//
// A first deploy also needs BETTER_AUTH_SECRET, which Wrangler only accepts for a new Worker as a
// file. Unless the button has set one, a random secret is generated for it and never shown.
//
// An environment of wrangler.jsonc is chosen with CLOUDFLARE_ENV, which the build, this script and
// Wrangler all read; without it, the top level is deployed.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";
import { checkDemoSecrets, hasDemoTurnstileSecrets } from "./demo-secrets.mjs";
import {
	assertNoConfiguredTestKeys,
	configuredTurnstileKeys,
	smokeDemoTurnstile,
} from "./turnstile-smoke.mjs";

const require = createRequire(import.meta.url);
// Wrangler runs from the repository root: wrangler.jsonc is there, and so is the build's pointer
// to its output (see rootDeployConfig in vite.config.ts), which Wrangler only follows from there.
const root = fileURLToPath(new URL("../../..", import.meta.url));
const web = fileURLToPath(new URL("..", import.meta.url));

/** The script behind a package's command-line tool. */
function tool(pkg, bin) {
	const manifest = require.resolve(`${pkg}/package.json`);
	const { bin: bins } = require(manifest);
	return join(dirname(manifest), typeof bins === "string" ? bins : bins[bin]);
}

/** Runs a package's command-line tool with this Node, as a package script would. */
function run(pkg, bin, args, cwd) {
	execFileSync(process.execPath, [tool(pkg, bin), ...args], { cwd, stdio: "inherit" });
}

const wrangler = (args) => run("wrangler", "wrangler", args, root);

/** Runs Wrangler and returns what it prints, or throws with what it printed on failure. */
function ask(args) {
	const result = spawnSync(process.execPath, [tool("wrangler", "wrangler"), ...args], {
		cwd: root,
		encoding: "utf8",
	});
	if (result.status === 0) return result.stdout;
	const error = new Error(`wrangler ${args.join(" ")} failed:\n${result.stderr}`);
	error.stderr = result.stderr;
	throw error;
}

function databaseExists() {
	const config = unstable_readConfig({
		config: join(root, "wrangler.jsonc"),
		env: process.env.CLOUDFLARE_ENV || undefined,
	});
	const database = config.d1_databases.find(({ binding }) => binding === "DB");
	if (!database) throw new Error('wrangler.jsonc has no D1 database bound as "DB"');
	if (database.database_id) return true;
	const listed = JSON.parse(ask(["d1", "list", "--json"]));
	return listed.some(({ name }) => name === database.database_name);
}

function listWorkerSecrets() {
	try {
		return ask(["secret", "list", "--format", "json"]);
	} catch (error) {
		// Anything else, such as a network error, stops the deploy rather than replace a secret.
		if (/Worker ".+" not found/.test(error.stderr ?? "")) return null;
		throw error;
	}
}

const migrate = () => wrangler(["d1", "migrations", "apply", "DB", "--remote"]);

const deployConfig = unstable_readConfig(
	{ config: join(root, "wrangler.jsonc"), env: process.env.CLOUDFLARE_ENV || undefined },
	{ hideWarnings: true },
);
if (process.env.CLOUDFLARE_ENV === "demo") {
	// Check each source separately: a real value in one must never hide a published test key in
	// the other, and either value pasted into the wrong binding is still a published test key.
	assertNoConfiguredTestKeys({
		TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
		TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
	});
	assertNoConfiguredTestKeys(configuredTurnstileKeys(deployConfig.vars));
	// The mode the Worker reads decides whether Turnstile's test keys may pass, and anything but
	// an explicit local or staging mode is production to it. A demo deploy whose variable is
	// missing or mistyped fails closed at runtime either way, but then the deployment answers as
	// production while its operator believes otherwise — stop it here instead.
	if (deployConfig.vars?.GATEWEAVE_ENVIRONMENT !== "cloud") {
		throw new Error('The demo deploy must set GATEWEAVE_ENVIRONMENT to "cloud" in wrangler.jsonc');
	}
}
// The build's marker: the demo smoke retries until the live pages carry it, so it never
// passes on the deploy before this one. Vite bakes it into every page head (vite.config.ts).
process.env.PUBLIC_DEPLOY_BUILD = randomBytes(12).toString("hex");
run("vite", "vite", ["build"], web);
// Refuses a build that serves the example forms (see check-deploy.mjs).
execFileSync(process.execPath, [join(web, "scripts", "check-deploy.mjs")], {
	cwd: web,
	stdio: "inherit",
});
const existingSecrets = listWorkerSecrets();
const existingSecretNames =
	existingSecrets === null ? null : JSON.parse(existingSecrets).map(({ name }) => name);
if (process.env.CLOUDFLARE_ENV === "demo") {
	checkDemoSecrets(existingSecretNames);
}
const exists = databaseExists();
if (exists) migrate();
if (existingSecrets !== null) {
	wrangler(["deploy"]);
} else {
	const directory = mkdtempSync(join(tmpdir(), "forms-deploy-"));
	const secrets = join(directory, "secrets.json");
	try {
		const secret = randomBytes(32).toString("base64");
		writeFileSync(secrets, JSON.stringify({ BETTER_AUTH_SECRET: secret }), { mode: 0o600 });
		wrangler(["deploy", "--secrets-file", secrets]);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}
if (!exists) migrate();
if (process.env.CLOUDFLARE_ENV === "demo") {
	// A first deploy provisions only BETTER_AUTH_SECRET; otherwise the names just listed are the
	// names this deployment keeps. Their values remain write-only, so a configured pair still
	// gets the live widget smoke and a missing pair intentionally fails closed without making
	// the completed bootstrap deployment look failed.
	const secretNames = existingSecretNames ?? ["BETTER_AUTH_SECRET"];
	if (hasDemoTurnstileSecrets(secretNames)) {
		await smokeDemoTurnstile("https://forms-demo.gateweave.com", fetch, 12, {
			expectedBuild: process.env.PUBLIC_DEPLOY_BUILD,
		});
		console.log("The public demo serves a real Turnstile site key.");
	} else {
		console.warn(
			"Demo Turnstile is not configured; skipping the live widget smoke because Start fails closed.",
		);
	}
}
