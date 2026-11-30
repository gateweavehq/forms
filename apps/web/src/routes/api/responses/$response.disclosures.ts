import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/responses/$response/disclosures")({
	server: {
		handlers: {
			GET: async ({ request, params }) => {
				const { getPrivateDisclosures } = await import("#/server/api");
				return getPrivateDisclosures(request, params.response);
			},
		},
	},
});
