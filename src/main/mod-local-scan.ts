import { Effect } from 'effect';
import log from 'electron-log';
import fs from 'fs';
import path from 'path';
import { ModData, ModType } from '../model';
import { toEffectOperationError } from '../shared/effect-errors';
import type { ModInventoryProgress } from './mod-inventory-progress';
import { registerPreviewImage } from './preview-protocol';

export const MAX_TTSMM_METADATA_BYTES = 1024 * 1024;

function isWorkshopPlaceholderName(name: string | undefined): boolean {
	return !!name && /^Workshop item \d+$/i.test(name.trim());
}

function toOptionalStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}

	const filtered = value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
	return filtered.length > 0 ? filtered : undefined;
}

function applyTtsmmMetadata(potentialMod: ModData, metadata: unknown) {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
		return;
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- metadata is a checked non-array object above, and every field read below is type-checked before use.
	const parsedMetadata = metadata as Record<string, unknown>;
	if (
		typeof parsedMetadata.name === 'string' &&
		parsedMetadata.name.trim().length > 0 &&
		(!potentialMod.name || isWorkshopPlaceholderName(potentialMod.name))
	) {
		potentialMod.name = parsedMetadata.name;
	}
	if (typeof parsedMetadata.description === 'string' && !potentialMod.description) {
		potentialMod.description = parsedMetadata.description;
	}

	const authors = toOptionalStringArray(parsedMetadata.authors);
	if (authors && (!potentialMod.authors || potentialMod.authors.length === 0)) {
		potentialMod.authors = authors;
	}

	const tags = toOptionalStringArray(parsedMetadata.tags);
	if (tags && (!potentialMod.tags || potentialMod.tags.length === 0)) {
		potentialMod.tags = tags;
	}

	const explicitIDDependencies = toOptionalStringArray(parsedMetadata.explicitIDDependencies);
	if (explicitIDDependencies) {
		potentialMod.explicitIDDependencies = explicitIDDependencies;
	}
}

function readTtsmmMetadataFile(metadataPath: string): string | null {
	let metadataFd: number;
	try {
		metadataFd = fs.openSync(metadataPath, 'r');
	} catch (error) {
		log.warn(`Skipping unreadable ttsmm metadata at ${metadataPath}`);
		log.warn(error);
		return null;
	}

	try {
		const stats = fs.fstatSync(metadataFd);
		if (!stats.isFile()) {
			log.warn(`Skipping non-file ttsmm metadata at ${metadataPath}`);
			return null;
		}
		if (stats.size > MAX_TTSMM_METADATA_BYTES) {
			log.warn(`Skipping oversized ttsmm metadata at ${metadataPath}`);
			return null;
		}

		const buffer = Buffer.alloc(stats.size);
		let bytesRead = 0;
		while (bytesRead < buffer.length) {
			const readCount = fs.readSync(metadataFd, buffer, bytesRead, buffer.length - bytesRead, bytesRead);
			if (readCount === 0) {
				break;
			}
			bytesRead += readCount;
		}
		return buffer.subarray(0, bytesRead).toString('utf8');
	} catch (error) {
		log.warn(`Skipping unreadable ttsmm metadata at ${metadataPath}`);
		log.warn(error);
		return null;
	} finally {
		fs.closeSync(metadataFd);
	}
}

function applyTtsmmMetadataFile(potentialMod: ModData, metadataPath: string) {
	const metadataText = readTtsmmMetadataFile(metadataPath);
	if (metadataText === null) {
		return;
	}

	try {
		applyTtsmmMetadata(potentialMod, JSON.parse(metadataText));
	} catch (error) {
		log.warn(`Failed to parse TTSMM metadata at ${metadataPath}`);
		log.warn(error);
	}
}

export function createLocalPotentialMod(localPath: string, subDir: string): ModData {
	return {
		uid: `${ModType.LOCAL}:${subDir}`,
		id: null,
		type: ModType.LOCAL,
		hasCode: false,
		path: path.join(localPath, subDir)
	};
}

export const getModDetailsFromPath = Effect.fnUntraced(function* (
	potentialMod: ModData,
	modPath: string,
	type: ModType
): Effect.fn.Return<ModData | null, unknown> {
	log.debug(`Reading mod metadata for ${modPath}`);
	const files = yield* Effect.tryPromise({
		try: () => fs.promises.readdir(modPath, { withFileTypes: true }),
		catch: (error) => {
			log.error(`fs.readdir failed on path ${modPath}`);
			log.error(error);
			return toEffectOperationError(`read mod directory ${modPath}`, error);
		}
	});
	let validModData = false;
	yield* Effect.try({
		try: () => {
			const stats = fs.statSync(modPath);
			potentialMod.lastUpdate = stats.mtime;
			if (!potentialMod.dateAdded) {
				potentialMod.dateAdded = stats.birthtime;
			}
		},
		catch: (error) => toEffectOperationError(`get file details for path ${modPath}`, error)
	}).pipe(
		Effect.catch((error) => {
			log.error(`Failed to get file details for path ${modPath}`);
			log.error(error);
			return Effect.void;
		})
	);
	const fileSizes = files.map((file) => {
		let size = 0;
		if (file.isFile()) {
			try {
				const stats = fs.statSync(path.join(modPath, file.name));
				const { size: fileSize, mtime } = stats;
				size = fileSize;
				if (!potentialMod.lastUpdate || mtime > potentialMod.lastUpdate) {
					potentialMod.lastUpdate = mtime;
				}
			} catch {
				log.error(`Failed to get file details for ${file.name} under ${modPath}`);
			}
			const normalizedFileName = file.name.toLowerCase();
			if ((normalizedFileName === 'preview.png' || normalizedFileName.endsWith(' preview.png')) && !potentialMod.preview) {
				potentialMod.preview = registerPreviewImage(path.join(modPath, file.name));
			} else if (normalizedFileName.endsWith('.dll')) {
				potentialMod.hasCode = true;
			} else if (file.name === 'ttsmm.json') {
				applyTtsmmMetadataFile(potentialMod, path.join(modPath, file.name));
			} else {
				const matches = file.name.match(/^(.*)_bundle$/);
				if (matches && matches.length > 1) {
					const [, modId] = matches;
					potentialMod.id = modId;
					if (type !== ModType.WORKSHOP) {
						potentialMod.uid = `${type}:${potentialMod.id}`;
					}
					if (!potentialMod.name || isWorkshopPlaceholderName(potentialMod.name)) {
						potentialMod.name = modId;
					}
					potentialMod.path = modPath;
					validModData = true;
				}
				log.silly(`Found file: ${file.name} under mod path ${modPath}`);
			}
		}
		return size;
	});

	if (validModData) {
		potentialMod.size = fileSizes.reduce((acc: number, curr: number) => acc + curr, 0);
		return potentialMod;
	}
	log.warn(`Marking potential mod at ${modPath} as invalid mod`);
	return null;
});

export const scanLocalMods = Effect.fnUntraced(function* (
	localPath: string | undefined,
	progress: ModInventoryProgress
): Effect.fn.Return<ModData[]> {
	let localModDirs: string[] = [];
	if (localPath) {
		localModDirs = yield* Effect.try({
			try: () => fs.readdirSync(localPath, { withFileTypes: true }).flatMap((dirent) => (dirent.isDirectory() ? [dirent.name] : [])),
			catch: (error) => toEffectOperationError(`read local mods in ${localPath}`, error)
		}).pipe(
			Effect.catch((error) => {
				log.error(`Failed to read local mods in ${localPath}`);
				log.error(error);
				return Effect.succeed<string[]>([]);
			})
		);
		progress.localMods = localModDirs.length;
	}

	const modResponses = yield* Effect.forEach(
		localModDirs,
		(subDir: string) => {
			const potentialMod = createLocalPotentialMod(localPath!, subDir);
			return getModDetailsFromPath(potentialMod, potentialMod.path!, ModType.LOCAL).pipe(
				Effect.catch((error) => {
					log.error(`Failed to get local mod details at ${potentialMod.path}:`);
					log.error(error);
					return Effect.succeed<ModData | null>(null);
				}),
				Effect.ensuring(Effect.sync(() => progress.addLoaded(1)))
			);
		},
		{ concurrency: 'unbounded' }
	);
	return modResponses.filter((mod): mod is ModData => !!mod);
});
