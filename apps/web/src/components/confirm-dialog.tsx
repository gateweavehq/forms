import { type ReactNode, type Ref, useId } from "react";
import { strings } from "#/lib/strings";
import { Button } from "./ui/button";

/**
 * The question asked before a press that cannot be taken back. The button that goes ahead
 * repeats what it does. What opens it calls `showModal` on the ref.
 */
export function ConfirmDialog({
	ref,
	title,
	children,
	confirmLabel,
	confirmClass,
	disabled,
	onConfirm,
}: {
	ref: Ref<HTMLDialogElement>;
	title: string;
	children: ReactNode;
	confirmLabel: string;
	confirmClass?: string;
	disabled?: boolean;
	onConfirm: () => void;
}) {
	const titleId = useId();
	return (
		<dialog
			ref={ref}
			aria-labelledby={titleId}
			className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border bg-card p-5 text-card-foreground backdrop:bg-black/50"
		>
			<div className="flex flex-col gap-4">
				<h2 id={titleId} className="text-lg font-semibold">
					{title}
				</h2>
				{children}
				<div className="flex flex-wrap gap-2">
					<Button className={confirmClass} disabled={disabled} onClick={onConfirm}>
						{confirmLabel}
					</Button>
					<Button
						variant="outline"
						onClick={(event) => event.currentTarget.closest("dialog")?.close()}
					>
						{strings.owner.cancel}
					</Button>
				</div>
			</div>
		</dialog>
	);
}
