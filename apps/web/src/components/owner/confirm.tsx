import { type ReactNode, useRef, useState } from "react";
import { announce } from "#/lib/announce";
import { ConfirmDialog } from "../confirm-dialog";
import { LiveButton } from "../live-button";
import { refusalText } from "./bring-in";

/**
 * A button that asks before it acts. The dialog says what will be removed, in numbers, and the
 * button that goes ahead repeats what it does: nobody should delete a study's answers by
 * pressing "OK".
 *
 * With `typed`, the person also has to type something that names what they are deleting, and
 * the button waits for it. What they typed is handed on, so that the server can ask the same.
 *
 * With `done`, going ahead moves the focus to the heading of the part of the page the button was
 * in, or of the page once that part is gone, and says the words. The button is often gone with
 * what it removed, and a keyboard or a screen reader would be left at the top with no word.
 */
export function ConfirmButton({
	label,
	title,
	children,
	confirmLabel,
	onConfirm,
	done,
	typed,
	variant = "outline",
}: {
	label: string;
	title: string;
	/** What it removes, for the person to read before agreeing. */
	children: ReactNode;
	confirmLabel: string;
	/** `false` when it did not happen and the page says so itself: then `done` is not said. */
	onConfirm: (typed: string) => Promise<unknown>;
	done?: string;
	/**
	 * What has to be typed first, and the line that asks for it: with `expected`, exactly that;
	 * with `password`, anything, hidden as it is typed, for the server to check.
	 */
	typed?: { label: string; expected: string } | { label: string; password: true };
	variant?: "primary" | "outline" | "ghost";
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string>();
	const [text, setText] = useState("");
	/** The heading over the button, found while the button is still on the page. */
	const above = useRef<HTMLElement | null>(null);
	const secret = typed !== undefined && "password" in typed;
	const matches =
		!typed ||
		("password" in typed
			? text.length > 0
			: text.trim().toLowerCase() === typed.expected.trim().toLowerCase());

	const confirm = async () => {
		setBusy(true);
		setFailure(undefined);
		try {
			// A password is handed on as typed: a space can be part of one.
			const result = await onConfirm(secret ? text : text.trim());
			dialog.current?.close();
			if (done) settle(above.current, result === false ? undefined : done);
		} catch (error) {
			setFailure(refusalText(error).message);
		}
		setBusy(false);
	};

	return (
		<>
			{/* It opens a dialog through the page's script, so it waits for the script. */}
			<LiveButton
				variant={variant}
				onClick={(event) => {
					above.current = event.currentTarget.closest("section")?.querySelector("h2") ?? null;
					setText("");
					setFailure(undefined);
					dialog.current?.showModal();
				}}
			>
				{label}
			</LiveButton>
			<ConfirmDialog
				ref={dialog}
				title={title}
				confirmLabel={confirmLabel}
				confirmClass="bg-destructive text-white hover:bg-destructive/90"
				disabled={busy || !matches}
				onConfirm={() => void confirm()}
			>
				<div className="flex flex-col gap-2 text-sm">{children}</div>
				{typed && (
					<label className="flex flex-col gap-1.5 text-sm font-medium break-words">
						{typed.label}
						<input
							type={secret ? "password" : "text"}
							autoComplete={secret ? "current-password" : "off"}
							autoCapitalize="off"
							spellCheck={false}
							className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base font-normal"
							value={text}
							onChange={(event) => setText(event.target.value)}
						/>
					</label>
				)}
				{failure && (
					<p role="alert" className="font-medium text-destructive">
						{failure}
					</p>
				)}
			</ConfirmDialog>
		</>
	);
}

/** Once the page shows what came of it: the focus to a heading that is still there. */
function settle(above: HTMLElement | null, words: string | undefined): void {
	requestAnimationFrame(() =>
		requestAnimationFrame(() => {
			const heading = above?.isConnected ? above : document.querySelector<HTMLElement>("h1");
			if (heading) {
				heading.tabIndex = -1;
				heading.focus({ preventScroll: true });
			}
			if (words) announce(words);
		}),
	);
}
