/** Whether both public-demo Turnstile secret bindings exist by name. Values stay write-only. */
export function hasDemoTurnstileSecrets(secretNames) {
	const secrets = new Set(secretNames ?? []);
	return secrets.has("TURNSTILE_SITE_KEY") && secrets.has("TURNSTILE_SECRET_KEY");
}

/**
 * Checks the secret names of an existing demo Worker before anything is migrated or deployed: a
 * demo without both Turnstile secrets cannot start a response. A new Worker (`null`) passes,
 * because its first deploy is what makes the Worker the secrets are then set on; it gets its
 * BETTER_AUTH_SECRET from that deploy's secrets file.
 */
export function checkDemoSecrets(secretNames) {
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
			`The demo Worker has ${present} but not ${missing[0]}; set both Turnstile secrets.`,
		);
	}
	if (missing.length > 0) {
		throw new Error(`The demo Worker lacks ${missing.join(", ")}; set both, then deploy again.`);
	}
}
