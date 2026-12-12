import { describe, expect, it } from 'vite-plus/test';
import { type Actor, createEmptyActor } from 'xstate';
import { type WorkshopActionEvent, type WorkshopActionInput, workshopActionMachine } from '../../main/workshop-action-machine';

type WorkshopActionActorScope = Parameters<typeof workshopActionMachine.getInitialSnapshot>[0];

// XState 5 pure transitions need an actor scope. Like `xstate/graph`, use an
// inert scope whose action executor is a no-op, so invoking the late-success
// child registers without executing it.
function createInertActorScope(): WorkshopActionActorScope {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- inert actor scope mirroring xstate/graph; the empty actor is never executed.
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
	it('stays unsettled while an action is pending', () => {
		expect(start().status).toBe('active');
	});

	it('settles with the callback result', () => {
		const pending = start();

		const succeeded = transition(pending, { type: 'callback', ok: true });
		expect(succeeded.status).toBe('done');
		expect(succeeded.output).toBe(true);

		const failed = transition(pending, { type: 'callback', ok: false });
		expect(failed.status).toBe('done');
		expect(failed.output).toBe(false);
	});

	it('settles a timed-out action as false on a late callback or throw', () => {
		const timedOut = transition(start(), { type: 'timeout' });
		expect(timedOut.status).toBe('active');

		const callback = transition(timedOut, { type: 'callback', ok: true });
		expect(callback.status).toBe('done');
		expect(callback.output).toBe(false);

		const thrown = transition(timedOut, { type: 'threw' });
		expect(thrown.status).toBe('done');
		expect(thrown.output).toBe(false);
	});

	it('does not reconcile a failed late callback', () => {
		const timedOut = transition(startWithLateSuccess(), { type: 'timeout' });

		const settled = transition(timedOut, { type: 'callback', ok: false });
		expect(settled.status).toBe('done');
		expect(settled.output).toBe(false);
	});

	it('settles a thrown action and ignores later events', () => {
		const thrown = transition(start(), { type: 'threw' });

		expect(thrown.status).toBe('done');
		expect(thrown.output).toBe(false);
		expect(transition(thrown, { type: 'timeout' }).output).toBe(false);
		expect(transition(thrown, { type: 'callback', ok: true }).output).toBe(false);
	});
});
