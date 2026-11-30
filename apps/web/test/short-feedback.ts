/** A made-up two-card feedback form with optional contact kept apart. */
export function shortFeedback(id: string) {
	return {
		version: 1,
		id,
		title: "Made-up quick feedback",
		controller: { name: "Made-up Feedback Team", contact: "feedback@example.test" },
		sections: [
			{
				type: "questions",
				id: "quick",
				title: "Two quick questions",
				questions: [
					{
						id: "rating",
						type: "single_choice",
						label: "How was the visit?",
						required: true,
						options: [
							{ id: "good", label: "Good" },
							{ id: "okay", label: "Okay" },
						],
					},
					{ id: "note", type: "short_text", label: "What could be better?" },
					{ id: "contact", type: "email", label: "May we contact you?", detached: true },
				],
			},
		],
	};
}
