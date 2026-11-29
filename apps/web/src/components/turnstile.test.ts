import { afterEach, expect, it, vi } from "vitest";
import { loadTurnstile } from "./turnstile";

afterEach(() => vi.unstubAllGlobals());

it("loads a fresh Turnstile script after a network failure", async () => {
	let script: Script | undefined;
	class Script extends EventTarget {
		remove() {
			script = undefined;
		}
	}
	const appendChild = vi.fn((element: Script) => {
		script = element;
	});
	vi.stubGlobal("window", {});
	vi.stubGlobal("HTMLScriptElement", Script);
	vi.stubGlobal("document", {
		getElementById: () => script ?? null,
		createElement: () => new Script(),
		head: { appendChild },
	});

	const first = loadTurnstile();
	const failedScript = script;
	expect(failedScript).toBeDefined();
	failedScript?.dispatchEvent(new Event("error"));
	await expect(first).rejects.toThrow("turnstile script failed");

	const retry = loadTurnstile();
	expect(script).toBeDefined();
	expect(script).not.toBe(failedScript);
	script?.dispatchEvent(new Event("load"));
	await expect(retry).resolves.toBeUndefined();
	expect(appendChild).toHaveBeenCalledTimes(2);
});
