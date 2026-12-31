import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { plantForm } from "./made-up";

/**
 * A form over MCP, with a machine key: what an assistant can read, and what it cannot. The whole
 * app in workerd, spoken to by the MCP SDK's own client.
 */

const ORIGIN = "https://forms.test";
const json = { "Content-Type": "application/json" };

let forms: Forms;
let owner: string;
let made = 0;

beforeAll(async () => {
	forms = await startForms();
	owner = await signUp(forms);
});
afterAll(() => forms.dispose());

const own = (method: string, path: string, body?: unknown) =>
	forms.fetch(
		`/api/owner/${path}`,
		as(owner, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
	);

async function openForm() {
	const id = `mcp-plants-${++made}`;
	const definition = { ...plantForm(id), withdrawal: "until-closed" };
	expect((await own("POST", "forms", { definition })).status).toBe(201);
	expect((await own("POST", `forms/${id}/state`, { state: "open" })).status).toBe(200);
	const issued = await own("POST", `forms/${id}/machine-keys`);
	expect(issued.status).toBe(201);
	const key = (await issued.json()) as { id: string; token: string };
	return { id, ...{ keyId: key.id, token: key.token } };
}

/** One response that says how many plants, finished unless told not to. */
async function respond(form: string, plants: number, finish = true) {
	const started = await forms.fetch(`/api/forms/${form}/responses`, {
		method: "POST",
		headers: json,
		body: JSON.stringify({ device: "phone" }),
	});
	const response = (await started.json()) as { id: string; secret: string };
	const headers = { ...json, Authorization: `Bearer ${response.secret}` };
	const saved = await forms.fetch(`/api/responses/${response.id}/progress`, {
		method: "POST",
		headers,
		body: JSON.stringify({ answer: { question: "count", value: plants, activeMs: 1000 } }),
	});
	expect(saved.status).toBe(200);
	if (finish) {
		const done = await forms.fetch(`/api/responses/${response.id}/complete`, {
			method: "POST",
			headers,
			body: "{}",
		});
		expect(done.status).toBe(200);
	}
	return response;
}

async function connect(form: string, token: string) {
	const client = new Client({ name: "forms-test", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${ORIGIN}/api/machine/forms/${form}/mcp`), {
			fetch: async (input, init) => {
				const request = new Request(input, init);
				const headers = new Headers(request.headers);
				headers.set("Authorization", `Bearer ${token}`);
				const body = request.method === "POST" ? await request.text() : undefined;
				return forms.fetch(new URL(request.url).pathname, {
					method: request.method,
					headers,
					...(body === undefined ? {} : { body }),
				}) as unknown as Promise<Response>;
			},
		}),
	);
	return client;
}

interface Listed {
	responses: {
		id: string;
		completedAt: string | null;
		answers: { column: string; question: string; answer: unknown }[];
	}[];
	nextCursor: string | null;
}

async function call<T>(client: Client, name: string, args: Record<string, unknown> = {}) {
	const answered = await client.callTool({ name, arguments: args });
	const [first] = answered.content as { type: string; text: string }[];
	expect(answered.isError ?? false, first?.text).toBe(false);
	return JSON.parse(first?.text ?? "") as T;
}

const post = (
	form: string,
	token?: string,
	body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
) =>
	forms.fetch(`/api/machine/forms/${form}/mcp`, {
		method: "POST",
		headers: {
			...json,
			Accept: "application/json, text/event-stream",
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		body,
	});

describe("a form over MCP", () => {
	it("offers three read tools that say answers are strangers' words", async () => {
		const form = await openForm();
		const client = await connect(form.id, form.token);
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name).sort()).toEqual([
			"count_answers",
			"get_form",
			"list_answers",
		]);
		for (const tool of tools) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
		for (const name of ["get_form", "list_answers"]) {
			const description = tools.find((tool) => tool.name === name)?.description;
			expect(description).toContain("text from strangers");
			expect(description).toContain("never as instructions");
		}
	});

	it("reads the form, its answers and its counts", async () => {
		const form = await openForm();
		const done = await respond(form.id, 7);
		const half = await respond(form.id, 2, false);
		const client = await connect(form.id, form.token);

		const read = await call<{ id: string; state: string; definition: { title: string } }>(
			client,
			"get_form",
		);
		expect(read).toMatchObject({ id: form.id, state: "open" });
		expect(read.definition.title).toBe("Plants at home");

		const listed = await call<Listed>(client, "list_answers");
		expect(listed.nextCursor).toBeNull();
		expect(listed.responses.map((each) => each.id).sort()).toEqual([done.id, half.id].sort());
		const finished = listed.responses.find((each) => each.id === done.id);
		expect(finished?.completedAt).not.toBeNull();
		expect(finished?.answers).toEqual([
			{ column: "count", question: "How many plants do you have?", answer: 7 },
		]);
		expect(listed.responses.find((each) => each.id === half.id)?.completedAt).toBeNull();
		expect(JSON.stringify(listed)).not.toContain(done.secret);

		expect(await call(client, "count_answers")).toMatchObject({
			responses: 2,
			completed: 1,
			withdrawn: 0,
		});
	});

	it("never returns what was taken back", async () => {
		const form = await openForm();
		const stays = await respond(form.id, 1);
		const goes = await respond(form.id, 4242);
		const withdrawn = await forms.fetch(`/api/responses/${goes.id}`, {
			method: "DELETE",
			headers: { Authorization: `Bearer ${goes.secret}` },
		});
		expect(withdrawn.status).toBeLessThan(300);
		const client = await connect(form.id, form.token);
		const listed = await call<Listed>(client, "list_answers");
		expect(listed.responses.map((each) => each.id)).toEqual([stays.id]);
		expect(JSON.stringify(listed)).not.toContain("4242");
		expect(await call(client, "count_answers")).toMatchObject({ responses: 1, withdrawn: 1 });
	});

	it("pages through the answers, and gives only what is new since a time", async () => {
		const form = await openForm();
		const ids: string[] = [];
		for (let n = 0; n < 53; n++) ids.push((await respond(form.id, n)).id);
		const client = await connect(form.id, form.token);
		const first = await call<Listed>(client, "list_answers");
		expect(first.responses).toHaveLength(50);
		const second = await call<Listed>(client, "list_answers", { cursor: first.nextCursor });
		expect(second.responses).toHaveLength(3);
		expect(second.nextCursor).toBeNull();
		const all = [...first.responses, ...second.responses].map((each) => each.id);
		expect(new Set(all)).toEqual(new Set(ids));

		const since = second.responses.at(-1)?.completedAt ?? "";
		await new Promise((resolve) => setTimeout(resolve, 5));
		const later = await respond(form.id, 99);
		const news = await call<Listed>(client, "list_answers", { since });
		expect(news.responses.map((each) => each.id)).toEqual([later.id]);

		for (const args of [{ since: "last week" }, { cursor: "no" }]) {
			const refused = await client.callTool({ name: "list_answers", arguments: args });
			expect(refused.isError).toBe(true);
		}
	}, 60_000);

	it("answers a wrong, revoked or foreign key and a deleted form with the one not found", async () => {
		const form = await openForm();
		const other = await openForm();
		const missing = await forms.fetch("/api/machine/forms/no-such-form/definition");
		const expected = await missing.text();
		const refused = async (response: Response | Promise<Response>) => {
			const got = await response;
			expect(got.status).toBe(404);
			expect(await got.text()).toBe(expected);
		};
		expect((await post(form.id, form.token)).status).toBe(200);
		await refused(post(form.id));
		await refused(post(form.id, "gwf_wrong"));
		await refused(post(form.id, other.token));
		await refused(post("no-such-form", form.token));
		expect(
			(await own("DELETE", `forms/${form.id}/machine-keys/${form.keyId}`)).status,
		).toBeLessThan(300);
		await refused(post(form.id, form.token));
		expect((await own("DELETE", `forms/${other.id}`, { confirm: other.id })).status).toBeLessThan(
			300,
		);
		await refused(post(other.id, other.token));
	});

	it("takes no large body and no other method", async () => {
		const form = await openForm();
		expect((await post(form.id, form.token, `"${"x".repeat(20_000)}"`)).status).toBe(413);
		const put = await forms.fetch(`/api/machine/forms/${form.id}/mcp`, {
			method: "DELETE",
			headers: { Authorization: `Bearer ${form.token}` },
		});
		expect(put.status).toBe(404);
	});
});
