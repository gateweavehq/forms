// Starts the built app for the browser tests: one preview for each Playwright worker, from
// port 4771 (or FORMS_E2E_PORT) up, each with its own empty local database (own-servers.ts). It
// runs from Playwright's `webServer`, so it works the same on a laptop and in CI. Run `vite build`
// first.
import { randomBytes } from "node:crypto";
import { startServers } from "./own-servers.ts";
import { BASE_PORT, ROOT, WORKERS } from "./servers.ts";

await startServers({
	root: ROOT,
	count: WORKERS,
	basePort: BASE_PORT,
	// The respondent's origin is 127.0.0.1, and `localhost` alone may listen on ::1 only.
	host: "0.0.0.0",
	settings: (port) => ({
		// A Worker without the secret that signs sessions serves nothing. The tests get one of their
		// own, and the .dev.vars at the repository root is left alone.
		secrets: [`BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`],
		config: (built) => {
			built.vars = {
				...built.vars,
				BETTER_AUTH_URL: `http://localhost:${port}`,
				FORMS_RESPONDENT_ORIGIN: `http://127.0.0.1:${port}`,
			};
		},
	}),
});
