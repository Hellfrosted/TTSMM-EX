import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { CollectionViewProps, type MainCollectionTableCommands, MainColumnTitles, ModType } from '../../model';
import { MainCollectionView } from '../../renderer/components/collections/MainCollectionComponent';
import { createDataTransfer } from './test-utils';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function getMainCollectionScrollPane(): HTMLDivElement {
	const scrollPane = document.querySelector('.MainCollectionVirtualScroll');
	if (!(scrollPane instanceof HTMLDivElement)) {
		throw new Error('Main collection virtual scroll pane not found');
	}
	return scrollPane;
}

function stubCoarsePointer(matches = true) {
	Object.defineProperty(window, 'matchMedia', {
		configurable: true,
		writable: true,
		value: vi.fn<(query: string) => { matches: boolean; media: string; addEventListener: () => void; removeEventListener: () => void }>(
			(query: string) => ({
				matches: query === '(pointer: coarse)' ? matches : false,
				media: query,
				addEventListener: vi.fn<() => void>(),
				removeEventListener: vi.fn<() => void>()
			})
		)
	});
}

async function findResizeHandles(columnTitle: string) {
	return screen.findAllByRole('slider', { name: `Resize ${columnTitle}` });
}

function clickHeaderSort(columnTitle: string) {
	fireEvent.click(screen.getAllByText(columnTitle)[0]);
}

function getResizeValue(columnTitle: string) {
	const [resizeHandle] = screen.getAllByRole('slider', { name: `Resize ${columnTitle}` });
	return Number.parseInt(resizeHandle.getAttribute('aria-valuenow') || '0', 10);
}

function getRenderedNameOrder() {
	return screen
		.getAllByRole('button', { name: /^Open details for / })
		.map((button) => button.getAttribute('aria-label')?.replace('Open details for ', '') || '');
}

function expectRenderedControlsToHaveAccessibleNames(container: HTMLElement) {
	const controls = [
		...container.querySelectorAll<HTMLElement>(
			'button,input,select,textarea,[role="button"],[role="checkbox"],[role="switch"],[role="slider"]'
		)
	].filter((control) => !control.closest('[aria-hidden="true"]'));

	expect(controls.length).toBeGreaterThan(0);
	controls.forEach((control) => {
		expect(control).toHaveAccessibleName();
	});
}

function createProps(overrides: Partial<CollectionViewProps> = {}): CollectionViewProps {
	const rows = [
		{
			uid: 'workshop:3264187221',
			type: ModType.WORKSHOP,
			workshopID: BigInt(3264187221),
			id: 'HumanReadableModId',
			name: 'HHI Custom Paint GT',
			subscribed: true,
			installed: true
		}
	];

	return {
		rows,
		filteredRows: rows,
		collection: { name: 'default', mods: [rows[0].uid] },
		config: {},
		setEnabledModsCallback: vi.fn<NonNullable<CollectionViewProps['setEnabledModsCallback']>>(),
		setEnabledCallback: vi.fn<NonNullable<CollectionViewProps['setEnabledCallback']>>(),
		setDisabledCallback: vi.fn<NonNullable<CollectionViewProps['setDisabledCallback']>>(),
		setMainColumnWidthCallback: vi.fn<NonNullable<CollectionViewProps['setMainColumnWidthCallback']>>(),
		getModDetails: vi.fn<NonNullable<CollectionViewProps['getModDetails']>>(),
		...overrides
	};
}

function createRows(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		uid: `workshop:${index + 1}`,
		type: ModType.WORKSHOP,
		workshopID: BigInt(index + 1),
		id: `Mod${index + 1}`,
		name: `Mod ${index + 1}`,
		subscribed: true,
		installed: true
	}));
}

async function renderCompactRowHeight() {
	const rows = createRows(2);
	render(
		<MainCollectionView
			{...createProps({
				collection: { name: 'default', mods: [] },
				config: { smallRows: true },
				filteredRows: rows,
				rows
			})}
		/>
	);

	const row = (await screen.findByText('Mod1')).closest('tr');
	if (!row) {
		throw new Error('Mod1 row not found');
	}
	const height = Number.parseFloat(row.style.height);
	cleanup();
	return height;
}

describe('MainCollectionView', () => {
	it('shows the mod id in the Name column and the workshop id in the ID column', async () => {
		render(<MainCollectionView {...createProps()} />);

		expect(await screen.findByText('3264187221')).toBeInTheDocument();
		expect(screen.getByText('HumanReadableModId')).toBeInTheDocument();
	});

	it('keeps the collection table and rendered controls named for accessibility', async () => {
		const { container } = render(<MainCollectionView {...createProps()} />);

		expect(await screen.findByRole('table', { name: /Mod collection table/ })).toBeInTheDocument();
		expectRenderedControlsToHaveAccessibleNames(container);
	});

	it('keeps compact rows at touch-sized geometry for coarse pointers', async () => {
		stubCoarsePointer(false);
		const fineHeight = await renderCompactRowHeight();

		stubCoarsePointer(true);
		const coarseHeight = await renderCompactRowHeight();

		expect(Number.isFinite(fineHeight)).toBe(true);
		expect(Number.isFinite(coarseHeight)).toBe(true);
		expect(coarseHeight).toBeGreaterThanOrEqual(fineHeight);
	});

	it('routes row actions through the table command object', async () => {
		const setDisabled = vi.fn<MainCollectionTableCommands['setDisabled']>();
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();

		render(
			<MainCollectionView
				{...createProps({
					getModDetails: undefined,
					setDisabledCallback: undefined,
					setEnabledCallback: undefined,
					setEnabledModsCallback: undefined,
					tableCommands: {
						getModDetails,
						setDisabled,
						setEnabled: vi.fn<MainCollectionTableCommands['setEnabled']>(),
						setEnabledMods: vi.fn<MainCollectionTableCommands['setEnabledMods']>()
					}
				})}
			/>
		);

		const detailsButton = await screen.findByRole('button', {
			name: 'Open details for HumanReadableModId'
		});
		fireEvent.click(detailsButton);
		fireEvent.click(screen.getByRole('checkbox', { name: 'Include HumanReadableModId in collection' }));
		const row = screen.getByText('3264187221').closest('tr');
		if (!row) {
			throw new Error('3264187221 row not found');
		}
		fireEvent.click(row);
		fireEvent.doubleClick(row);

		expect(getModDetails).toHaveBeenCalledWith('workshop:3264187221', expect.objectContaining({ uid: 'workshop:3264187221' }));
		expect(setDisabled).toHaveBeenCalledWith('workshop:3264187221');
		expect(setDisabled).toHaveBeenCalledTimes(1);
		expect(row).toHaveAttribute('aria-selected', 'true');
	});

	it('moves the active details row with arrow keys without changing collection inclusion', async () => {
		const rows = createRows(3);
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();
		const setEnabled = vi.fn<NonNullable<CollectionViewProps['setEnabledCallback']>>();
		const setDisabled = vi.fn<MainCollectionTableCommands['setDisabled']>();

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: true,
					getModDetails,
					setEnabledCallback: setEnabled,
					setDisabledCallback: setDisabled
				})}
			/>
		);

		await screen.findByText('Mod2');
		const firstRow = screen.getByText('Mod1').closest('tr');
		const secondRow = screen.getByText('Mod2').closest('tr');
		expect(firstRow).not.toBeNull();
		expect(secondRow).not.toBeNull();

		const firstDetailsButton = screen.getByRole('button', { name: 'Open details for Mod1' });
		fireEvent.click(firstDetailsButton);
		firstDetailsButton.focus();
		const scrollPane = getMainCollectionScrollPane();
		fireEvent.scroll(scrollPane);
		expect(scrollPane).toHaveFocus();
		fireEvent.keyDown(scrollPane, { key: 'ArrowDown' });

		expect(getModDetails).toHaveBeenLastCalledWith(rows[1].uid, expect.objectContaining({ uid: rows[1].uid }));
		expect(secondRow).toHaveAttribute('aria-selected', 'true');
		expect(setEnabled).not.toHaveBeenCalled();
		expect(setDisabled).not.toHaveBeenCalled();
		expect(screen.getByRole('checkbox', { name: 'Include Mod1 in collection' })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: 'Include Mod2 in collection' })).not.toBeChecked();
	});

	it('does not reactivate stale mod name buttons with Space after manual scrolling', async () => {
		const rows = createRows(2);
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: true,
					getModDetails
				})}
			/>
		);

		await screen.findByText('Mod2');
		const firstDetailsButton = screen.getByRole('button', { name: 'Open details for Mod1' });
		const scrollPane = getMainCollectionScrollPane();
		fireEvent.click(firstDetailsButton);
		firstDetailsButton.focus();
		expect(getModDetails).toHaveBeenCalledWith(rows[0].uid, expect.objectContaining({ uid: rows[0].uid }));
		getModDetails.mockClear();

		fireEvent.scroll(scrollPane);
		expect(scrollPane).toHaveFocus();
		fireEvent.keyDown(scrollPane, { key: ' ' });

		expect(getModDetails).not.toHaveBeenCalled();
	});

	it.each(['Enter', ' '])('opens the highlighted mod details with %s from the scrolled table focus', async (key) => {
		const rows = createRows(2);
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: false,
					getModDetails
				})}
			/>
		);

		await screen.findByText('Mod2');
		const firstDetailsButton = screen.getByRole('button', { name: 'Open details for Mod1' });
		const scrollPane = getMainCollectionScrollPane();
		fireEvent.click(firstDetailsButton);
		firstDetailsButton.focus();
		fireEvent.scroll(scrollPane);
		expect(scrollPane).toHaveFocus();

		fireEvent.keyDown(scrollPane, { key });

		expect(getModDetails).toHaveBeenCalledWith(rows[0].uid, expect.objectContaining({ uid: rows[0].uid }));
	});

	it('ignores non-navigation keys on an initially unhighlighted mod row', async () => {
		const rows = createRows(2);
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: false,
					getModDetails
				})}
			/>
		);

		await screen.findByText('Mod2');
		const firstDetailsButton = screen.getByRole('button', { name: 'Open details for Mod1' });
		const scrollPane = getMainCollectionScrollPane();
		firstDetailsButton.focus();

		fireEvent.keyDown(firstDetailsButton, { key: 'Tab' });

		expect(scrollPane).not.toHaveFocus();
		expect(getModDetails).not.toHaveBeenCalled();
		expect(screen.getByText('Mod1').closest('tr')).toHaveAttribute('aria-selected', 'false');
	});

	it('moves focus to the table pane after arrowing between visible mod rows', async () => {
		const rows = createRows(2);
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: false,
					getModDetails
				})}
			/>
		);

		await screen.findByText('Mod2');
		const firstDetailsButton = screen.getByRole('button', { name: 'Open details for Mod1' });
		const scrollPane = getMainCollectionScrollPane();
		fireEvent.click(firstDetailsButton);
		firstDetailsButton.focus();

		fireEvent.keyDown(firstDetailsButton, { key: 'ArrowDown' });
		expect(scrollPane).toHaveFocus();
		fireEvent.keyDown(scrollPane, { key: 'Enter' });

		expect(getModDetails).toHaveBeenCalledWith(rows[1].uid, expect.objectContaining({ uid: rows[1].uid }));
	});

	it('navigates from the focused mod row before any row is highlighted', async () => {
		const rows = createRows(3);

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: false
				})}
			/>
		);

		await screen.findByText('Mod3');
		const secondDetailsButton = screen.getByRole('button', { name: 'Open details for Mod2' });
		const thirdRow = screen.getByText('Mod3').closest('tr');
		const scrollPane = getMainCollectionScrollPane();
		secondDetailsButton.focus();

		fireEvent.keyDown(secondDetailsButton, { key: 'ArrowDown' });

		expect(scrollPane).toHaveFocus();
		expect(thirdRow).toHaveAttribute('aria-selected', 'true');
	});

	it('keeps the details panel open when arrow navigation is clamped at the list boundary', async () => {
		const rows = createRows(2);
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: true,
					getModDetails
				})}
			/>
		);

		await screen.findByText('Mod2');
		const lastDetailsButton = screen.getByRole('button', { name: 'Open details for Mod2' });
		const scrollPane = getMainCollectionScrollPane();
		fireEvent.click(lastDetailsButton);
		lastDetailsButton.focus();
		fireEvent.scroll(scrollPane);
		getModDetails.mockClear();

		fireEvent.keyDown(scrollPane, { key: 'ArrowDown' });

		expect(getModDetails).not.toHaveBeenCalled();
		expect(screen.getByText('Mod2').closest('tr')).toHaveAttribute('aria-selected', 'true');
	});

	it('does not navigate mod rows from focused collection inclusion checkboxes', async () => {
		const rows = createRows(2);
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();
		const setEnabled = vi.fn<NonNullable<CollectionViewProps['setEnabledCallback']>>();
		const setDisabled = vi.fn<MainCollectionTableCommands['setDisabled']>();

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: [rows[0].uid] },
					detailsOpen: true,
					getModDetails,
					setEnabledCallback: setEnabled,
					setDisabledCallback: setDisabled
				})}
			/>
		);

		await screen.findByText('Mod2');
		const firstCheckbox = screen.getByRole('checkbox', { name: 'Include Mod1 in collection' });
		fireEvent.keyDown(firstCheckbox, { key: 'ArrowDown' });

		expect(getModDetails).not.toHaveBeenCalled();
		expect(screen.getByText('Mod2').closest('tr')).toHaveAttribute('aria-selected', 'false');
	});

	it('opens row details when the highlighted row details icon is clicked', async () => {
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();

		render(
			<MainCollectionView
				{...createProps({
					getModDetails: undefined,
					tableCommands: {
						getModDetails,
						setDisabled: vi.fn<MainCollectionTableCommands['setDisabled']>(),
						setEnabled: vi.fn<MainCollectionTableCommands['setEnabled']>(),
						setEnabledMods: vi.fn<MainCollectionTableCommands['setEnabledMods']>()
					}
				})}
			/>
		);

		const detailsButton = await screen.findByRole('button', {
			name: 'Open details for HumanReadableModId'
		});
		fireEvent.click(detailsButton);
		expect(getModDetails).not.toHaveBeenCalled();

		const detailsHint = await screen.findByTitle('Open mod details');
		fireEvent.click(detailsHint);

		expect(getModDetails).toHaveBeenCalledWith('workshop:3264187221', expect.objectContaining({ uid: 'workshop:3264187221' }));
	});

	it('switches visible mod details when another mod is clicked', async () => {
		const getModDetails = vi.fn<NonNullable<CollectionViewProps['getModDetails']>>();
		const rows = [
			{
				uid: 'workshop:3264187221',
				type: ModType.WORKSHOP,
				workshopID: BigInt(3264187221),
				id: 'HumanReadableModId',
				name: 'HHI Custom Paint GT',
				subscribed: true,
				installed: true
			},
			{
				uid: 'workshop:2',
				type: ModType.WORKSHOP,
				workshopID: BigInt(2),
				id: 'SecondMod',
				name: 'Second Mod',
				subscribed: true,
				installed: true
			}
		];

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					detailsOpen: true,
					getModDetails: undefined,
					tableCommands: {
						getModDetails,
						setDisabled: vi.fn<MainCollectionTableCommands['setDisabled']>(),
						setEnabled: vi.fn<MainCollectionTableCommands['setEnabled']>(),
						setEnabledMods: vi.fn<MainCollectionTableCommands['setEnabledMods']>()
					}
				})}
			/>
		);

		fireEvent.click(await screen.findByRole('button', { name: 'Open details for HumanReadableModId' }));
		fireEvent.click(await screen.findByRole('button', { name: 'Open details for SecondMod' }));

		expect(getModDetails).toHaveBeenNthCalledWith(1, 'workshop:3264187221', expect.objectContaining({ uid: 'workshop:3264187221' }));
		expect(getModDetails).toHaveBeenNthCalledWith(2, 'workshop:2', expect.objectContaining({ uid: 'workshop:2' }));
		expect(getModDetails).toHaveBeenCalledWith('workshop:2', expect.objectContaining({ uid: 'workshop:2' }));
	});

	it('defaults to name sorting and supports type, tags, size, and date added sorting without an unsorted state', async () => {
		const rows = [
			{
				uid: 'workshop:3',
				type: ModType.WORKSHOP,
				workshopID: BigInt(3),
				id: 'Charlie',
				name: 'Charlie',
				size: 100,
				tags: ['Blocks'],
				dateAdded: new Date('2026-04-12T00:00:00.000Z'),
				subscribed: true,
				installed: true
			},
			{
				uid: 'local:alpha',
				type: ModType.LOCAL,
				id: 'Alpha',
				name: 'Alpha',
				size: 300,
				tags: ['bf'],
				dateAdded: new Date('2026-04-13T00:00:00.000Z'),
				subscribed: true,
				installed: true
			},
			{
				uid: 'workshop:2',
				type: ModType.WORKSHOP,
				workshopID: BigInt(2),
				id: 'Bravo',
				name: 'Bravo',
				size: 200,
				tags: ['GeoCorp'],
				dateAdded: new Date('2026-04-11T00:00:00.000Z'),
				subscribed: true,
				installed: true
			}
		];

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: rows.map((row) => row.uid) }
				})}
			/>
		);

		await waitFor(() => {
			expect(getRenderedNameOrder()).toEqual(['Alpha', 'Bravo', 'Charlie']);
		});

		clickHeaderSort('Type');
		await waitFor(() => {
			expect(getRenderedNameOrder()).toEqual(['Alpha', 'Bravo', 'Charlie']);
		});

		clickHeaderSort('Tags');
		await waitFor(() => {
			expect(getRenderedNameOrder()).toEqual(['Alpha', 'Charlie', 'Bravo']);
		});

		clickHeaderSort('Size');
		await waitFor(() => {
			expect(getRenderedNameOrder()).toEqual(['Charlie', 'Bravo', 'Alpha']);
		});

		clickHeaderSort('Size');
		await waitFor(() => {
			expect(getRenderedNameOrder()).toEqual(['Alpha', 'Bravo', 'Charlie']);
		});

		clickHeaderSort('Size');
		await waitFor(() => {
			expect(getRenderedNameOrder()).toEqual(['Charlie', 'Bravo', 'Alpha']);
		});

		clickHeaderSort('Date Added');
		await waitFor(() => {
			expect(getRenderedNameOrder()).toEqual(['Bravo', 'Charlie', 'Alpha']);
		});
	});

	it('allows resizing a column and reports the persisted width', async () => {
		const setMainColumnWidthCallback = vi.fn<NonNullable<CollectionViewProps['setMainColumnWidthCallback']>>();

		render(
			<MainCollectionView
				{...createProps({
					setMainColumnWidthCallback
				})}
			/>
		);

		const resizeHandles = await findResizeHandles('ID');
		const initialWidth = getResizeValue('ID');
		resizeHandles.forEach((resizeHandle) => {
			fireEvent.keyDown(resizeHandle, { key: 'ArrowRight' });
		});

		await waitFor(() => {
			expect(
				setMainColumnWidthCallback.mock.calls.some(
					([column, width]) => column === MainColumnTitles.ID && typeof width === 'number' && width > initialWidth
				)
			).toBe(true);
		});
	});

	it('updates the column preview during mouse drag without persisting on mousemove', async () => {
		const setMainColumnWidthCallback = vi.fn<NonNullable<CollectionViewProps['setMainColumnWidthCallback']>>();

		render(
			<MainCollectionView
				{...createProps({
					setMainColumnWidthCallback
				})}
			/>
		);

		const [resizeHandle] = await findResizeHandles('ID');
		const initialWidth = getResizeValue('ID');

		fireEvent.mouseDown(resizeHandle, { clientX: 200 });
		fireEvent.mouseMove(window, { clientX: 236 });

		expect(setMainColumnWidthCallback).not.toHaveBeenCalled();
		expect(getResizeValue('ID')).toBeGreaterThan(initialWidth);

		fireEvent.mouseUp(window);
	});

	it('offers column options that can hide the current column and restore hidden columns', async () => {
		const setMainColumnVisibilityCallback = vi.fn<NonNullable<CollectionViewProps['setMainColumnVisibilityCallback']>>();
		const { rerender } = render(
			<MainCollectionView
				{...createProps({
					setMainColumnVisibilityCallback
				})}
			/>
		);

		fireEvent.contextMenu(screen.getAllByText('Tags')[0]);
		fireEvent.click(await screen.findByText('Hide Tags'));

		expect(setMainColumnVisibilityCallback).toHaveBeenCalledWith(MainColumnTitles.TAGS, false);

		rerender(
			<MainCollectionView
				{...createProps({
					config: {
						columnActiveConfig: {
							[MainColumnTitles.TAGS]: false
						}
					},
					setMainColumnVisibilityCallback
				})}
			/>
		);

		fireEvent.contextMenu(screen.getAllByText('Name')[0]);
		fireEvent.click(await screen.findByText('Show Tags'));

		expect(setMainColumnVisibilityCallback).toHaveBeenCalledWith(MainColumnTitles.TAGS, true);
	});

	it('renders tag filtering from the Tags column header', async () => {
		const onSelectedTagsChange = vi.fn<NonNullable<CollectionViewProps['onSelectedTagsChange']>>();
		const rows = [
			{
				uid: 'workshop:1',
				type: ModType.WORKSHOP,
				workshopID: BigInt(1),
				id: 'Alpha',
				name: 'Alpha',
				tags: ['Better Future'],
				subscribed: true,
				installed: true
			}
		];

		render(
			<MainCollectionView
				{...createProps({
					rows,
					filteredRows: rows,
					collection: { name: 'default', mods: rows.map((row) => row.uid) },
					availableTags: ['Better Future', 'GeoCorp'],
					selectedTags: ['Better Future'],
					onSelectedTagsChange
				})}
			/>
		);

		expect(screen.queryByRole('combobox', { name: 'Filter mods by tag' })).not.toBeInTheDocument();
		const tagFilter = await screen.findByRole('button', { name: '1 tag filters active' });
		expect(tagFilter).toBeInTheDocument();

		fireEvent.click(tagFilter);
		const tagFilterMenu = await screen.findByRole('menu', { name: 'Tags column filters' });
		fireEvent.click(within(tagFilterMenu).getByRole('checkbox', { name: 'GeoCorp' }));
		expect(onSelectedTagsChange).toHaveBeenCalledWith(['Better Future', 'GeoCorp']);

		fireEvent.click(within(tagFilterMenu).getByRole('checkbox', { name: 'Better Future' }));
		expect(onSelectedTagsChange).toHaveBeenCalledWith([]);

		fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.queryByRole('menu', { name: 'Tags column filters' })).not.toBeInTheDocument();
		expect(tagFilter).toHaveFocus();
		fireEvent.click(tagFilter);
		fireEvent.mouseDown(document.body);
		expect(screen.queryByRole('menu', { name: 'Tags column filters' })).not.toBeInTheDocument();
	});

	it('reorders columns by dragging collection table headers', async () => {
		const setMainColumnOrderCallback = vi.fn<NonNullable<CollectionViewProps['setMainColumnOrderCallback']>>();
		const { container } = render(
			<MainCollectionView
				{...createProps({
					setMainColumnOrderCallback
				})}
			/>
		);

		await screen.findByText('HumanReadableModId');
		const idHeader = container.querySelector('th[data-column-title="ID"]');
		const nameHeader = container.querySelector('th[data-column-title="Name"]');
		expect(idHeader).toBeDefined();
		expect(nameHeader).toBeDefined();
		if (!idHeader || !nameHeader) {
			throw new Error('Collection table headers not found');
		}

		const dataTransfer = createDataTransfer();
		fireEvent.dragStart(idHeader, { dataTransfer });
		fireEvent.dragOver(nameHeader, { dataTransfer });
		fireEvent.drop(nameHeader, { dataTransfer });

		expect(setMainColumnOrderCallback).toHaveBeenCalledWith(MainColumnTitles.ID, MainColumnTitles.NAME);
	});

	it('auto-sizes from rendered cells and keeps the measured width when sampled rows are reordered', async () => {
		const longDisplayName = 'Charlie Custom Paint With Long Searchable Workshop Identifier And Extra Width';
		const firstRows = [
			{
				uid: 'workshop:3',
				type: ModType.WORKSHOP,
				workshopID: BigInt(3),
				id: longDisplayName,
				name: longDisplayName,
				subscribed: true,
				installed: true
			},
			{
				uid: 'workshop:1',
				type: ModType.WORKSHOP,
				workshopID: BigInt(1),
				id: 'Alpha',
				name: 'Alpha',
				subscribed: true,
				installed: true
			},
			{
				uid: 'workshop:2',
				type: ModType.WORKSHOP,
				workshopID: BigInt(2),
				id: 'Bravo',
				name: 'Bravo',
				subscribed: true,
				installed: true
			}
		];

		const { rerender } = render(
			<MainCollectionView
				{...createProps({
					rows: firstRows,
					filteredRows: firstRows,
					collection: { name: 'default', mods: firstRows.map((row) => row.uid) }
				})}
			/>
		);

		await waitFor(() => {
			expect(getResizeValue('Name')).toBeGreaterThan(288);
		});
		const measuredNameWidth = getResizeValue('Name');

		const reorderedRows = [firstRows[1], firstRows[2], firstRows[0]];
		rerender(
			<MainCollectionView
				{...createProps({
					rows: reorderedRows,
					filteredRows: reorderedRows,
					collection: { name: 'default', mods: reorderedRows.map((row) => row.uid) }
				})}
			/>
		);

		await waitFor(() => {
			expect(getResizeValue('Name')).toBe(measuredNameWidth);
		});
	});

	it('keeps fallback widths for very large collections', async () => {
		const renderLargeCollectionNameWidth = async (rows: ReturnType<typeof createRows>) => {
			render(
				<MainCollectionView
					{...createProps({
						rows,
						filteredRows: rows,
						collection: { name: 'default', mods: rows.map((row) => row.uid) }
					})}
				/>
			);

			await screen.findAllByRole('button', { name: /^Open details for / });
			await new Promise((resolve) => {
				window.setTimeout(resolve, 0);
			});
			return getResizeValue('Name');
		};

		const longNameRows = createRows(121).map((row, index) => {
			if (index === 0) {
				row.id = 'Very Long Workshop Identifier That Would Need A Wider Name Column If Measured';
				row.name = 'Very Long Workshop Identifier That Would Need A Wider Name Column If Measured';
			}
			return row;
		});
		const longNameWidth = await renderLargeCollectionNameWidth(longNameRows);

		cleanup();

		const shortNameWidth = await renderLargeCollectionNameWidth(createRows(121));

		expect(shortNameWidth).toBe(longNameWidth);
	});
});
