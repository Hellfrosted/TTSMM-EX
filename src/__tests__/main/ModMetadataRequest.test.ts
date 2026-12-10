import { Effect } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeReadModMetadataRequest } from '../../main/ipc/mod-metadata-request';
import { parseReadModMetadataPayload } from '../../main/ipc/mod-validation';
import { getRawWorkshopDetailsForList } from '../../main/mod-workshop-metadata';
import Steamworks from '../../main/steamworks';
import { WorkshopMetadataLookupFailure } from '../../main/workshop-errors';
import { ValidChannel } from '../../shared/ipc';

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('mod metadata request normalization', () => {
	it('normalizes validated metadata payloads into inventory scan facts', () => {
		const payload = parseReadModMetadataPayload(ValidChannel.READ_MOD_METADATA, 'C:\\mods', [
			'workshop:42',
			'local:BundleId',
			'workshop:not-a-number',
			'workshop:0007'
		]);

		const request = normalizeReadModMetadataRequest(payload);

		expect(request).toEqual({
			knownWorkshopMods: [42n, 7n],
			localPath: 'C:\\mods',
			treatNuterraSteamBetaAsEquivalent: undefined
		});
	});

	it('times out a workshop details lookup whose callbacks never fire', async () => {
		vi.useFakeTimers();
		vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation(() => undefined);
		try {
			const lookup = Effect.runPromise(getRawWorkshopDetailsForList([BigInt(42), BigInt(77)]));
			const assertion = expect(lookup).rejects.toMatchObject({
				_tag: 'WorkshopMetadataLookupFailure',
				workshopIDs: [BigInt(42), BigInt(77)],
				cause: expect.objectContaining({ message: expect.stringContaining('timed out') })
			} satisfies Partial<WorkshopMetadataLookupFailure>);
			await vi.advanceTimersByTimeAsync(120_000);
			await assertion;
		} finally {
			vi.useRealTimers();
		}
	});

	it('preserves metadata scan options after transport validation', () => {
		const payload = parseReadModMetadataPayload(ValidChannel.READ_MOD_METADATA, undefined, [], true);

		const request = normalizeReadModMetadataRequest(payload);

		expect(request).toEqual({
			knownWorkshopMods: [],
			localPath: undefined,
			treatNuterraSteamBetaAsEquivalent: true
		});
	});
});
