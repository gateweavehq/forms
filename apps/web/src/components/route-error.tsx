import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { referenceIn } from "#/lib/error-reference";
import { strings } from "#/lib/strings";
import { Notice } from "./notice";
import { Button } from "./ui/button";

/**
 * What Chrome, Firefox and Safari say when a code file of the page cannot be loaded, as after a
 * release. The router loads the page new once for each such text; Safari's names no file, so a tab
 * that lives through a second release gets this screen instead.
 */
const CODE_NOT_LOADED =
	/^(?:(?:Failed to fetch|error loading) dynamically imported module|Importing a module script failed)/;

/**
 * What a page shows when it fails to load, with a retry. No more than that it failed, never the
 * error's own message: it comes from the server, and what failed there may have put anything in
 * it, as a failed database query once put its statement and values. A reference, if the failure
 * has one, is shown so that whoever runs the server can find it in the log.
 */
export function RouteError({ error }: ErrorComponentProps) {
	const router = useRouter();
	const reference = referenceIn(error);
	return (
		<Notice
			title={strings.error.title}
			action={
				<Button
					variant="outline"
					onClick={() => {
						// Asking again would ask for the same missing file: only a new page has the new names.
						if (error instanceof Error && CODE_NOT_LOADED.test(error.message))
							window.location.reload();
						else void router.invalidate();
					}}
				>
					{strings.error.retry}
				</Button>
			}
		>
			{strings.error.body}
			{reference && (
				<>
					{" "}
					{strings.error.reference} <code>{reference}</code>.
				</>
			)}
		</Notice>
	);
}
