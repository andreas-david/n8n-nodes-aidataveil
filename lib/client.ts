import type { IDataObject, IExecuteFunctions, IHttpRequestMethods } from 'n8n-workflow';
import { NodeOperationError, sleep } from 'n8n-workflow';
import type { ApiReplacement } from './mapping';

export type AnonymizeParams = {
	text: string;
	lang: string;
	mode: string;
	prefix?: string;
	ruleset?: string;
	allowlist?: string[];
	maskCountries?: boolean;
	rules?: Array<{ label: string; pattern: string; mask?: string }>;
	/** How long to wait for a text that is processed in the background, in seconds. */
	maxWaitSeconds: number;
};

export type AnonymizeResult = {
	text: string;
	replacements: ApiReplacement[];
	infos: IDataObject;
	usage: IDataObject;
	meta: IDataObject;
};

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
	) {
		super(`${status} ${code}`);
	}
}

type Response = { statusCode: number; body: IDataObject };

async function call(
	ctx: IExecuteFunctions,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
): Promise<Response> {
	const cred = await ctx.getCredentials('aiDataVeilApi');
	const base = String(cred.baseUrl || 'https://api.aidataveil.eu').replace(/\/+$/, '');
	const res = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'aiDataVeilApi', {
		method,
		url: base + path,
		body,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	})) as { statusCode: number; body: IDataObject };
	if (res.statusCode >= 400) throw new ApiError(res.statusCode, String(res.body?.error ?? ''));
	return res;
}

/** A readable message for the user. It never contains the key or any text. */
export function friendly(e: unknown): string {
	if (!(e instanceof ApiError)) {
		return String((e as Error)?.message ?? 'Request failed').replace(/veil_[A-Za-z0-9]+/g, '[key]');
	}
	switch (e.status) {
		case 401:
			return 'The API key is wrong, deleted or switched off, or the account is blocked';
		case 413:
			return 'The text is too long for an immediate answer';
		case 429:
			return e.code === 'too_many_jobs'
				? 'Too many long texts are waiting for this account (at most 20). Try again in a moment'
				: 'The monthly token limit of the account is used up. Raise the plan or wait for the next month';
		case 502:
		case 503:
			return 'AI Data Veil is not available right now, try again in a moment';
	}
	if (e.status >= 500) return 'AI Data Veil is not available right now, try again in a moment';
	return `AI Data Veil refused the request (${e.code || e.status})`;
}

function requestBody(p: AnonymizeParams): IDataObject {
	const body: IDataObject = { text: p.text, lang: p.lang, mode: p.mode };
	if (p.prefix) body.prefix = p.prefix;
	if (p.ruleset) body.ruleset = p.ruleset;
	if (p.allowlist && p.allowlist.length > 0) body.allowlist = p.allowlist;
	if (p.maskCountries) body.options = { mask_countries: true };
	if (p.rules && p.rules.length > 0) body.rules = p.rules as unknown as IDataObject[];
	return body;
}

const asList = (v: unknown): ApiReplacement[] => (Array.isArray(v) ? (v as ApiReplacement[]) : []);
const asObject = (v: unknown): IDataObject =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as IDataObject) : {};

/**
 * Veils one text. Short texts come back at once. Longer ones are accepted (202) and processed in the background:
 * the node waits, fetches the result block by block and confirms the last one, so the server deletes it.
 */
export async function anonymize(ctx: IExecuteFunctions, p: AnonymizeParams): Promise<AnonymizeResult> {
	const first = await call(ctx, 'POST', '/v1/anonymize', requestBody(p));
	if (first.statusCode === 200) {
		const b = first.body;
		return {
			text: String(b.text ?? ''),
			replacements: asList(b.replacements),
			infos: asObject(b.infos),
			usage: asObject(b.usage),
			meta: asObject(b.meta),
		};
	}

	const resultUrl = String(first.body.result_url ?? '');
	if (!resultUrl) throw new ApiError(502, 'no_result_url');
	const deadline = Date.now() + p.maxWaitSeconds * 1000;
	const wait = Math.min(Math.max(Number(first.body.poll_after_seconds) || 10, 2), 30);

	let block = (await pollUntilDone(ctx, resultUrl, deadline, wait)).body;
	const texts: string[] = [];
	const replacements = new Map<string, ApiReplacement>();
	const head = block;
	for (let n = 0; n < 100000; n++) {
		texts.push(String(block.text ?? ''));
		for (const r of asList(block.replacements)) replacements.set(`${r.replacement}\u0000${r.original}`, r);
		const next = String(block.next_url ?? '');
		if (!next) break;
		const res = await call(ctx, 'GET', next); // the last link only confirms and deletes the result
		if (block.next_is_confirmation) break;
		block = res.body;
	}
	return {
		text: texts.join(''),
		replacements: [...replacements.values()],
		infos: asObject(head.infos),
		usage: asObject(head.usage),
		meta: asObject(head.meta),
	};
}

async function pollUntilDone(
	ctx: IExecuteFunctions,
	url: string,
	deadline: number,
	firstWaitSeconds: number,
): Promise<Response> {
	let delay = firstWaitSeconds;
	for (;;) {
		if (Date.now() + delay * 1000 > deadline) {
			throw new NodeOperationError(
				ctx.getNode(),
				'The text is still being processed. Raise "Max Wait" in the node options or try again later',
			);
		}
		await sleep(delay * 1000);
		delay = 10;
		const res = await call(ctx, 'GET', url);
		const status = String(res.body.status ?? '');
		if (status === 'done') return res;
		if (status === 'failed') throw new Error(`The background job failed (${String(res.body.error ?? 'unknown')})`);
	}
}
