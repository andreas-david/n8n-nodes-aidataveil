import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toPairs } from '../dist/lib/mapping.js';
import { restoreDeep, restoreText, RestoreError } from '../dist/lib/restore.js';

const PAIRS = toPairs([
	{ type: 'PERSON', original: 'Anna Schmidt', replacement: '[PERSON_1]' },
	{ type: 'PERSON', original: 'Peter Weber', replacement: '[PERSON_10]' },
	{ type: 'EMAIL', original: 'anna@example.com', replacement: '[EMAIL_1]' },
	{ type: 'LOCATION', original: 'Berlin', replacement: '[LOCATION_1]' },
]);

test('puts the originals back', () => {
	const r = restoreText('Dear [PERSON_1] from [LOCATION_1], we wrote to [EMAIL_1].', PAIRS);
	assert.equal(r.text, 'Dear Anna Schmidt from Berlin, we wrote to anna@example.com.');
	assert.equal(r.report.restored, 3);
	assert.deepEqual(r.report.unknown, []);
});

test('PERSON_1 and PERSON_10 are not mixed up', () => {
	assert.equal(restoreText('[PERSON_10] and [PERSON_1]', PAIRS).text, 'Peter Weber and Anna Schmidt');
	assert.equal(restoreText('PERSON_10 and PERSON_1', PAIRS).text, 'Peter Weber and Anna Schmidt');
	assert.equal(restoreText('PERSON_100', PAIRS).text, 'PERSON_100');
});

test('lower case, spaces in the brackets, and no brackets are accepted', () => {
	assert.equal(restoreText('[person_1] [ PERSON_1 ] PERSON_1 person_1', PAIRS).text, 'Anna Schmidt Anna Schmidt Anna Schmidt Anna Schmidt');
});

test('strict mode: exact spelling and brackets only', () => {
	const r = restoreText('[person_1] PERSON_1 [PERSON_1]', PAIRS, { caseInsensitive: false, withoutBrackets: false });
	assert.equal(r.text, '[person_1] PERSON_1 Anna Schmidt');
});

test('an ending after the placeholder stays', () => {
	assert.equal(restoreText("[PERSON_1]'s house and [PERSON_1]s Haus", PAIRS).text, "Anna Schmidt's house and Anna Schmidts Haus");
});

test('a prefix is part of the placeholder', () => {
	const pairs = toPairs([{ type: 'PERSON', original: 'Anna', replacement: '[B1_PERSON_1]' }, { type: 'PERSON', original: 'Bea', replacement: '[B2_PERSON_1]' }]);
	assert.equal(restoreText('[B1_PERSON_1] [B2_PERSON_1] B1_PERSON_1', pairs).text, 'Anna Bea Anna');
	assert.equal(restoreText('[PERSON_1]', pairs).report.unknown[0], '[PERSON_1]');
});

test('unknown placeholders: leave, remove, error', () => {
	const text = 'Hi [PERSON_7], [PERSON_1]';
	const left = restoreText(text, PAIRS);
	assert.equal(left.text, 'Hi [PERSON_7], Anna Schmidt');
	assert.deepEqual(left.report.unknown, ['[PERSON_7]']);
	assert.equal(restoreText(text, PAIRS, { unknown: 'remove' }).text, 'Hi , Anna Schmidt');
	assert.throws(() => restoreText(text, PAIRS, { unknown: 'error' }), (e) => e instanceof RestoreError && e.unknown[0] === '[PERSON_7]' && !e.message.includes('Anna'));
});

test('an inserted original is not searched again', () => {
	const pairs = toPairs([
		{ type: 'X', original: '[PERSON_2]', replacement: '[PERSON_1]' },
		{ type: 'PERSON', original: 'Bob', replacement: '[PERSON_2]' },
	]);
	assert.equal(restoreText('[PERSON_1] and [PERSON_2]', pairs).text, '[PERSON_2] and Bob');
});

test('replacement characters in an original are taken literally', () => {
	const pairs = toPairs([{ type: 'X', original: "$& $1 $$ \\", replacement: '[X_1]' }]);
	assert.equal(restoreText('a [X_1] b', pairs).text, "a $& $1 $$ \\ b");
});

test('text without placeholders stays as it is', () => {
	const t = 'Nothing to see [here] or [1] or [A]';
	const r = restoreText(t, PAIRS);
	assert.equal(r.text, t);
	assert.equal(r.report.restored, 0);
});

test('invented names (mode fictional): whole words, exact spelling', () => {
	const pairs = toPairs([
		{ type: 'PERSON', original: 'Anna Schmidt', replacement: 'Greta Lorenz' },
		{ type: 'LOCATION', original: 'Berlin', replacement: 'Kassel' },
	]);
	const r = restoreText('Greta Lorenz lives in Kassel, not in Kasselburg. greta lorenz stays.', pairs);
	assert.equal(r.text, 'Anna Schmidt lives in Berlin, not in Kasselburg. greta lorenz stays.');
	assert.equal(r.report.restored, 2);
});

test('an invented value with two originals is not guessed', () => {
	const pairs = toPairs([
		{ type: 'PERSON', original: 'Anna', replacement: 'Greta' },
		{ type: 'PERSON', original: 'Bea', replacement: 'Greta' },
	]);
	const r = restoreText('Greta said hello', pairs);
	assert.equal(r.text, 'Greta said hello');
	assert.deepEqual(r.report.ambiguous, ['Greta']);
});

test('restoreDeep walks objects and lists, keys and numbers stay', () => {
	const input = { title: 'For [PERSON_1]', n: 5, ok: true, nothing: null, list: ['[EMAIL_1]', { deep: 'in [LOCATION_1]' }], '[PERSON_1]': 'key stays' };
	const r = restoreDeep(input, PAIRS);
	assert.deepEqual(r.value, {
		title: 'For Anna Schmidt',
		n: 5,
		ok: true,
		nothing: null,
		list: ['anna@example.com', { deep: 'in Berlin' }],
		'[PERSON_1]': 'key stays',
	});
	assert.equal(r.report.restored, 3);
	assert.equal(input.title, 'For [PERSON_1]'); // input is not changed
});
