import { Effect } from 'effect';
import type { IpcMain } from 'electron';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
	configureIpcCallRecorder,
	IPC_CALL_RECORDING_LIMIT,
	registerValidatedEffectIpcHandler,
	registerValidatedIpcHandler,
	registerValidatedIpcListener,
	snapshotIpcCallRecordings
} from '../../main/ipc/ipc-handler';
import { assertValidIpcSender, isValidIpcSender } from '../../main/ipc/ipc-sender-validation';
import { ValidChannel } from '../../shared/ipc';
import { createValidIpcEvent } from './test-utils';

function createIpcMainFake() {
	const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	const listeners = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub ipcMain implements only handle/on, the surface the registrars call.
	const ipcMain = {
		handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
			handlers.set(channel, handler);
		},
		on: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
			listeners.set(channel, listener);
		}
	} as IpcMain;
	return { handlers, listeners, ipcMain };
}

describe('IPC sender validation', () => {
	const rendererUrl = 'http://localhost:1212/index.html';

	afterEach(() => {
		configureIpcCallRecorder(false);
	});

	it('accepts app renderer IPC calls', () => {
		expect(isValidIpcSender({ senderFrame: { url: 'http://localhost:1212/index.html' } }, { rendererUrl })).toBe(true);
		expect(isValidIpcSender({ senderFrame: { url: 'http://localhost:1212/' } }, { rendererUrl })).toBe(true);
	});

	it('accepts packaged renderer file URLs with hash routing', () => {
		const packagedRendererUrl = 'file:///C:/app/release/app/dist/renderer/index.html';

		expect(
			isValidIpcSender(
				{
					senderFrame: {
						url: 'file:///C:/app/release/app/dist/renderer/index.html#/collections/default'
					}
				},
				{ rendererUrl: packagedRendererUrl }
			)
		).toBe(true);
	});

	it('rejects unexpected origins', () => {
		expect(isValidIpcSender({ senderFrame: { url: 'https://example.com/index.html' } }, { rendererUrl })).toBe(false);
		expect(() =>
			assertValidIpcSender(ValidChannel.READ_CONFIG, { senderFrame: { url: 'https://example.com/index.html' } }, { rendererUrl })
		).toThrow('Rejected IPC sender for read-config');
	});

	it('rejects missing frame metadata', () => {
		expect(isValidIpcSender({ senderFrame: null }, { rendererUrl })).toBe(false);
		expect(() => assertValidIpcSender(ValidChannel.READ_CONFIG, {}, { rendererUrl })).toThrow('Rejected IPC sender for read-config');
	});

	it('runs Effect handlers after sender validation and maps Effect failures to rejected invokes', async () => {
		const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub ipcMain implements only handle, the surface the registrar calls.
		const ipcMain = {
			handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
				handlers.set(channel, handler);
			}
		} as IpcMain;
		const event = createValidIpcEvent();

		registerValidatedEffectIpcHandler(ipcMain, ValidChannel.READ_CONFIG, (_event, value: string) => Effect.succeed(`ok:${value}`));
		await expect(handlers.get(ValidChannel.READ_CONFIG)?.(event, 'payload')).resolves.toBe('ok:payload');
		await expect(
			handlers.get(ValidChannel.READ_CONFIG)?.({ senderFrame: { url: 'https://example.com/index.html' } }, 'payload')
		).rejects.toThrow('Rejected IPC sender for read-config');

		registerValidatedEffectIpcHandler(ipcMain, ValidChannel.UPDATE_CONFIG, () => Effect.fail(new Error('effect failed')));
		await expect(handlers.get(ValidChannel.UPDATE_CONFIG)?.(event)).rejects.toThrow('effect failed');
	});

	it('records nothing when the recorder is disabled', async () => {
		const { handlers, ipcMain } = createIpcMainFake();
		const event = createValidIpcEvent();
		const invalidEvent = { senderFrame: { url: 'https://example.com/index.html' } };

		configureIpcCallRecorder(true);
		registerValidatedEffectIpcHandler(ipcMain, ValidChannel.READ_CONFIG, (_event, value: string) => Effect.succeed(`ok:${value}`));
		await expect(handlers.get(ValidChannel.READ_CONFIG)?.(event, 'payload')).resolves.toBe('ok:payload');
		expect(snapshotIpcCallRecordings().totalRecorded).toBe(1);

		configureIpcCallRecorder(false);
		await expect(handlers.get(ValidChannel.READ_CONFIG)?.(event, 'payload')).resolves.toBe('ok:payload');
		await expect(handlers.get(ValidChannel.READ_CONFIG)?.(invalidEvent, 'payload')).rejects.toThrow('Rejected IPC sender for read-config');

		registerValidatedEffectIpcHandler(ipcMain, ValidChannel.UPDATE_CONFIG, () => Effect.fail(new Error('effect failed')));
		await expect(handlers.get(ValidChannel.UPDATE_CONFIG)?.(event)).rejects.toThrow('effect failed');

		expect(snapshotIpcCallRecordings()).toEqual({ records: [], totalRecorded: 0 });
	});

	it('records ok, sender-rejected and error invoke calls without payloads or error messages', async () => {
		const { handlers, ipcMain } = createIpcMainFake();
		const event = createValidIpcEvent();
		const invalidEvent = { senderFrame: { url: 'https://example.com/index.html' } };
		const sentinelPayload = 'SENTINEL_PAYLOAD_DO_NOT_RECORD';
		const sentinelError = 'SENTINEL_ERROR_DO_NOT_RECORD';

		configureIpcCallRecorder(true);
		registerValidatedEffectIpcHandler(ipcMain, ValidChannel.READ_CONFIG, (_event, value: string) => Effect.succeed(`ok:${value}`));
		registerValidatedEffectIpcHandler(ipcMain, ValidChannel.UPDATE_CONFIG, () => Effect.fail(new Error(sentinelError)));

		await expect(handlers.get(ValidChannel.READ_CONFIG)?.(event, sentinelPayload)).resolves.toBe(`ok:${sentinelPayload}`);
		await expect(handlers.get(ValidChannel.READ_CONFIG)?.(invalidEvent, sentinelPayload)).rejects.toThrow(
			'Rejected IPC sender for read-config'
		);
		await expect(handlers.get(ValidChannel.UPDATE_CONFIG)?.(event)).rejects.toThrow(sentinelError);

		const snapshot = snapshotIpcCallRecordings();
		expect(snapshot.totalRecorded).toBe(3);
		expect(snapshot.records).toHaveLength(3);
		expect(snapshot.records[0]).toMatchObject({
			seq: 1,
			channel: ValidChannel.READ_CONFIG,
			transport: 'invoke',
			outcome: 'ok'
		});
		expect(snapshot.records[1]).toMatchObject({
			seq: 2,
			channel: ValidChannel.READ_CONFIG,
			transport: 'invoke',
			outcome: 'sender-rejected'
		});
		expect(snapshot.records[2]).toMatchObject({
			seq: 3,
			channel: ValidChannel.UPDATE_CONFIG,
			transport: 'invoke',
			outcome: 'error'
		});
		for (const record of snapshot.records) {
			expect(record.durationMs).toBeGreaterThanOrEqual(0);
		}
		const serialized = JSON.stringify(snapshot);
		expect(serialized).not.toContain(sentinelPayload);
		expect(serialized).not.toContain(sentinelError);

		const copy = snapshotIpcCallRecordings();
		if (copy.records[0]) {
			copy.records[0].outcome = 'error';
		}
		expect(snapshotIpcCallRecordings().records[0]?.outcome).toBe('ok');
	});

	it('records listener calls and swallows throwing listeners', () => {
		const { listeners, ipcMain } = createIpcMainFake();
		const event = createValidIpcEvent();
		const invalidEvent = { senderFrame: { url: 'https://example.com/index.html' } };
		const received: string[] = [];

		configureIpcCallRecorder(true);
		registerValidatedIpcListener(ipcMain, ValidChannel.OPEN_MOD_STEAM, (_event, value: string) => {
			received.push(value);
			if (value === 'boom') {
				throw new Error('SENTINEL_LISTENER_ERROR_DO_NOT_RECORD');
			}
		});

		const listener = listeners.get(ValidChannel.OPEN_MOD_STEAM);
		expect(listener).toBeTypeOf('function');
		expect(() => listener?.(event, 'hello')).not.toThrow();
		expect(() => listener?.(event, 'boom')).not.toThrow();
		expect(() => listener?.(invalidEvent, 'hello')).not.toThrow();
		expect(received).toEqual(['hello', 'boom']);

		const snapshot = snapshotIpcCallRecordings();
		expect(snapshot.totalRecorded).toBe(3);
		expect(snapshot.records.map((record) => [record.channel, record.transport, record.outcome])).toEqual([
			[ValidChannel.OPEN_MOD_STEAM, 'send', 'ok'],
			[ValidChannel.OPEN_MOD_STEAM, 'send', 'error'],
			[ValidChannel.OPEN_MOD_STEAM, 'send', 'sender-rejected']
		]);
		const serialized = JSON.stringify(snapshot);
		expect(serialized).not.toContain('SENTINEL_LISTENER_ERROR_DO_NOT_RECORD');
		expect(serialized).not.toContain('hello');
		expect(serialized).not.toContain('boom');
	});

	it('caps recordings at the limit while keeping contiguous seq numbers', async () => {
		const { handlers, ipcMain } = createIpcMainFake();
		const event = createValidIpcEvent();

		configureIpcCallRecorder(true);
		registerValidatedIpcHandler(ipcMain, ValidChannel.READ_CONFIG, async () => 'ok');
		const handler = handlers.get(ValidChannel.READ_CONFIG);
		expect(handler).toBeTypeOf('function');

		for (let index = 0; index < IPC_CALL_RECORDING_LIMIT + 5; index += 1) {
			// oxlint-disable-next-line eslint/no-await-in-loop -- recordings must append sequentially to assert contiguous seq numbers.
			await handler?.(event);
		}

		const snapshot = snapshotIpcCallRecordings();
		expect(snapshot.records).toHaveLength(IPC_CALL_RECORDING_LIMIT);
		expect(snapshot.totalRecorded).toBe(IPC_CALL_RECORDING_LIMIT + 5);
		const firstSeq = snapshot.records[0]?.seq;
		expect(firstSeq).toBe(snapshot.totalRecorded - IPC_CALL_RECORDING_LIMIT + 1);
		snapshot.records.forEach((record, index) => {
			expect(record.seq).toBe((firstSeq ?? 0) + index);
		});
	});
});
