import { it } from '@effect/vitest';
import { Duration, Effect } from 'effect';
import { afterEach, describe, expect, vi, it as vitestIt } from 'vitest';
import { createActor } from 'xstate';
import { ModInventoryProgress } from '../../main/mod-inventory-progress';
import { buildWorkshopModBatch, scanWorkshopInventory } from '../../main/mod-workshop-inventory';
import Steamworks from '../../main/steamworks';
import { workshopDependencyExpansionMachine } from '../../main/workshop-dependency-chunk-resolution';
import { WorkshopPagingStalled } from '../../main/workshop-errors';
import {
	applyWorkshopInventorySubscribedPageTransition,
	createWorkshopInventorySubscribedPageTransition,
	expandPendingWorkshopDependencies,
	scanWorkshopInventoryExpansion,
	type WorkshopDependencyExpansionAdapters,
	WorkshopInventoryExpansion,
	type WorkshopInventoryProgressEffect
} from '../../main/workshop-inventory-expansion';
import { type ModData, ModType } from '../../model';
import { createWorkshopDetails } from './test-utils';

describe('WorkshopInventoryExpansion', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const createMachineAdapters = (knownWorkshopMods: Set<bigint> = new Set()): WorkshopDependencyExpansionAdapters => ({
		getDetailsForWorkshopModList: () => Effect.succeed([]),
		knownWorkshopMods
	});

	vitestIt('tracks resolved workshop mods and queues missing dependencies', () => {
		const loadedDependency = BigInt(2);
		const missingDependency = BigInt(3);
		const pendingWorkshopMods = new Set([loadedDependency]);
		const resolver = new WorkshopInventoryExpansion(pendingWorkshopMods);

		resolver.addResolvedMod({
			uid: `workshop:${loadedDependency}`,
			id: 'Dependency',
			type: ModType.WORKSHOP,
			workshopID: loadedDependency,
			steamDependencies: [missingDependency]
		});
		const queuedDependencies = resolver.queueMissingDependencies(resolver.getWorkshopMods());

		expect(pendingWorkshopMods).toEqual(new Set([loadedDependency]));
		expect(queuedDependencies).toEqual(new Set([missingDependency]));
		expect(resolver.getPendingWorkshopMods()).toEqual(new Set([missingDependency]));
		expect(resolver.getWorkshopMods()).toEqual([
			expect.objectContaining({
				uid: `workshop:${loadedDependency}`,
				workshopID: loadedDependency
			})
		]);
	});

	vitestIt('completes dependency queue passes with terminal unresolved emissions', () => {
		const unresolvedDependency = BigInt(4);
		const alreadyReportedDependency = BigInt(5);
		const nextDependency = BigInt(6);
		const resolvedDependency = BigInt(7);
		const resolver = new WorkshopInventoryExpansion(new Set([unresolvedDependency, alreadyReportedDependency, resolvedDependency]));

		resolver.recordUnresolvedWorkshopItem({
			workshopID: alreadyReportedDependency,
			reason: 'metadata-failed'
		});
		resolver.addResolvedMod({
			uid: `workshop:${resolvedDependency}`,
			id: 'ResolvedDependency',
			type: ModType.WORKSHOP,
			workshopID: resolvedDependency
		});
		const emittedItems = resolver.completeDependencyQueuePass([
			unresolvedDependency,
			alreadyReportedDependency,
			nextDependency,
			resolvedDependency
		]);

		expect(emittedItems).toEqual([{ workshopID: unresolvedDependency, reason: 'hydration-failed' }]);
		expect(resolver.getUnresolvedWorkshopItems()).toEqual([
			{ workshopID: alreadyReportedDependency, reason: 'metadata-failed' },
			{ workshopID: unresolvedDependency, reason: 'hydration-failed' }
		]);
		expect(resolver.getKnownInvalidWorkshopMods()).toEqual(new Set([unresolvedDependency, alreadyReportedDependency]));
		expect(resolver.getPendingWorkshopMods()).toEqual(new Set([nextDependency]));
	});

	vitestIt('prefers installed duplicate workshop records over metadata-only records', () => {
		const workshopID = BigInt(6);
		const resolver = new WorkshopInventoryExpansion();

		resolver.addResolvedMod(
			{
				uid: `workshop:${workshopID}`,
				id: null,
				name: 'Metadata only',
				type: ModType.WORKSHOP,
				workshopID
			},
			'known'
		);
		const duplicateResult = resolver.addResolvedMod(
			{
				uid: `workshop:${workshopID}`,
				id: 'InstalledMod',
				name: 'Installed mod',
				path: '/mods/InstalledMod',
				type: ModType.WORKSHOP,
				workshopID
			},
			'dependency'
		);

		expect(duplicateResult).toBe('replaced-duplicate');
		expect(resolver.getWorkshopMods()).toEqual([
			expect.objectContaining({
				id: 'InstalledMod',
				name: 'Installed mod',
				workshopID
			})
		]);
	});

	vitestIt('prefers explicitly known workshop records over dependency records at equal quality', () => {
		const workshopID = BigInt(7);
		const resolver = new WorkshopInventoryExpansion();

		resolver.addResolvedMod(
			{
				uid: `workshop:${workshopID}`,
				id: null,
				name: 'Dependency source',
				type: ModType.WORKSHOP,
				workshopID
			},
			'dependency'
		);
		const duplicateResult = resolver.addResolvedMod(
			{
				uid: `workshop:${workshopID}`,
				id: null,
				name: 'Known source',
				type: ModType.WORKSHOP,
				workshopID
			},
			'known'
		);

		expect(duplicateResult).toBe('replaced-duplicate');
		expect(resolver.getWorkshopMods()).toEqual([
			expect.objectContaining({
				name: 'Known source',
				workshopID
			})
		]);
	});

	vitestIt('applies subscribed page observations through the workshop inventory expansion policy', () => {
		const subscribedWorkshopID = BigInt(8);
		const knownWorkshopID = BigInt(9);
		const duplicateWorkshopID = BigInt(10);
		const expansion = new WorkshopInventoryExpansion();

		expansion.addResolvedMod(
			{
				uid: `workshop:${duplicateWorkshopID}`,
				id: 'Existing',
				name: 'Existing installed mod',
				path: '/mods/Existing',
				type: ModType.WORKSHOP,
				workshopID: duplicateWorkshopID
			},
			'subscribed'
		);

		const transition = createWorkshopInventorySubscribedPageTransition(new Set([knownWorkshopID]), {
			builtPageMods: {
				mods: [
					{
						uid: `workshop:${subscribedWorkshopID}`,
						id: 'Subscribed',
						type: ModType.WORKSHOP,
						workshopID: subscribedWorkshopID
					},
					{
						uid: `workshop:${duplicateWorkshopID}`,
						id: null,
						name: 'Duplicate metadata',
						type: ModType.WORKSHOP,
						workshopID: duplicateWorkshopID
					}
				],
				unresolvedWorkshopItems: [{ workshopID: BigInt(11), reason: 'non-mod' }]
			},
			missingDetailMods: {
				mods: [
					{
						uid: `workshop:${knownWorkshopID}`,
						id: null,
						name: 'Known metadata',
						type: ModType.WORKSHOP,
						workshopID: knownWorkshopID
					}
				],
				unresolvedWorkshopItems: []
			},
			page: {
				items: [],
				numReturned: 2,
				totalItems: 3
			}
		});

		expect(transition).toEqual({
			progressEffect: { type: 'set-workshop-total', total: 3 },
			resolvedRecords: [
				expect.objectContaining({
					mod: expect.objectContaining({ workshopID: subscribedWorkshopID }),
					source: 'subscribed'
				}),
				expect.objectContaining({
					mod: expect.objectContaining({ workshopID: duplicateWorkshopID }),
					source: 'subscribed'
				}),
				expect.objectContaining({
					mod: expect.objectContaining({ workshopID: knownWorkshopID }),
					source: 'known'
				})
			],
			subscribedItems: 2,
			unresolvedWorkshopItems: [{ workshopID: BigInt(11), reason: 'non-mod' }]
		});
		expect(expansion.getWorkshopMods()).toEqual([
			expect.objectContaining({
				id: 'Existing',
				workshopID: duplicateWorkshopID
			})
		]);

		applyWorkshopInventorySubscribedPageTransition(expansion, transition);

		expect(expansion.getWorkshopMods()).toEqual([
			expect.objectContaining({
				id: 'Existing',
				workshopID: duplicateWorkshopID
			}),
			expect.objectContaining({
				id: 'Subscribed',
				workshopID: subscribedWorkshopID
			}),
			expect.objectContaining({
				name: 'Known metadata',
				workshopID: knownWorkshopID
			})
		]);
		expect(expansion.getUnresolvedWorkshopItems()).toEqual([
			{ workshopID: BigInt(11), reason: 'non-mod' },
			{ workshopID: duplicateWorkshopID, reason: 'duplicate' }
		]);
	});

	it.effect('emits progress effects and merges dependency results while expanding pending workshop mods', () =>
		Effect.gen(function* () {
			const parentWorkshopID = BigInt(22);
			const dependencyWorkshopID = BigInt(23);
			const expansion = new WorkshopInventoryExpansion(new Set([parentWorkshopID]));
			const progressEffects: WorkshopInventoryProgressEffect[] = [];

			const dependencyItems = yield* expandPendingWorkshopDependencies(expansion, {
				adapters: {
					getDetailsForWorkshopModList: (workshopIDs) =>
						Effect.succeed(
							workshopIDs.map((workshopID) => ({
								uid: `workshop:${workshopID}`,
								id: workshopID === parentWorkshopID ? 'Parent' : 'Dependency',
								type: ModType.WORKSHOP,
								workshopID,
								steamDependencies: workshopID === parentWorkshopID ? [dependencyWorkshopID] : undefined,
								steamDependencyNames: workshopID === parentWorkshopID ? { [dependencyWorkshopID.toString()]: 'Dependency' } : undefined
							}))
						),
					knownWorkshopMods: new Set([parentWorkshopID])
				},
				onProgressEffect: (effect) => {
					progressEffects.push(effect);
				}
			});

			expect(dependencyItems).toBe(2);
			expect(progressEffects).toEqual([
				{ type: 'increment-workshop-total', count: 1 },
				{ type: 'increment-workshop-total', count: 1 }
			]);
			expect(expansion.getWorkshopMods()).toEqual([
				expect.objectContaining({
					id: 'Parent',
					workshopID: parentWorkshopID,
					steamDependencies: [dependencyWorkshopID],
					steamDependencyNames: { [dependencyWorkshopID.toString()]: 'Dependency' }
				}),
				expect.objectContaining({
					id: 'Dependency',
					workshopID: dependencyWorkshopID
				})
			]);
			expect(expansion.getUnresolvedWorkshopItems()).toEqual([]);
			expect(expansion.getPendingWorkshopMods()).toEqual(new Set());
		})
	);

	it.effect('terminates cyclic Workshop dependencies after each item is resolved once', () =>
		Effect.gen(function* () {
			const expansion = new WorkshopInventoryExpansion(new Set([1n]));
			const fetched: bigint[] = [];
			const count = yield* expandPendingWorkshopDependencies(expansion, {
				adapters: {
					knownWorkshopMods: new Set([1n]),
					getDetailsForWorkshopModList: (ids) => {
						fetched.push(...ids);
						return Effect.succeed(
							ids.map((workshopID) => ({
								uid: `workshop:${workshopID}`,
								id: `Mod${workshopID}`,
								type: ModType.WORKSHOP,
								workshopID,
								steamDependencies: [workshopID === 1n ? 2n : 1n]
							}))
						);
					}
				}
			});
			expect(count).toBe(2);
			expect(fetched).toEqual([1n, 2n]);
			expect(expansion.getPendingWorkshopMods().size).toBe(0);
		})
	);

	vitestIt('completes immediately when the machine starts with no pending workshop mods', () => {
		const progressEffects: WorkshopInventoryProgressEffect[] = [];
		const emptyActor = createActor(workshopDependencyExpansionMachine, {
			input: {
				adapters: createMachineAdapters(),
				expansion: new WorkshopInventoryExpansion(),
				onProgressEffect: (effect) => progressEffects.push(effect)
			}
		}).start();

		expect(emptyActor.getSnapshot().value).toBe('completed');
		expect(emptyActor.getSnapshot().status).toBe('done');
		expect(emptyActor.getSnapshot().context.dependencyItems).toBe(0);
		expect(emptyActor.getSnapshot().context.currentChunk).toEqual([]);
		expect(progressEffects).toEqual([]);

		const resolvedWorkshopID = BigInt(80);
		const resolvedExpansion = new WorkshopInventoryExpansion(new Set([resolvedWorkshopID]));
		resolvedExpansion.addResolvedMod({
			uid: `workshop:${resolvedWorkshopID}`,
			id: 'Resolved',
			type: ModType.WORKSHOP,
			workshopID: resolvedWorkshopID
		});
		const resolvedActor = createActor(workshopDependencyExpansionMachine, {
			input: { adapters: createMachineAdapters(), expansion: resolvedExpansion }
		}).start();

		expect(resolvedActor.getSnapshot().value).toBe('completed');
		expect(resolvedActor.getSnapshot().context.dependencyItems).toBe(0);
		expect(resolvedExpansion.getPendingWorkshopMods()).toEqual(new Set());
	});

	vitestIt('applies a single chunk observation through the machine and completes', () => {
		expect(workshopDependencyExpansionMachine.config.states).toHaveProperty('applyingChunk');
		const first = BigInt(90);
		const missing = BigInt(91);
		const expansion = new WorkshopInventoryExpansion(new Set([first, missing]));
		const progressEffects: WorkshopInventoryProgressEffect[] = [];
		const actor = createActor(workshopDependencyExpansionMachine, {
			input: {
				adapters: createMachineAdapters(),
				expansion,
				onProgressEffect: (effect) => progressEffects.push(effect)
			}
		}).start();

		expect(actor.getSnapshot().value).toBe('fetchingChunk');
		expect(actor.getSnapshot().context.currentChunk).toEqual([first, missing]);
		expect(actor.getSnapshot().context.remainingChunks).toEqual([]);
		expect(actor.getSnapshot().context.dependencyItems).toBe(2);
		expect(progressEffects).toEqual([{ type: 'increment-workshop-total', count: 2 }]);

		const mod: ModData = { uid: `workshop:${first}`, id: 'Installed', type: ModType.WORKSHOP, workshopID: first };
		actor.send({ type: 'chunk-observed', observation: { type: 'success', mods: [mod, mod] } });

		expect(actor.getSnapshot().value).toBe('completed');
		expect(actor.getSnapshot().status).toBe('done');
		expect(actor.getSnapshot().context.dependencyItems).toBe(2);
		expect(progressEffects).toEqual([{ type: 'increment-workshop-total', count: 2 }]);
		expect(expansion.getUnresolvedWorkshopItems()).toEqual([
			{ workshopID: first, reason: 'duplicate' },
			{ workshopID: missing, reason: 'hydration-failed' }
		]);
		expect(expansion.getWorkshopMods()).toEqual([mod]);
	});

	vitestIt('starts a new pass for dependencies discovered in the previous pass', () => {
		const parentWorkshopID = BigInt(22);
		const dependencyWorkshopID = BigInt(23);
		const expansion = new WorkshopInventoryExpansion(new Set([parentWorkshopID]));
		const progressEffects: WorkshopInventoryProgressEffect[] = [];
		const actor = createActor(workshopDependencyExpansionMachine, {
			input: {
				adapters: createMachineAdapters(new Set([parentWorkshopID])),
				expansion,
				onProgressEffect: (effect) => progressEffects.push(effect)
			}
		}).start();

		expect(actor.getSnapshot().value).toBe('fetchingChunk');
		expect(actor.getSnapshot().context.currentChunk).toEqual([parentWorkshopID]);
		expect(actor.getSnapshot().context.dependencyItems).toBe(1);

		actor.send({
			type: 'chunk-observed',
			observation: {
				type: 'success',
				mods: [
					{
						uid: `workshop:${parentWorkshopID}`,
						id: 'Parent',
						type: ModType.WORKSHOP,
						workshopID: parentWorkshopID,
						steamDependencies: [dependencyWorkshopID],
						steamDependencyNames: { [dependencyWorkshopID.toString()]: 'Dependency' }
					}
				]
			}
		});

		expect(actor.getSnapshot().value).toBe('fetchingChunk');
		expect(actor.getSnapshot().context.currentChunk).toEqual([dependencyWorkshopID]);
		expect(actor.getSnapshot().context.dependencyItems).toBe(2);
		expect(progressEffects).toEqual([
			{ type: 'increment-workshop-total', count: 1 },
			{ type: 'increment-workshop-total', count: 1 }
		]);

		actor.send({
			type: 'chunk-observed',
			observation: {
				type: 'success',
				mods: [
					{
						uid: `workshop:${dependencyWorkshopID}`,
						id: 'Dependency',
						type: ModType.WORKSHOP,
						workshopID: dependencyWorkshopID
					}
				]
			}
		});

		expect(actor.getSnapshot().value).toBe('completed');
		expect(actor.getSnapshot().status).toBe('done');
		expect(actor.getSnapshot().context.dependencyItems).toBe(2);
		expect(expansion.getWorkshopMods()).toEqual([
			expect.objectContaining({ id: 'Parent', workshopID: parentWorkshopID }),
			expect.objectContaining({ id: 'Dependency', workshopID: dependencyWorkshopID })
		]);
		expect(expansion.getPendingWorkshopMods()).toEqual(new Set());
		expect(expansion.getUnresolvedWorkshopItems()).toEqual([]);
	});

	vitestIt('records metadata failures as observations and continues the machine to completion', () => {
		const failedWorkshopID = BigInt(25);
		const expansion = new WorkshopInventoryExpansion(new Set([failedWorkshopID]));
		const progressEffects: WorkshopInventoryProgressEffect[] = [];
		const actor = createActor(workshopDependencyExpansionMachine, {
			input: {
				adapters: createMachineAdapters(),
				expansion,
				onProgressEffect: (effect) => progressEffects.push(effect)
			}
		}).start();

		actor.send({ type: 'chunk-observed', observation: { type: 'metadata-failed' } });

		expect(actor.getSnapshot().value).toBe('completed');
		expect(actor.getSnapshot().status).toBe('done');
		expect(actor.getSnapshot().context.dependencyItems).toBe(1);
		expect(progressEffects).toEqual([
			{ type: 'increment-workshop-total', count: 1 },
			{ type: 'increment-loaded-mods', count: 1 }
		]);
		expect(expansion.getUnresolvedWorkshopItems()).toEqual([{ workshopID: failedWorkshopID, reason: 'metadata-failed' }]);
	});

	it.effect('finishes each chunk before scheduling filtered discoveries in the next pass', () =>
		Effect.gen(function* () {
			const initial = Array.from({ length: 51 }, (_, index) => BigInt(index + 100));
			const laterID = initial[50];
			const newID = BigInt(999);
			const expansion = new WorkshopInventoryExpansion(new Set(initial));
			const calls: bigint[][] = [];
			const progress: WorkshopInventoryProgressEffect[] = [];
			const count = yield* expandPendingWorkshopDependencies(expansion, {
				adapters: {
					knownWorkshopMods: new Set(),
					getDetailsForWorkshopModList: (ids) => {
						calls.push(ids);
						return Effect.succeed(
							ids.map((workshopID) => ({
								uid: `workshop:${workshopID}`,
								id: 'Mod',
								type: ModType.WORKSHOP,
								workshopID,
								steamDependencies: workshopID === initial[0] ? [laterID, newID] : undefined
							}))
						);
					}
				},
				onProgressEffect: (effect) => progress.push(effect)
			});
			expect(calls).toEqual([initial.slice(0, 50), [laterID], [newID]]);
			expect(progress).toEqual([
				{ type: 'increment-workshop-total', count: 51 },
				{ type: 'increment-workshop-total', count: 1 }
			]);
			expect(count).toBe(52);
			expect(expansion.getPendingWorkshopMods().size).toBe(0);
			expect(expansion.getWorkshopMods()).toHaveLength(52);
		})
	);

	it.effect('keeps explicit known source precedence when known mods expand through dependency resolution', () =>
		Effect.gen(function* () {
			const knownWorkshopID = BigInt(24);
			const expansion = new WorkshopInventoryExpansion(new Set([knownWorkshopID]));

			yield* expandPendingWorkshopDependencies(expansion, {
				adapters: {
					getDetailsForWorkshopModList: (workshopIDs, keepUnknownWorkshopItem) =>
						Effect.succeed(
							workshopIDs.flatMap((workshopID) =>
								keepUnknownWorkshopItem?.(workshopID)
									? [
											{
												uid: `workshop:${workshopID}`,
												id: null,
												name: 'Known metadata',
												type: ModType.WORKSHOP,
												workshopID
											}
										]
									: []
							)
						),
					knownWorkshopMods: new Set([knownWorkshopID])
				}
			});

			const duplicateResult = expansion.addResolvedMod(
				{
					uid: `workshop:${knownWorkshopID}`,
					id: null,
					name: 'Dependency metadata',
					type: ModType.WORKSHOP,
					workshopID: knownWorkshopID
				},
				'dependency'
			);

			expect(duplicateResult).toBe('discarded-duplicate');
			expect(expansion.getWorkshopMods()).toEqual([
				expect.objectContaining({
					name: 'Known metadata',
					workshopID: knownWorkshopID
				})
			]);
			expect(expansion.getUnresolvedWorkshopItems()).toEqual([]);
		})
	);

	it.effect('reports dependency metadata failures through progress effects', () =>
		Effect.gen(function* () {
			const failedWorkshopID = BigInt(25);
			const expansion = new WorkshopInventoryExpansion(new Set([failedWorkshopID]));
			const progressEffects: WorkshopInventoryProgressEffect[] = [];

			yield* expandPendingWorkshopDependencies(expansion, {
				adapters: {
					getDetailsForWorkshopModList: () => Effect.fail(new Error('metadata unavailable')),
					knownWorkshopMods: new Set()
				},
				onProgressEffect: (effect) => {
					progressEffects.push(effect);
				}
			});

			expect(progressEffects).toEqual([
				{ type: 'increment-workshop-total', count: 1 },
				{ type: 'increment-loaded-mods', count: 1 }
			]);
			expect(expansion.getUnresolvedWorkshopItems()).toEqual([{ workshopID: failedWorkshopID, reason: 'metadata-failed' }]);
		})
	);

	it.effect('reports coarse unresolved reasons while building workshop mods', () =>
		Effect.gen(function* () {
			const nonModWorkshopID = BigInt(30);
			const hydrationFailedWorkshopID = BigInt(31);
			const validWorkshopID = BigInt(32);

			const outcome = yield* buildWorkshopModBatch(
				[
					createWorkshopDetails({
						publishedFileId: nonModWorkshopID,
						tags: ['Screenshots'],
						tagsDisplayNames: ['Screenshots']
					}),
					createWorkshopDetails({
						publishedFileId: hydrationFailedWorkshopID,
						tags: ['Mods'],
						tagsDisplayNames: ['Mods']
					}),
					createWorkshopDetails({
						publishedFileId: validWorkshopID,
						tags: ['Mods'],
						tagsDisplayNames: ['Mods']
					})
				],
				(workshopID) =>
					Effect.succeed(
						workshopID === validWorkshopID
							? {
									uid: `workshop:${validWorkshopID}`,
									id: 'Valid',
									type: ModType.WORKSHOP,
									workshopID: validWorkshopID
								}
							: null
					)
			);

			expect(outcome.mods).toEqual([
				expect.objectContaining({
					uid: `workshop:${validWorkshopID}`,
					workshopID: validWorkshopID
				})
			]);
			expect(outcome.unresolvedWorkshopItems).toEqual([
				{ workshopID: nonModWorkshopID, reason: 'non-mod' },
				{ workshopID: hydrationFailedWorkshopID, reason: 'hydration-failed' }
			]);
		})
	);

	it.effect('keeps the richer workshop scan outcome behind the workshop inventory seam', () =>
		Effect.gen(function* () {
			vi.spyOn(Steamworks, 'getAppInstallDir').mockReturnValue('');
			vi.spyOn(Steamworks, 'isAppInstalled').mockReturnValue(false);

			const outcome = yield* scanWorkshopInventory({
				buildWorkshopMod: () => Effect.fail(new Error('should not hydrate skipped workshop scans')),
				getDetailsForWorkshopModList: () => Effect.fail(new Error('should not fetch skipped workshop scans')),
				knownWorkshopMods: new Set([BigInt(40)]),
				platform: 'linux',
				progress: new ModInventoryProgress({ send: () => undefined })
			});

			expect(outcome).toEqual({
				mods: [],
				stats: {
					dependencyItems: 0,
					knownItems: 0,
					subscribedItems: 0
				},
				unresolvedWorkshopItems: []
			});
		})
	);

	it.effect('reports a typed stall when Steam reports more pages than the cap allows', () =>
		Effect.gen(function* () {
			let fetchedPages = 0;
			const error = yield* scanWorkshopInventoryExpansion({
				buildWorkshopMod: () => Effect.succeed(null),
				fetchSubscribedPage: (page) => {
					fetchedPages = page;
					return Effect.succeed({
						items: [],
						itemIDs: [BigInt(page)],
						numReturned: 1,
						totalItems: 100
					});
				},
				getDetailsForWorkshopModList: () => Effect.succeed([]),
				knownWorkshopMods: new Set<bigint>(),
				paging: { maxPages: 3 }
			}).pipe(Effect.flip);

			expect(fetchedPages).toBe(3);
			expect(error).toBeInstanceOf(WorkshopPagingStalled);
			expect(error).toMatchObject({ pageNum: 4, reason: 'page-limit' });
		})
	);

	it.effect('reports a typed stall when Steam repeats a page without new workshop ids', () =>
		Effect.gen(function* () {
			const error = yield* scanWorkshopInventoryExpansion({
				buildWorkshopMod: () => Effect.succeed(null),
				fetchSubscribedPage: () =>
					Effect.succeed({
						items: [],
						itemIDs: [BigInt(1)],
						numReturned: 1,
						totalItems: 100
					}),
				getDetailsForWorkshopModList: () => Effect.succeed([]),
				knownWorkshopMods: new Set<bigint>()
			}).pipe(Effect.flip);

			expect(error).toBeInstanceOf(WorkshopPagingStalled);
			expect(error).toMatchObject({ pageNum: 3, reason: 'no-progress' });
		})
	);

	it.effect('continues after an overlapping page and discovers later items', () =>
		Effect.gen(function* () {
			const fetched: number[] = [];
			yield* scanWorkshopInventoryExpansion({
				buildWorkshopMod: () => Effect.succeed(null),
				fetchSubscribedPage: (page) => {
					fetched.push(page);
					return Effect.succeed({
						items: [],
						itemIDs: page < 4 ? [BigInt(page === 2 ? 1 : page)] : [],
						numReturned: page < 4 ? 1 : 0,
						totalItems: 3
					});
				},
				getDetailsForWorkshopModList: () => Effect.succeed([]),
				knownWorkshopMods: new Set<bigint>()
			});
			expect(fetched).toEqual([1, 2, 3, 4]);
		})
	);

	it.effect('reports a typed stall when a page never responds', () =>
		Effect.gen(function* () {
			const error = yield* scanWorkshopInventoryExpansion({
				buildWorkshopMod: () => Effect.succeed(null),
				fetchSubscribedPage: () => Effect.never,
				getDetailsForWorkshopModList: () => Effect.succeed([]),
				knownWorkshopMods: new Set<bigint>(),
				paging: { pageTimeout: Duration.zero }
			}).pipe(Effect.flip);

			expect(error).toBeInstanceOf(WorkshopPagingStalled);
			expect(error).toMatchObject({ pageNum: 1, reason: 'timeout' });
		})
	);

	it.effect('merges dependency expansion results into the shared workshop scan outcome', () =>
		Effect.gen(function* () {
			const parentWorkshopID = BigInt(50);
			const dependencyWorkshopID = BigInt(51);
			vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
				props.success_callback(
					props.options?.page_num === 1
						? {
								items: [
									createWorkshopDetails({
										publishedFileId: parentWorkshopID,
										title: 'Parent',
										tags: ['Mods'],
										tagsDisplayNames: ['Mods'],
										children: [dependencyWorkshopID]
									})
								],
								totalItems: 1,
								numReturned: 1
							}
						: {
								items: [],
								totalItems: 1,
								numReturned: 0
							}
				);
			});
			const progress = new ModInventoryProgress({ send: () => undefined });
			const outcome = yield* scanWorkshopInventory({
				buildWorkshopMod: (workshopID, steamUGCDetails) =>
					Effect.succeed({
						uid: `workshop:${workshopID}`,
						id: workshopID === parentWorkshopID ? 'Parent' : null,
						name: steamUGCDetails?.title,
						type: ModType.WORKSHOP,
						workshopID,
						steamDependencies: workshopID === parentWorkshopID ? [dependencyWorkshopID] : undefined
					}),
				getDetailsForWorkshopModList: () =>
					Effect.succeed([
						{
							uid: `workshop:${dependencyWorkshopID}`,
							id: null,
							name: 'Dependency',
							type: ModType.WORKSHOP,
							workshopID: dependencyWorkshopID
						}
					]),
				knownWorkshopMods: new Set<bigint>(),
				platform: 'win32',
				progress
			});

			expect(outcome.mods).toEqual([
				expect.objectContaining({
					id: 'Parent',
					workshopID: parentWorkshopID
				}),
				expect.objectContaining({
					id: null,
					name: 'Dependency',
					workshopID: dependencyWorkshopID
				})
			]);
			expect(outcome.stats).toEqual({
				dependencyItems: 1,
				knownItems: 0,
				subscribedItems: 1
			});
			expect(progress.workshopMods).toBe(2);
		})
	);

	it.effect('preserves known workshop inputs while scanning the Windows workshop inventory', () =>
		Effect.gen(function* () {
			const knownWorkshopID = BigInt(60);
			const knownWorkshopMods = new Set([knownWorkshopID]);
			vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
				props.success_callback(
					props.options?.page_num === 1
						? {
								items: [
									createWorkshopDetails({
										publishedFileId: knownWorkshopID,
										title: 'Known mod',
										tags: ['Mods'],
										tagsDisplayNames: ['Mods']
									})
								],
								totalItems: 1,
								numReturned: 1
							}
						: {
								items: [],
								totalItems: 1,
								numReturned: 0
							}
				);
			});

			const outcome = yield* scanWorkshopInventory({
				buildWorkshopMod: (workshopID, steamUGCDetails) =>
					Effect.succeed({
						uid: `workshop:${workshopID}`,
						id: null,
						name: steamUGCDetails?.title,
						type: ModType.WORKSHOP,
						workshopID
					}),
				getDetailsForWorkshopModList: () => Effect.succeed([]),
				knownWorkshopMods,
				platform: 'win32',
				progress: new ModInventoryProgress({ send: () => undefined })
			});

			expect(knownWorkshopMods).toEqual(new Set([knownWorkshopID]));
			expect(outcome.stats).toEqual({
				dependencyItems: 0,
				knownItems: 1,
				subscribedItems: 1
			});
			expect(outcome.mods).toEqual([
				expect.objectContaining({
					name: 'Known mod',
					workshopID: knownWorkshopID
				})
			]);
		})
	);

	it.effect('expands Windows known-only workshop inputs without counting them as subscribed items', () =>
		Effect.gen(function* () {
			const knownWorkshopID = BigInt(61);
			vi.spyOn(Steamworks, 'ugcGetUserItems').mockImplementation((props) => {
				props.success_callback({
					items: [],
					totalItems: 0,
					numReturned: 0
				});
			});
			const progress = new ModInventoryProgress({ send: () => undefined });

			const outcome = yield* scanWorkshopInventory({
				buildWorkshopMod: () => Effect.fail(new Error('known-only Windows inputs should hydrate through dependency expansion')),
				getDetailsForWorkshopModList: (workshopIDs) =>
					Effect.succeed(
						workshopIDs.map((workshopID) => ({
							uid: `workshop:${workshopID}`,
							id: null,
							name: 'Known-only metadata',
							type: ModType.WORKSHOP,
							workshopID
						}))
					),
				knownWorkshopMods: new Set([knownWorkshopID]),
				platform: 'win32',
				progress
			});

			expect(outcome.stats).toEqual({
				dependencyItems: 1,
				knownItems: 1,
				subscribedItems: 0
			});
			expect(outcome.mods).toEqual([
				expect.objectContaining({
					name: 'Known-only metadata',
					workshopID: knownWorkshopID
				})
			]);
			expect(progress.workshopMods).toBe(1);
		})
	);

	it.effect('uses the Linux synthetic page total for subscribed plus known workshop inputs', () =>
		Effect.gen(function* () {
			const subscribedWorkshopID = BigInt(70);
			const knownWorkshopID = BigInt(71);
			vi.spyOn(Steamworks, 'isAppInstalled').mockReturnValue(true);
			vi.spyOn(Steamworks, 'getAppInstallDir').mockReturnValue(process.cwd());
			vi.spyOn(Steamworks, 'getSubscribedItems').mockReturnValue([subscribedWorkshopID]);
			vi.spyOn(Steamworks, 'getUGCDetails').mockImplementation((ids, successCallback) => {
				successCallback(
					ids.map((id) =>
						createWorkshopDetails({
							publishedFileId: BigInt(id),
							title: id === subscribedWorkshopID.toString() ? 'Subscribed mod' : 'Known mod',
							tags: ['Mods'],
							tagsDisplayNames: ['Mods']
						})
					)
				);
			});
			const progress = new ModInventoryProgress({ send: () => undefined });

			const outcome = yield* scanWorkshopInventory({
				buildWorkshopMod: (workshopID, steamUGCDetails) =>
					Effect.succeed({
						uid: `workshop:${workshopID}`,
						id: workshopID === subscribedWorkshopID ? 'Subscribed' : null,
						name: steamUGCDetails?.title,
						type: ModType.WORKSHOP,
						workshopID
					}),
				getDetailsForWorkshopModList: () => Effect.fail(new Error('known Linux input should resolve through the synthetic page')),
				knownWorkshopMods: new Set([knownWorkshopID]),
				platform: 'linux',
				progress
			});

			expect(outcome.stats).toEqual({
				dependencyItems: 0,
				knownItems: 1,
				subscribedItems: 1
			});
			expect(outcome.mods).toEqual([
				expect.objectContaining({
					name: 'Subscribed mod',
					workshopID: subscribedWorkshopID
				}),
				expect.objectContaining({
					name: 'Known mod',
					workshopID: knownWorkshopID
				})
			]);
			expect(progress.workshopMods).toBe(2);
		})
	);
});
