/** The direction the first letter in a text gives it, as `dir="auto"` would where it can be used. */
export function directionOf(text: string): "ltr" | "rtl" | undefined {
	for (const char of text) {
		if (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(char)) return "rtl";
		if (/\p{L}/u.test(char)) return "ltr";
	}
	return undefined;
}
