import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import React from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import MenuBar from '../../renderer/components/MenuBar';
import { createAppState } from './test-utils';

function MenuBarHarness({
	appState,
	disableNavigation,
	onWorkspacePreview
}: {
	appState: ReturnType<typeof createAppState>;
	disableNavigation?: boolean;
	onWorkspacePreview?: (path: string) => void;
}) {
	const location = useLocation();

	return (
		<>
			<div data-testid="location">{location.pathname}</div>
			<MenuBar disableNavigation={disableNavigation} onWorkspacePreview={onWorkspacePreview} />
			<div data-testid="persisted-path">{appState.config.currentPath}</div>
		</>
	);
}

function getSettingsMenuItem(container: HTMLElement) {
	const menuItem = container.querySelector('li[data-menu-id$="/settings"] button');
	if (!(menuItem instanceof HTMLElement)) {
		throw new Error('Settings menu item not found');
	}
	return menuItem;
}

function getCollectionsMenuItem(container: HTMLElement) {
	const menuItem = container.querySelector('li[data-menu-id$="/collections/main"] button');
	if (!(menuItem instanceof HTMLElement)) {
		throw new Error('Collections menu item not found');
	}
	return menuItem;
}

function getBlockLookupMenuItem(container: HTMLElement) {
	const menuItem = container.querySelector('li[data-menu-id$="/block-lookup"] button');
	if (!(menuItem instanceof HTMLElement)) {
		throw new Error('Block Lookup menu item not found');
	}
	return menuItem;
}

function getPopulationPoolMenuItem(container: HTMLElement) {
	const menuItem = container.querySelector('li[data-menu-id$="/population-pool"] button');
	if (!(menuItem instanceof HTMLElement)) {
		throw new Error('Population Pool menu item not found');
	}
	return menuItem;
}

function getHarness(container: HTMLElement) {
	return within(container);
}

function renderMenuBar({
	currentPath = '/collections/main',
	disableNavigation,
	onWorkspacePreview
}: {
	currentPath?: string;
	disableNavigation?: boolean;
	onWorkspacePreview?: (path: string) => void;
} = {}) {
	const appState = createAppState({
		config: {
			...createAppState().config,
			currentPath
		}
	});
	const view = render(
		<MemoryRouter initialEntries={[currentPath]}>
			<Routes>
				<Route
					path="*"
					element={<MenuBarHarness appState={appState} disableNavigation={disableNavigation} onWorkspacePreview={onWorkspacePreview} />}
				/>
			</Routes>
		</MemoryRouter>
	);

	return { appState, harness: getHarness(view.container), view };
}

afterEach(() => {
	cleanup();
});

describe('MenuBar', () => {
	it('navigates without persisting the selected workspace into config', async () => {
		const { appState, harness, view } = renderMenuBar();

		fireEvent.click(getSettingsMenuItem(view.container));

		await waitFor(() => {
			expect(harness.getByTestId('location')).toHaveTextContent('/settings');
		});

		expect(window.electron.updateConfig).not.toHaveBeenCalled();
		expect(appState.config.currentPath).toBe('/collections/main');
		expect(appState.updateState).not.toHaveBeenCalled();
	}, 10000);

	it('navigates to the Population Pool workspace from the sidebar', async () => {
		const { appState, harness, view } = renderMenuBar();

		fireEvent.click(getPopulationPoolMenuItem(view.container));

		await waitFor(() => {
			expect(harness.getByTestId('location')).toHaveTextContent('/population-pool');
		});

		expect(window.electron.updateConfig).not.toHaveBeenCalled();
		expect(appState.config.currentPath).toBe('/collections/main');
	}, 10000);

	it('cycles primary workspaces forward with Ctrl+Tab and backward with Ctrl+Shift+Tab', async () => {
		const { appState, harness, view } = renderMenuBar();

		fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
		await waitFor(() => {
			expect(harness.getByTestId('location')).toHaveTextContent('/population-pool');
			expect(getPopulationPoolMenuItem(view.container)).toHaveAttribute('aria-current', 'page');
		});

		fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
		await waitFor(() => {
			expect(harness.getByTestId('location')).toHaveTextContent('/block-lookup');
			expect(getBlockLookupMenuItem(view.container)).toHaveAttribute('aria-current', 'page');
		});

		fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true });
		await waitFor(() => {
			expect(harness.getByTestId('location')).toHaveTextContent('/population-pool');
		});
		expect(window.electron.updateConfig).not.toHaveBeenCalled();
		expect(appState.config.currentPath).toBe('/collections/main');
	}, 10000);

	it('does not cycle workspaces with Ctrl+Tab while navigation is disabled', async () => {
		const { harness } = renderMenuBar({ disableNavigation: true });

		fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
		await new Promise((resolve) => {
			setTimeout(resolve, 0);
		});

		expect(harness.getByTestId('location')).toHaveTextContent('/collections/main');
		expect(window.electron.updateConfig).not.toHaveBeenCalled();
	}, 10000);

	it('previews workspace navigation without starting a mod reload on ordinary collection entry', async () => {
		const onWorkspacePreview = vi.fn<(path: string) => void>();
		const { appState, harness, view } = renderMenuBar({
			currentPath: '/settings',
			onWorkspacePreview
		});

		fireEvent.click(getBlockLookupMenuItem(view.container));
		expect(onWorkspacePreview).toHaveBeenLastCalledWith('/block-lookup');
		await waitFor(() => {
			expect(harness.getByTestId('location')).toHaveTextContent('/block-lookup');
		});
		expect(appState.loadingMods).toBe(false);

		fireEvent.click(getCollectionsMenuItem(view.container));
		expect(onWorkspacePreview).toHaveBeenLastCalledWith('/collections/main');
		await waitFor(() => {
			expect(harness.getByTestId('location')).toHaveTextContent('/collections/main');
		});
		expect(appState.loadingMods).toBe(false);
	}, 10000);
});
