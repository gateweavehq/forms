import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/forms/$form/entry")({
	server: {
		handlers: {
			GET: async ({ request, params }) => {
				const { getEntry } = await import("#/server/api");
				return getEntry(request, params.form);
			},
		},
	},
});
