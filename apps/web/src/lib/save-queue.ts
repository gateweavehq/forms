import { type Progress, RequestFailed, saveMark } from "./client";

/** How long to wait before sending again after a failure, growing up to half a minute. */
const RETRY_DELAYS = [1_000, 2_000, 5_000, 10_000, 30_000];

/**
 * Where the queue keeps what has not arrived yet, so that closing the tab does not lose it:
 * `unsent` is what an earlier page left behind, sent first; `keep` hears the queue each time it
 * changes. Without one the queue lives in memory only.
 */
export interface SaveStore {
	readonly unsent: readonly Progress[];
	/** `done` is the one that has just left the queue. */
	keep(waiting: readonly Progress[], done?: Progress): void;
}

/**
 * Sends answers to the server one at a time and in order, and keeps the ones that did not
 * arrive until they do. The person goes on meanwhile: a slow connection on a phone must not
 * make the next card wait, and an answer must not be lost to it either.
 */
export class SaveQueue {
	readonly #send: (progress: Progress) => Promise<void>;
	readonly #onFailing: (failing: boolean, status?: number) => void;
	readonly #onRefused: (progress: Progress, status: number) => void;
	readonly #waiting: Progress[] = [];
	readonly #store: SaveStore | undefined;
	#sending = false;
	#failures = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#idle: Array<() => void> = [];
	#pushes = 0;

	/**
	 * `onFailing` hears when sending starts and stops failing for lack of a connection.
	 * `onRefused` hears of each thing the server would not take: it is not sent again, and the
	 * person has to be told, since what they answered is not stored. The status says why: the
	 * response is gone (404), or was finished elsewhere (409).
	 * `store` keeps the queue past the page; what it left unsent goes first, with the marks it
	 * had, so that an answer the server already stored is not counted twice.
	 */
	constructor(
		send: (progress: Progress) => Promise<void>,
		onFailing: (failing: boolean, status?: number) => void,
		onRefused: (progress: Progress, status: number) => void,
		store?: SaveStore,
	) {
		this.#send = send;
		this.#onFailing = onFailing;
		this.#onRefused = onRefused;
		this.#store = store;
		if (store && store.unsent.length > 0) {
			this.#waiting.push(...store.unsent);
			void this.#drain();
		}
	}

	/**
	 * Adds something to send, after everything already waiting. An answer is marked here, once,
	 * so that every sending of it carries the same mark: the server may have stored it although
	 * its reply never came, and must be able to tell this save from the next one of the same
	 * answer. A note of where the person is needs none: storing it twice changes nothing.
	 */
	push(progress: Progress): void {
		this.#pushes++;
		this.#waiting.push(progress.answer ? { ...progress, save: saveMark() } : progress);
		this.#store?.keep(this.#waiting);
		void this.#drain();
	}

	/** How many things have been pushed: whether the page saved anything since it last looked. */
	get pushes(): number {
		return this.#pushes;
	}

	/** Whether nothing is waiting or on its way. */
	get idle(): boolean {
		return this.#waiting.length === 0 && !this.#sending;
	}

	/** Tries again now instead of waiting for the next retry. */
	retry(): void {
		clearTimeout(this.#timer);
		void this.#drain();
	}

	/** Resolves once everything pushed so far has arrived. */
	settled(): Promise<void> {
		if (this.#waiting.length === 0 && !this.#sending) return Promise.resolve();
		return new Promise((resolve) => this.#idle.push(resolve));
	}

	/** Stops retrying, when the page that owns the queue goes away. */
	stop(): void {
		clearTimeout(this.#timer);
	}

	async #drain(): Promise<void> {
		if (this.#sending) return;
		this.#sending = true;
		clearTimeout(this.#timer);
		while (this.#waiting.length > 0) {
			const next = this.#waiting[0] as Progress;
			try {
				await this.#send(next);
			} catch (error) {
				const refused =
					error instanceof RequestFailed &&
					error.status >= 400 &&
					error.status < 500 &&
					error.status !== 408 &&
					error.status !== 429;
				// What the server refused will be refused again: sending it forever would hold
				// every later answer back behind it.
				if (!refused) {
					this.#sending = false;
					this.#failed(error instanceof RequestFailed ? error.status : undefined);
					return;
				}
				this.#onRefused(next, (error as RequestFailed).status);
			}
			this.#waiting.shift();
			this.#store?.keep(this.#waiting, next);
			if (this.#failures > 0) {
				this.#failures = 0;
				this.#onFailing(false);
			}
		}
		this.#sending = false;
		for (const resolve of this.#idle.splice(0)) resolve();
	}

	#failed(status?: number): void {
		const delay = RETRY_DELAYS[Math.min(this.#failures, RETRY_DELAYS.length - 1)];
		this.#failures++;
		this.#onFailing(true, status);
		this.#timer = setTimeout(() => void this.#drain(), delay);
	}
}
