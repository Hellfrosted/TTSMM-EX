import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import CollectionManagementToolbar from '../../renderer/components/collections/CollectionManagementToolbar';
import { createAppState, renderInAppRoot } from './test-utils';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

async function clickToolbarAction(name: string | RegExp) {
	fireEvent.click(await screen.findByRole('button', { name }));
}

async function clickCollectionMenuAction(name: string | RegExp) {
	await clickToolbarAction('Collection actions');
	fireEvent.click(await screen.findByRole('menuitem', { name }));
}

async function findCollectionNameInput() {
	return screen.findByRole('textbox', { name: 'New collection name' }, { timeout: 10000 });
}

type ToolbarProps = React.ComponentProps<typeof CollectionManagementToolbar>;

function renderToolbar(props: Partial<ToolbarProps> = {}, collectionMods: string[] = []) {
	const defaultCollection = { name: 'default', mods: collectionMods };
	const appState = createAppState({
		allCollections: new Map([['default', defaultCollection]]),
		allCollectionNames: new Set(['default']),
		activeCollection: defaultCollection
	});

	renderInAppRoot(
		<CollectionManagementToolbar
			appState={appState}
			madeEdits={false}
			searchString=""
			openModal={vi.fn<ToolbarProps['openModal']>()}
			saveCollectionCallback={vi.fn<ToolbarProps['saveCollectionCallback']>()}
			changeActiveCollectionCallback={vi.fn<ToolbarProps['changeActiveCollectionCallback']>()}
			onReloadModListCallback={vi.fn<ToolbarProps['onReloadModListCallback']>()}
			openViewSettingsCallback={vi.fn<ToolbarProps['openViewSettingsCallback']>()}
			onSearchCallback={vi.fn<ToolbarProps['onSearchCallback']>()}
			onSearchChangeCallback={vi.fn<ToolbarProps['onSearchChangeCallback']>()}
			newCollectionCallback={vi.fn<ToolbarProps['newCollectionCallback']>()}
			duplicateCollectionCallback={vi.fn<ToolbarProps['duplicateCollectionCallback']>()}
			renameCollectionCallback={vi.fn<ToolbarProps['renameCollectionCallback']>()}
			openNotification={vi.fn<ToolbarProps['openNotification']>()}
			{...props}
		/>
	);

	return { appState, defaultCollection };
}

describe('CollectionManagementToolbar', () => {
	it('opens the collection rename modal when the toolbar action is clicked', async () => {
		renderToolbar();

		await clickCollectionMenuAction('Rename collection');

		expect(await findCollectionNameInput()).toHaveValue('default');
		expect(screen.getByText('Rename the saved collection without changing its enabled mods.')).toBeInTheDocument();
		expect(await screen.findByRole('button', { name: 'Rename Collection' })).toBeDisabled();
	}, 20000);

	it('prefills the duplicate collection modal with a readable copy name', async () => {
		renderToolbar();

		await clickCollectionMenuAction('Duplicate collection');

		expect(await findCollectionNameInput()).toHaveValue('default copy');
		expect(screen.getByText('The duplicate keeps the current mod list and saves it under a new name.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Duplicate Collection' })).toBeEnabled();
	});

	it('copies the active collection JSON to the clipboard and reports success', async () => {
		const openNotification = vi.fn<ToolbarProps['openNotification']>();
		const writeText = vi.fn<(data: string) => Promise<void>>().mockResolvedValue(undefined);
		Object.defineProperty(window.navigator, 'clipboard', {
			configurable: true,
			value: { writeText }
		});

		const { defaultCollection } = renderToolbar({ openNotification }, ['workshop:1']);

		await clickCollectionMenuAction('Copy JSON export');

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith(JSON.stringify(defaultCollection, null, '\t'));
		});
		expect(openNotification).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'Collection copied',
				description: 'default was copied as a formatted JSON export.'
			}),
			'success'
		);
	});

	it('supports keyboard navigation inside the collection action menu', async () => {
		renderToolbar();

		await clickToolbarAction('Collection actions');
		const renameItem = await screen.findByRole('menuitem', { name: 'Rename collection' });
		await waitFor(() => {
			expect(renameItem).toHaveFocus();
		});

		fireEvent.keyDown(window, { key: 'ArrowDown' });
		expect(screen.getByRole('menuitem', { name: 'New collection' })).toHaveFocus();

		fireEvent.keyDown(window, { key: 'End' });
		expect(screen.getByRole('menuitem', { name: 'Delete collection' })).toHaveFocus();

		fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.getByRole('button', { name: 'Collection actions' })).toHaveFocus();
		expect(screen.queryByRole('menuitem', { name: 'Rename collection' })).not.toBeInTheDocument();
	});

	it('reports a clipboard error instead of claiming success when export copying fails', async () => {
		const openNotification = vi.fn<ToolbarProps['openNotification']>();
		const writeText = vi.fn<(data: string) => Promise<void>>().mockRejectedValue(new Error('clipboard blocked'));
		Object.defineProperty(window.navigator, 'clipboard', {
			configurable: true,
			value: { writeText }
		});

		renderToolbar({ openNotification }, ['workshop:1']);

		await clickCollectionMenuAction('Copy JSON export');

		await waitFor(() => {
			expect(openNotification).toHaveBeenCalledWith(
				expect.objectContaining({
					message: 'Unable to copy collection',
					description: 'The collection export could not be written to the system clipboard.'
				}),
				'error'
			);
		});
	});

	it('announces launch-ready validation state without expanding the toolbar label', () => {
		renderToolbar({ launchReady: true });

		const readyButton = screen.getByRole('button', { name: 'Collection Ready' });
		expect(readyButton).toHaveTextContent(/^Ready$/);
		expect(readyButton).toHaveAttribute('title', 'Collection is validated and ready to launch');
	});

	it.each([undefined, 'valid', 'warnings', 'blocked'] as const)(
		'keeps the validate action accessible in the %s validation state',
		(currentValidationOutcome) => {
			renderToolbar({
				currentValidationOutcome,
				currentValidationStatus: currentValidationOutcome === undefined ? undefined : currentValidationOutcome === 'valid',
				validateCollectionCallback: vi.fn<NonNullable<ToolbarProps['validateCollectionCallback']>>()
			});

			const validateButton = screen.getByRole('button', { name: 'Validate Collection' });
			expect(validateButton).toBeEnabled();
			expect(validateButton).toHaveTextContent(/^Validate$/);
			expect(validateButton).toHaveAttribute('title', 'Validate collection');
		}
	);

	it('shows a blue game-running launch state while the game is already running', () => {
		renderToolbar({
			gameRunning: true,
			launchGameDisabled: true,
			launchGameDisabledReason: 'Game already running'
		});

		const launchButton = screen.getByRole('button', { name: 'Game Running' });
		expect(launchButton).toBeDisabled();
		expect(launchButton).toHaveTextContent(/^Game Running$/);
		expect(launchButton).toHaveAttribute('data-game-running', 'true');
		expect(launchButton).toHaveAttribute('title', 'Game is running');
	});
});
