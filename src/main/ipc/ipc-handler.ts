import type { Effect } from 'effect';
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import log from 'electron-log';
import type { ValidChannel } from '../../model';
import { runMain } from '../runtime';
import { assertValidIpcSender } from './ipc-sender-validation';

export type IpcCallOutcome = 'ok' | 'sender-rejected' | 'error';
export type IpcCallTransport = 'invoke' | 'send';

export interface IpcCallRecord {
	seq: number;
	channel: ValidChannel;
	transport: IpcCallTransport;
	outcome: IpcCallOutcome;
	durationMs: number;
}

export interface IpcCallSnapshot {
	records: IpcCallRecord[];
	totalRecorded: number;
}

export type IpcCallRecordingSnapshot = IpcCallSnapshot;

export const IPC_CALL_RECORDING_LIMIT = 1000;

interface IpcCallRecorderState {
	records: IpcCallRecord[];
	totalRecorded: number;
	nextSeq: number;
}

let ipcCallRecorder: IpcCallRecorderState | null = null;

export function configureIpcCallRecorder(enabled: boolean): void {
	ipcCallRecorder = enabled ? { records: [], totalRecorded: 0, nextSeq: 1 } : null;
}

export function snapshotIpcCallRecordings(): IpcCallSnapshot {
	if (!ipcCallRecorder) {
		return { records: [], totalRecorded: 0 };
	}
	return {
		records: ipcCallRecorder.records.map((record) => ({ ...record })),
		totalRecorded: ipcCallRecorder.totalRecorded
	};
}

function recordIpcCall(channel: ValidChannel, transport: IpcCallTransport, outcome: IpcCallOutcome, durationMs: number): void {
	if (!ipcCallRecorder) {
		return;
	}
	try {
		ipcCallRecorder.records.push({
			seq: ipcCallRecorder.nextSeq,
			channel,
			transport,
			outcome,
			durationMs
		});
		ipcCallRecorder.nextSeq += 1;
		ipcCallRecorder.totalRecorded += 1;
		if (ipcCallRecorder.records.length > IPC_CALL_RECORDING_LIMIT) {
			ipcCallRecorder.records.splice(0, ipcCallRecorder.records.length - IPC_CALL_RECORDING_LIMIT);
		}
	} catch {
		return;
	}
}

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- TArgs is inferred from the handler argument at each call site; it appears once in the signature by design.
export function registerValidatedIpcHandler<TArgs extends unknown[], TResult>(
	ipcMain: IpcMain,
	channel: ValidChannel,
	handler: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
) {
	ipcMain.handle(channel, async (event, ...args: TArgs) => {
		if (!ipcCallRecorder) {
			assertValidIpcSender(channel, event);
			return handler(event, ...args);
		}
		const startedAt = Date.now();
		try {
			assertValidIpcSender(channel, event);
		} catch (error) {
			recordIpcCall(channel, 'invoke', 'sender-rejected', Date.now() - startedAt);
			throw error;
		}
		try {
			const result = await handler(event, ...args);
			recordIpcCall(channel, 'invoke', 'ok', Date.now() - startedAt);
			return result;
		} catch (error) {
			recordIpcCall(channel, 'invoke', 'error', Date.now() - startedAt);
			throw error;
		}
	});
}

export function registerValidatedEffectIpcHandler<
	// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- TArgs is inferred from the handler argument at each call site; it appears once in the signature by design.
	TArgs extends unknown[],
	TResult,
	TError
>(ipcMain: IpcMain, channel: ValidChannel, handler: (event: IpcMainInvokeEvent, ...args: TArgs) => Effect.Effect<TResult, TError>) {
	registerValidatedIpcHandler(ipcMain, channel, (event, ...args: TArgs) => runMain(handler(event, ...args)));
}

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- TArgs is inferred from the listener argument at each call site; it appears once in the signature by design.
export function registerValidatedIpcListener<TArgs extends unknown[]>(
	ipcMain: IpcMain,
	channel: ValidChannel,
	listener: (event: IpcMainEvent, ...args: TArgs) => void
) {
	ipcMain.on(channel, (event, ...args: TArgs) => {
		if (!ipcCallRecorder) {
			try {
				assertValidIpcSender(channel, event);
				listener(event, ...args);
			} catch (error) {
				log.error(`IPC listener failed for ${channel}`, error);
			}
			return;
		}
		const startedAt = Date.now();
		try {
			assertValidIpcSender(channel, event);
		} catch (error) {
			recordIpcCall(channel, 'send', 'sender-rejected', Date.now() - startedAt);
			log.error(`IPC listener failed for ${channel}`, error);
			return;
		}
		try {
			listener(event, ...args);
		} catch (error) {
			recordIpcCall(channel, 'send', 'error', Date.now() - startedAt);
			log.error(`IPC listener failed for ${channel}`, error);
			return;
		}
		recordIpcCall(channel, 'send', 'ok', Date.now() - startedAt);
	});
}
