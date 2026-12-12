import { Effect } from 'effect';
import type log from 'electron-log';
import type { ModData } from 'model/Mod';
import { ModType } from 'model/Mod';
import { cloneModData } from 'model/SessionMods';
import type { SteamworksStatus } from 'shared/ipc';
import { type Actor, createActor } from 'xstate';
import Steamworks, { EResult, UGCItemState } from './steamworks';
import { type WorkshopActionEvent, workshopActionMachine } from './workshop-action-machine';

interface WorkshopMetadataRefreshOptions {
	loadModDetailsFromPath: (mod: ModData, path: string, type: ModType) => Effect.Effect<ModData | null, unknown>;
	logger?: Pick<typeof log, 'error' | 'verbose' | 'warn'>;
	steamworks?: Pick<typeof Steamworks, 'ugcGetItemInstallInfo' | 'ugcGetItemState'>;
}

interface WorkshopRuntimeStateOptions {
	logger?: Pick<typeof log, 'error' | 'verbose' | 'warn'>;
	steamworks?: Pick<typeof Steamworks, 'ugcGetItemInstallInfo' | 'ugcGetItemState'>;
}

const pendingWorkshopActions = new Map<string, Actor<typeof workshopActionMachine>>();

export function runSteamworksAction(
	status: SteamworksStatus | undefined,
	failureMessage: string,
	action: (success: (result: EResult) => void, failure: (error: Error) => void) => void,
	logger: Pick<typeof log, 'error'> = console,
	actionKey?: string,
	timeoutMs = 30_000,
	onLateSuccess?: () => void | Promise<void>
): Effect.Effect<boolean> {
	if (status && status.readiness.kind !== 'ready') {
		return Effect.succeed(false);
	}

	return Effect.callback<boolean>((resume) => {
		if (actionKey && pendingWorkshopActions.has(actionKey)) {
			logger.error(`${failureMessage}: a Workshop action is still pending`);
			resume(Effect.succeed(false));
			return;
		}

		const actor = createActor(workshopActionMachine, {
			input: {
				hasLateSuccess: typeof onLateSuccess === 'function',
				onLateSuccess
			}
		});
		// Register synchronously before starting the actor so a conflicting
		// retry is blocked even if a native callback fires re-entrantly.
		if (actionKey) pendingWorkshopActions.set(actionKey, actor);

		let timeout: ReturnType<typeof setTimeout> | undefined;
		let graceTimeout: ReturnType<typeof setTimeout> | undefined;
		let resumed = false;
		const clearActionTimeout = () => {
			if (timeout !== undefined) {
				clearTimeout(timeout);
				timeout = undefined;
			}
		};
		const clearGraceTimeout = () => {
			if (graceTimeout !== undefined) {
				clearTimeout(graceTimeout);
				graceTimeout = undefined;
			}
		};

		actor.subscribe((snapshot) => {
			if (snapshot.matches({ awaitingCallback: 'timedOut' })) {
				clearActionTimeout();
				if (!resumed) {
					resumed = true;
					resume(Effect.succeed(false));
				}
				if (graceTimeout === undefined) {
					graceTimeout = setTimeout(() => {
						graceTimeout = undefined;
						if (!actor.getSnapshot().matches({ awaitingCallback: 'timedOut' })) {
							return;
						}
						if (actionKey && pendingWorkshopActions.get(actionKey) === actor) {
							pendingWorkshopActions.delete(actionKey);
						}
						actor.stop();
					}, timeoutMs);
				}
				return;
			}
			if (snapshot.status !== 'done') {
				return;
			}
			if (snapshot.context.lateError !== undefined) {
				logger.error(snapshot.context.lateError);
			}
			clearActionTimeout();
			clearGraceTimeout();
			if (actionKey && pendingWorkshopActions.get(actionKey) === actor) {
				pendingWorkshopActions.delete(actionKey);
			}
			if (!resumed) {
				resumed = true;
				resume(Effect.succeed(snapshot.output ?? false));
			}
			actor.stop();
		});
		actor.start();

		const send = (event: WorkshopActionEvent) => {
			if (actor.getSnapshot().status !== 'active') {
				return;
			}
			actor.send(event);
		};
		timeout = setTimeout(() => {
			logger.error(`${failureMessage}: Steamworks did not respond`);
			send({ type: 'timeout' });
		}, timeoutMs);

		const settle = (ok: boolean, result: EResult | undefined) => {
			if (!ok) {
				logger.error(`${failureMessage}. Status ${result?.toString() ?? 'unknown'}`);
			}
			send({ type: 'callback', ok });
		};
		const fail = (error: unknown) => {
			logger.error(failureMessage);
			logger.error(error);
			send({ type: 'threw' });
		};

		try {
			action(
				(result: EResult | undefined) => settle(result === undefined || result === EResult.k_EResultOK, result),
				(error: Error) => fail(error)
			);
		} catch (error) {
			fail(error);
		}
	});
}

export function applyWorkshopRuntimeState(mod: ModData, options: WorkshopRuntimeStateOptions = {}): { installedPath?: string } {
	const steamworks = options.steamworks ?? Steamworks;
	if (!mod.workshopID) {
		return {};
	}

	try {
		const state: UGCItemState = steamworks.ugcGetItemState(mod.workshopID);
		mod.subscribed = !!(state & UGCItemState.Subscribed);
		mod.installed = !!(state & UGCItemState.Installed);
		mod.downloadPending = !!(state & UGCItemState.DownloadPending);
		mod.downloading = !!(state & UGCItemState.Downloading);
		mod.needsUpdate = !!(state & UGCItemState.NeedsUpdate);
	} catch (error) {
		options.logger?.warn(`Failed to read workshop item state for ${mod.workshopID}`);
		options.logger?.warn(error);
	}

	try {
		const installInfo = steamworks.ugcGetItemInstallInfo(mod.workshopID);
		if (installInfo) {
			options.logger?.verbose(`Workshop mod is installed at path: ${installInfo.folder}`);
			mod.lastUpdate = new Date(installInfo.timestamp * 1000);
			mod.size = parseInt(installInfo.sizeOnDisk, 10);
			mod.path = installInfo.folder;
			return { installedPath: installInfo.folder };
		}

		options.logger?.verbose(`FAILED to get install info for mod ${mod.workshopID}`);
		mod.lastUpdate = undefined;
		mod.path = undefined;
	} catch (error) {
		options.logger?.error(`Failed to read workshop install info for ${mod.workshopID}`);
		options.logger?.error(error);
	}

	return {};
}

export const refreshWorkshopMetadata = Effect.fnUntraced(function* (
	record: ModData,
	options: WorkshopMetadataRefreshOptions
): Effect.fn.Return<ModData> {
	const update = cloneModData(record);
	if (!record.workshopID) {
		return update;
	}

	const runtimeState = applyWorkshopRuntimeState(update, options);
	if (runtimeState.installedPath) {
		yield* options.loadModDetailsFromPath(update, runtimeState.installedPath, record.type).pipe(
			Effect.catch((error) => {
				options.logger?.error(`Failed to refresh workshop metadata for ${record.workshopID}`);
				options.logger?.error(error);
				return Effect.succeed(null);
			})
		);
	}

	return update;
});
