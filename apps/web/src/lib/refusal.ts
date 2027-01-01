import { strings } from "./strings";

/** What to say for a refused sign-in or sign-up: the app's own words for the ones it knows. */
export function refusal(error: { code?: string | undefined; status: number }): string {
	if (error.code === "SIGN_UP_CLOSED") return strings.auth.closed;
	if (error.code === "TOO_MANY_TRIES" || error.status === 429) return strings.auth.tooMany;
	if (error.code === "INVALID_EMAIL_OR_PASSWORD") return strings.auth.wrong;
	if (
		error.code === "USER_ALREADY_EXISTS" ||
		error.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"
	) {
		return strings.auth.exists;
	}
	if (error.code === "PASSWORD_TOO_SHORT") return strings.auth.tooShort;
	if (error.code === "INVALID_ORIGIN") return strings.auth.wrongAddress;
	return strings.auth.failed;
}
