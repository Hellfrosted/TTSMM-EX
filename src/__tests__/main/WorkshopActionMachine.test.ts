import { describe, expect, it } from 'vite-plus/test';
import { type Actor, createEmptyActor } from 'xstate';
import { type WorkshopActionEvent, type WorkshopActionInput, workshopActionMachine } from '../../main/workshop-action-machine';

type WorkshopActionActorScope = Parameters<typeof workshopActionMachine.getInitialSnapshot>[0];

// XState 5 pure transitions need an actor scope. Like `xstate/graph`, use an
// inert scope whose action executor is a no-op, so entering `reconciling`
// registers the invoked late-success child without executing it.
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
	it('holds the key while an action is pending', () => {
		const pending = start();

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
});
