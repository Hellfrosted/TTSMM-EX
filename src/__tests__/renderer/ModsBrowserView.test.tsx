import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { AppState } from '../../model';
import type { ModsBrowserCatalogue, ModsBrowserItem } from '../../shared/mods-browser';
import { ModsBrowserView } from '../../renderer/views/ModsBrowserView';
import { createTestConfig } from './test-utils';

function makeItem(overrides: Partial<ModsBrowserItem> = {}): ModsBrowserItem {
	return {
		authorName: 'Exund',
		dependencyIds: [],
		dependencyNames: {},
		description: 'A Workshop mod',
		downloadPending: false,
		downloading: false,
		fileSize: 2048,
		installed: false,
		needsUpdate: false,
		previewUrl: 'https://example.test/preview.jpg',
		subscribed: false,
		tags: ['Mods'],
		timeCreated: 1700000000,
		timeUpdated: 1700000000,
		title: 'Outrun',
		visibility: 0,
		workshopId: '2052075480',
		...overrides
	};
}

function makeCatalogue(items: ModsBrowserItem[]): ModsBrowserCatalogue {
	return {
		fetchedAt: 1700000000000,
		items,
		snapshotGeneratedAt: '2026-12-11T03:06:21.748Z',
		steamworksReady: true,
		warnings: []
	};
}

const outrun = makeItem({ dependencyIds: ['2087949431'], dependencyNames: { '2087949431': 'CrossCorp GSO' }, timeUpdated: 1700000300 });
const crossCorp = makeItem({
	authorName: 'Payload Studios',
	installed: true,
	subscribed: true,
	tags: ['Mods', 'GSO'],
	timeUpdated: 1700000200,
	title: 'CrossCorp GSO',
	workshopId: '2087949431'
});
const futureTech = makeItem({
	installed: false,
	subscribed: true,
	timeUpdated: 1700000100,
	title: 'Future Tech',
	workshopId: '3000000001'
});

const originalGetCatalogue = window.electron.getModsBrowserCatalogue;
const originalRefreshCatalogue = window.electron.refreshModsBrowserCatalogue;
const originalSubscribeMod = window.electron.subscribeMod;
const originalUnsubscribeMod = window.electron.unsubscribeMod;

afterEach(() => {
	cleanup();
	window.electron.getModsBrowserCatalogue = originalGetCatalogue;
	window.electron.refreshModsBrowserCatalogue = originalRefreshCatalogue;
	window.electron.subscribeMod = originalSubscribeMod;
	window.electron.unsubscribeMod = originalUnsubscribeMod;
});

function renderView(updateState = vi.fn<AppState['updateState']>()) {
	return render(
		<ModsBrowserView
			appState={{
				activeCollection: { mods: ['workshop:2087949431'], name: 'Survey' },
				config: createTestConfig(),
				updateState
			}}
		/>
	);
}

function inspector() {
	return within(screen.getByRole('complementary', { name: 'Mods Browser inspector' }));
}

describe('ModsBrowserView', () => {
	it('loads the catalogue, shows state counts, and selects the first catalogue item', async () => {
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([outrun, crossCorp, futureTech]));

		renderView();

		expect(await screen.findByRole('row', { name: /Outrun/ })).toBeInTheDocument();
		expect(screen.getByRole('row', { name: /CrossCorp GSO/ })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Not subscribed \(1\)/ })).toBeInTheDocument();
		expect(inspector().getByRole('heading', { name: 'Outrun' })).toBeInTheDocument();
		expect(inspector().getByRole('button', { name: 'Subscribe' })).toBeInTheDocument();
		expect(inspector().getByText('Dependencies')).toBeInTheDocument();
		expect(inspector().getByRole('button', { name: 'CrossCorp GSO' })).toBeInTheDocument();
	});

	it('filters by subscription state chip and by search text', async () => {
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([outrun, crossCorp, futureTech]));

		renderView();
		await screen.findByRole('row', { name: /Outrun/ });

		fireEvent.click(screen.getByRole('button', { name: /Installed \(1\)/ }));
		await waitFor(() => expect(screen.queryByRole('row', { name: /Future Tech/ })).not.toBeInTheDocument());
		expect(screen.getByRole('row', { name: /CrossCorp GSO/ })).toBeInTheDocument();

		fireEvent.click(screen.getByRole('button', { name: /^All \(3\)/ }));
		fireEvent.change(screen.getByRole('searchbox', { name: /Search Mods Browser/ }), { target: { value: 'future' } });
		await waitFor(() => expect(screen.queryByRole('row', { name: /Outrun/ })).not.toBeInTheDocument());
		expect(screen.getByRole('row', { name: /Future Tech/ })).toBeInTheDocument();
	});

	it('subscribes through the existing handler, requests an inventory reload, and refreshes the catalogue', async () => {
		const updateState = vi.fn<AppState['updateState']>();
		const getCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([outrun, crossCorp, futureTech]));
		window.electron.getModsBrowserCatalogue = getCatalogue;
		const subscribeMod = vi.fn<typeof window.electron.subscribeMod>().mockResolvedValue(true);
		window.electron.subscribeMod = subscribeMod;

		renderView(updateState);
		await screen.findByRole('heading', { name: 'Outrun' });
		fireEvent.click(inspector().getByRole('button', { name: 'Subscribe' }));

		await waitFor(() => expect(subscribeMod).toHaveBeenCalledWith(2052075480n));
		await waitFor(() => expect(updateState).toHaveBeenCalledWith(expect.objectContaining({ forceReloadMods: true, loadingMods: true })));
		expect(await inspector().findByText('Subscribed to Outrun.')).toBeInTheDocument();
		expect(getCatalogue).toHaveBeenCalledTimes(2);
	});

	it('reports a failed subscribe without requesting an inventory reload', async () => {
		const updateState = vi.fn<AppState['updateState']>();
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([outrun, crossCorp]));
		window.electron.subscribeMod = vi.fn<typeof window.electron.subscribeMod>().mockResolvedValue(false);

		renderView(updateState);
		await screen.findByRole('heading', { name: 'Outrun' });
		fireEvent.click(inspector().getByRole('button', { name: 'Subscribe' }));

		expect(await inspector().findByText(/Subscribe failed/)).toBeInTheDocument();
		expect(updateState).not.toHaveBeenCalledWith(expect.objectContaining({ forceReloadMods: true }));
	});

	it('re-checks the catalogue through the Web API refresh and shows its message', async () => {
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([outrun, crossCorp]));
		const refreshCatalogue = vi.fn<typeof window.electron.refreshModsBrowserCatalogue>().mockResolvedValue({
			catalogue: makeCatalogue([outrun, crossCorp, futureTech]),
			message: 'Re-checked 2 known Workshop items against the Steam Web API.',
			mode: 'web-api',
			status: 'updated'
		});
		window.electron.refreshModsBrowserCatalogue = refreshCatalogue;

		renderView();
		await screen.findByRole('row', { name: /Outrun/ });
		fireEvent.click(screen.getByRole('button', { name: 'Re-check via Web API' }));

		await waitFor(() => expect(refreshCatalogue).toHaveBeenCalledWith({ mode: 'web-api' }));
		expect(await screen.findByText(/Re-checked 2 known Workshop items/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /All \(3\)/ })).toBeInTheDocument();
	});

	it('selects a dependency from the inspector', async () => {
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([outrun, crossCorp]));

		renderView();
		await screen.findByRole('heading', { name: 'Outrun' });
		fireEvent.click(inspector().getByRole('button', { name: 'CrossCorp GSO' }));

		await waitFor(() => expect(inspector().getByRole('heading', { name: 'CrossCorp GSO' })).toBeInTheDocument());
		expect(inspector().getByText(/In the saved active collection/)).toBeInTheDocument();
	});
});
