// @vitest-environment node

import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vite-plus/test';

type KillMock = ReturnType<typeof vi.fn<() => void>>;
type CloseMock = ReturnType<typeof vi.fn<() => Promise<void>>>;
type FakeChild = EventEmitter & { kill: KillMock; killed: boolean };
type FakeWatcher = EventEmitter & { close: CloseMock };
type FakeServer = {
	listen: KillMock;
	printUrls: KillMock;
	close: CloseMock;
	resolvedUrls: { local: string[] };
};

function isProcessListener(value: unknown): value is (...args: never[]) => void {
	return typeof value === 'function';
}

afterEach(() => {
	vi.useRealTimers();
	vi.doUnmock('node:child_process');
	vi.doUnmock('electron');
	vi.doUnmock('vite');
	vi.doUnmock('../../../vite.config');
	vi.resetModules();
});

it('keeps the current Electron process when the previous process exits late', async () => {
	vi.useFakeTimers();
	const mainWatcher = Object.assign(new EventEmitter(), {
		close: vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
	});
	const preloadWatcher = Object.assign(new EventEmitter(), {
		close: vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
	});
	const children: FakeChild[] = [];
	const spawn = vi.fn<() => FakeChild>(() => {
		const child = Object.assign(new EventEmitter(), {
			kill: vi.fn<() => void>(),
			killed: false
		});
		children.push(child);
		return child;
	});
	vi.doMock('node:child_process', () => ({ spawn }));
	vi.doMock('electron', () => ({ default: 'electron' }));
	vi.doMock('vite', () => ({
		createServer: vi.fn<() => Promise<FakeServer>>(async () => ({
			listen: vi.fn<() => void>(),
			printUrls: vi.fn<() => void>(),
			close: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
			resolvedUrls: { local: ['http://localhost:1212/'] }
		})),
		build: vi.fn<() => Promise<FakeWatcher>>().mockResolvedValueOnce(mainWatcher).mockResolvedValueOnce(preloadWatcher)
	}));
	vi.doMock('../../../vite.config', () => ({
		createMainConfig: () => ({}),
		createPreloadConfig: () => ({}),
		createRendererConfig: () => ({})
	}));
	const events = ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit', 'uncaughtException', 'unhandledRejection'] as const;
	const existing = new Map(events.map((event) => [event, process.rawListeners(event)]));
	try {
		await import('../../../scripts/vite-dev');
		// oxlint-disable-next-line eslint/no-await-in-loop -- sequential microtask flush lets the dynamically imported dev script settle
		for (let i = 0; i < 10; i += 1) await Promise.resolve();
		mainWatcher.emit('event', { code: 'END' });
		preloadWatcher.emit('event', { code: 'END' });
		await vi.advanceTimersByTimeAsync(100);
		mainWatcher.emit('event', { code: 'END' });
		await vi.advanceTimersByTimeAsync(100);
		expect(children).toHaveLength(2);
		children[0]?.emit('exit');
		mainWatcher.emit('event', { code: 'END' });
		await vi.advanceTimersByTimeAsync(100);
		expect(children[1]?.kill).toHaveBeenCalledOnce();
	} finally {
		for (const event of events) {
			for (const listener of process.rawListeners(event)) {
				if (!existing.get(event)?.includes(listener) && isProcessListener(listener)) {
					process.removeListener(event, listener);
				}
			}
		}
	}
});
