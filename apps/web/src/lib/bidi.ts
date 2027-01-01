/** The scripts written from right to left, those outside the first 65,536 characters included. */
const RIGHT_TO_LEFT =
	/[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Mende_Kikakui}\p{Script=Yezidi}]/u;

/**
 * The direction the first letter in a text gives it, as `dir="auto"` would where it can be used.
 * Digits give none, Arabic ones included.
 */
export function directionOf(text: string): "ltr" | "rtl" | undefined {
	for (const char of text) if (/\p{L}/u.test(char)) return RIGHT_TO_LEFT.test(char) ? "rtl" : "ltr";
	return undefined;
}
