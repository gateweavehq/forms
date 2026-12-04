import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/responses/$response/feedback-preview")({
	server: {
		handlers: {
			POST: async ({ request, params }) => {
				const { postFeedbackPreview } = await import("#/server/api");
				return postFeedbackPreview(request, params.response);
			},
		},
	},
});
