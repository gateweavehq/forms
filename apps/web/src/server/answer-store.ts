import {
	type AnswerValue,
	addAnswer,
	emptyAnswers,
	type ResponseAnswers,
} from "@gateweave/forms-schema";
import { eq } from "drizzle-orm";
import type { Database } from "./db";
import { answer } from "./db/schema";

/** A response's answers in the shape the definition's package gives them. */
export async function readAnswers(db: Database, responseId: string): Promise<ResponseAnswers> {
	const rows = await db.select().from(answer).where(eq(answer.responseId, responseId)).all();
	const answers = emptyAnswers();
	for (const row of rows) {
		addAnswer(answers, row.questionId, row.itemId === "" ? undefined : row.itemId, {
			value: row.value === null ? null : (JSON.parse(row.value) as AnswerValue),
			activeMs: row.activeMs,
			changes: row.changes,
		});
	}
	return answers;
}
