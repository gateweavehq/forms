import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/forms/$form/disclosures")({
	server: {
		handlers: {
			GET: async ({ request, params }) => {
				const { getEntryDisclosures } = await import("#/server/api");
				return getEntryDisclosures(request, params.form);
			},
		},
	},
});
