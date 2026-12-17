import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	decryptMapping,
	deriveKey,
	encryptMapping,
	MappingError,
	newVeilId,
	resolveMapping,
	toPairs,
} from '../dist/lib/mapping.js';

const REPLACEMENTS = [
	{ type: 'PERSON', original: 'Anna Schmidt', replacement: '[PERSON_1]' },
	{ type: 'EMAIL', original: 'anna@example.com', replacement: '[EMAIL_1]' },
	{ type: 'LOCATION', original: 'Berlin', replacement: '[LOCATION_1]' },
];

test('toPairs keeps valid entries once and skips empty ones', () => {
	const pairs = toPairs([
		...REPLACEMENTS,
		{ type: 'PERSON', original: 'Anna Schmidt', replacement: '[PERSON_1]' },
		{ type: 'X', original: '', replacement: '[X_1]' },
		{ type: 'X', original: 'y' },
		{},
	]);
	assert.equal(pairs.length, 3);
	assert.deepEqual(pairs[0], { placeholder: '[PERSON_1]', type: 'PERSON', original: 'Anna Schmidt' });
	assert.deepEqual(toPairs(undefined), []);
});

test('newVeilId is random and has no content', () => {
	const a = newVeilId();
	assert.match(a, /^[0-9a-f]{32}$/);
	assert.notEqual(a, newVeilId());
});

test('token round trip with the secret key', () => {
	const key = deriveKey('a long private secret', 'veil_apikey');
	const id = newVeilId();
	const token = encryptMapping(toPairs(REPLACEMENTS), id, key);
	assert.match(token, /^veil1\.[A-Za-z0-9_-]+$/);
	const d = decryptMapping(token, key);
	assert.equal(d.id, id);
	assert.deepEqual(d.pairs.map((p) => p.original), ['Anna Schmidt', 'anna@example.com', 'Berlin']);
});

test('the token does not show any original, not even decoded', () => {
	const key = deriveKey(undefined, 'veil_apikey');
	const token = encryptMapping(toPairs(REPLACEMENTS), 'id', key);
	const body = token.slice('veil1.'.length);
	const views = [token, body, Buffer.from(body, 'base64url').toString('utf8'), Buffer.from(body, 'base64url').toString('latin1')];
	for (const view of views) {
		for (const secret of ['Anna', 'Schmidt', 'anna@example.com', 'Berlin']) {
			assert.equal(view.includes(secret), false, `${secret} is visible`);
		}
	}
});

test('every token is different (random IV), also for the same mapping', () => {
	const key = deriveKey(undefined, 'veil_apikey');
	const pairs = toPairs(REPLACEMENTS);
	assert.notEqual(encryptMapping(pairs, 'id', key), encryptMapping(pairs, 'id', key));
});

test('a wrong key cannot read the token and the message shows no content', () => {
	const token = encryptMapping(toPairs(REPLACEMENTS), 'id', deriveKey('secret one 12345', 'k'));
	assert.throws(
		() => decryptMapping(token, deriveKey('secret two 12345', 'k')),
		(e) =>
			e instanceof MappingError && e.code === 'decrypt_failed' && !/Anna|Berlin|example/.test(e.message),
	);
});

test('without a mapping secret the key comes from the API key, and differs from the same text used as secret', () => {
	assert.deepEqual(deriveKey(undefined, 'abc'), deriveKey('', 'abc'));
	assert.notDeepEqual(deriveKey(undefined, 'abc'), deriveKey('abc', 'zzz'));
	assert.notDeepEqual(deriveKey(undefined, 'abc'), deriveKey('abc', 'abc'));
	assert.throws(() => deriveKey(undefined, ''), MappingError);
});

test('a changed token is refused', () => {
	const key = deriveKey('secret one 12345', 'k');
	const token = encryptMapping(toPairs(REPLACEMENTS), 'id', key);
	const raw = Buffer.from(token.slice(6), 'base64url');
	raw[raw.length - 1] ^= 1;
	assert.throws(() => decryptMapping('veil1.' + raw.toString('base64url'), key), { code: 'decrypt_failed' });
	assert.throws(() => decryptMapping('veil1.abc', key), { code: 'invalid_format' });
	assert.throws(() => decryptMapping('something else', key), { code: 'invalid_format' });
});

test('the lifetime is checked', () => {
	const key = deriveKey('secret one 12345', 'k');
	const t0 = Date.UTC(2026, 11, 17, 12, 0, 0);
	const token = encryptMapping(toPairs(REPLACEMENTS), 'id', key, { ttlHours: 2, now: t0 });
	assert.equal(decryptMapping(token, key, { now: t0 + 3600_000 }).pairs.length, 3);
	assert.throws(() => decryptMapping(token, key, { now: t0 + 3 * 3600_000 }), { code: 'expired' });
});

test('resolveMapping accepts a token, a pair list, an object, and the items of output 2', () => {
	const key = deriveKey('secret one 12345', 'k');
	const pairs = toPairs(REPLACEMENTS);
	const token = encryptMapping(pairs, 'id-1', key);
	assert.equal(resolveMapping(token, key).length, 3);
	assert.equal(resolveMapping(pairs, key).length, 3);
	assert.equal(resolveMapping({ veil_token: token }, key).length, 3);
	assert.equal(resolveMapping({ mapping: pairs }, key).length, 3);

	const other = encryptMapping(toPairs([{ type: 'PERSON', original: 'Bob', replacement: '[PERSON_1]' }]), 'id-2', key);
	const items = [
		{ json: { veil_id: 'id-1', mapping: pairs, veil_token: token } },
		{ json: { veil_id: 'id-2', veil_token: other } },
	];
	assert.equal(resolveMapping(items, key, { veilId: 'id-2' })[0].original, 'Bob');
	assert.equal(resolveMapping(items, key, { position: 0 })[0].original, 'Anna Schmidt');
	assert.equal(resolveMapping(items, key, { veilId: 'unknown', position: 1 })[0].original, 'Bob');
	assert.throws(() => resolveMapping(items, key), { code: 'invalid_format' });
	assert.throws(() => resolveMapping('nope', key), { code: 'invalid_format' });
	assert.throws(() => resolveMapping(undefined, key), { code: 'invalid_format' });
});

test('removeValue takes the original text out at any depth', async () => {
	const { removeValue } = await import('../dist/lib/path.js');
	const item = { chatInput: 'Hi Peter', sessionId: 's1', a: { copy: 'Hi Peter', keep: 'x' }, list: ['Hi Peter', 'y'] };
	assert.equal(removeValue(item, 'Hi Peter'), 3);
	assert.deepEqual(item, { sessionId: 's1', a: { keep: 'x' }, list: ['y'] });
});
