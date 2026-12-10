import { Effect } from 'effect';
import { createActor, setup } from 'xstate';
import { chunkWorkshopIds } from './mod-workshop-metadata';
import type { SteamPersonaCache } from './steam-persona-cache';
import type { WorkshopInventoryExpansion } from './workshop-inventory-expansion-state';
import type {
	WorkshopDependencyExpansionAdapters,
	WorkshopDependencyObservation,
	WorkshopInventoryDependencyExpansionOptions,
	WorkshopInventoryProgressEffect
} from './workshop-inventory-types';

export interface WorkshopDependencyChunkResolutionContext {
	adapters: WorkshopDependencyExpansionAdapters;
	currentChunk: bigint[];
	dependencyItems: number;
	discovered: Set<bigint>;
	expansion: WorkshopInventoryExpansion;
	onProgressEffect?: (effect: WorkshopInventoryProgressEffect) => void;
	remainingChunks: bigint[][];
}

export type WorkshopDependencyChunkResolutionEvent = {
	observation: WorkshopDependencyObservation;
	type: 'chunk-observed';
};

export type WorkshopDependencyChunkResolutionInput = Omit<
	WorkshopDependencyChunkResolutionContext,
	'currentChunk' | 'dependencyItems' | 'discovered' | 'remainingChunks'
>;

export const workshopDependencyExpansionMachine = setup({
	types: {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- XState setup() types placeholder; the createMachine config below supplies the real context/events/input shapes.
		context: {} as WorkshopDependencyChunkResolutionContext,
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- XState setup() types placeholder; the createMachine config below supplies the real context/events/input shapes.
		events: {} as WorkshopDependencyChunkResolutionEvent,
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- XState setup() types placeholder; the createMachine config below supplies the real context/events/input shapes.
		input: {} as WorkshopDependencyChunkResolutionInput
	},
	actions: {
		advanceChunk: ({ context }) => {
			context.currentChunk = context.remainingChunks.shift()!;
		},
		applyChunkObservation: ({ context, event }) => {
			const discovered = context.expansion.applyDependencyObservation(
				event.observation,
				context.adapters.knownWorkshopMods,
				context.currentChunk
			);
			for (const workshopID of discovered) {
				context.discovered.add(workshopID);
			}
			if (event.observation.type === 'metadata-failed') {
				context.onProgressEffect?.({
					type: 'increment-loaded-mods',
					count: context.currentChunk.length
				});
			}
		},
		completeDependencyQueuePass: ({ context }) => {
			context.expansion.completeDependencyQueuePass(context.discovered);
		},
		filterPendingWorkshopMods: ({ context }) => {
			context.expansion.filterPendingWorkshopMods();
		},
		prepareDependencyPass: ({ context }) => {
			const pendingWorkshopMods = context.expansion.getPendingWorkshopMods();
			context.dependencyItems += pendingWorkshopMods.size;
			context.discovered = new Set<bigint>();
			context.remainingChunks = chunkWorkshopIds([...pendingWorkshopMods]);
			context.currentChunk = context.remainingChunks.shift()!;
			context.onProgressEffect?.({
				type: 'increment-workshop-total',
				count: pendingWorkshopMods.size
			});
		}
	},
	guards: {
		hasNextChunk: ({ context }) => context.remainingChunks.length > 0,
		hasNoPendingWorkshopMods: ({ context }) => !context.expansion.hasPendingWorkshopMods(),
		hasPendingWorkshopMods: ({ context }) => context.expansion.hasPendingWorkshopMods()
	}
}).createMachine({
	id: 'workshop-dependency-expansion',
	context: ({ input }) => ({
		adapters: input.adapters,
		currentChunk: [],
		dependencyItems: 0,
		discovered: new Set<bigint>(),
		expansion: input.expansion,
		onProgressEffect: input.onProgressEffect,
		remainingChunks: []
	}),
	initial: 'startingPass',
	states: {
		startingPass: {
			entry: 'filterPendingWorkshopMods',
			always: [
				{ target: 'completed', guard: 'hasNoPendingWorkshopMods' },
				{
					target: 'fetchingChunk',
					guard: 'hasPendingWorkshopMods',
					actions: 'prepareDependencyPass'
				}
			]
		},
		fetchingChunk: {
			on: {
				'chunk-observed': {
					target: 'applyingChunk',
					actions: 'applyChunkObservation'
				}
			}
		},
		applyingChunk: {
			always: [
				{
					target: 'fetchingChunk',
					guard: 'hasNextChunk',
					actions: 'advanceChunk'
				},
				{ target: 'startingPass', actions: 'completeDependencyQueuePass' }
			]
		},
		completed: {
			type: 'final'
		}
	}
});

export const expandPendingWorkshopDependencies = Effect.fnUntraced(function* (
	expansion: WorkshopInventoryExpansion,
	{ adapters, onProgressEffect }: WorkshopInventoryDependencyExpansionOptions
): Effect.fn.Return<number, unknown, SteamPersonaCache> {
	const actor = createActor(workshopDependencyExpansionMachine, {
		input: { adapters, expansion, onProgressEffect }
	});
	actor.start();
	while (actor.getSnapshot().status !== 'done') {
		const snapshot = actor.getSnapshot();
		if (snapshot.value !== 'fetchingChunk') {
			throw new Error('Dependency expansion ended without a completion effect');
		}
		const observation: WorkshopDependencyObservation = yield* adapters
			.getDetailsForWorkshopModList(
				snapshot.context.currentChunk,
				(workshopID) => adapters.keepUnknownWorkshopItem?.(workshopID) ?? adapters.knownWorkshopMods.has(workshopID)
			)
			.pipe(
				Effect.map((mods) => ({ type: 'success' as const, mods })),
				Effect.catch(() => Effect.succeed({ type: 'metadata-failed' as const }))
			);
		actor.send({ type: 'chunk-observed', observation });
	}
	return actor.getSnapshot().context.dependencyItems;
});
