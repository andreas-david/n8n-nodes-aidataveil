import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, test } from 'node:test';
import { anonymize, ApiError, friendly } from '../dist/lib/client.js';

const PORT = 18787;
let server;

before(async () => {
	server = spawn(process.execPath, ['test/mock-api.mjs', String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
	await new Promise((resolve) => server.stdout.once('data', resolve));
});
after(() => server.kill());

/** The parts of the n8n context that the client uses. */
function fakeCtx(apiKey = 'veil_test_key') {
	const ctx = {
		getNode: () => ({ name: 'AI Data Veil', type: 'x', typeVersion: 1, position: [0, 0], parameters: {} }),
		getCredentials: async () => ({ baseUrl: `http://127.0.0.1:${PORT}`, apiKey }),
		helpers: {
			async httpRequestWithAuthentication(_name, o) {
				const res = await fetch(o.url, {
					method: o.method,
					headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
					body: o.body ? JSON.stringify(o.body) : undefined,
				});
				return { statusCode: res.status, body: await res.json() };
			},
		},
	};
	return ctx;
}

const params = { lang: 'en', mode: 'technical', maxWaitSeconds: 60 };

test('a short text is answered at once', async () => {
	const r = await anonymize(fakeCtx(), { ...params, text: 'Mail Anna Schmidt in Berlin: anna@example.com' });
	assert.equal(r.text, 'Mail [PERSON_1] in [LOCATION_1]: [EMAIL_1]');
	assert.equal(r.replacements.length, 3);
	assert.equal(r.usage.tokens > 0, true);
});

test('the prefix is sent on', async () => {
	const r = await anonymize(fakeCtx(), { ...params, text: 'Hi Anna Schmidt', prefix: 'B1' });
	assert.equal(r.text, 'Hi [B1_PERSON_1]');
});

test('a long text comes back in blocks that are put together, and the result is confirmed', async () => {
	const long = Array.from({ length: 40 }, (_, i) => `Line ${i}: Anna Schmidt met Peter Weber in Berlin (anna@example.com).`).join('\n');
	assert.ok(long.length > 2000);
	const before = await (await fetch(`http://127.0.0.1:${PORT}/_calls`)).json();
	const r = await anonymize(fakeCtx(), { ...params, text: long });
	assert.equal(r.text.includes('Anna'), false);
	assert.equal(r.text.split('\n').length, 40);
	assert.equal((r.text.match(/\[PERSON_1\]/g) ?? []).length, 40);
	assert.deepEqual(r.replacements.map((x) => x.original).sort(), ['Anna Schmidt', 'Berlin', 'Peter Weber', 'anna@example.com']);
	assert.equal(r.usage.tokens > 0, true);
	const after = await (await fetch(`http://127.0.0.1:${PORT}/_calls`)).json();
	assert.equal(after.confirm - before.confirm, 1);
});

test('a wrong key gives a readable message without the key', async () => {
	await assert.rejects(
		() => anonymize(fakeCtx('veil_wrongkey123'), { ...params, text: 'Hi' }),
		(e) => e instanceof ApiError && e.status === 401 && !friendly(e).includes('veil_'),
	);
	assert.match(friendly(new ApiError(401, 'invalid_api_key')), /API key/);
});

test('the token limit and server errors have their own messages', () => {
	assert.match(friendly(new ApiError(429, 'quota_exceeded')), /token limit/);
	assert.match(friendly(new ApiError(429, 'too_many_jobs')), /Too many/);
	assert.match(friendly(new ApiError(502, 'anonymizer_unavailable')), /not available/);
	assert.equal(friendly(new Error('failed with veil_abcdef123456 in it')).includes('veil_abc'), false);
});

test('quota error from the API is passed on', async () => {
	await assert.rejects(() => anonymize(fakeCtx(), { ...params, text: 'QUOTA' }), (e) => e instanceof ApiError && e.status === 429);
});

test('waiting too long stops with a clear message', async () => {
	const long = 'Anna Schmidt '.repeat(100);
	await assert.rejects(
		() => anonymize(fakeCtx(), { ...params, text: long, maxWaitSeconds: 1 }),
		(e) => /Max Wait/.test(e.message),
	);
});
