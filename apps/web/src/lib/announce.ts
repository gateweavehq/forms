/**
 * Says something to a screen reader that the page shows only by what is gone. The region is in
 * the root document and stays there: one made together with its words is often not read.
 */
export function announce(text: string): void {
	const region = document.querySelector("[data-announcer]");
	if (!region) return;
	// Emptied first, and filled a moment later, so that the same words twice are said twice.
	region.textContent = "";
	setTimeout(() => {
		region.textContent = text;
	}, 100);
}
