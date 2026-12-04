/** Why something a respondent sent was not stored. `status` is the HTTP status it answers with. */
export class Refusal extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly details: Record<string, unknown> = {},
	) {
		super(message);
	}
}
