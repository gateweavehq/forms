import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { array, maxLength, pipe, strictObject, string } from "../src/shape";

/** The messages a schema gives, read through Standard Schema rather than by a direct parse. */
async function standardMessages(schema: v.GenericSchema, input: unknown) {
	const result = await schema["~standard"].validate(input);
	return (result.issues ?? []).map((issue) => issue.message);
}

const directMessages = (schema: v.GenericSchema, input: unknown) =>
	(v.safeParse(schema, input).issues ?? []).map((issue) => issue.message);

describe("the zod-shaped schemas, through Standard Schema", () => {
	// Valibot builds `~standard` with a closure over the schema it made; a wrapped copy needs its own.
	it("runs the same checks as a direct parse", async () => {
		const body = strictObject({ name: string() });
		const list = pipe(array(string()), maxLength("array", 1));
		const cases: [v.GenericSchema, unknown][] = [
			[body, {}],
			[body, []],
			[body, { name: "a", extra: 1 }],
			[list, ["a", 1]],
		];
		for (const [schema, input] of cases) {
			expect(await standardMessages(schema, input)).toEqual(directMessages(schema, input));
		}
	});
});

describe("a strict object", () => {
	it("names an inherited name as an unknown key", () => {
		const body = strictObject({ name: string() });
		expect(directMessages(body, { name: "a", toString: 1, constructor: 2 })).toEqual([
			'Unrecognized keys: "toString", "constructor"',
		]);
	});
});
