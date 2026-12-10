import { assign, fromPromise, setup } from 'xstate';

/**
 * Explicit state machine for one Steamworks action.
 *
 * `idle` immediately enters `awaitingCallback.pending`. A `timeout` moves to
 * `awaitingCallback.timedOut` (the runner resumes `false` there but keeps
 * holding the action key). A late successful callback from `timedOut` enters
 * `reconciling`, which invokes the late-success callback; its completion or
 * failure settles the action. Every other callback/throw settles directly.
 * `settled` is final and its output is the recorded `result`.
 *
 * The machine is pure: it records a late-success failure in `lateError` and
 * the runner (`workshop-actions.ts`) logs it, owns the timer, the
 * single-flight key and the Effect resumption.
 */

export type WorkshopLateSuccess = () => void | Promise<void>;

export interface WorkshopActionContext {
	readonly hasLateSuccess: boolean;
	readonly onLateSuccess: WorkshopLateSuccess | undefined;
	readonly result: boolean | undefined;
	readonly lateError: unknown;
}

export interface WorkshopActionInput {
	readonly hasLateSuccess: boolean;
	readonly onLateSuccess?: WorkshopLateSuccess | undefined;
}

export type WorkshopActionEvent =
	| { readonly type: 'timeout' }
	| { readonly type: 'callback'; readonly ok: boolean }
	| { readonly type: 'threw' };

export const workshopActionMachine = setup({
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion -- XState setup() types placeholder; the createMachine config below supplies the real context/events/input/output shapes.
	types: {} as {
		context: WorkshopActionContext;
		events: WorkshopActionEvent;
		input: WorkshopActionInput;
		output: boolean;
	},
	actors: {
		lateSuccess: fromPromise<void, WorkshopLateSuccess | undefined>(async ({ input }) => {
			if (input) {
				await input();
			}
		})
	}
}).createMachine({
	id: 'workshopAction',
	context: ({ input }) => ({
		hasLateSuccess: input.hasLateSuccess,
		onLateSuccess: input.onLateSuccess,
		result: undefined,
		lateError: undefined
	}),
	output: ({ context }) => context.result ?? false,
	initial: 'idle',
	states: {
		idle: {
			always: 'awaitingCallback.pending'
		},
		awaitingCallback: {
			initial: 'pending',
			states: {
				pending: {
					on: {
						timeout: {
							target: '#workshopAction.awaitingCallback.timedOut',
							actions: assign({ result: false })
						},
						callback: {
							target: '#workshopAction.settled',
							actions: assign({
								result: ({ event }) => (event.type === 'callback' ? event.ok : false)
							})
						},
						threw: {
							target: '#workshopAction.settled',
							actions: assign({ result: false })
						}
					}
				},
				timedOut: {
					on: {
						callback: [
							{
								target: '#workshopAction.reconciling',
								guard: ({ context, event }) =>
									event.type === 'callback' && event.ok && context.hasLateSuccess && typeof context.onLateSuccess === 'function'
							},
							{
								target: '#workshopAction.settled'
							}
						],
						threw: {
							target: '#workshopAction.settled'
						}
					}
				}
			}
		},
		reconciling: {
			invoke: {
				id: 'lateSuccess',
				src: 'lateSuccess',
				input: ({ context }) => context.onLateSuccess,
				onDone: {
					target: 'settled'
				},
				onError: {
					target: 'settled',
					actions: assign({ lateError: ({ event }) => event.error })
				}
			}
		},
		settled: {
			type: 'final'
		}
	}
});
