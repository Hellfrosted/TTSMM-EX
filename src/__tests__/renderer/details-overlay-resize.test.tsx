import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { HalfDetailsLayout } from '../../renderer/views/collection-details-layout';
import { DetailsOverlayResizeHandle } from '../../renderer/views/CollectionView';

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('details overlay resize', () => {
	it('does not persist a pending keyboard resize after reset', async () => {
		vi.useFakeTimers();
		const onReset = vi.fn<(layout: HalfDetailsLayout) => void>();
		const onResizeEnd = vi.fn<(layout: HalfDetailsLayout, size: number) => void>();
		render(
			<DetailsOverlayResizeHandle
				layout="side"
				minSize={100}
				maxSize={600}
				size={300}
				onReset={onReset}
				onResize={vi.fn<(layout: HalfDetailsLayout, size: number) => void>()}
				onResizeEnd={onResizeEnd}
			/>
		);
		const handle = screen.getByRole('separator', { name: 'Resize side details panel' });
		fireEvent.keyDown(handle, { key: 'ArrowLeft' });
		fireEvent.doubleClick(handle);
		await act(() => vi.advanceTimersByTime(200));
		expect(onReset).toHaveBeenCalledOnce();
		expect(onResizeEnd).not.toHaveBeenCalled();
	});

	it('does not persist an earlier keyboard resize after mouse resizing', async () => {
		vi.useFakeTimers();
		const onResizeEnd = vi.fn<(layout: HalfDetailsLayout, size: number) => void>();
		render(
			<DetailsOverlayResizeHandle
				layout="side"
				minSize={100}
				maxSize={600}
				size={300}
				onReset={vi.fn<(layout: HalfDetailsLayout) => void>()}
				onResize={vi.fn<(layout: HalfDetailsLayout, size: number) => void>()}
				onResizeEnd={onResizeEnd}
			/>
		);
		const handle = screen.getByRole('separator', { name: 'Resize side details panel' });
		fireEvent.keyDown(handle, { key: 'ArrowLeft' });
		fireEvent.mouseDown(handle, { clientX: 100 });
		fireEvent.mouseMove(window, { clientX: 80 });
		fireEvent.mouseUp(window);
		await act(() => vi.advanceTimersByTime(200));
		expect(onResizeEnd).toHaveBeenCalledTimes(1);
		expect(onResizeEnd).toHaveBeenCalledWith('side', 330);
	});
});
