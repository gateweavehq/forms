/** Copy this small module into a host build or serve a pinned release from the host. */
export function mountFormsFeedback({
	target,
	respondentOrigin,
	publicOrigin,
	form,
	context = {},
	entryLabel,
	closeLabel,
	directLabel,
}) {
	const origin = new URL(respondentOrigin);
	const publicForms = new URL(publicOrigin);
	if (
		origin.origin !== respondentOrigin ||
		publicForms.origin !== publicOrigin ||
		!["http:", "https:"].includes(origin.protocol) ||
		!["http:", "https:"].includes(publicForms.protocol) ||
		publicOrigin === respondentOrigin ||
		origin.origin === location.origin ||
		!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(form)
	)
		throw new Error("Invalid Forms embed configuration");
	const publicLink = `${publicOrigin}/f/${form}`;
	const contextSnapshot = Object.freeze({ ...context });
	const entry = document.createElement("button");
	entry.type = "button";
	entry.textContent = entryLabel;
	entry.style.minHeight = "44px";
	const direct = document.createElement("a");
	direct.href = publicLink;
	direct.textContent = directLabel;
	direct.style.display = "inline-flex";
	direct.style.minHeight = "44px";
	direct.style.alignItems = "center";
	const panel = document.createElement("div");
	panel.style.maxWidth = "640px";
	panel.style.width = "100%";
	panel.hidden = true;
	let frame;
	let lastNonce;
	function receive(event) {
		if (
			!frame ||
			event.source !== frame.contentWindow ||
			event.origin !== origin.origin ||
			event.data?.version !== 1
		)
			return;
		if (event.data.type === "ready") {
			const { nonce } = event.data;
			if (
				typeof nonce !== "string" ||
				!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(nonce) ||
				nonce === lastNonce
			)
				return;
			lastNonce = nonce;
			frame.contentWindow.postMessage(
				{ version: 1, type: "context", nonce, context: contextSnapshot },
				origin.origin,
			);
		} else if (
			event.data.type === "size" &&
			Number.isInteger(event.data.height) &&
			event.data.height >= 0 &&
			event.data.height <= 2400
		) {
			frame.style.height = `${Math.max(320, event.data.height)}px`;
		} else if (event.data.type === "close") {
			close();
		}
	}
	function close() {
		frame?.remove();
		frame = undefined;
		panel.hidden = true;
		entry.textContent = entryLabel;
		lastNonce = undefined;
	}
	entry.addEventListener("click", () => {
		if (frame) {
			close();
			return;
		}
		frame = document.createElement("iframe");
		frame.title = entryLabel;
		frame.src = `${origin.origin}/embed/${form}`;
		frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
		frame.style.width = "100%";
		frame.style.height = "640px";
		frame.style.border = "0";
		panel.append(frame);
		panel.hidden = false;
		entry.textContent = closeLabel;
	});
	window.addEventListener("message", receive);
	target.append(entry, direct, panel);
	return {
		close,
		destroy() {
			close();
			window.removeEventListener("message", receive);
			entry.remove();
			direct.remove();
			panel.remove();
		},
	};
}
