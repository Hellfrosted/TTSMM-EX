import { describe, expect, it } from 'vitest';
import {
	compareModDataAuthors,
	compareModDataDisplayId,
	compareModDataDisplayName,
	createModManagerUid,
	getModDataDisplayId,
	getModDataDisplayName,
	ModType
} from '../../model/Mod';

describe('mod display ids', () => {
	it('creates the configured mod manager uid through the model helper', () => {
		expect(createModManagerUid(BigInt(42))).toBe('workshop:42');
	});

	it('prefers the workshop id for workshop mods', () => {
		expect(
			getModDataDisplayId({
				uid: `${ModType.WORKSHOP}:42`,
				type: ModType.WORKSHOP,
				workshopID: BigInt(42),
				id: 'InternalModId',
				overrides: {
					id: 'OverriddenModId'
				}
			})
		).toBe('42');
	});

	it('falls back to the overridden internal id for non-workshop mods', () => {
		expect(
			getModDataDisplayId({
				uid: `${ModType.LOCAL}:mod-a`,
				type: ModType.LOCAL,
				id: 'InternalModId',
				overrides: {
					id: 'OverriddenModId'
				}
			})
		).toBe('OverriddenModId');
	});

	it('sorts workshop ids numerically', () => {
		expect(
			compareModDataDisplayId(
				{
					uid: `${ModType.WORKSHOP}:9`,
					type: ModType.WORKSHOP,
					workshopID: BigInt(9),
					id: 'Nine'
				},
				{
					uid: `${ModType.WORKSHOP}:42`,
					type: ModType.WORKSHOP,
					workshopID: BigInt(42),
					id: 'FortyTwo'
				}
			)
		).toBeLessThan(0);
	});
});

describe('mod display names', () => {
	it('prefers the overridden mod id over the raw name', () => {
		expect(
			getModDataDisplayName({
				uid: `${ModType.WORKSHOP}:42`,
				type: ModType.WORKSHOP,
				workshopID: BigInt(42),
				id: 'InternalModId',
				name: 'Fancy Mod v1.6.1.1',
				overrides: {
					id: 'OverriddenModId'
				}
			})
		).toBe('OverriddenModId');
	});

	it('falls back to the raw name when no mod id exists', () => {
		expect(
			getModDataDisplayName({
				uid: `${ModType.WORKSHOP}:42`,
				type: ModType.WORKSHOP,
				workshopID: BigInt(42),
				id: null,
				name: 'Fancy Mod v1.6.1.1'
			})
		).toBe('Fancy Mod v1.6.1.1');
	});

	it('sorts by the displayed mod name', () => {
		expect(
			compareModDataDisplayName(
				{
					uid: `${ModType.WORKSHOP}:9`,
					type: ModType.WORKSHOP,
					workshopID: BigInt(9),
					id: 'AlphaMod',
					name: 'Zeta Mod'
				},
				{
					uid: `${ModType.WORKSHOP}:42`,
					type: ModType.WORKSHOP,
					workshopID: BigInt(42),
					id: 'BetaMod',
					name: 'Alpha Mod'
				}
			)
		).toBeLessThan(0);
	});
});

describe('mod authors', () => {
	const createRecord = (authors?: string[]) => ({
		uid: `${ModType.WORKSHOP}:42`,
		type: ModType.WORKSHOP,
		id: 'ModWithAuthors',
		authors
	});

	it('compares authors element-wise when both records have authors', () => {
		expect(compareModDataAuthors(createRecord(['Alice', 'Bob']), createRecord(['Alice', 'Carol']))).toBe(-1);
		expect(compareModDataAuthors(createRecord(['Alice', 'Carol']), createRecord(['Alice', 'Bob']))).toBe(1);
		expect(compareModDataAuthors(createRecord(['Alice']), createRecord(['Bob']))).toBe(-1);
		expect(compareModDataAuthors(createRecord(['Alice', 'Bob']), createRecord(['Alice', 'Bob']))).toBe(0);
	});

	it('uses length as the tiebreak when one author list is a prefix of the other', () => {
		expect(compareModDataAuthors(createRecord(['Alice']), createRecord(['Alice', 'Bob']))).toBe(-1);
		expect(compareModDataAuthors(createRecord(['Alice', 'Bob']), createRecord(['Alice']))).toBe(1);
	});

	it('returns -1 when the left record has no authors, including when neither record has authors', () => {
		expect(compareModDataAuthors(createRecord(), createRecord(['Alice']))).toBe(-1);
		expect(compareModDataAuthors(createRecord(), createRecord())).toBe(-1);
	});

	it('returns 1 when only the right record has no authors', () => {
		expect(compareModDataAuthors(createRecord(['Alice']), createRecord())).toBe(1);
	});
});
