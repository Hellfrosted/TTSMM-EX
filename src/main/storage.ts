import { Effect } from 'effect';
import log from 'electron-log';
import fs from 'fs';
import path from 'path';

export class MainStorageError extends Error {
	readonly _tag = 'MainStorageError';

	constructor(
		readonly operation: string,
		readonly filepath: string,
		readonly cause: unknown
	) {
		super(`Failed to ${operation} at ${filepath}`);
		this.name = 'MainStorageError';
	}
}

function getCollectionsDirectory(userDataPath: string): string {
	return path.join(userDataPath, 'collections');
}

export function ensureCollectionsDirectoryEffect(userDataPath: string): Effect.Effect<string, MainStorageError> {
	const collectionsDirectory = getCollectionsDirectory(userDataPath);
	return Effect.try({
		try: () => {
			if (!fs.existsSync(collectionsDirectory)) {
				fs.mkdirSync(collectionsDirectory, { recursive: true });
			}
			return collectionsDirectory;
		},
		catch: (error) => new MainStorageError('ensure-collections-directory', collectionsDirectory, error)
	}).pipe(
		Effect.tapError((error) =>
			Effect.sync(() => {
				log.error(`Failed to ensure collections directory at ${collectionsDirectory}`);
				log.error(error.cause);
			})
		)
	);
}

export function ensureCollectionsDirectory(userDataPath: string): string {
	const collectionsDirectory = getCollectionsDirectory(userDataPath);
	Effect.runSync(
		ensureCollectionsDirectoryEffect(userDataPath).pipe(
			Effect.catch(() => {
				return Effect.succeed(collectionsDirectory);
			})
		)
	);
	return collectionsDirectory;
}

export function fileExistsEffect(filepath: string): Effect.Effect<boolean, MainStorageError> {
	return Effect.try({
		try: () => fs.existsSync(filepath),
		catch: (error) => new MainStorageError('file-exists', filepath, error)
	});
}

export function listDirectoryEffect(filepath: string): Effect.Effect<fs.Dirent[], MainStorageError> {
	return Effect.try({
		try: () => fs.readdirSync(filepath, { withFileTypes: true }),
		catch: (error) => new MainStorageError('list-directory', filepath, error)
	});
}

function parseJsonFileContents<T>(fileContents: string): T {
	return JSON.parse(fileContents) as T;
}

export function readJsonFileEffect<T>(filepath: string): Effect.Effect<T, MainStorageError> {
	return Effect.try({
		try: () => {
			const fileContents = fs.readFileSync(filepath, 'utf8');
			return parseJsonFileContents<T>(fileContents);
		},
		catch: (error) => new MainStorageError('read-json-file', filepath, error)
	});
}

function createAtomicWritePaths(filepath: string) {
	const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
	return {
		tempPath: `${filepath}.${suffix}.tmp`
	};
}

function sweepStaleAtomicTempFiles(filepath: string) {
	const directory = path.dirname(filepath);
	const baseName = path.basename(filepath);
	let entries: string[];
	try {
		entries = fs.readdirSync(directory);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.startsWith(`${baseName}.`) || !entry.endsWith('.tmp')) {
			continue;
		}
		try {
			fs.unlinkSync(path.join(directory, entry));
		} catch (error) {
			log.error(`Failed to sweep stale temp file ${path.join(directory, entry)}`);
			log.error(error);
		}
	}
}

function fsyncParentDirectory(filepath: string) {
	let fd: number;
	try {
		fd = fs.openSync(path.dirname(filepath), 'r');
	} catch {
		return;
	}
	try {
		fs.fsyncSync(fd);
	} catch {
		// Best-effort parent-directory fsync; failures are intentionally ignored.
	} finally {
		try {
			fs.closeSync(fd);
		} catch {
			// Best-effort close; ignore failures.
		}
	}
}

function writeFileAtomicSync(filepath: string, contents: string | Uint8Array) {
	fs.mkdirSync(path.dirname(filepath), { recursive: true });
	sweepStaleAtomicTempFiles(filepath);

	const { tempPath } = createAtomicWritePaths(filepath);
	let fd: number | undefined;
	let tempCreated = false;
	try {
		fd = fs.openSync(tempPath, 'wx');
		tempCreated = true;
		fs.writeFileSync(fd, contents);
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		fs.renameSync(tempPath, filepath);
	} catch (error) {
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch {
				// Best-effort close before reporting the original write failure.
			}
		}
		if (tempCreated && fs.existsSync(tempPath)) {
			try {
				fs.unlinkSync(tempPath);
			} catch (cleanupError) {
				log.error(`Failed to clean up temp file ${tempPath}`);
				log.error(cleanupError);
			}
		}
		throw error;
	}
	fsyncParentDirectory(filepath);
}

export function writeUtf8FileAtomicEffect(filepath: string, contents: string): Effect.Effect<void, MainStorageError> {
	return Effect.try({
		try: () => {
			writeFileAtomicSync(filepath, contents);
		},
		catch: (error) => new MainStorageError('atomic-write-utf8-file', filepath, error)
	});
}

export function writeBytesFileAtomicEffect(filepath: string, contents: Uint8Array): Effect.Effect<void, MainStorageError> {
	return Effect.try({
		try: () => {
			writeFileAtomicSync(filepath, contents);
		},
		catch: (error) => new MainStorageError('atomic-write-bytes-file', filepath, error)
	});
}

export function deleteFileEffect(filepath: string): Effect.Effect<void, MainStorageError> {
	return Effect.try({
		try: () => {
			if (fs.existsSync(filepath)) {
				fs.unlinkSync(filepath);
			}
		},
		catch: (error) => new MainStorageError('delete-file', filepath, error)
	});
}

export function realpathEffect(filepath: string): Effect.Effect<string, MainStorageError> {
	return Effect.try({
		try: () => fs.realpathSync.native(filepath),
		catch: (error) => new MainStorageError('realpath', filepath, error)
	});
}
