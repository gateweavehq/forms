import { defineConfig, devices } from "@playwright/test";
import { READY } from "./e2e/own-servers.ts";
import { PORT, WORKERS } from "./e2e/servers.ts";

export default defineConfig({
	testDir: "e2e",
	timeout: 60_000,
	expect: { timeout: 10_000 },
	// A worker has a server of its own, and its tests share that but never data: every test starts
	// its own response. So as many run at once as the machine has room for (e2e/servers.ts).
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	retries: 0,
	workers: WORKERS,
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: {
		baseURL: `http://localhost:${PORT}`,
		// Chromium 159 blocks loopback-to-loopback frames as local network access. These tests
		// use two loopback names to exercise origin and CSP checks in one local Worker.
		launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] },
		trace: "retain-on-failure",
	},
	// A form is answered on a phone as often as at a desk, and the two are not the same page:
	// touch against a keyboard, one narrow column against a wide one. Every test runs on both.
	projects: [
		{
			name: "phone",
			use: {
				browserName: "chromium",
				viewport: { width: 390, height: 844 },
				deviceScaleFactor: 3,
				isMobile: true,
				hasTouch: true,
			},
		},
		{ name: "desk", use: { ...devices["Desktop Chrome"] } },
	],
	// The tests run against the production build, which is what answers with the page's security
	// policy. One command starts every worker's server, all at the same time.
	webServer: {
		command: "node e2e/server.mjs",
		wait: { stdout: READY },
		timeout: 120_000,
		stdout: "ignore",
		stderr: "pipe",
	},
});
