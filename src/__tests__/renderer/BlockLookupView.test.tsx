import '../types/global.d.ts';
/// <reference lib="es2022" />
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { APP_NOTIFICATION_EVENT } from '../../renderer/notification-channel';
import type { BlockLookupSearchRow } from '../../shared/block-lookup';

type ModelModule = typeof import('../../model');
type BlockLookupCacheModule = typeof import('../../renderer/block-lookup-cache');
type BlockLookupViewModule = typeof import('../../renderer/views/BlockLookupView');
type TestUtilsModule = typeof import('./test-utils');

// Fresh module graph per test so block-lookup cache refs start empty
// without test-only setters on the prod cache module.
let ModType!: ModelModule['ModType'];
let SessionMods!: ModelModule['SessionMods'];
let hydrateSessionMods!: ModelModule['hydrateSessionMods'];
let setBlockLookupBootstrapQueryData!: BlockLookupCacheModule['setBlockLookupBootstrapQueryData'];
let invalidateBlockLookupSearchQueries!: BlockLookupCacheModule['invalidateBlockLookupSearchQueries'];
let BlockLookupView!: BlockLookupViewModule['BlockLookupView'];
let createAppState!: TestUtilsModule['createAppState'];
let createDataTransfer!: TestUtilsModule['createDataTransfer'];

const TEST_STATS = {
	sources: 1,
	scanned: 1,
	skipped: 0,
	removed: 0,
	blocks: 1,
	updatedBlocks: 1,
	renderedPreviewsEnabled: false,
	renderedPreviews: 0,
	unavailablePreviews: 0,
	builtAt: new Date(0).toISOString()
};

const TEST_BLOCK_LOOKUP_SETTINGS = {
	workshopRoot: 'C:\\Steam\\steamapps\\workshop\\content\\285920',
	renderedPreviewsEnabled: false
};

const TEST_RECORD: BlockLookupSearchRow = {
	blockName: 'Alpha Cannon',
	internalName: 'TestCannon',
	blockId: '42',
	modTitle: 'Test Blocks',
	workshopId: '12345',
	sourceKind: 'json',
	sourcePath: 'C:\\Steam\\steamapps\\workshop\\content\\285920\\12345\\BlockJSON\\TestCannon.json',
	previewBounds: { x: 3, y: 1, z: 1 },
	preferredAlias: 'Alpha_Cannon(Test_Blocks)',
	fallbackAlias: 'Alpha_Cannon(Test_Blocks)',
	spawnCommand: 'SpawnBlock Alpha_Cannon(Test_Blocks)',
	fallbackSpawnCommand: 'SpawnBlock Alpha_Cannon(Test_Blocks)'
};

function createBlockLookupRecord(index: number, overrides: Partial<BlockLookupSearchRow> = {}): BlockLookupSearchRow {
	return {
		blockName: `Block ${index.toString().padStart(3, '0')}`,
		internalName: `TestBlock${index}`,
		blockId: index.toString(),
		modTitle: 'Test Blocks',
		workshopId: '12345',
		sourceKind: 'json',
		sourcePath: `C:\\Steam\\steamapps\\workshop\\content\\285920\\12345\\BlockJSON\\TestBlock${index}.json`,
		preferredAlias: `Block_${index}(Test_Blocks)`,
		fallbackAlias: `Block_${index}(Test_Blocks)`,
		spawnCommand: `SpawnBlock Block_${index}(Test_Blocks)`,
		fallbackSpawnCommand: `SpawnBlock Block_${index}(Test_Blocks)`,
		...overrides
	};
}

function renderBlockLookupView(configOverrides: Parameters<typeof createAppState>[0] = {}) {
	const mods = new SessionMods('', [
		{
			uid: 'workshop:12345',
			type: ModType.WORKSHOP,
			workshopID: BigInt(12345),
			id: 'TestBlocks',
			name: 'Test Blocks',
			path: 'C:\\Steam\\steamapps\\workshop\\content\\285920\\12345'
		}
	]);
	const appState = createAppState({ mods, ...configOverrides });
	hydrateSessionMods(mods, appState.config.userOverrides);

	return {
		appState,
		...render(
			<div className="AppRoot">
				<BlockLookupView appState={appState} />
			</div>
		)
	};
}

function createSelectionRecords() {
	return [
		TEST_RECORD,
		createBlockLookupRecord(2, {
			blockName: 'Beta Shield',
			spawnCommand: 'SpawnBlock Beta_Shield(Test_Blocks)'
		}),
		createBlockLookupRecord(3, {
			blockName: 'Gamma Wheel',
			spawnCommand: 'SpawnBlock Gamma_Wheel(Test_Blocks)'
		})
	];
}

function mockBlockLookupRecords(
	records: BlockLookupSearchRow[],
	options: {
		settings?: typeof TEST_BLOCK_LOOKUP_SETTINGS;
		stats?: typeof TEST_STATS;
	} = {}
) {
	const stats = options.stats ?? { ...TEST_STATS, blocks: records.length };
	vi.mocked(window.electron.readBlockLookupSettings).mockResolvedValue(options.settings ?? TEST_BLOCK_LOOKUP_SETTINGS);
	vi.mocked(window.electron.getBlockLookupStats).mockResolvedValue(stats);
	vi.mocked(window.electron.searchBlockLookup).mockResolvedValue({
		rows: records,
		stats
	});
}

function mockClipboardWrite() {
	const writeText = vi.fn<(data: string) => Promise<void>>().mockResolvedValue(undefined);
	Object.defineProperty(window.navigator, 'clipboard', {
		configurable: true,
		value: { writeText }
	});
	return writeText;
}

function getBlockLookupRow(name: string) {
	const [cell] = screen.getAllByText(name);
	expect(cell).toBeDefined();
	const row = cell?.closest('tr');
	expect(row).not.toBeNull();
	if (!row) {
		throw new Error('Block lookup row not found');
	}
	return row;
}

function getBlockLookupScrollPane(): HTMLDivElement {
	const scrollPane = document.querySelector('.BlockLookupVirtualScroll');
	if (!(scrollPane instanceof HTMLDivElement)) {
		throw new Error('Block Lookup virtual scroll pane not found');
	}
	return scrollPane;
}

function expectBlockLookupColumnOrderSaved(appState: ReturnType<typeof createAppState>, columnOrder: string[]) {
	const blockLookupConfig = expect.objectContaining({
		columnOrder,
		columnWidthConfig: undefined
	});
	expect(window.electron.updateConfig).toHaveBeenCalledWith(
		expect.objectContaining({
			viewConfigs: expect.objectContaining({
				blockLookup: blockLookupConfig
			})
		}),
		expect.anything()
	);
	expect(appState.updateState).toHaveBeenCalledWith(
		expect.objectContaining({
			config: expect.objectContaining({
				viewConfigs: expect.objectContaining({
					blockLookup: blockLookupConfig
				})
			})
		})
	);
}

beforeEach(async () => {
	vi.resetModules();
	const [modelModule, cacheModule, viewModule, testUtilsModule] = await Promise.all([
		import('../../model'),
		import('../../renderer/block-lookup-cache'),
		import('../../renderer/views/BlockLookupView'),
		import('./test-utils')
	]);
	ModType = modelModule.ModType;
	SessionMods = modelModule.SessionMods;
	hydrateSessionMods = modelModule.hydrateSessionMods;
	setBlockLookupBootstrapQueryData = cacheModule.setBlockLookupBootstrapQueryData;
	invalidateBlockLookupSearchQueries = cacheModule.invalidateBlockLookupSearchQueries;
	BlockLookupView = viewModule.BlockLookupView;
	createAppState = testUtilsModule.createAppState;
	createDataTransfer = testUtilsModule.createDataTransfer;
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function stubCoarsePointer(matches: boolean) {
	const mediaQuery = {
		matches,
		addEventListener: vi.fn<() => void>(),
		removeEventListener: vi.fn<() => void>()
	};
	vi.stubGlobal(
		'matchMedia',
		vi.fn<() => typeof mediaQuery>(() => mediaQuery)
	);
}

async function renderCompactRowHeight() {
	mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });

	renderBlockLookupView({
		config: {
			...createAppState().config,
			viewConfigs: {
				blockLookup: {
					smallRows: true
				}
			}
		}
	});

	const row = await screen.findByRole('row', {
		name: /Block lookup row for SpawnBlock Alpha_Cannon/
	});
	const height = Number.parseFloat(row.style.height);
	cleanup();
	return height;
}

describe('BlockLookupView', () => {
	it('reports file picker failures when finding a workshop folder', async () => {
		mockBlockLookupRecords([]);
		vi.mocked(window.electron.autoDetectBlockLookupWorkshopRoot).mockResolvedValueOnce(null);
		vi.mocked(window.electron.selectPath).mockRejectedValueOnce(new Error('Picker unavailable'));
		const notify = vi.fn<(event: Event) => void>();
		window.addEventListener(APP_NOTIFICATION_EVENT, notify);
		try {
			renderBlockLookupView();
			fireEvent.click(screen.getByRole('button', { name: 'Find workshop root' }));
			await waitFor(() => expect(notify).toHaveBeenCalled());
			const notificationEvent = notify.mock.calls.at(-1)?.[0];
			if (!(notificationEvent instanceof CustomEvent)) {
				throw new Error('Expected an app notification event');
			}
			const detail: unknown = notificationEvent.detail;
			const notificationProps = typeof detail === 'object' && detail !== null && 'props' in detail ? detail.props : undefined;
			const message =
				typeof notificationProps === 'object' && notificationProps !== null && 'message' in notificationProps
					? notificationProps.message
					: undefined;
			expect(message).toBe('Could not open the file picker');
		} finally {
			window.removeEventListener(APP_NOTIFICATION_EVENT, notify);
		}
	});
	it('searches indexed block aliases and copies the selected command', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });
		const writeText = mockClipboardWrite();

		renderBlockLookupView();

		expect((await screen.findAllByText('SpawnBlock Alpha_Cannon(Test_Blocks)')).length).toBeGreaterThan(0);
		expect(screen.queryByText('Preview')).not.toBeInTheDocument();
		expect(screen.queryByRole('img', { name: /Block preview/ })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: /Copy Selected/ }));

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith('SpawnBlock Alpha_Cannon(Test_Blocks)');
		});
	});

	it('asks for a rebuild when rendered previews are enabled against an index without preview support', async () => {
		mockBlockLookupRecords([TEST_RECORD], {
			settings: {
				...TEST_BLOCK_LOOKUP_SETTINGS,
				renderedPreviewsEnabled: true
			},
			stats: TEST_STATS
		});

		renderBlockLookupView();

		expect(await screen.findByText('Rebuild to generate previews')).toBeInTheDocument();
		expect(screen.queryByText('Preview')).not.toBeInTheDocument();
		expect(screen.queryByRole('img', { name: /Block preview/ })).not.toBeInTheDocument();
	});

	it('saves the rendered preview toggle immediately', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });
		vi.mocked(window.electron.saveBlockLookupSettings).mockResolvedValue({
			...TEST_BLOCK_LOOKUP_SETTINGS,
			renderedPreviewsEnabled: true
		});

		renderBlockLookupView();

		const switchControl = await screen.findByRole('switch', {
			name: 'Enable rendered block previews'
		});
		fireEvent.click(switchControl);

		await waitFor(() => {
			expect(window.electron.saveBlockLookupSettings).toHaveBeenCalledWith({
				workshopRoot: TEST_BLOCK_LOOKUP_SETTINGS.workshopRoot,
				renderedPreviewsEnabled: true
			});
		});
		expect(screen.queryByRole('button', { name: 'Save Settings' })).not.toBeInTheDocument();
	});

	it('restores the saved preview toggle when persistence fails', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });
		vi.mocked(window.electron.saveBlockLookupSettings).mockRejectedValueOnce(new Error('write failed'));
		renderBlockLookupView();
		const toggle = await screen.findByRole('switch', {
			name: 'Enable rendered block previews'
		});
		fireEvent.click(toggle);
		expect(toggle).toBeChecked();
		await waitFor(() => expect(toggle).not.toBeChecked());
	});

	it('keeps newer cached index stats when an older settings save completes', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });
		let finish!: (settings: typeof TEST_BLOCK_LOOKUP_SETTINGS) => void;
		vi.mocked(window.electron.saveBlockLookupSettings).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				})
		);
		renderBlockLookupView();
		const toggle = await screen.findByRole('switch', {
			name: 'Enable rendered block previews'
		});
		fireEvent.click(toggle);
		await waitFor(() => expect(finish).toBeDefined());
		const newerStats = { ...TEST_STATS, blocks: 99 };
		setBlockLookupBootstrapQueryData([TEST_BLOCK_LOOKUP_SETTINGS, newerStats]);
		await act(async () => finish({ ...TEST_BLOCK_LOOKUP_SETTINGS, renderedPreviewsEnabled: true }));

		await waitFor(() => expect(toggle).toBeChecked());
		expect(toggle).toBeEnabled();

		// Remount with the search still pending so the visible stats come from the
		// preserved bootstrap cache, not from a fresh search result.
		cleanup();
		await invalidateBlockLookupSearchQueries();
		vi.mocked(window.electron.searchBlockLookup).mockImplementation(() => new Promise(() => {}));
		renderBlockLookupView();

		expect(await screen.findByText('99 blocks')).toBeInTheDocument();
		expect(screen.getByRole('switch', { name: 'Enable rendered block previews' })).toBeChecked();
	});

	it('keeps settings saved while an index build is running', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });
		let finish!: (result: { settings: typeof TEST_BLOCK_LOOKUP_SETTINGS; stats: typeof TEST_STATS }) => void;
		vi.mocked(window.electron.buildBlockLookupIndex).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				})
		);
		vi.mocked(window.electron.saveBlockLookupSettings).mockResolvedValueOnce({
			...TEST_BLOCK_LOOKUP_SETTINGS,
			renderedPreviewsEnabled: true
		});
		renderBlockLookupView();
		fireEvent.click(await screen.findByRole('button', { name: /Update Index/ }));
		await waitFor(() => expect(finish).toBeDefined());
		fireEvent.click(screen.getByRole('switch', { name: 'Enable rendered block previews' }));
		await waitFor(() => expect(screen.getByRole('switch', { name: 'Enable rendered block previews' })).toBeChecked());
		await act(async () => finish({ settings: TEST_BLOCK_LOOKUP_SETTINGS, stats: TEST_STATS }));

		expect(await screen.findByText('Index update complete')).toBeInTheDocument();
		await waitFor(() => expect(screen.getByRole('switch', { name: 'Enable rendered block previews' })).toBeChecked());
	});

	it('shows only cached rendered preview references after the current index was built with rendered previews', async () => {
		const previewRecord = {
			...TEST_RECORD,
			renderedPreview: {
				imageUrl: 'image://block-preview/alpha-cannon.png',
				width: 96,
				height: 64
			}
		};
		const previewStats = {
			...TEST_STATS,
			renderedPreviewsEnabled: true,
			renderedPreviews: 1,
			unavailablePreviews: 0
		};
		mockBlockLookupRecords([previewRecord], {
			settings: {
				...TEST_BLOCK_LOOKUP_SETTINGS,
				renderedPreviewsEnabled: true
			},
			stats: previewStats
		});

		renderBlockLookupView();

		expect(await screen.findByText('Preview')).toBeInTheDocument();
		expect(screen.queryByText('Rebuild to generate previews')).not.toBeInTheDocument();
		expect(await screen.findByRole('img', { name: 'Alpha Cannon Block preview' })).toHaveAttribute(
			'src',
			'image://block-preview/alpha-cannon.png'
		);
		fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
		const previewImages = screen.getAllByRole('img', {
			name: 'Alpha Cannon Block preview'
		});
		expect(previewImages).toHaveLength(2);
		expect(previewImages[0]).toHaveAttribute('src', 'image://block-preview/alpha-cannon.png');
	});

	it('selects block lookup rows with the keyboard and updates copy/detail state', async () => {
		const records = [
			TEST_RECORD,
			createBlockLookupRecord(2, {
				blockName: 'Beta Shield',
				spawnCommand: 'SpawnBlock Beta_Shield(Test_Blocks)'
			})
		];
		mockBlockLookupRecords(records);
		const writeText = mockClipboardWrite();

		renderBlockLookupView();

		await screen.findAllByText('Beta Shield');
		expect(screen.queryByRole('img', { name: /Block preview/ })).not.toBeInTheDocument();
		const betaRow = getBlockLookupRow('Beta Shield');
		betaRow.focus();
		expect(betaRow).toHaveFocus();
		fireEvent.keyDown(betaRow, { key: 'Enter' });

		expect(betaRow).toHaveAttribute('aria-selected', 'true');
		expect(screen.getAllByText('SpawnBlock Beta_Shield(Test_Blocks)').length).toBeGreaterThan(0);
		fireEvent.click(screen.getByRole('button', { name: /Copy Selected/ }));

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith('SpawnBlock Beta_Shield(Test_Blocks)');
		});
	});

	it('moves block lookup selection with arrows and extends ranges with Shift+Arrow', async () => {
		mockBlockLookupRecords(createSelectionRecords());
		const writeText = mockClipboardWrite();

		renderBlockLookupView();

		await screen.findAllByText('Gamma Wheel');
		const alphaRow = getBlockLookupRow('Alpha Cannon');
		const betaRow = getBlockLookupRow('Beta Shield');
		const gammaRow = getBlockLookupRow('Gamma Wheel');
		const scrollPane = getBlockLookupScrollPane();

		alphaRow.focus();
		fireEvent.keyDown(alphaRow, { key: 'ArrowDown' });

		expect(scrollPane).toHaveFocus();
		expect(alphaRow).toHaveAttribute('aria-selected', 'false');
		expect(betaRow).toHaveAttribute('aria-selected', 'true');
		expect(gammaRow).toHaveAttribute('aria-selected', 'false');

		fireEvent.keyDown(scrollPane, { key: 'ArrowDown', shiftKey: true });
		fireEvent.click(screen.getByRole('button', { name: /Copy Selected/ }));

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith('SpawnBlock Beta_Shield(Test_Blocks)\nSpawnBlock Gamma_Wheel(Test_Blocks)');
		});
		expect(betaRow).toHaveAttribute('aria-selected', 'true');
		expect(gammaRow).toHaveAttribute('aria-selected', 'true');
	});

	it('keeps block lookup keyboard focus stable across Home and End navigation', async () => {
		mockBlockLookupRecords(createSelectionRecords());

		renderBlockLookupView();

		await screen.findAllByText('Gamma Wheel');
		const alphaRow = getBlockLookupRow('Alpha Cannon');
		const betaRow = getBlockLookupRow('Beta Shield');
		const gammaRow = getBlockLookupRow('Gamma Wheel');
		const scrollPane = getBlockLookupScrollPane();

		betaRow.focus();
		fireEvent.keyDown(betaRow, { key: 'End' });

		expect(scrollPane).toHaveFocus();
		expect(gammaRow).toHaveAttribute('aria-selected', 'true');

		fireEvent.keyDown(scrollPane, { key: 'Home' });

		expect(scrollPane).toHaveFocus();
		expect(alphaRow).toHaveAttribute('aria-selected', 'true');
	});

	it('copies selected block lookup rows with Ctrl+C in visible table order', async () => {
		mockBlockLookupRecords(createSelectionRecords());
		const writeText = mockClipboardWrite();

		renderBlockLookupView();

		await screen.findAllByText('Gamma Wheel');
		const alphaRow = getBlockLookupRow('Alpha Cannon');
		const betaRow = getBlockLookupRow('Beta Shield');
		const gammaRow = getBlockLookupRow('Gamma Wheel');

		fireEvent.click(gammaRow, { ctrlKey: true });
		fireEvent.keyDown(gammaRow, { key: 'c', ctrlKey: true });

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith('SpawnBlock Alpha_Cannon(Test_Blocks)\nSpawnBlock Gamma_Wheel(Test_Blocks)');
		});
		expect(betaRow).toHaveAttribute('aria-selected', 'false');
		expect(alphaRow).toHaveAttribute('aria-selected', 'true');
		expect(gammaRow).toHaveAttribute('aria-selected', 'true');
	});

	it('selects a block lookup row range with Shift+click', async () => {
		mockBlockLookupRecords(createSelectionRecords());
		const writeText = mockClipboardWrite();

		renderBlockLookupView();

		await screen.findAllByText('Gamma Wheel');
		const betaRow = getBlockLookupRow('Beta Shield');
		const gammaRow = getBlockLookupRow('Gamma Wheel');

		fireEvent.click(gammaRow, { shiftKey: true });
		fireEvent.click(screen.getByRole('button', { name: /Copy Selected/ }));

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith(
				'SpawnBlock Alpha_Cannon(Test_Blocks)\nSpawnBlock Beta_Shield(Test_Blocks)\nSpawnBlock Gamma_Wheel(Test_Blocks)'
			);
		});
		expect(betaRow).toHaveAttribute('aria-selected', 'true');
		expect(gammaRow).toHaveAttribute('aria-selected', 'true');
	});

	it('selects all visible block lookup rows with Ctrl+A', async () => {
		const records = [
			TEST_RECORD,
			createBlockLookupRecord(2, {
				blockName: 'Beta Shield',
				spawnCommand: 'SpawnBlock Beta_Shield(Test_Blocks)'
			})
		];
		mockBlockLookupRecords(records);
		const writeText = mockClipboardWrite();

		renderBlockLookupView();

		await screen.findAllByText('Beta Shield');
		const betaRow = getBlockLookupRow('Beta Shield');

		fireEvent.keyDown(betaRow, { key: 'a', ctrlKey: true });
		fireEvent.keyDown(betaRow, { key: 'c', ctrlKey: true });

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith('SpawnBlock Alpha_Cannon(Test_Blocks)\nSpawnBlock Beta_Shield(Test_Blocks)');
		});
	});

	it('filters block lookup rows by mod from the Mod column header', async () => {
		const records = [
			{
				...TEST_RECORD,
				modTitle: 'Alpha Pack',
				spawnCommand: 'SpawnBlock Alpha_Cannon(Alpha_Pack)'
			},
			createBlockLookupRecord(2, {
				blockName: 'Beta Shield',
				modTitle: 'Beta Pack',
				spawnCommand: 'SpawnBlock Beta_Shield(Beta_Pack)'
			})
		];
		mockBlockLookupRecords(records);

		renderBlockLookupView();

		fireEvent.click(await screen.findByRole('button', { name: 'Filter Mod column' }));
		fireEvent.click(screen.getByRole('checkbox', { name: 'Beta Pack' }));

		await waitFor(() => {
			expect(screen.queryByText('Alpha Cannon')).not.toBeInTheDocument();
		});
		expect(screen.getByText('Beta Shield')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: '1 mod filters active' })).toBeInTheDocument();
		fireEvent.keyDown(window, { key: 'Escape' });
		const filterButton = screen.getByRole('button', {
			name: '1 mod filters active'
		});
		expect(filterButton).toHaveFocus();
		expect(screen.queryByRole('checkbox', { name: 'Beta Pack' })).not.toBeInTheDocument();
		fireEvent.click(filterButton);

		fireEvent.click(screen.getByRole('button', { name: 'Clear' }));

		await waitFor(() => {
			expect(screen.getByText('Alpha Cannon')).toBeInTheDocument();
		});
	});

	it('resizes block lookup columns from the header edge', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });

		const { appState } = renderBlockLookupView();

		await screen.findAllByText('Alpha Cannon');
		const [resizeHandle] = screen.getAllByRole('slider', {
			name: 'Resize Block'
		});
		const initialWidth = Number.parseInt(resizeHandle.getAttribute('aria-valuenow') || '0', 10);
		fireEvent.keyDown(resizeHandle, { key: 'ArrowRight' });

		await waitFor(() => {
			expect(window.electron.updateConfig).toHaveBeenCalledWith(
				expect.objectContaining({
					viewConfigs: expect.objectContaining({
						blockLookup: expect.objectContaining({
							columnWidthConfig: expect.objectContaining({
								blockName: expect.any(Number)
							})
						})
					})
				}),
				expect.anything()
			);
			const nextConfig = vi.mocked(window.electron.updateConfig).mock.calls.at(-1)?.[0];
			expect(nextConfig?.viewConfigs.blockLookup?.columnWidthConfig?.blockName).toBeGreaterThan(initialWidth);
			expect(appState.updateState).toHaveBeenCalledWith(
				expect.objectContaining({
					config: expect.objectContaining({
						viewConfigs: expect.objectContaining({
							blockLookup: expect.objectContaining({
								columnWidthConfig: expect.objectContaining({
									blockName: expect.any(Number)
								})
							})
						})
					})
				})
			);
		});
	});

	it('builds the index from the configured workshop root and loaded mods', async () => {
		vi.mocked(window.electron.readBlockLookupSettings).mockResolvedValue(TEST_BLOCK_LOOKUP_SETTINGS);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValue(null);
		vi.mocked(window.electron.searchBlockLookup).mockResolvedValue({
			rows: [],
			stats: null
		});
		vi.mocked(window.electron.buildBlockLookupIndex).mockResolvedValue({
			stats: TEST_STATS
		});

		renderBlockLookupView();

		await screen.findByRole('button', { name: /Update Index/ });
		fireEvent.click(screen.getByRole('button', { name: /Update Index/ }));

		await waitFor(() => {
			expect(window.electron.buildBlockLookupIndex).toHaveBeenCalledWith(
				expect.objectContaining({
					workshopRoot: 'C:\\Steam\\steamapps\\workshop\\content\\285920',
					gameExec: expect.any(String),
					forceRebuild: false,
					renderedPreviewsEnabled: false,
					modSources: [
						expect.objectContaining({
							uid: 'workshop:12345',
							name: 'Test Blocks',
							path: 'C:\\Steam\\steamapps\\workshop\\content\\285920\\12345',
							workshopID: '12345'
						})
					]
				})
			);
		});
	});

	it('shows determinate build progress while the index is running', async () => {
		let progressCallback: Parameters<typeof window.electron.onBlockLookupIndexProgress>[0] | undefined;
		let resolveBuild!: (value: Awaited<ReturnType<typeof window.electron.buildBlockLookupIndex>>) => void;
		vi.mocked(window.electron.readBlockLookupSettings).mockResolvedValue(TEST_BLOCK_LOOKUP_SETTINGS);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValue(null);
		vi.mocked(window.electron.searchBlockLookup).mockResolvedValue({
			rows: [],
			stats: null
		});
		vi.mocked(window.electron.onBlockLookupIndexProgress).mockImplementation((callback) => {
			progressCallback = callback;
			return vi.fn<() => void>();
		});
		vi.mocked(window.electron.buildBlockLookupIndex).mockReturnValue(
			new Promise((resolve) => {
				resolveBuild = resolve;
			})
		);

		renderBlockLookupView();

		await screen.findByRole('button', { name: /Update Index/ });
		fireEvent.click(screen.getByRole('button', { name: /Update Index/ }));
		await screen.findByText('Index update running');
		act(() => {
			progressCallback?.({
				phase: 'indexing-sources',
				phaseLabel: 'Extracting block records',
				countUnit: 'sources',
				completed: 3,
				total: 6,
				percent: 50
			});
		});

		expect(screen.getByText('Extracting block records (3/6 sources)')).toBeInTheDocument();
		const progressBar = screen.getByRole('progressbar', {
			name: 'Block Lookup index progress'
		});
		expect(progressBar).toHaveAttribute('aria-busy', 'true');
		expect(progressBar).toHaveAttribute('aria-valuenow', '50');
		expect(progressBar.parentElement).toHaveClass('BlockLookupIndexProgress--active');
		expect(screen.getByText('50%')).toBeInTheDocument();

		act(() => {
			resolveBuild({ stats: TEST_STATS });
		});
		expect(await screen.findByText('Index update complete')).toBeInTheDocument();
	});

	it('keeps the full rebuild result visible after the blocking state closes', async () => {
		vi.mocked(window.electron.readBlockLookupSettings).mockResolvedValue(TEST_BLOCK_LOOKUP_SETTINGS);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValue(null);
		vi.mocked(window.electron.searchBlockLookup).mockResolvedValue({
			rows: [],
			stats: null
		});
		vi.mocked(window.electron.buildBlockLookupIndex).mockResolvedValue({
			stats: { ...TEST_STATS, blocks: 12, sources: 3 }
		});

		renderBlockLookupView();

		await screen.findByRole('button', { name: /Full Rebuild/ });
		fireEvent.click(screen.getByRole('button', { name: /Full Rebuild/ }));

		expect(await screen.findByText('Full rebuild complete')).toBeInTheDocument();
		expect(screen.getByText('12 blocks indexed from 3 sources.')).toBeInTheDocument();
		expect(screen.queryByText('Updating block index')).not.toBeInTheDocument();
	});

	it('keeps the full rebuild failure visible after the blocking state closes', async () => {
		vi.mocked(window.electron.readBlockLookupSettings).mockResolvedValue(TEST_BLOCK_LOOKUP_SETTINGS);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValue(null);
		vi.mocked(window.electron.searchBlockLookup).mockResolvedValue({
			rows: [],
			stats: null
		});
		vi.mocked(window.electron.buildBlockLookupIndex).mockRejectedValue(new Error('Workshop root is unavailable'));

		renderBlockLookupView();

		await screen.findByRole('button', { name: /Full Rebuild/ });
		fireEvent.click(screen.getByRole('button', { name: /Full Rebuild/ }));

		expect(await screen.findByText('Full rebuild failed')).toBeInTheDocument();
		expect(screen.getByText('Workshop root is unavailable')).toBeInTheDocument();
		expect(screen.queryByText('Updating block index')).not.toBeInTheDocument();
	});

	it('shows block lookup results without paginating the virtual table', async () => {
		const records = Array.from({ length: 125 }, (_value, index) => createBlockLookupRecord(index + 1));
		mockBlockLookupRecords(records);
		renderBlockLookupView();

		expect((await screen.findAllByText('Block 001')).length).toBeGreaterThan(0);
		expect(screen.getByText('125 blocks')).toBeInTheDocument();
		expect(screen.getByText('1 source')).toBeInTheDocument();

		// All rows live in the one virtual table (jsdom cannot scroll the
		// virtualizer): the table advertises every row plus the header row,
		// which a paginated table slicing to a page size would not.
		expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '126');
	});

	it('loads all indexed rows for the blank lookup instead of applying the search result cap', async () => {
		const records = Array.from({ length: 1005 }, (_value, index) => createBlockLookupRecord(index + 1));
		vi.mocked(window.electron.readBlockLookupSettings).mockResolvedValue(TEST_BLOCK_LOOKUP_SETTINGS);
		vi.mocked(window.electron.getBlockLookupStats).mockResolvedValue({
			...TEST_STATS,
			blocks: records.length
		});
		vi.mocked(window.electron.searchBlockLookup).mockImplementation(async (request) => {
			const matchingRows = request.query.trim()
				? records.filter((record) => record.spawnCommand.toLowerCase().includes(request.query.toLowerCase()))
				: records;
			return {
				rows: request.limit ? matchingRows.slice(0, request.limit) : matchingRows,
				stats: { ...TEST_STATS, blocks: records.length }
			};
		});
		renderBlockLookupView();

		await screen.findByText('1005 blocks');
		expect(screen.getByText('1 source')).toBeInTheDocument();

		// The blank lookup must not apply the search result cap to its request.
		const searchRequests = vi.mocked(window.electron.searchBlockLookup).mock.calls.map(([request]) => request);
		expect(searchRequests.length).toBeGreaterThan(0);
		expect(searchRequests.every((request) => request.limit === undefined)).toBe(true);
	});

	it('matches compact virtual row geometry to coarse pointer touch sizing', async () => {
		stubCoarsePointer(false);
		const fineHeight = await renderCompactRowHeight();

		stubCoarsePointer(true);
		const coarseHeight = await renderCompactRowHeight();

		expect(Number.isFinite(fineHeight)).toBe(true);
		expect(Number.isFinite(coarseHeight)).toBe(true);
		expect(coarseHeight).toBeGreaterThanOrEqual(fineHeight);
	});

	it('sorts rows without canceling and reorders columns from table headers', async () => {
		const records = [
			createBlockLookupRecord(2, {
				blockName: 'Beta Shield',
				spawnCommand: 'SpawnBlock Beta_Shield(Test_Blocks)'
			}),
			createBlockLookupRecord(1, {
				blockName: 'Alpha Cannon',
				spawnCommand: 'SpawnBlock Alpha_Cannon(Test_Blocks)',
				internalName: ''
			})
		];
		mockBlockLookupRecords(records);

		const { appState } = renderBlockLookupView();

		await screen.findAllByText('Beta Shield');
		const table = screen.getByRole('table');
		const initialTableText = table?.textContent ?? '';
		expect(initialTableText.indexOf('Beta Shield')).toBeLessThan(initialTableText.indexOf('Alpha Cannon'));

		const blockHeaderButton = screen.getByRole('button', { name: 'Block' });
		const blockHeader = blockHeaderButton.closest('th');
		expect(blockHeader).toBeDefined();
		if (!blockHeader) {
			throw new Error('Block header not found');
		}
		fireEvent.click(blockHeaderButton);

		await waitFor(() => {
			const tableText = table?.textContent ?? '';
			expect(tableText.indexOf('Alpha Cannon')).toBeGreaterThanOrEqual(0);
			expect(tableText.indexOf('Alpha Cannon')).toBeLessThan(tableText.indexOf('Beta Shield'));
		});
		fireEvent.click(blockHeaderButton);
		await waitFor(() => {
			const tableText = table?.textContent ?? '';
			expect(tableText.indexOf('Beta Shield')).toBeGreaterThanOrEqual(0);
			expect(tableText.indexOf('Beta Shield')).toBeLessThan(tableText.indexOf('Alpha Cannon'));
		});
		fireEvent.click(blockHeaderButton);
		await waitFor(() => {
			const tableText = table?.textContent ?? '';
			expect(tableText.indexOf('Alpha Cannon')).toBeGreaterThanOrEqual(0);
			expect(tableText.indexOf('Alpha Cannon')).toBeLessThan(tableText.indexOf('Beta Shield'));
		});
		expect(screen.getByText('Not declared')).toBeInTheDocument();

		const spawnHeader = screen.getByRole('columnheader', {
			name: /SpawnBlock Command/
		});
		const tableHeaderDrag = createDataTransfer();
		fireEvent.dragStart(spawnHeader, { dataTransfer: tableHeaderDrag });
		fireEvent.dragOver(blockHeader, {
			dataTransfer: tableHeaderDrag
		});
		fireEvent.drop(blockHeader, { dataTransfer: tableHeaderDrag });

		await waitFor(() => {
			expectBlockLookupColumnOrderSaved(appState, ['preview', 'spawnCommand', 'blockName', 'internalName', 'modTitle']);
		});
	});

	it('reorders table settings rows by drag and drop', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });

		const { appState } = renderBlockLookupView();

		await screen.findAllByText('Alpha Cannon');
		fireEvent.click(screen.getByRole('button', { name: /Table Settings/ }));
		const dialog = await screen.findByRole('dialog');
		const blockRow = within(dialog).getByText('Block').closest('.BlockLookupSettingsColumnRow');
		const spawnRow = within(dialog).getByText('SpawnBlock Command').closest('.BlockLookupSettingsColumnRow');
		expect(blockRow).toBeDefined();
		expect(spawnRow).toBeDefined();
		if (!blockRow || !spawnRow) {
			throw new Error('Block Lookup settings rows not found');
		}

		const modalDrag = createDataTransfer();
		fireEvent.dragStart(spawnRow, { dataTransfer: modalDrag });
		fireEvent.dragOver(blockRow, { dataTransfer: modalDrag });
		fireEvent.drop(blockRow, { dataTransfer: modalDrag });
		fireEvent.click(screen.getByRole('button', { name: 'Save Table Settings' }));

		await waitFor(() => {
			expectBlockLookupColumnOrderSaved(appState, ['preview', 'spawnCommand', 'blockName', 'internalName', 'modTitle']);
		});
	});

	it('reorders table settings rows from keyboard-accessible move controls', async () => {
		mockBlockLookupRecords([TEST_RECORD], { stats: TEST_STATS });

		const { appState } = renderBlockLookupView();

		await screen.findAllByText('Alpha Cannon');
		fireEvent.click(screen.getByRole('button', { name: /Table Settings/ }));
		const dialog = await screen.findByRole('dialog');
		fireEvent.click(
			within(dialog).getByRole('button', {
				name: 'Move SpawnBlock Command column right'
			})
		);
		fireEvent.click(screen.getByRole('button', { name: 'Save Table Settings' }));

		await waitFor(() => {
			expectBlockLookupColumnOrderSaved(appState, ['preview', 'blockName', 'internalName', 'spawnCommand', 'modTitle']);
		});
		expect(appState.updateState).toHaveBeenCalled();
	});
});
