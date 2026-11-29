import { z } from "zod";

const SITE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const answerSchema = z.object({
	success: z.boolean(),
	action: z.string().optional(),
	hostname: z.string().optional(),
});

/**
 * Asks Cloudflare whether a Turnstile token is good. No network address is sent: Forms does not
 * read it, and Cloudflare's edge already sees the request. `undefined` means the check itself
 * could not be made, which is the deployment's problem and not the respondent's token.
 */
export async function turnstilePasses(
	secret: string,
	token: string,
	hostname: string,
): Promise<boolean | undefined> {
	let response: Response;
	try {
		response = await fetch(SITE_VERIFY, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ secret, response: token }),
			redirect: "manual",
			signal: AbortSignal.timeout(5_000),
		});
	} catch {
		return undefined;
	}
	if (!response.ok) return undefined;
	try {
		const answer = answerSchema.parse(await response.json());
		return answer.success && answer.action === "start-response" && answer.hostname === hostname;
	} catch {
		return undefined;
	}
}
