import fc from 'fast-check';
import { describe, expect, it } from 'vite-plus/test';
import type { ModsBrowserItem } from '../../shared/mods-browser';
import {
	countModsBrowserItemsByState,
	filterModsBrowserItems,
	getModsBrowserItemState,
	sortModsBrowserItems
} from '../../shared/mods-browser';
import { normalizeModsBrowserViewConfig } from '../../shared/mods-browser-view-config';

function makeItem(overrides: Partial<ModsBrowserItem> = {}): ModsBrowserItem {
	return {
		dependencyIds: [],
		dependencyNames: {},
		description: '',
		downloadPending: null,
		downloading: null,
		fileSize: 100,
		installed: null,
		needsUpdate: null,
		subscribed: null,
		tags: [],
		timeCreated: 0,
		timeUpdated: 0,
		title: 'Untitled',
		visibility: 0,
		workshopId: '1',
		...overrides
	};
}

const itemArbitrary: fc.Arbitrary<ModsBrowserItem> = fc.record({
	authorName: fc.option(fc.string(), { nil: undefined }),
	dependencyIds: fc.array(fc.string()),
	dependencyNames: fc.dictionary(fc.string(), fc.string()),
	description: fc.string(),
	downloadPending: fc.constantFrom(true, false, null),
	downloading: fc.constantFrom(true, false, null),
	fileSize: fc.nat(10_000_000),
	installed: fc.constantFrom(true, false, null),
	needsUpdate: fc.constantFrom(true, false, null),
	previewUrl: fc.option(fc.webUrl(), { nil: undefined }),
	subscribed: fc.constantFrom(true, false, null),
	tags: fc.array(fc.string()),
	timeCreated: fc.nat(2_000_000_000),
	timeUpdated: fc.nat(2_000_000_000),
	title: fc.string(),
	visibility: fc.nat(2),
	workshopId: fc.integer({ min: 1, max: 9_999_999_999 }).map(String)
});

describe('getModsBrowserItemState', () => {
	it('reports unknown when Steamworks could not report subscription state', () => {
		expect(getModsBrowserItemState(makeItem({ installed: true, subscribed: null }))).toBe('unknown');
	});

	it('reports installed ahead of plain subscribed, and not-subscribed otherwise', () => {
		expect(getModsBrowserItemState(makeItem({ installed: true, subscribed: true }))).toBe('installed');
		expect(getModsBrowserItemState(makeItem({ installed: false, subscribed: true }))).toBe('subscribed');
		expect(getModsBrowserItemState(makeItem({ installed: false, subscribed: false }))).toBe('not-subscribed');
	});
});

describe('filterModsBrowserItems', () => {
	const items = [
		makeItem({
			authorName: 'Exund',
			description: 'Neon skins',
			subscribed: false,
			installed: false,
			tags: ['Skins', 'Mods'],
			title: 'Outrun',
			workshopId: '2052075480'
		}),
		makeItem({
			authorName: 'Payload',
			subscribed: true,
			installed: true,
			tags: ['Blocks'],
			title: 'CrossCorp GSO',
			workshopId: '2087949431'
		}),
		makeItem({ subscribed: true, installed: false, tags: ['Mods'], title: 'Future Tech', workshopId: '3000000001' })
	];

	it('matches the query against title, author, tags, description, and Workshop ID', () => {
		expect(filterModsBrowserItems(items, { query: 'neon', state: 'all' }).map((item) => item.title)).toEqual(['Outrun']);
		expect(filterModsBrowserItems(items, { query: 'PAYLOAD', state: 'all' }).map((item) => item.title)).toEqual(['CrossCorp GSO']);
		expect(filterModsBrowserItems(items, { query: '2087949431', state: 'all' }).map((item) => item.title)).toEqual(['CrossCorp GSO']);
		expect(filterModsBrowserItems(items, { query: 'skins', state: 'all' }).map((item) => item.title)).toEqual(['Outrun']);
	});

	it('combines state and tag filters', () => {
		expect(filterModsBrowserItems(items, { query: '', state: 'not-subscribed' }).map((item) => item.title)).toEqual(['Outrun']);
		expect(filterModsBrowserItems(items, { query: '', state: 'subscribed' }).map((item) => item.title)).toEqual(['Future Tech']);
		expect(filterModsBrowserItems(items, { query: '', state: 'all', tag: 'mods' }).map((item) => item.title)).toEqual([
			'Outrun',
			'Future Tech'
		]);
	});

	it('counts items by derived state', () => {
		expect(countModsBrowserItemsByState(items)).toEqual({ installed: 1, 'not-subscribed': 1, subscribed: 1, total: 3, unknown: 0 });
	});
});

describe('sortModsBrowserItems', () => {
	it('orders by the requested key and direction with a deterministic tie-break', () => {
		const items = [
			makeItem({ fileSize: 300, timeUpdated: 10, title: 'Beta', workshopId: '2' }),
			makeItem({ fileSize: 100, timeUpdated: 30, title: 'Alpha', workshopId: '1' }),
			makeItem({ fileSize: 200, timeUpdated: 20, title: 'Alpha', workshopId: '3' })
		];

		expect(sortModsBrowserItems(items, 'updated', 'descend').map((item) => item.workshopId)).toEqual(['1', '3', '2']);
		expect(sortModsBrowserItems(items, 'title', 'ascend').map((item) => item.workshopId)).toEqual(['1', '3', '2']);
		expect(sortModsBrowserItems(items, 'size', 'ascend').map((item) => item.workshopId)).toEqual(['1', '3', '2']);
	});
});

describe('ModsBrowser catalogue properties', () => {
	it('state filtering only returns items in that state, without dropping matches', () => {
		fc.assert(
			fc.property(
				fc.array(itemArbitrary, { maxLength: 40 }),
				fc.constantFrom('not-subscribed', 'subscribed', 'installed', 'unknown'),
				(items, state) => {
					const filtered = filterModsBrowserItems(items, { query: '', state });
					const expectedCount = items.filter((item) => getModsBrowserItemState(item) === state).length;
					expect(filtered.length).toBe(expectedCount);
					expect(filtered.every((item) => getModsBrowserItemState(item) === state)).toBe(true);
				}
			)
		);
	});

	it('every query-filtered item contains the query in a searchable field', () => {
		fc.assert(
			fc.property(fc.array(itemArbitrary, { maxLength: 40 }), fc.string({ maxLength: 12 }), (items, query) => {
				const filtered = filterModsBrowserItems(items, { query, state: 'all' });
				const normalized = query.trim().toLowerCase();
				expect(
					filtered.every((item) =>
						[item.title, item.authorName ?? '', item.workshopId, item.description, ...item.tags].some((value) =>
							value.toLowerCase().includes(normalized)
						)
					)
				).toBe(true);
			})
		);
	});

	it('sorting preserves every item exactly once and orders titles', () => {
		fc.assert(
			fc.property(fc.array(itemArbitrary, { maxLength: 40 }), fc.constantFrom('ascend', 'descend'), (items, direction) => {
				const sorted = sortModsBrowserItems(items, 'title', direction);
				expect(
					sorted
						.map((item) => item.workshopId)
						.toSorted()
						.join(',')
				).toBe(
					items
						.map((item) => item.workshopId)
						.toSorted()
						.join(',')
				);
				const ordered = sorted.every((item, index) => {
					const previous = sorted[index - 1];
					if (!previous) {
						return true;
					}
					const comparison = previous.title.localeCompare(item.title);
					return direction === 'ascend' ? comparison <= 0 : comparison >= 0;
				});
				expect(ordered).toBe(true);
			})
		);
	});
});

describe('normalizeModsBrowserViewConfig', () => {
	it('clamps widths to per-column minimums, drops unknown columns, and preserves an explicit smallRows false', () => {
		expect(
			normalizeModsBrowserViewConfig({
				columnActiveConfig: { bogus: true, title: false },
				columnOrder: ['title', 'bogus', 'status'],
				columnWidthConfig: { preview: 10, size: 500, title: 250 },
				smallRows: false
			})
		).toEqual({
			columnActiveConfig: { title: false },
			columnOrder: ['title', 'status'],
			columnWidthConfig: { preview: 96, size: 500, title: 250 },
			smallRows: false
		});
	});

	it('is idempotent for normalized configs', () => {
		const normalized = normalizeModsBrowserViewConfig({
			columnActiveConfig: { title: false },
			columnOrder: ['status', 'title'],
			columnWidthConfig: { preview: 10, title: 250 },
			smallRows: true
		});
		expect(normalizeModsBrowserViewConfig(normalized)).toEqual(normalized);
	});
});
