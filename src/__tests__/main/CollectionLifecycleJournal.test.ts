import { Effect } from 'effect';
import fc from 'fast-check';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
	beginCollectionLifecycleJournal,
	clearCollectionLifecycleJournal,
	recoverCollectionLifecycleJournal
} from '../../main/collection-lifecycle-journal';
import { type CollectionLifecycleCommand, runCollectionLifecycle } from '../../main/collection-lifecycle-service';
import { readConfigFile, writeConfigFile } from '../../main/config-store';
import { runConfigTransaction } from '../../main/config-transaction';
import { createTestAppConfig, writeTestCollection } from './test-utils';

const lower = (name: string) => name.toLowerCase();
const journalFile = (root: string) => path.join(root, 'collection-lifecycle-journal.json');
const collectionsDir = (root: string) => path.join(root, 'collections');
const sortedRawEntries = (files: Map<string, string>) => [...files.entries()].toSorted((left, right) => left[0].localeCompare(right[0]));

function recoverOrRethrow(root: string, error: unknown): never {
	try {
		recoverCollectionLifecycleJournal(root);
	} catch (recoveryError) {
		throw new AggregateError([error, recoveryError], 'Collection lifecycle failed and recovery could not complete', {
			cause: recoveryError
		});
	}
	throw error;
}

const describeMods = (mods: string[] | undefined) => (mods === undefined ? '-' : `[${mods.join(',')}]`);

describe('collection lifecycle journal', () => {
	let root: string;
	let directory: string;
	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-journal-'));
		directory = path.join(root, 'collections');
		fs.mkdirSync(directory);
		fs.writeFileSync(path.join(root, 'config.json'), '{"activeCollection":"old"}');
		fs.writeFileSync(path.join(directory, 'old.json'), '{"mods":["original"]}');
	});
	afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

	it('rolls back an interrupted rename before the next config transaction', async () => {
		beginCollectionLifecycleJournal(root, ['old', 'new', 'default']);
		fs.writeFileSync(path.join(directory, 'new.json'), '{"mods":["draft"]}');
		fs.unlinkSync(path.join(directory, 'old.json'));
		fs.writeFileSync(path.join(root, 'config.json'), '{"activeCollection":"new"}');
		await runConfigTransaction(root, async () => {
			expect(fs.readFileSync(path.join(directory, 'old.json'), 'utf8')).toBe('{"mods":["original"]}');
			expect(fs.existsSync(path.join(directory, 'new.json'))).toBe(false);
			expect(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).toBe('{"activeCollection":"old"}');
		});
		expect(fs.existsSync(path.join(root, 'collection-lifecycle-journal.json'))).toBe(false);
	});

	it('quarantines an invalid journal and lets the transaction proceed', async () => {
		const journal = path.join(root, 'collection-lifecycle-journal.json');
		const invalidContents = JSON.stringify({
			version: 1,
			names: ['old'],
			files: { '../outside.json': 'bad' },
			config: null
		});
		fs.writeFileSync(journal, invalidContents);
		const operation = vi.fn<() => Promise<void>>(async () => undefined);
		await expect(runConfigTransaction(root, operation)).resolves.toBeUndefined();
		expect(operation).toHaveBeenCalledOnce();
		expect(fs.existsSync(journal)).toBe(false);
		const quarantined = fs.readdirSync(root).filter((name) => name.startsWith('collection-lifecycle-journal.corrupt-'));
		expect(quarantined).toHaveLength(1);
		expect(fs.readFileSync(path.join(root, quarantined[0]), 'utf8')).toBe(invalidContents);
	});

	it('quarantines a journal with malformed JSON and lets the transaction proceed', async () => {
		fs.writeFileSync(journalFile(root), '{ bad json');
		const operation = vi.fn<() => Promise<void>>(async () => undefined);
		await expect(runConfigTransaction(root, operation)).resolves.toBeUndefined();
		expect(operation).toHaveBeenCalledOnce();
		expect(fs.existsSync(journalFile(root))).toBe(false);
		expect(fs.readdirSync(root).some((name) => name.startsWith('collection-lifecycle-journal.corrupt-'))).toBe(true);
	});

	it('can recover again after an interrupted recovery', () => {
		beginCollectionLifecycleJournal(root, ['old', 'default']);
		fs.unlinkSync(path.join(directory, 'old.json'));
		fs.writeFileSync(path.join(directory, 'default.json'), '{"mods":[]}');
		const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
			throw new Error('disk failure');
		});
		expect(() => recoverCollectionLifecycleJournal(root)).toThrow('Failed to atomic-write-utf8-file');
		rename.mockRestore();
		recoverCollectionLifecycleJournal(root);
		expect(fs.readFileSync(path.join(directory, 'old.json'), 'utf8')).toBe('{"mods":["original"]}');
		expect(fs.existsSync(path.join(directory, 'default.json'))).toBe(false);
	});

	// Replay: pinned seed 20261209; a failure reports its path — rerun fc.assert(..., { seed: 20261209, path }) to replay it.
	// Shrunk histories come from fc.commands; the failure output's replayPath also reproduces the shrunk sequence.
	it('crash-interleaved lifecycle histories never leave a torn state', () => {
		type RawSnapshot = { config: string | null; files: Map<string, string> };
		// The model is only a generator precondition tracker (live names + active,
		// re-synced from the real FS after every completed command), never an
		// expected-state oracle. Pending holds the pre-op raw snapshot of a
		// crashed in-flight operation awaiting recovery.
		interface JournalModel {
			names: string[];
			active: string;
			pending: RawSnapshot | null;
		}
		interface RealSystem {
			root: string;
		}
		type LifecycleSpec =
			| { kind: 'create'; name: string; mods: string[]; dirtyMods: string[] | undefined }
			| { kind: 'duplicate'; name: string; dirtyMods: string[] | undefined }
			| { kind: 'rename'; name: string; dirtyMods: string[] | undefined }
			| { kind: 'delete'; dirtyMods: string[] | undefined }
			| { kind: 'switch'; name: string; dirtyMods: string[] | undefined };
		interface FaultSpec {
			kind: 'renameSync' | 'unlinkSync';
			after: number;
			when: 'before' | 'after';
		}

		// oxlint-disable-next-line unicorn/consistent-function-scoping -- kept with the property-test helper cluster and its local RawSnapshot type.
		function captureRaw(rootPath: string): RawSnapshot {
			const collectionsDirectory = collectionsDir(rootPath);
			const files = new Map<string, string>();
			if (fs.existsSync(collectionsDirectory)) {
				const names = fs
					.readdirSync(collectionsDirectory, { withFileTypes: true })
					.filter((entry) => entry.isFile() && path.parse(entry.name).ext.toLowerCase() === '.json')
					.map((entry) => entry.name)
					.toSorted((left, right) => left.localeCompare(right));
				for (const name of names) files.set(name, fs.readFileSync(path.join(collectionsDirectory, name), 'utf8'));
			}
			const configPath = path.join(rootPath, 'config.json');
			return {
				config: fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null,
				files
			};
		}

		function assertRawMatches(rootPath: string, expected: RawSnapshot): void {
			const actual = captureRaw(rootPath);
			expect(actual.config).toBe(expected.config);
			expect(sortedRawEntries(actual.files)).toEqual(sortedRawEntries(expected.files));
		}

		// oxlint-disable-next-line unicorn/consistent-function-scoping -- kept with the property-test helper cluster next to captureRaw.
		function listCollectionNames(rootPath: string): string[] {
			const collectionsDirectory = collectionsDir(rootPath);
			if (!fs.existsSync(collectionsDirectory)) return [];
			return fs
				.readdirSync(collectionsDirectory, { withFileTypes: true })
				.filter((entry) => entry.isFile() && path.parse(entry.name).ext.toLowerCase() === '.json')
				.map((entry) => path.parse(entry.name).name);
		}

		function assertCompletedInvariants(r: RealSystem): void {
			const collectionsDirectory = collectionsDir(r.root);
			const entries = fs.existsSync(collectionsDirectory) ? fs.readdirSync(collectionsDirectory, { withFileTypes: true }) : [];
			for (const entry of entries) {
				if (!entry.isFile()) continue;
				expect(entry.name.endsWith('.tmp')).toBe(false);
				if (path.parse(entry.name).ext.toLowerCase() !== '.json') continue;
				const parsed: unknown = JSON.parse(fs.readFileSync(path.join(collectionsDirectory, entry.name), 'utf8'));
				if (typeof parsed !== 'object' || parsed === null || !('mods' in parsed)) {
					throw new Error(`expected collection object with mods in ${entry.name}`);
				}
				expect(Object.keys(parsed)).toEqual(['mods']);
				expect(Array.isArray(parsed.mods)).toBe(true);
			}
			const active = readConfigFile(path.join(r.root, 'config.json'), false)?.activeCollection;
			expect(active).toBeDefined();
			expect(listCollectionNames(r.root).map(lower)).toContain(lower(active!));
		}

		function syncTracker(m: JournalModel, r: RealSystem): void {
			m.names = listCollectionNames(r.root);
			const active = readConfigFile(path.join(r.root, 'config.json'), false)?.activeCollection;
			expect(active).toBeDefined();
			m.active = active!;
		}

		function isValidPrecondition(m: JournalModel, spec: LifecycleSpec): boolean {
			const live = new Set(m.names.map(lower));
			switch (spec.kind) {
				case 'create':
				case 'duplicate':
					return !live.has(lower(spec.name));
				case 'rename':
					return !live.has(lower(spec.name)) || lower(spec.name) === lower(m.active);
				case 'switch':
					return live.has(lower(spec.name));
				case 'delete':
					return live.has(lower(m.active));
			}
			return false;
		}

		function recoverPending(m: JournalModel, r: RealSystem): void {
			if (!m.pending) return;
			const snapshot = m.pending;
			recoverCollectionLifecycleJournal(r.root);
			m.pending = null;
			assertRawMatches(r.root, snapshot);
			assertCompletedInvariants(r);
			syncTracker(m, r);
		}

		// Sync replica of the handler envelope in collection-handlers.ts:65-83, mirrored line for line:
		// begin outside try; runSync(runCollectionLifecycle(...)); clear on ok / recover on !ok-or-throw; AggregateError.
		function buildLifecycleCommand(
			spec: LifecycleSpec,
			stored: NonNullable<ReturnType<typeof readConfigFile>>,
			dirtyCollection: { name: string; mods: string[] } | undefined
		): CollectionLifecycleCommand {
			switch (spec.kind) {
				case 'create':
					return {
						type: 'create',
						request: { config: stored, dirtyCollection, name: spec.name, mods: [...spec.mods] }
					};
				case 'duplicate':
					return {
						type: 'duplicate',
						request: { config: stored, dirtyCollection, name: spec.name }
					};
				case 'rename':
					return { type: 'rename', request: { config: stored, dirtyCollection, name: spec.name } };
				case 'delete':
					return { type: 'delete', request: { config: stored, dirtyCollection } };
				case 'switch':
					return { type: 'switch', request: { config: stored, dirtyCollection, name: spec.name } };
			}
			throw new Error('unhandled lifecycle spec');
		}

		function executeEnvelope(
			r: RealSystem,
			spec: LifecycleSpec
		): { result: import('../../shared/collection-lifecycle').CollectionLifecycleResult } {
			const stored = readConfigFile(path.join(r.root, 'config.json'), false);
			if (!stored?.activeCollection) throw new Error('seeded config is missing its active collection');
			const dirtyCollection = spec.dirtyMods === undefined ? undefined : { name: stored.activeCollection, mods: [...spec.dirtyMods] };
			const command = buildLifecycleCommand(spec, stored, dirtyCollection);
			const names = [stored.activeCollection, 'default', 'name' in spec ? spec.name : undefined].filter(
				(name): name is string => typeof name === 'string'
			);
			beginCollectionLifecycleJournal(r.root, names);
			let result: import('../../shared/collection-lifecycle').CollectionLifecycleResult;
			try {
				result = Effect.runSync(runCollectionLifecycle(r.root, command));
			} catch (error) {
				recoverOrRethrow(r.root, error);
			}
			if (result.ok) clearCollectionLifecycleJournal(r.root);
			else recoverCollectionLifecycleJournal(r.root);
			return { result };
		}

		function armFault(fault: FaultSpec) {
			let seen = 0;
			let fired = false;
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- renameSync and unlinkSync share only an unknown-args shape for the fault injector.
			const original = (fault.kind === 'renameSync' ? fs.renameSync : fs.unlinkSync) as unknown as (...args: unknown[]) => unknown;
			const implementation = (...args: unknown[]) => {
				if (!fired) {
					seen += 1;
					if (seen === fault.after) {
						fired = true;
						if (fault.when === 'before') throw new Error(`injected ${fault.kind} fault`);
						original(...args);
						throw new Error(`injected ${fault.kind} fault`);
					}
				}
				return original(...args);
			};
			return fault.kind === 'renameSync'
				? vi.spyOn(fs, 'renameSync').mockImplementation(implementation)
				: vi.spyOn(fs, 'unlinkSync').mockImplementation(implementation);
		}

		function driveLifecycle(m: JournalModel, r: RealSystem, spec: LifecycleSpec, fault: FaultSpec | undefined): void {
			const snapshotRaw = captureRaw(r.root);
			const spy = fault ? armFault(fault) : undefined;
			let result: import('../../shared/collection-lifecycle').CollectionLifecycleResult | undefined;
			let didThrow = false;
			try {
				result = executeEnvelope(r, spec).result;
			} catch {
				didThrow = true;
			} finally {
				spy?.mockRestore();
			}
			if (!didThrow && result) {
				if (!result.ok) assertRawMatches(r.root, snapshotRaw);
				assertCompletedInvariants(r);
				syncTracker(m, r);
				return;
			}
			if (fs.existsSync(journalFile(r.root))) {
				m.pending = snapshotRaw;
				return;
			}
			assertRawMatches(r.root, snapshotRaw);
			assertCompletedInvariants(r);
			syncTracker(m, r);
		}

		const describeSpec = (spec: LifecycleSpec) => {
			const dirty = spec.dirtyMods === undefined ? '' : `, dirty=${describeMods(spec.dirtyMods)}`;
			switch (spec.kind) {
				case 'create':
					return `create(${spec.name}, mods=${describeMods(spec.mods)}${dirty})`;
				case 'duplicate':
					return `duplicate(${spec.name}${dirty})`;
				case 'rename':
					return `rename(${spec.name}${dirty})`;
				case 'delete':
					return `delete(${spec.dirtyMods === undefined ? '' : `dirty=${describeMods(spec.dirtyMods)}`})`;
				case 'switch':
					return `switch(${spec.name}${dirty})`;
			}
			throw new Error('unhandled lifecycle spec');
		};
		const describeFault = (fault: FaultSpec) => `${fault.kind}#${fault.after}/${fault.when}`;

		class LifecycleCommand implements fc.Command<JournalModel, RealSystem> {
			constructor(private readonly spec: LifecycleSpec) {}
			check(m: JournalModel): boolean {
				return isValidPrecondition(m, this.spec);
			}
			run(m: JournalModel, r: RealSystem): void {
				recoverPending(m, r);
				driveLifecycle(m, r, this.spec, undefined);
			}
			toString(): string {
				return `lifecycle ${describeSpec(this.spec)}`;
			}
		}

		class CrashCommand implements fc.Command<JournalModel, RealSystem> {
			constructor(
				private readonly spec: LifecycleSpec,
				private readonly fault: FaultSpec
			) {}
			check(m: JournalModel): boolean {
				return isValidPrecondition(m, this.spec);
			}
			run(m: JournalModel, r: RealSystem): void {
				recoverPending(m, r);
				driveLifecycle(m, r, this.spec, this.fault);
			}
			toString(): string {
				return `crash ${describeSpec(this.spec)} fault=${describeFault(this.fault)}`;
			}
		}

		class CrashDuringRecoveryCommand implements fc.Command<JournalModel, RealSystem> {
			constructor(private readonly fault: FaultSpec) {}
			check(): boolean {
				return true;
			}
			run(m: JournalModel, r: RealSystem): void {
				recoverPending(m, r);
				const snapshotRaw = captureRaw(r.root);
				beginCollectionLifecycleJournal(r.root, [m.active, 'default', 'torn-orphan']);
				const collectionsDirectory = collectionsDir(r.root);
				fs.writeFileSync(path.join(collectionsDirectory, 'torn-orphan.json'), JSON.stringify({ mods: ['local:torn'] }, null, 4));
				const activeName = m.names.find((name) => lower(name) === lower(m.active)) ?? m.active;
				fs.writeFileSync(path.join(collectionsDirectory, `${activeName}.json`), JSON.stringify({ mods: ['local:torn'] }, null, 4));
				const other = m.names.find((name) => lower(name) === 'default');
				if (other && lower(other) !== lower(m.active)) fs.unlinkSync(path.join(collectionsDirectory, `${other}.json`));
				fs.writeFileSync(path.join(r.root, 'config.json'), JSON.stringify({ activeCollection: 'torn-missing' }));
				const spy = armFault(this.fault);
				try {
					recoverCollectionLifecycleJournal(r.root);
				} catch {
					// Recovery crashed mid-flight; the final recover below must finish it.
				} finally {
					spy.mockRestore();
				}
				recoverCollectionLifecycleJournal(r.root);
				assertRawMatches(r.root, snapshotRaw);
				expect(fs.existsSync(journalFile(r.root))).toBe(false);
				assertCompletedInvariants(r);
				syncTracker(m, r);
			}
			toString(): string {
				return `crashDuringRecovery fault=${describeFault(this.fault)}`;
			}
		}

		class RecoverCommand implements fc.Command<JournalModel, RealSystem> {
			check(): boolean {
				return true;
			}
			run(m: JournalModel, r: RealSystem): void {
				if (m.pending) {
					recoverPending(m, r);
				} else {
					recoverCollectionLifecycleJournal(r.root);
					assertCompletedInvariants(r);
					syncTracker(m, r);
				}
			}
			toString(): string {
				return 'recover';
			}
		}

		const modsArb = fc.uniqueArray(fc.constantFrom('local:a', 'local:b', 'local:c'), {
			maxLength: 3
		});
		const dirtyArb = fc.option(modsArb, { nil: undefined });
		const nameArb = fc.constantFrom('default', 'alpha', 'Beta', 'beta', 'gamma');
		const lifecycleSpecArb = fc.oneof(
			fc.record({
				kind: fc.constant('create' as const),
				name: nameArb,
				mods: modsArb,
				dirtyMods: dirtyArb
			}),
			fc.record({ kind: fc.constant('duplicate' as const), name: nameArb, dirtyMods: dirtyArb }),
			fc.record({ kind: fc.constant('rename' as const), name: nameArb, dirtyMods: dirtyArb }),
			fc.record({ kind: fc.constant('delete' as const), dirtyMods: dirtyArb }),
			fc.record({ kind: fc.constant('switch' as const), name: nameArb, dirtyMods: dirtyArb })
		);
		const whenArb = fc.oneof(fc.constant('before' as const), fc.constant('after' as const));
		const faultArb = fc.record({
			kind: fc.oneof(fc.constant('renameSync' as const), fc.constant('unlinkSync' as const)),
			after: fc.integer({ min: 1, max: 8 }),
			when: whenArb
		});
		const recoveryFaultArb = fc.oneof(
			fc.record({
				kind: fc.constant('renameSync' as const),
				after: fc.integer({ min: 1, max: 2 }),
				when: whenArb
			}),
			fc.record({
				kind: fc.constant('unlinkSync' as const),
				after: fc.constant(1 as const),
				when: whenArb
			})
		);
		const commandsArb = fc.commands<JournalModel, RealSystem>(
			[
				lifecycleSpecArb.map((spec) => new LifecycleCommand(spec)),
				fc.record({ spec: lifecycleSpecArb, fault: faultArb }).map(({ spec, fault }) => new CrashCommand(spec, fault)),
				recoveryFaultArb.map((fault) => new CrashDuringRecoveryCommand(fault)),
				fc.constant(new RecoverCommand())
			],
			{ maxCommands: 8 }
		);

		fc.assert(
			fc.property(commandsArb, (cmds) => {
				const roots: string[] = [];
				try {
					fc.modelRun(() => {
						const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'collection-lifecycle-model-'));
						roots.push(rootPath);
						writeTestCollection(rootPath, { name: 'default', mods: ['local:a'] });
						writeTestCollection(rootPath, { name: 'alpha', mods: ['local:b'] });
						writeConfigFile(path.join(rootPath, 'config.json'), createTestAppConfig({ activeCollection: 'default' }));
						const model: JournalModel = { names: [], active: '', pending: null };
						const real: RealSystem = { root: rootPath };
						syncTracker(model, real);
						return { model, real };
					}, cmds);
				} finally {
					for (const rootPath of roots) fs.rmSync(rootPath, { recursive: true, force: true });
				}
			}),
			{ seed: 20261209, numRuns: 25 }
		);
	}, 15_000);
});
