import { createServerFn } from "@tanstack/react-start";

/** Whether this is the public demo of made-up forms. The respondent's pages may ask; no session is read. */
export const getDemoMode = createServerFn({ method: "GET" }).handler(async () => {
	const { demoMode } = await import("#/server/demo");
	return demoMode();
});
