import { useEffect, useRef } from "react";

interface TurnstileApi {
	render(
		element: HTMLElement,
		options: {
			sitekey: string;
			action?: string;
			callback: (token: string) => void;
			"expired-callback": () => void;
			"error-callback": () => void;
		},
	): string;
	remove(widget: string): void;
}

declare global {
	interface Window {
		turnstile?: TurnstileApi;
	}
}

const SCRIPT_ID = "cf-turnstile-api";
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let loading: Promise<void> | undefined;

/** Loads Cloudflare's script once. The CSP allows this host only where the demo asks for it. */
export function loadTurnstile(): Promise<void> {
	if (window.turnstile) return Promise.resolve();
	loading ??= new Promise((resolve, reject) => {
		const existing = document.getElementById(SCRIPT_ID);
		const script =
			existing instanceof HTMLScriptElement ? existing : document.createElement("script");
		if (!existing) {
			script.id = SCRIPT_ID;
			script.src = SCRIPT_SRC;
			script.async = true;
			script.defer = true;
		}
		script.addEventListener("load", () => resolve(), { once: true });
		script.addEventListener(
			"error",
			() => {
				script.remove();
				loading = undefined;
				reject(new Error("turnstile script failed"));
			},
			{ once: true },
		);
		if (!existing) document.head.appendChild(script);
	});
	return loading;
}

/**
 * Cloudflare Turnstile, rendered only where the deployment gives its site key. The token it
 * calls back with is sent once, when Start is pressed; a failed start remounts the widget for
 * a fresh one.
 */
export function Turnstile({
	siteKey,
	onToken,
	onProblem,
}: {
	siteKey: string;
	onToken: (token: string | undefined) => void;
	onProblem: () => void;
}) {
	const host = useRef<HTMLDivElement>(null);
	const tokenCallback = useRef(onToken);
	const problemCallback = useRef(onProblem);
	tokenCallback.current = onToken;
	problemCallback.current = onProblem;

	useEffect(() => {
		let cancelled = false;
		let widget: string | undefined;
		loadTurnstile()
			.then(() => {
				if (cancelled || !host.current) return;
				if (!window.turnstile) {
					problemCallback.current();
					return;
				}
				widget = window.turnstile.render(host.current, {
					sitekey: siteKey,
					action: "start-response",
					callback: (token) => tokenCallback.current(token),
					"expired-callback": () => tokenCallback.current(undefined),
					"error-callback": () => {
						tokenCallback.current(undefined);
						problemCallback.current();
					},
				});
			})
			.catch(() => problemCallback.current());
		return () => {
			cancelled = true;
			if (widget && window.turnstile) window.turnstile.remove(widget);
		};
	}, [siteKey]);

	return <div ref={host} className="min-h-[65px]" data-testid="turnstile" data-sitekey={siteKey} />;
}
