import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareToBaseline } from './audit-baseline.mjs';

const base = { overlap: 59, clip: 40 };

test('equal counts pass', () => assert.deepEqual(compareToBaseline({ overlap: 59, clip: 40 }, base), []));
test('a drop passes', () => assert.deepEqual(compareToBaseline({ overlap: 10 }, base), []));
test('a rise fails and names the key', () => assert.deepEqual(compareToBaseline({ overlap: 60, clip: 40 }, base), ['overlap: 60 (baseline 59)']));
test('a new key fails', () => assert.deepEqual(compareToBaseline({ overlap: 59, 'text<12': 2 }, base), ['text<12: 2 (baseline 0)']));
