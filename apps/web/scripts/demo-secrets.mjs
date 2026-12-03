/**
 * Checks the secret names of an existing demo Worker before it is replaced. A new Worker
 * (`null`) gets its BETTER_AUTH_SECRET in the first deploy's secrets file. That generated file
 * has no Turnstile values, so their absence is a warning and the demo fails closed instead.
 */

/** Whether both public-demo Turnstile secret bindings exist by name. Values stay write-only. */
export function hasDemoTurnstileSecrets(secretNames) {
	const secrets = new Set(secretNames ?? []);
	return secrets.has("TURNSTILE_SITE_KEY") && secrets.has("TURNSTILE_SECRET_KEY");
}

export function checkDemoSecrets(secretNames, warn = console.warn) {
	if (secretNames === null) return;
	const secrets = new Set(secretNames);
	if (!secrets.has("BETTER_AUTH_SECRET")) {
		throw new Error("The demo Worker has no BETTER_AUTH_SECRET; do not replace it.");
	}
	const missing = ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"].filter(
		(name) => !secrets.has(name),
	);
	if (missing.length === 1) {
		const present =
			missing[0] === "TURNSTILE_SITE_KEY" ? "TURNSTILE_SECRET_KEY" : "TURNSTILE_SITE_KEY";
		throw new Error(
			`The demo Worker has ${present} but not ${missing[0]}; set both Turnstile secrets or neither.`,
		);
	}
	if (missing.length > 0) {
		warn(`Demo Turnstile is not configured (${missing.join(", ")}); Start fails closed.`);
	}
}
