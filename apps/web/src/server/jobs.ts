import { eq } from "drizzle-orm";
import type { Database } from "./db";
import { cronRun } from "./db/schema";

/** One step of the cron: its name in `GET /health/jobs`, and its work. */
export interface Step {
	name: "demo-retention" | "ended-sessions";
	run: () => Promise<void>;
}

/**
 * Runs each step and keeps when it ran and whether it worked. A step that fails stops none of the
 * others, and the run still ends as failed, with the first failure. A record that cannot be written
 * is tried once more, so that one failed write doesn't leave the run before as the last.
 */
export async function runSteps(db: Database, steps: readonly Step[]): Promise<void> {
	const failures: unknown[] = [];
	for (const { name, run } of steps) {
		let ok = true;
		try {
			await run();
		} catch (error) {
			ok = false;
			failures.push(error);
			// The error's name only: its message is not ours to vouch for.
			console.error(`cron: ${name} failed (${error instanceof Error ? error.name : "unknown"})`);
		}
		const last = { ranAt: Date.now(), ok };
		const record = () =>
			db
				.insert(cronRun)
				.values({ job: name, ...last })
				.onConflictDoUpdate({ target: cronRun.job, set: last });
		try {
			await record().catch(record);
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length > 0) throw failures[0];
}

const respondentJob = "respondent-api";

/** A single failure marker, never a response id or a record per request. */
export async function markRespondentFailure(db: Database): Promise<void> {
	const last = { ranAt: Date.now(), ok: false };
	await db
		.insert(cronRun)
		.values({ job: respondentJob, ...last })
		.onConflictDoUpdate({ target: cronRun.job, set: last });
}

interface JobHealth {
	name: Step["name"] | typeof respondentJob;
	/** Minutes since the last run, or null before the first. */
	ageMinutes: number | null;
	state: "ok" | "late" | "failed";
}

/** Each job's age and state: late before its first run, and past twice its interval and 15 minutes. */
async function jobsOf(
	db: Database,
	names: readonly Step["name"][],
	intervalMinutes: number,
): Promise<JobHealth[]> {
	// A readable database may still be unable to save. The batch leaves no probe row.
	const probe = "health-write";
	await db.batch([
		db.insert(cronRun).values({ job: probe, ranAt: 0, ok: true }),
		db.delete(cronRun).where(eq(cronRun.job, probe)),
	]);
	const rows = await db.select().from(cronRun);
	const now = Date.now();
	const jobs = names.map<JobHealth>((name) => {
		const row = rows.find(({ job }) => job === name);
		const age = row ? Math.max(0, now - row.ranAt) / 60_000 : null;
		const late = age === null || age > 2 * intervalMinutes + 15;
		return {
			name,
			ageMinutes: age === null ? null : Math.floor(age),
			state: row && !row.ok ? "failed" : late ? "late" : "ok",
		};
	});
	// This is an incident window, not a scheduled job. No traffic is normal.
	const failure = rows.find((row) => row.job === respondentJob);
	if (failure && now - failure.ranAt < 15 * 60_000) {
		jobs.push({ name: respondentJob, state: "failed", ageMinutes: null });
	}
	return jobs;
}

/**
 * The answer to `GET /health/jobs`, for anyone: names, ages and states, and nothing else. 503
 * unless every job is ok, and with an empty list when the database cannot be read.
 */
export async function jobsHealth(
	db: Database,
	names: readonly Step["name"][],
	intervalMinutes: number,
): Promise<Response> {
	let jobs: JobHealth[] = [];
	let ok = false;
	try {
		jobs = await jobsOf(db, names, intervalMinutes);
		ok = jobs.every((job) => job.state === "ok");
	} catch {
		// A failed query is logged where `createDb` is; the answer says no more than that.
	}
	return Response.json(
		{ ok, jobs },
		{ status: ok ? 200 : 503, headers: { "Cache-Control": "public, max-age=60" } },
	);
}
