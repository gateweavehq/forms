import { expect, it } from "vitest";
import { directionOf } from "./bidi";

it("takes the direction of the first letter", () => {
	expect(directionOf("Room 4")).toBe("ltr");
	expect(directionOf("12 غرفة")).toBe("rtl");
	expect(directionOf("שלום world")).toBe("rtl");
	expect(directionOf("東京 غرفة")).toBe("ltr");
});

it("takes no direction from a digit, an Arabic one included", () => {
	expect(directionOf("٣ rooms")).toBe("ltr");
	expect(directionOf("٣")).toBeUndefined();
	expect(directionOf("")).toBeUndefined();
});

it("knows the right-to-left letters past the first 65,536 characters", () => {
	expect(directionOf("𞤀𞤣𞤤𞤢𞤥")).toBe("rtl");
});
