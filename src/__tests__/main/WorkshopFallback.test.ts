import { Effect } from 'effect';
import { TERRATECH_STEAM_APP_ID } from 'shared/terratech';
import { describe, expect, it, vi } from 'vite-plus/test';
import { getPublicSubscribedTechsProgram } from '../../main/population-pool-workshop-fallback';

const publishedId = '42';
const techPayload = {
	response: {
		publishedfiledetails: [
			{
				publishedfileid: publishedId,
				result: 1,
				consumer_app_id: Number(TERRATECH_STEAM_APP_ID),
				title: 'A Tech',
				preview_url: 'https://example.test/preview.png',
				tags: [{ tag: 'Techs' }]
			}
		]
	}
};

function response(payload: unknown, ok = true) {
	return new Response(JSON.stringify(payload), { status: ok ? 200 : 503 });
}

function optionsWith(fetchImpl: typeof fetch, overrides: Record<string, unknown> = {}) {
	return {
		fetchImpl,
		getSubscribedIds: () => [BigInt(publishedId)],
		retryDelayMs: 0,
		...overrides
	};
}

describe('getPublicSubscribedTechsProgram', () => {
	it('returns public tech details', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () => response(techPayload));
		const warnings: string[] = [];

		const details = await Effect.runPromise(getPublicSubscribedTechsProgram(warnings, optionsWith(fetchImpl)));

		expect(details).toMatchObject([{ publishedFileId: BigInt(publishedId), title: 'A Tech', tagsDisplayNames: ['Techs'] }]);
		expect(warnings).toEqual([]);
	});

	it('retries transient request failures and keeps the last result', async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockRejectedValueOnce(new Error('offline'))
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce(response(techPayload));

		const details = await Effect.runPromise(getPublicSubscribedTechsProgram([], optionsWith(fetchImpl)));

		expect(fetchImpl).toHaveBeenCalledTimes(3);
		expect(details).toHaveLength(1);
	});

	it('fails with a typed error after the retry budget is spent', async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));

		await expect(Effect.runPromise(getPublicSubscribedTechsProgram([], optionsWith(fetchImpl)))).rejects.toMatchObject({
			_tag: 'WorkshopFallbackFailure',
			reason: 'request-failed'
		});
		expect(fetchImpl).toHaveBeenCalledTimes(3);
	});

	it('does not retry a malformed response', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () => response({}));

		await expect(Effect.runPromise(getPublicSubscribedTechsProgram([], optionsWith(fetchImpl)))).rejects.toMatchObject({
			_tag: 'WorkshopFallbackFailure',
			reason: 'invalid-response'
		});
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('recomputes the remaining deadline on retry and times out instead of retrying past it', async () => {
		let clock = 1_000;
		const fetchImpl = vi.fn<typeof fetch>(async () => {
			clock = 100_000;
			throw new Error('offline');
		});

		await expect(
			Effect.runPromise(getPublicSubscribedTechsProgram([], optionsWith(fetchImpl, { now: () => clock })))
		).rejects.toMatchObject({
			_tag: 'WorkshopFallbackFailure',
			reason: 'timeout'
		});
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('returns accumulated results when a later batch times out', async () => {
		let clock = 1_000;
		const fetchImpl = vi.fn<typeof fetch>(async () => {
			clock = 100_000;
			return response(techPayload);
		});
		const warnings: string[] = [];
		const ids = Array.from({ length: 101 }, (_, index) => BigInt(index + 1));

		const details = await Effect.runPromise(
			getPublicSubscribedTechsProgram(warnings, optionsWith(fetchImpl, { getSubscribedIds: () => ids, now: () => clock }))
		);

		expect(details).toMatchObject([{ publishedFileId: BigInt(publishedId), title: 'A Tech' }]);
		expect(warnings).toContain('Workshop Tech Candidate discovery returned incomplete results. Some items may not be public.');
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('fails with a timeout when the deadline has passed', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () => response(techPayload));
		let clock = 1_000;
		const options = optionsWith(fetchImpl, {
			now: () => {
				clock += 40_000;
				return clock;
			}
		});

		await expect(Effect.runPromise(getPublicSubscribedTechsProgram([], options))).rejects.toMatchObject({
			_tag: 'WorkshopFallbackFailure',
			reason: 'timeout'
		});
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
