import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { type Actor, createEmptyActor } from 'xstate';
import { getShortestPaths } from 'xstate/graph';
import { type WorkshopActionEvent, type WorkshopActionInput, workshopActionMachine } from '../../main/workshop-action-machine';

type WorkshopActionActorScope = Parameters<typeof workshopActionMachine.getInitialSnapshot>[0];

// XState 5 pure transitions need an actor scope. Like `xstate/graph`, use an
// inert scope whose action executor is a no-op, so entering `reconciling`
// registers the invoked late-success child without executing it.
function createInertActorScope(): WorkshopActionActorScope {
	const emptyActor = createEmptyActor() as unknown as Actor<typeof workshopActionMachine>;
	return {
		self: emptyActor,
		id: '',
		sessionId: 'workshop-action-machine-test',
		logger: () => undefined,
		defer: () => undefined,
		emit: () => undefined,
		system: emptyActor.system,
		stopChild: () => undefined,
		actionExecutor: () => undefined
	};
}

const initialSnapshot = (input: WorkshopActionInput) => workshopActionMachine.getInitialSnapshot(createInertActorScope(), input);
type WorkshopActionSnapshot = ReturnType<typeof initialSnapshot>;
const transition = (snapshot: WorkshopActionSnapshot, event: WorkshopActionEvent) =>
	workshopActionMachine.transition(snapshot, event, createInertActorScope());

const start = (input: WorkshopActionInput = { hasLateSuccess: false }) => initialSnapshot(input);
const startWithLateSuccess = (onLateSuccess: WorkshopActionInput['onLateSuccess'] = async () => undefined) =>
	start({ hasLateSuccess: true, onLateSuccess });

describe('workshop action machine', () => {
	it('holds the key while an action is pending', () => {
		const pending = start();

		expect(workshopActionMachine.states.idle).toBeDefined();
		expect(pending.matches({ awaitingCallback: 'pending' })).toBe(true);
		expect(pending.status).toBe('active');
		expect(pending.context.result).toBeUndefined();
	});

	it('resumes false on timeout but keeps holding the key until the callback', () => {
		const timedOut = transition(start(), { type: 'timeout' });

		expect(timedOut.matches({ awaitingCallback: 'timedOut' })).toBe(true);
		// The runner resumes `false` on entering `timedOut`; the recorded
		// result stays `false` for every later settlement.
		expect(timedOut.context.result).toBe(false);
		expect(timedOut.status).toBe('active');
	});

	it('releases the key and resumes with the callback result', () => {
		const pending = start();

		const succeeded = transition(pending, { type: 'callback', ok: true });
		expect(succeeded.matches('settled')).toBe(true);
		expect(succeeded.status).toBe('done');
		expect(succeeded.context.result).toBe(true);
		expect(succeeded.output).toBe(true);

		const failed = transition(pending, { type: 'callback', ok: false });
		expect(failed.matches('settled')).toBe(true);
		expect(failed.context.result).toBe(false);
		expect(failed.output).toBe(false);
	});

	it('runs a late success once and settles the action', () => {
		const onLateSuccess = vi.fn(async () => undefined);
		const timedOut = transition(startWithLateSuccess(onLateSuccess), { type: 'timeout' });

		const reconciling = transition(timedOut, { type: 'callback', ok: true });
		expect(reconciling.matches('reconciling')).toBe(true);
		expect(reconciling.context.result).toBe(false);
		expect(reconciling.children.lateSuccess).toBeDefined();
		// Pure transitions register the invoked child; only a started actor
		// executes it (covered through the runner in the ModHandlers tests).
		expect(onLateSuccess).not.toHaveBeenCalled();

		const duplicate = transition(reconciling, { type: 'callback', ok: true });
		expect(duplicate.matches('reconciling')).toBe(true);
		expect(duplicate.context.result).toBe(false);
	});

	it('settles a timed-out action without late success on callback or throw', () => {
		const timedOut = transition(start(), { type: 'timeout' });

		const callback = transition(timedOut, { type: 'callback', ok: true });
		expect(callback.matches('settled')).toBe(true);
		expect(callback.context.result).toBe(false);
		expect(callback.output).toBe(false);

		const thrown = transition(timedOut, { type: 'threw' });
		expect(thrown.matches('settled')).toBe(true);
		expect(thrown.output).toBe(false);
	});

	it('does not reconcile a failed late callback', () => {
		const timedOut = transition(startWithLateSuccess(), { type: 'timeout' });

		const settled = transition(timedOut, { type: 'callback', ok: false });
		expect(settled.matches('settled')).toBe(true);
		expect(settled.matches('reconciling')).toBe(false);
		expect(settled.output).toBe(false);
	});

	it('settles a thrown action and ignores later events', () => {
		const thrown = transition(start(), { type: 'threw' });

		expect(thrown.matches('settled')).toBe(true);
		expect(thrown.context.result).toBe(false);
		expect(thrown.output).toBe(false);
		expect(transition(thrown, { type: 'timeout' }).matches('settled')).toBe(true);
		expect(transition(thrown, { type: 'callback', ok: true }).output).toBe(false);
	});

	it('reaches pending, timed-out, reconciling and settled via shortest paths', () => {
		const events: WorkshopActionEvent[] = [
			{ type: 'timeout' },
			{ type: 'callback', ok: true },
			{ type: 'callback', ok: false },
			{ type: 'threw' }
		];
		const withLateSuccess = getShortestPaths(workshopActionMachine, {
			input: { hasLateSuccess: true, onLateSuccess: async () => undefined },
			events
		});
		const visited = withLateSuccess.map((path) => path.state);

		expect(visited.some((state) => state.matches({ awaitingCallback: 'pending' }))).toBe(true);
		expect(visited.some((state) => state.matches({ awaitingCallback: 'timedOut' }))).toBe(true);
		expect(visited.some((state) => state.matches('reconciling'))).toBe(true);
		expect(
			visited
				.filter((state) => state.matches('settled'))
				.map((state) => state.output)
				.sort()
		).toEqual([false, true]);

		const reconcilingPath = withLateSuccess.find((path) => path.state.matches('reconciling'));
		// Graph paths start with the internal `xstate.init` step (which
		// resolves `idle` into `pending`); compare the external events only.
		const reconcilingEvents = reconcilingPath?.steps.map((step) => step.event).filter((event) => String(event.type) !== 'xstate.init');
		expect(reconcilingEvents).toEqual([{ type: 'timeout' }, { type: 'callback', ok: true }]);

		const withoutLateSuccess = getShortestPaths(workshopActionMachine, {
			input: { hasLateSuccess: false },
			events
		});
		expect(withoutLateSuccess.some((path) => path.state.matches('reconciling'))).toBe(false);
		expect(withoutLateSuccess.some((path) => path.state.matches('settled'))).toBe(true);
	});

	it('keeps settled absorbing, result immutable, and reconciling gated on timed-out late success', () => {
		const event = fc.oneof(
			fc.constant<WorkshopActionEvent>({ type: 'timeout' }),
			fc.constant<WorkshopActionEvent>({ type: 'threw' }),
			fc.boolean().map((ok): WorkshopActionEvent => ({ type: 'callback', ok }))
		);

		fc.assert(
			fc.property(fc.boolean(), fc.array(event, { maxLength: 16 }), (hasLateSuccess, events) => {
				let snapshot = start({ hasLateSuccess, onLateSuccess: hasLateSuccess ? async () => undefined : undefined });

				let recordedResult: boolean | undefined;
				for (const currentEvent of events) {
					const previous = snapshot;
					snapshot = transition(snapshot, currentEvent);

					if (recordedResult !== undefined) {
						expect(snapshot.context.result).toBe(recordedResult);
					} else {
						recordedResult = snapshot.context.result;
					}

					if (previous.matches('settled')) {
						expect(snapshot.matches('settled')).toBe(true);
						expect(snapshot.context.result).toBe(previous.context.result);
						expect(snapshot.output).toBe(previous.output);
					}

					if (snapshot.matches('reconciling')) {
						expect(snapshot.context.hasLateSuccess).toBe(true);
						if (!previous.matches('reconciling')) {
							expect(previous.matches({ awaitingCallback: 'timedOut' })).toBe(true);
							expect(currentEvent).toEqual({ type: 'callback', ok: true });
						}
					}
				}
			}),
			{
				examples: [
					[true, [{ type: 'timeout' }, { type: 'callback', ok: true }, { type: 'callback', ok: false }, { type: 'timeout' }]],
					[
						false,
						[
							{ type: 'callback', ok: true },
							{ type: 'callback', ok: false }
						]
					]
				]
			}
		);
	});
});
