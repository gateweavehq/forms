import { Refusal } from "./refusal";

/** Counts one more use of an address against its ceiling. */
export async function withinCeiling(
	limiter: RateLimit,
	key: string,
	busy: string,
	details: Record<string, unknown> = {},
): Promise<void> {
	try {
		const { success } = await limiter.limit({ key });
		if (!success) throw new Refusal(429, busy, details);
	} catch (error) {
		// A counter that cannot be read must not keep a real respondent out.
		if (error instanceof Refusal) throw error;
	}
}
