import { Effect, Schema } from 'effect';
import { TERRATECH_STEAM_APP_ID } from 'shared/terratech';
import Steamworks from './steamworks';

export class WorkshopFallbackFailure extends Schema.TaggedError<WorkshopFallbackFailure>()('WorkshopFallbackFailure', {
	reason: Schema.Literals(['timeout', 'request-failed', 'invalid-response']),
	cause: Schema.Unknown
}) {}

type WorkshopDetails = {
	publishedFileId: bigint;
	title: string;
	tagsDisplayNames: string[];
	previewURL: string;
};

export interface WorkshopFallbackOptions {
	fetchImpl?: typeof fetch;
	getSubscribedIds?: () => bigint[];
	now?: () => number;
	deadlineMs?: number;
	maxRetries?: number;
	retryDelayMs?: number;
}

interface FetchContext {
	readonly deadline: number;
	readonly fetchImpl: typeof fetch;
	readonly maxRetries: number;
	readonly now: () => number;
	readonly retryDelayMs: number;
}

interface DetailsPage {
	readonly incomplete: boolean;
	readonly results: WorkshopDetails[];
}

type EntryRead =
	| { readonly details: WorkshopDetails; readonly status: 'details' }
	| { readonly status: 'incomplete' }
	| { readonly status: 'skipped' };

function isObjectLike(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function readTagNames(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((tag) => {
		if (!isObjectLike(tag)) return [];
		const tagValue = Reflect.get(tag, 'tag');
		return typeof tagValue === 'string' ? [tagValue] : [];
	});
}

function readTech(item: Record<string, unknown>): WorkshopDetails | undefined {
	if (item.consumer_app_id !== Number(TERRATECH_STEAM_APP_ID) || typeof item.publishedfileid !== 'string') return undefined;
	const tags = readTagNames(item.tags);
	if (!tags.some((tag) => tag.toLowerCase() === 'techs')) return undefined;
	return {
		publishedFileId: BigInt(item.publishedfileid),
		title: typeof item.title === 'string' ? item.title : '',
		tagsDisplayNames: tags,
		previewURL: typeof item.preview_url === 'string' ? item.preview_url : ''
	};
}

function readDetailsEntry(entry: unknown, remainingIds: Set<string>): EntryRead {
	if (!isObjectLike(entry)) return { status: 'skipped' };
	const publishedFileId = entry.publishedfileid;
	if (typeof publishedFileId !== 'string' || !remainingIds.delete(publishedFileId)) return { status: 'skipped' };
	if (entry.result !== 1 || !Array.isArray(entry.tags)) return { status: 'incomplete' };
	const details = readTech(entry);
	return details ? { details, status: 'details' } : { status: 'skipped' };
}

function readDetails(entries: unknown[], batch: string[]): DetailsPage {
	const remainingIds = new Set(batch);
	const results: WorkshopDetails[] = [];
	let incomplete = false;
	for (const entry of entries) {
		const read = readDetailsEntry(entry, remainingIds);
		if (read.status === 'details') {
			results.push(read.details);
		} else if (read.status === 'incomplete') {
			incomplete = true;
		}
	}
	return { incomplete: incomplete || remainingIds.size > 0, results };
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function createRequestBody(batch: string[]): URLSearchParams {
	const body = new URLSearchParams({ itemcount: String(batch.length) });
	batch.forEach((id, index) => body.set(`publishedfileids[${index}]`, id));
	return body;
}

async function fetchBatchResponse(body: URLSearchParams, context: FetchContext): Promise<Response | undefined> {
	let response: Response | undefined;
	for (let attempt = 0; attempt <= context.maxRetries; attempt += 1) {
		const remaining = context.deadline - context.now();
		if (remaining <= 0) {
			throw new WorkshopFallbackFailure({
				reason: 'timeout',
				cause: 'Workshop discovery timed out'
			});
		}
		try {
			// oxlint-disable-next-line eslint/no-await-in-loop -- retries are sequential by design: each attempt must finish (or fail) before the next, within the overall deadline.
			response = await context.fetchImpl('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {
				method: 'POST',
				body,
				signal: AbortSignal.timeout(remaining),
				redirect: 'error'
			});
			break;
		} catch (cause) {
			if (attempt === context.maxRetries) {
				throw new WorkshopFallbackFailure({
					reason: 'request-failed',
					cause
				});
			}
			// oxlint-disable-next-line eslint/no-await-in-loop -- the retry delay must elapse before the next attempt.
			await delay(context.retryDelayMs);
		}
	}
	return response;
}

async function readResponseJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch (cause) {
		throw new WorkshopFallbackFailure({ reason: 'invalid-response', cause });
	}
}

function readPublishedFileEntries(payload: unknown): unknown[] {
	const responsePayload = isObjectLike(payload) ? Reflect.get(payload, 'response') : undefined;
	const entries = isObjectLike(responsePayload) ? Reflect.get(responsePayload, 'publishedfiledetails') : undefined;
	if (!Array.isArray(entries)) {
		throw new WorkshopFallbackFailure({
			reason: 'invalid-response',
			cause: 'Missing publishedfiledetails'
		});
	}
	return entries;
}

async function readBatchPage(batch: string[], context: FetchContext): Promise<DetailsPage> {
	const remaining = context.deadline - context.now();
	if (remaining <= 0) {
		throw new WorkshopFallbackFailure({
			reason: 'timeout',
			cause: 'Workshop discovery timed out'
		});
	}
	const response = await fetchBatchResponse(createRequestBody(batch), context);
	if (!response?.ok) {
		throw new WorkshopFallbackFailure({
			reason: 'request-failed',
			cause: `HTTP ${response?.status ?? 'no response'}`
		});
	}
	const payload = await readResponseJson(response);
	return readDetails(readPublishedFileEntries(payload), batch);
}

/**
 * Bounded HTTP fallback for Workshop Tech discovery.
 *
 * Kept async because callers run under Electron IPC with fake timers in tests;
 * an Effect adapter below exposes the same typed failure to Effect programs.
 */
export async function getPublicSubscribedTechs(warnings: string[], options: WorkshopFallbackOptions = {}): Promise<WorkshopDetails[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const now = options.now ?? Date.now;
	const context: FetchContext = {
		fetchImpl,
		now,
		deadline: now() + (options.deadlineMs ?? 30_000),
		maxRetries: options.maxRetries ?? 2,
		retryDelayMs: options.retryDelayMs ?? 100
	};
	const ids = (options.getSubscribedIds ?? (() => Steamworks.getSubscribedItems()))().map(String);
	const results: WorkshopDetails[] = [];
	let incomplete = false;
	let completedBatches = 0;

	for (let offset = 0; offset < ids.length; offset += 100) {
		let page: DetailsPage;
		try {
			// oxlint-disable-next-line eslint/no-await-in-loop -- batches are fetched sequentially within the deadline; each batch response is parsed before the next request.
			page = await readBatchPage(ids.slice(offset, offset + 100), context);
		} catch (error) {
			if (error instanceof WorkshopFallbackFailure && error.reason === 'timeout' && completedBatches > 0) {
				incomplete = true;
				break;
			}
			throw error;
		}
		completedBatches += 1;
		results.push(...page.results);
		incomplete ||= page.incomplete;
	}

	if (incomplete) warnings.push('Workshop Tech Candidate discovery returned incomplete results. Some items may not be public.');
	return results;
}

export const getPublicSubscribedTechsProgram = Effect.fnUntraced(function* (
	warnings: string[],
	options: WorkshopFallbackOptions = {}
): Effect.fn.Return<WorkshopDetails[], WorkshopFallbackFailure> {
	return yield* Effect.tryPromise({
		try: () => getPublicSubscribedTechs(warnings, options),
		catch: (error) =>
			error instanceof WorkshopFallbackFailure
				? error
				: new WorkshopFallbackFailure({
						reason: 'request-failed',
						cause: error
					})
	});
});
