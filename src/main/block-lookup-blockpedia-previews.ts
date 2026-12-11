import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Effect } from 'effect';
import log from 'electron-log';
import { toEffectOperationError } from 'shared/effect-errors';
import type { BlockLookupBundlePreviewAsset } from './block-lookup-bundle-text-assets';
import { writeBytesFileAtomicEffect, writeUtf8FileAtomicEffect } from './storage';

const BLOCKPEDIA_URL = 'https://terratechgame.com/blockpedia/';
const BLOCKPEDIA_CACHE_DIR = 'blockpedia';
const BLOCKPEDIA_MANIFEST_FILENAME = 'manifest.json';
const BLOCKPEDIA_MANIFEST_VERSION = 1;
const BLOCKPEDIA_PREVIEW_DOWNLOAD_DEADLINE_MS = 30_000;

interface BlockpediaPreviewEntry {
	assetName: string;
	blockName: string;
	cacheRelativePath: string;
	corporation: string;
	grade: string;
	imageUrl: string;
	height: number;
	width: number;
}

interface BlockpediaPreviewManifest {
	entries: BlockpediaPreviewEntry[];
	fetchedAt: string;
	sourceUrl: string;
	version: typeof BLOCKPEDIA_MANIFEST_VERSION;
}

interface BlockpediaPreviewFetchResponse {
	arrayBuffer(): Promise<ArrayBuffer>;
	ok: boolean;
	status: number;
	text(): Promise<string>;
}

type BlockpediaPreviewFetch = (
	url: string,
	options?: { signal: AbortSignal; redirect: 'error' }
) => Promise<BlockpediaPreviewFetchResponse>;

interface LoadBlockpediaPreviewOptions {
	fetchImpl?: BlockpediaPreviewFetch;
}

function decodeHtmlEntities(value: string): string {
	return value
		.replace(/&#(\d+);/g, (_match, code) => String.fromCharCode(Number(code)))
		.replace(/&#x([0-9a-f]+);/gi, (_match, code) => String.fromCharCode(Number.parseInt(code, 16)))
		.replace(/&quot;/g, '"')
		.replace(/&#039;/g, "'")
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>');
}

function stripHtml(value: string): string {
	return decodeHtmlEntities(
		value
			.replace(/<[^>]*>/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
	);
}

function getAttribute(html: string, attributeName: string): string | undefined {
	const match = new RegExp(`${attributeName}\\s*=\\s*["']([^"']+)["']`, 'i').exec(html);
	return match ? decodeHtmlEntities(match[1]) : undefined;
}

function getImageAssetName(imageUrl: string): string {
	return path.basename(new URL(imageUrl).pathname).replace(/\.[^.]+$/, '');
}

function createCacheRelativePath(imageUrl: string): string {
	const parsedUrl = new URL(imageUrl);
	const extension = path.extname(parsedUrl.pathname).toLowerCase() || '.jpg';
	const assetName = getImageAssetName(imageUrl).replace(/[^A-Za-z0-9_-]+/g, '_');
	const hash = crypto.createHash('sha256').update(imageUrl).digest('hex').slice(0, 12);
	return `${BLOCKPEDIA_CACHE_DIR}/${assetName}-${hash}${extension}`;
}

function parsePositiveInteger(value: string | undefined): number | undefined {
	if (!value) {
		return undefined;
	}
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseBlockpediaImageUrl(imageHtml: string): URL | undefined {
	const imageUrl = getAttribute(imageHtml, 'data-original') ?? getAttribute(imageHtml, 'src');
	if (!imageUrl || !URL.canParse(imageUrl, BLOCKPEDIA_URL)) return undefined;
	const parsed = new URL(imageUrl, BLOCKPEDIA_URL);
	return parsed.protocol === 'https:' && parsed.hostname === 'terratechgame.com' && /\/assets\/images\/blockpedia\//.test(parsed.pathname)
		? parsed
		: undefined;
}

export function parseBlockpediaPreviewEntries(html: string): BlockpediaPreviewEntry[] {
	const entries: BlockpediaPreviewEntry[] = [];
	const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
	for (const rowMatch of html.matchAll(rowRegex)) {
		const row = rowMatch[1];
		const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => cell[1]);
		if (cells.length < 4) {
			continue;
		}

		const imageHtml = cells[0];
		const parsedImageUrl = parseBlockpediaImageUrl(imageHtml);
		if (!parsedImageUrl) {
			continue;
		}

		const corporation = stripHtml(cells[1]);
		const grade = stripHtml(cells[2]);
		const blockName = stripHtml(cells[3]);
		if (!corporation || !grade || !blockName) {
			continue;
		}

		const assetName = getImageAssetName(parsedImageUrl.toString());
		entries.push({
			assetName: `${assetName} ${blockName}`,
			blockName,
			cacheRelativePath: createCacheRelativePath(parsedImageUrl.toString()),
			corporation,
			grade,
			height: parsePositiveInteger(getAttribute(imageHtml, 'height')) ?? 128,
			imageUrl: parsedImageUrl.toString(),
			width: parsePositiveInteger(getAttribute(imageHtml, 'width')) ?? 128
		});
	}
	return entries;
}

function getManifestPath(previewCacheDir: string): string {
	return path.join(previewCacheDir, BLOCKPEDIA_CACHE_DIR, BLOCKPEDIA_MANIFEST_FILENAME);
}

function readCachedManifest(previewCacheDir: string): BlockpediaPreviewManifest | undefined {
	const manifestPath = getManifestPath(previewCacheDir);
	if (!fs.existsSync(manifestPath)) {
		return undefined;
	}
	try {
		// oxlint-disable-next-line typescript/no-unsafe-type-assignment -- intentional: JSON cache boundary; version/sourceUrl are compared and entries is an array-checked list whose cache files must exist, so malformed cache files fall back to undefined via the catch.
		const manifest: BlockpediaPreviewManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
		if (
			manifest.version !== BLOCKPEDIA_MANIFEST_VERSION ||
			manifest.sourceUrl !== BLOCKPEDIA_URL ||
			!Array.isArray(manifest.entries) ||
			!manifest.entries.every((entry) => fs.existsSync(path.join(previewCacheDir, entry.cacheRelativePath)))
		) {
			return undefined;
		}
		return manifest;
	} catch (error) {
		log.warn('Failed to read Blockpedia preview manifest.');
		log.warn(error);
		return undefined;
	}
}

function writeManifest(previewCacheDir: string, manifest: BlockpediaPreviewManifest) {
	return writeUtf8FileAtomicEffect(getManifestPath(previewCacheDir), JSON.stringify(manifest, null, 2));
}

const downloadBlockpediaPreviewImages = Effect.fnUntraced(function* (
	previewCacheDir: string,
	entries: readonly BlockpediaPreviewEntry[],
	fetchImpl: BlockpediaPreviewFetch
): Effect.fn.Return<BlockpediaPreviewEntry[]> {
	const cachedEntries: BlockpediaPreviewEntry[] = [];
	const deadline = Date.now() + BLOCKPEDIA_PREVIEW_DOWNLOAD_DEADLINE_MS;
	for (const entry of entries) {
		const cachePath = path.join(previewCacheDir, entry.cacheRelativePath);
		if (!fs.existsSync(cachePath)) {
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				log.warn('Blockpedia preview download deadline exceeded; returning previews cached so far.');
				break;
			}
			const imageResponse = yield* Effect.tryPromise({
				try: () =>
					fetchImpl(entry.imageUrl, {
						signal: AbortSignal.timeout(Math.min(15_000, remaining)),
						redirect: 'error'
					}),
				catch: (error) => toEffectOperationError('fetch Blockpedia preview image', error)
			}).pipe(
				Effect.catch((error) => {
					log.warn(`Failed to cache Blockpedia preview ${entry.imageUrl}`);
					log.warn(error);
					return Effect.succeed(null);
				})
			);
			if (!imageResponse?.ok) {
				continue;
			}
			const imageBytes = yield* Effect.tryPromise({
				try: () => imageResponse.arrayBuffer(),
				catch: (error) => toEffectOperationError('read Blockpedia preview image bytes', error)
			}).pipe(
				Effect.catch((error) => {
					log.warn(`Failed to cache Blockpedia preview ${entry.imageUrl}`);
					log.warn(error);
					return Effect.succeed(null);
				})
			);
			if (!imageBytes) {
				continue;
			}
			const cached = yield* writeBytesFileAtomicEffect(cachePath, Buffer.from(imageBytes)).pipe(
				Effect.mapError((error) => toEffectOperationError(`cache Blockpedia preview ${entry.imageUrl}`, error)),
				Effect.as(true),
				Effect.catch((error) => {
					log.warn(`Failed to cache Blockpedia preview ${entry.imageUrl}`);
					log.warn(error);
					return Effect.succeed(false);
				})
			);
			if (!cached) {
				continue;
			}
		}
		cachedEntries.push(entry);
	}
	return cachedEntries;
});

function toPreviewAssets(entries: readonly BlockpediaPreviewEntry[]): BlockLookupBundlePreviewAsset[] {
	return entries.map((entry) => ({
		assetName: entry.assetName,
		cacheRelativePath: entry.cacheRelativePath,
		height: entry.height,
		width: entry.width
	}));
}

export const loadBlockpediaVanillaPreviewAssets = Effect.fnUntraced(function* (
	previewCacheDir: string,
	options: LoadBlockpediaPreviewOptions = {}
): Effect.fn.Return<BlockLookupBundlePreviewAsset[]> {
	const cachedManifest = readCachedManifest(previewCacheDir);
	if (cachedManifest) {
		return toPreviewAssets(cachedManifest.entries);
	}

	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	if (!fetchImpl) {
		return [];
	}

	const pageResponse = yield* Effect.tryPromise({
		try: () =>
			fetchImpl(BLOCKPEDIA_URL, {
				signal: AbortSignal.timeout(15_000),
				redirect: 'error'
			}),
		catch: (error) => toEffectOperationError('fetch Blockpedia page', error)
	}).pipe(
		Effect.catch((error) => {
			log.warn('Failed to load Blockpedia vanilla previews.');
			log.warn(error);
			return Effect.succeed(null);
		})
	);
	if (!pageResponse?.ok) {
		return [];
	}
	const pageText = yield* Effect.tryPromise({
		try: () => pageResponse.text(),
		catch: (error) => toEffectOperationError('read Blockpedia page text', error)
	}).pipe(
		Effect.catch((error) => {
			log.warn('Failed to load Blockpedia vanilla previews.');
			log.warn(error);
			return Effect.succeed(null);
		})
	);
	if (pageText === null) {
		return [];
	}
	const previewAssets = yield* Effect.try({
		try: () => parseBlockpediaPreviewEntries(pageText),
		catch: (error) => toEffectOperationError('parse Blockpedia preview entries', error)
	}).pipe(
		Effect.flatMap((entries) =>
			downloadBlockpediaPreviewImages(previewCacheDir, entries, fetchImpl).pipe(
				Effect.flatMap((cachedEntries) => {
					if (entries.length === 0 || cachedEntries.length !== entries.length) {
						return Effect.succeed(toPreviewAssets(cachedEntries));
					}
					const manifest: BlockpediaPreviewManifest = {
						entries: cachedEntries,
						fetchedAt: new Date().toISOString(),
						sourceUrl: BLOCKPEDIA_URL,
						version: BLOCKPEDIA_MANIFEST_VERSION
					};
					return writeManifest(previewCacheDir, manifest).pipe(
						Effect.mapError((error) => toEffectOperationError('write Blockpedia preview manifest', error)),
						Effect.as(toPreviewAssets(manifest.entries))
					);
				})
			)
		),
		Effect.catch((error) => {
			log.warn('Failed to load Blockpedia vanilla previews.');
			log.warn(error);
			return Effect.succeed([]);
		})
	);
	return previewAssets;
});
