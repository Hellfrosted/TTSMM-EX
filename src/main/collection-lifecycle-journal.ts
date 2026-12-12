import { Effect } from 'effect';
import log from 'electron-log';
import fs from 'fs';
import path from 'path';
import { isValidCollectionName } from '../shared/collection-name';
import { writeUtf8FileAtomicEffect } from './storage';

interface Journal {
	version: 1;
	names: string[];
	files: Record<string, string>;
	config: string | null;
}

const journalPath = (root: string) => path.join(root, 'collection-lifecycle-journal.json');
const collectionsPath = (root: string) => path.join(root, 'collections');
const key = (name: string) => name.toLowerCase();

function matchingFiles(root: string, names: string[]): string[] {
	const directory = collectionsPath(root);
	if (!fs.existsSync(directory)) return [];
	const keys = new Set(names.map(key));
	return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const parsed = path.parse(entry.name);
		return entry.isFile() && parsed.ext.toLowerCase() === '.json' && keys.has(key(parsed.name)) ? [entry.name] : [];
	});
}

function atomicWrite(filepath: string, contents: string): void {
	Effect.runSync(writeUtf8FileAtomicEffect(filepath, contents));
}

export function beginCollectionLifecycleJournal(root: string, names: string[]): void {
	const unique = [...new Set(names.filter((name) => isValidCollectionName(name)))];
	const files = Object.fromEntries(
		matchingFiles(root, unique).map((name) => [name, fs.readFileSync(path.join(collectionsPath(root), name), 'utf8')])
	);
	const configPath = path.join(root, 'config.json');
	const journal: Journal = {
		version: 1,
		names: unique,
		files,
		config: fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null
	};
	atomicWrite(journalPath(root), JSON.stringify(journal));
}

export function clearCollectionLifecycleJournal(root: string): void {
	fs.rmSync(journalPath(root), { force: true });
}

// Best-effort: moves an unusable journal aside so it cannot brick later
// transactions; returns the quarantine path when the rename succeeded.
export function quarantineCollectionLifecycleJournal(root: string): string | undefined {
	const filepath = journalPath(root);
	const quarantinedPath = path.join(root, `collection-lifecycle-journal.corrupt-${Date.now()}.json`);
	try {
		fs.renameSync(filepath, quarantinedPath);
		return quarantinedPath;
	} catch (error) {
		log.error(`Failed to quarantine collection lifecycle journal at ${filepath}`);
		log.error(error);
		return undefined;
	}
}

function validateJournalFiles(record: Journal): void {
	const names = new Set(record.names.map(key));
	for (const [name, contents] of Object.entries(record.files)) {
		const parsed = path.parse(name);
		if (
			path.basename(name) !== name ||
			parsed.ext.toLowerCase() !== '.json' ||
			!names.has(key(parsed.name)) ||
			typeof contents !== 'string'
		) {
			throw new Error('Invalid collection lifecycle journal file');
		}
	}
}

function hasValidJournalNames(names: unknown): names is string[] {
	return Array.isArray(names) && names.every((name: unknown) => typeof name === 'string' && isValidCollectionName(name));
}

function hasValidJournalFiles(files: unknown): boolean {
	return !!files && typeof files === 'object' && !Array.isArray(files);
}

function hasValidJournalConfig(config: unknown): boolean {
	return config === null || typeof config === 'string';
}

function hasValidJournalShape(candidate: unknown): candidate is Journal {
	if (!candidate || typeof candidate !== 'object') {
		return false;
	}
	const record = Object.fromEntries(Object.entries(candidate));
	const checks = [
		record.version === 1,
		hasValidJournalNames(record.names),
		hasValidJournalFiles(record.files),
		hasValidJournalConfig(record.config)
	];
	return checks.every(Boolean);
}

function parseJournal(journal: unknown): Journal {
	if (!hasValidJournalShape(journal)) {
		throw new Error('Invalid collection lifecycle journal');
	}
	validateJournalFiles(journal);
	return journal;
}

export function recoverCollectionLifecycleJournal(root: string): void {
	const filepath = journalPath(root);
	if (!fs.existsSync(filepath)) return;
	let record: Journal;
	try {
		record = parseJournal(JSON.parse(fs.readFileSync(filepath, 'utf8')));
	} catch (error) {
		// A journal that cannot be parsed or validated must not reject every
		// later transaction forever: quarantine it and proceed as if absent.
		log.error(`Quarantining unusable collection lifecycle journal at ${filepath}`);
		log.error(error);
		quarantineCollectionLifecycleJournal(root);
		return;
	}
	for (const name of matchingFiles(root, record.names)) {
		if (!Object.hasOwn(record.files, name)) fs.unlinkSync(path.join(collectionsPath(root), name));
	}
	for (const [name, contents] of Object.entries(record.files)) atomicWrite(path.join(collectionsPath(root), name), contents);
	const configPath = path.join(root, 'config.json');
	if (record.config === null) fs.rmSync(configPath, { force: true });
	else atomicWrite(configPath, record.config);
	clearCollectionLifecycleJournal(root);
}
