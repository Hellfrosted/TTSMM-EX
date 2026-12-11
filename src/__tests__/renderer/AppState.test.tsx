import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it } from 'vite-plus/test';
import { AppStateProvider, useAppStateSelector } from '../../renderer/state/app-state';

function AppStateProbe() {
	const sidebarCollapsed = useAppStateSelector((state) => state.sidebarCollapsed);
	const launchingGame = useAppStateSelector((state) => state.launchingGame);
	const activeCollectionName = useAppStateSelector((state) => state.activeCollection?.name ?? 'none');
	const updateState = useAppStateSelector((state) => state.updateState);

	return (
		<div>
			<div data-testid="sidebar-collapsed">{String(sidebarCollapsed)}</div>
			<div data-testid="launching-game">{String(launchingGame)}</div>
			<div data-testid="active-collection">{activeCollectionName}</div>
			<button
				onClick={() => updateState({ activeCollection: { name: 'default', mods: [] }, launchingGame: true, sidebarCollapsed: false })}
				type="button"
			>
				Apply state update
			</button>
		</div>
	);
}

describe('app state provider', () => {
	it('merges updateState changes into the state consumers observe', () => {
		render(
			<AppStateProvider navigate={() => undefined}>
				<AppStateProbe />
			</AppStateProvider>
		);

		expect(screen.getByTestId('sidebar-collapsed')).toHaveTextContent('true');
		expect(screen.getByTestId('launching-game')).toHaveTextContent('false');
		expect(screen.getByTestId('active-collection')).toHaveTextContent('none');

		fireEvent.click(screen.getByRole('button', { name: 'Apply state update' }));

		expect(screen.getByTestId('sidebar-collapsed')).toHaveTextContent('false');
		expect(screen.getByTestId('launching-game')).toHaveTextContent('true');
		expect(screen.getByTestId('active-collection')).toHaveTextContent('default');
	});
});
