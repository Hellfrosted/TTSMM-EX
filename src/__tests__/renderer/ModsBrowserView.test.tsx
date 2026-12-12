import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
const originalOnModMetadataUpdate = window.electron.onModMetadataUpdate;

afterEach(() => {
	cleanup();
	window.electron.getModsBrowserCatalogue = originalGetCatalogue;
	window.electron.refreshModsBrowserCatalogue = originalRefreshCatalogue;
	window.electron.subscribeMod = originalSubscribeMod;
	window.electron.unsubscribeMod = originalUnsubscribeMod;
	window.electron.onModMetadataUpdate = originalOnModMetadataUpdate;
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

function visibleRowTitles(): string[] {
	return screen
		.getAllByRole('row')
		.map((row) => row.getAttribute('aria-label') ?? '')
		.filter((label) => label.startsWith('Workshop item '))
		.map((label) => label.replace(/^Workshop item /, '').replace(/\. Press Enter.*$/, ''));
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
		expect(visibleRowTitles()).toEqual(['Outrun', 'CrossCorp GSO', 'Future Tech']);

		fireEvent.click(screen.getByRole('button', { name: /Installed \(1\)/ }));
		await waitFor(() => expect(visibleRowTitles()).toEqual(['CrossCorp GSO']));

		fireEvent.click(screen.getByRole('button', { name: /^All \(3\)/ }));
		fireEvent.change(screen.getByRole('searchbox', { name: /Search Mods Browser/ }), { target: { value: 'future' } });
		await waitFor(() => expect(visibleRowTitles()).toEqual(['Future Tech']));
	});

	it('subscribes through the existing handler, requests an inventory reload, and refreshes the catalogue', async () => {
		const updateState = vi.fn<AppState['updateState']>();
		const subscribedOutrun = makeItem({ ...outrun, installed: true, subscribed: true });
		const getCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValueOnce(makeCatalogue([outrun, crossCorp, futureTech]))
			.mockResolvedValueOnce(makeCatalogue([subscribedOutrun, crossCorp, futureTech]));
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
		// The refreshed catalogue (not just the call) is what the view shows.
		expect(inspector().getByText(/Installed/)).toBeInTheDocument();
		expect(inspector().getByRole('button', { name: 'Unsubscribe' })).toBeInTheDocument();
		expect(inspector().queryByRole('button', { name: 'Subscribe' })).not.toBeInTheDocument();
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

	it('ignores a stale refresh response that arrives after a newer catalogue load', async () => {
		const renamed = makeItem({ ...outrun, title: 'Outrun Reloaded' });
		const stale = makeItem({ ...outrun, title: 'Outrun Stale' });
		let finishReload!: (catalogue: ModsBrowserCatalogue) => void;
		let finishRefresh!: (result: Awaited<ReturnType<typeof window.electron.refreshModsBrowserCatalogue>>) => void;
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValueOnce(makeCatalogue([outrun, crossCorp]))
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishReload = resolve;
					})
			);
		window.electron.refreshModsBrowserCatalogue = vi.fn<typeof window.electron.refreshModsBrowserCatalogue>().mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishRefresh = resolve;
				})
		);

		renderView();
		await screen.findByRole('row', { name: /Outrun/ });

		fireEvent.click(screen.getByRole('button', { name: 'Re-check via Web API' }));
		fireEvent.click(screen.getByRole('button', { name: 'Reload Mods Browser catalogue' }));

		finishReload(makeCatalogue([renamed, crossCorp]));
		await screen.findByRole('row', { name: /Outrun Reloaded/ });

		finishRefresh({ catalogue: makeCatalogue([stale, crossCorp]), message: 'stale refresh', mode: 'web-api', status: 'updated' });
		await waitFor(() => expect(screen.queryByRole('row', { name: /Outrun Stale/ })).not.toBeInTheDocument());
		expect(screen.getByRole('row', { name: /Outrun Reloaded/ })).toBeInTheDocument();
	});

	it('reflects subscription changes published from Collections without a reload', async () => {
		let publishMetadataUpdate: ((uid: string, update: { subscribed?: boolean }) => void) | undefined;
		window.electron.onModMetadataUpdate = vi.fn<typeof window.electron.onModMetadataUpdate>().mockImplementation((callback) => {
			publishMetadataUpdate = callback as (uid: string, update: { subscribed?: boolean }) => void;
			return () => undefined;
		});
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([crossCorp, outrun]));

		renderView();
		await screen.findByRole('heading', { name: 'CrossCorp GSO' });
		expect(inspector().getByRole('button', { name: 'Unsubscribe' })).toBeInTheDocument();

		act(() => {
			publishMetadataUpdate?.('workshop:2087949431', { subscribed: false });
		});

		await waitFor(() => expect(inspector().getByRole('button', { name: 'Subscribe' })).toBeInTheDocument());
		expect(inspector().queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
	});

	it('does not let an in-flight catalogue load overwrite a newer metadata push', async () => {
		let publishMetadataUpdate: ((uid: string, update: { subscribed?: boolean }) => void) | undefined;
		window.electron.onModMetadataUpdate = vi.fn<typeof window.electron.onModMetadataUpdate>().mockImplementation((callback) => {
			publishMetadataUpdate = callback as (uid: string, update: { subscribed?: boolean }) => void;
			return () => undefined;
		});
		let finishReload!: (catalogue: ModsBrowserCatalogue) => void;
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValueOnce(makeCatalogue([crossCorp, outrun]))
			.mockImplementationOnce(
				() =>
					new Promise<ModsBrowserCatalogue>((resolve) => {
						finishReload = resolve;
					})
			);

		renderView();
		await screen.findByRole('heading', { name: 'CrossCorp GSO' });
		expect(inspector().getByRole('button', { name: 'Unsubscribe' })).toBeInTheDocument();

		fireEvent.click(screen.getByRole('button', { name: 'Reload Mods Browser catalogue' }));
		act(() => {
			publishMetadataUpdate?.('workshop:2087949431', { subscribed: false });
		});
		expect(inspector().getByRole('button', { name: 'Subscribe' })).toBeInTheDocument();

		// The in-flight reload resolves afterwards with the pre-push state.
		await act(async () => {
			finishReload(makeCatalogue([crossCorp, outrun]));
		});

		expect(inspector().getByRole('button', { name: 'Subscribe' })).toBeInTheDocument();
		expect(inspector().queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
	});

	it('offers Subscribe for an installed item that is no longer subscribed', async () => {
		const installedUnsubscribed = makeItem({ installed: true, subscribed: false, title: 'Lingering Install', workshopId: '4000000007' });
		window.electron.getModsBrowserCatalogue = vi
			.fn<typeof window.electron.getModsBrowserCatalogue>()
			.mockResolvedValue(makeCatalogue([installedUnsubscribed]));

		renderView();
		await screen.findByRole('heading', { name: 'Lingering Install' });

		expect(inspector().getByText(/Installed/)).toBeInTheDocument();
		expect(inspector().getByRole('button', { name: 'Subscribe' })).toBeInTheDocument();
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
