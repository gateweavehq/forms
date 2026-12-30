/** A length of time for a person: seconds under a minute, minutes and seconds above. */
export function duration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds} s`;
	const rest = seconds % 60;
	return rest === 0
		? `${Math.floor(seconds / 60)} min`
		: `${Math.floor(seconds / 60)} min ${rest} s`;
}

/** Keep 0% and 100% for cases where nobody or everybody is counted. */
export function percent(share: number): string {
	const whole = Math.round(share * 100);
	if (whole === 0 && share > 0) return "<1%";
	if (whole === 100 && share < 1) return ">99%";
	return `${whole}%`;
}

/**
 * A moment as text, in UTC. The server renders the page before the browser does, and the two
 * must write the same thing: the browser's own time zone would differ from the server's.
 */
export function moment(time: number): string {
	return `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** A number with at most one decimal. */
export function rounded(value: number): string {
	return String(Math.round(value * 10) / 10);
}
