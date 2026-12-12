import { createFileRoute } from "@tanstack/react-router";

/** The machine addresses are one module on the server; this hands every request to it. */
async function toMachine(request: Request, path: string | undefined): Promise<Response> {
	const { handleMachine } = await import("#/server/machine-api");
	return handleMachine(request, path ?? "");
}

export const Route = createFileRoute("/api/machine/$")({
	server: {
		handlers: {
			GET: ({ request, params }) => toMachine(request, params._splat),
			POST: ({ request, params }) => toMachine(request, params._splat),
			DELETE: ({ request, params }) => toMachine(request, params._splat),
		},
	},
});
