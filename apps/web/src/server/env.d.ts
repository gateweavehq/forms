// Optional configuration. Required secrets are declared under `secrets.required` in
// wrangler.jsonc, which is what `wrangler types` generates the rest of `Cloudflare.Env` from.
declare namespace Cloudflare {
	interface Env {
		/** Public URL of the app. Inferred from the request when unset. */
		BETTER_AUTH_URL?: string;
		/** Distinct public origin used only for embedded respondent pages and APIs. */
		FORMS_RESPONDENT_ORIGIN?: string;
		/**
		 * Who may make an account: whole addresses, separated by commas. Anyone when unset. An
		 * entry that names a domain is ignored. See src/lib/sign-up-allow.ts.
		 */
		SIGN_UP_ALLOW?: string;
		/**
		 * `"1"` serves the made-up forms in `examples/` from their files and lets a signed-in
		 * person add them to their account. Set in local development and in the tests' build,
		 * never on a deployment.
		 */
		FORMS_EXAMPLES?: string;
		/** `"1"` allows an owner to switch from open to private entry. */
		FORMS_PRIVATE_ENTRY?: string;
		/**
		 * `"1"` makes this the public demo: it serves the examples, closes sign-up, asks
		 * Turnstile before a response starts, and its cron deletes what responses hold.
		 */
		FORMS_DEMO?: string;
		/** `cloud` only on Gateweave's public demo; local development leaves it unset. */
		GATEWEAVE_ENVIRONMENT?: string;
		/** Public key of the demo's Turnstile widget. */
		TURNSTILE_SITE_KEY?: string;
		/** Secret the demo checks the widget's tokens with. */
		TURNSTILE_SECRET_KEY?: string;
		/** Hostname a good token has to have been made on. */
		TURNSTILE_HOSTNAME?: string;
	}
}
