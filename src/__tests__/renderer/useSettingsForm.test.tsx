import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vite-plus/test';
import { AppConfigKeys, LogLevel, SettingsViewModalType } from '../../model';
import { DEFAULT_CONFIG } from '../../renderer/Constants';
import { useSettingsForm } from '../../renderer/hooks/useSettingsForm';
import { createAppState, createTestWrapper } from './test-utils';

describe('useSettingsForm', () => {
	it('keeps dirty field edits when config is republished externally', () => {
		const base = createAppState();
		const { result, rerender } = renderHook(({ state }) => useSettingsForm(state), {
			initialProps: { state: base },
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField(AppConfigKeys.GAME_EXEC, 'draft.exe');
		});
		expect(result.current.editingConfig.gameExec).toBe('draft.exe');

		// A table-settings write completing publishes a new config object;
		// untouched fields adopt it, the dirty draft field survives.
		rerender({
			state: {
				...base,
				config: { ...base.config, viewConfigs: { modsBrowser: { smallRows: true } } }
			}
		});

		expect(result.current.editingConfig.gameExec).toBe('draft.exe');
		expect(result.current.editingConfig.viewConfigs.modsBrowser?.smallRows).toBe(true);
	});

	it('releases the navigation guard when the settings form unmounts', () => {
		const appState = createAppState();
		const { result, unmount } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});
		act(() => result.current.setField(AppConfigKeys.GAME_EXEC, 'another.exe'));
		expect(appState.madeConfigEdits).toBe(true);
		unmount();
		expect(appState.madeConfigEdits).toBe(false);
		expect(appState.configErrors).toEqual({});
	});
	it('selects a settings path through the promise-based preload API', async () => {
		const appState = createAppState();
		vi.mocked(window.electron.selectPath).mockResolvedValueOnce('C:\\Games\\TerraTech\\LocalMods');

		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		await act(async () => {
			await result.current.selectPath(AppConfigKeys.LOCAL_DIR, true, 'Select TerraTech LocalMods directory');
		});

		expect(window.electron.selectPath).toHaveBeenCalledWith(true, 'Select TerraTech LocalMods directory');
		expect(result.current.editingConfig.localDir).toBe('C:\\Games\\TerraTech\\LocalMods');
	});

	it('resets settings edits back to the saved config', () => {
		const appState = createAppState({
			config: {
				...DEFAULT_CONFIG,
				localDir: 'C:\\TerraTech\\LocalMods',
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			}
		});
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField(AppConfigKeys.LOCAL_DIR, 'D:\\Temp\\LocalMods');
		});

		expect(appState.updateState).toHaveBeenCalledWith({ madeConfigEdits: true });
		expect(result.current.editingConfig.localDir).toBe('D:\\Temp\\LocalMods');

		act(() => {
			result.current.cancelChanges();
		});

		expect(result.current.editingConfig.localDir).toBe('C:\\TerraTech\\LocalMods');
		expect(result.current.modalType).toBe(SettingsViewModalType.NONE);
		expect(appState.updateState).toHaveBeenCalledWith({ madeConfigEdits: false });
	});

	it('clears config errors after saving settings changes', async () => {
		const appState = createAppState({
			config: {
				...DEFAULT_CONFIG,
				gameExec: 'C:\\Games\\TerraTech\\TerraTechWin64.exe',
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			},
			configErrors: {
				gameExec: 'old error'
			}
		});
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField(AppConfigKeys.GAME_EXEC, 'D:\\Steam\\steamapps\\common\\TerraTech\\TerraTechWin64.exe');
		});

		let saveResult;
		await act(async () => {
			saveResult = await result.current.saveChanges();
		});

		expect(window.electron.updateConfig).toHaveBeenCalledWith(
			expect.objectContaining({
				gameExec: 'D:\\Steam\\steamapps\\common\\TerraTech\\TerraTechWin64.exe'
			}),
			expect.objectContaining({ gameExec: 'C:\\Games\\TerraTech\\TerraTechWin64.exe' })
		);
		expect(saveResult).toEqual({
			ok: true,
			reloadRequired: false
		});
		expect(appState.configErrors).toEqual({});
	});

	it('clears dirty state after a successful save so a later edit is tracked cleanly', async () => {
		const appState = createAppState({
			config: {
				...DEFAULT_CONFIG,
				gameExec: 'C:\\Games\\TerraTech\\TerraTechWin64.exe',
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			}
		});
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField(AppConfigKeys.GAME_EXEC, 'D:\\Steam\\steamapps\\common\\TerraTech\\TerraTechWin64.exe');
		});
		expect(appState.madeConfigEdits).toBe(true);

		await act(async () => {
			await result.current.saveChanges();
		});
		expect(appState.madeConfigEdits).toBe(false);
		expect(result.current.editingConfig.gameExec).toBe('D:\\Steam\\steamapps\\common\\TerraTech\\TerraTechWin64.exe');

		act(() => {
			result.current.setField(AppConfigKeys.LOCAL_DIR, 'C:\\Mods');
		});
		expect(appState.madeConfigEdits).toBe(true);
		expect(result.current.editingConfig.gameExec).toBe('D:\\Steam\\steamapps\\common\\TerraTech\\TerraTechWin64.exe');
		expect(result.current.editingConfig.localDir).toBe('C:\\Mods');
	});

	it('marks mod data for reload when NuterraSteam compatibility changes', async () => {
		const appState = createAppState({
			loadingMods: false,
			forceReloadMods: false,
			config: {
				...DEFAULT_CONFIG,
				treatNuterraSteamBetaAsEquivalent: true,
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			}
		});
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField('treatNuterraSteamBetaAsEquivalent', false);
		});

		let saveResult;
		await act(async () => {
			saveResult = await result.current.saveChanges();
		});

		expect(saveResult).toEqual({
			ok: true,
			reloadRequired: true
		});
		expect(appState.loadingMods).toBe(true);
		expect(appState.forceReloadMods).toBe(true);
		expect(appState.config.treatNuterraSteamBetaAsEquivalent).toBe(false);
	});

	it('does not mark mods for reload when saving settings fails', async () => {
		const appState = createAppState({
			loadingMods: false,
			forceReloadMods: false,
			config: {
				...DEFAULT_CONFIG,
				localDir: 'C:\\TerraTech\\LocalMods',
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			}
		});
		vi.mocked(window.electron.updateConfig).mockResolvedValueOnce(null);
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField(AppConfigKeys.LOCAL_DIR, 'D:\\Other\\LocalMods');
		});

		let saveResult;
		await act(async () => {
			saveResult = await result.current.saveChanges();
		});

		expect(saveResult).toEqual({
			ok: false,
			message: 'Config write was rejected'
		});
		expect(appState.loadingMods).toBe(false);
		expect(appState.forceReloadMods).toBe(false);
		expect(appState.config.localDir).toBe('C:\\TerraTech\\LocalMods');
		expect(appState.madeConfigEdits).toBe(true);
	});

	it('formats structured settings save failures', async () => {
		const appState = createAppState({
			config: {
				...DEFAULT_CONFIG,
				localDir: 'C:\\TerraTech\\LocalMods',
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			}
		});
		vi.mocked(window.electron.updateConfig).mockRejectedValueOnce({ message: 'Disk denied' });
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField(AppConfigKeys.LOCAL_DIR, 'D:\\Other\\LocalMods');
		});

		let saveResult;
		await act(async () => {
			saveResult = await result.current.saveChanges();
		});

		expect(saveResult).toEqual({
			ok: false,
			message: 'Disk denied'
		});
		expect(appState.config.localDir).toBe('C:\\TerraTech\\LocalMods');
	});

	it('applies log level only after a successful save', async () => {
		const appState = createAppState({
			config: {
				...DEFAULT_CONFIG,
				logLevel: LogLevel.WARN,
				viewConfigs: {},
				ignoredValidationErrors: new Map(),
				userOverrides: new Map()
			}
		});
		const updateLogLevel = vi.fn<typeof window.electron.updateLogLevel>();
		window.electron.updateLogLevel = updateLogLevel;
		vi.mocked(window.electron.updateConfig)
			.mockResolvedValueOnce(null)
			.mockImplementationOnce(async (config) => config);
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.setField('logLevel', LogLevel.DEBUG);
		});

		expect(updateLogLevel).not.toHaveBeenCalled();

		await act(async () => {
			await result.current.saveChanges();
		});

		expect(updateLogLevel).not.toHaveBeenCalled();
		expect(appState.config.logLevel).toBe(LogLevel.WARN);

		await act(async () => {
			await result.current.saveChanges();
		});

		expect(updateLogLevel).toHaveBeenCalledWith(LogLevel.DEBUG);
		expect(appState.config.logLevel).toBe(LogLevel.DEBUG);
	});

	it('normalizes non-error browse failures into a user-safe error', async () => {
		const appState = createAppState();
		vi.mocked(window.electron.selectPath).mockRejectedValueOnce('exploded');

		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		await act(async () => {
			await expect(result.current.selectPath(AppConfigKeys.LOCAL_DIR, true, 'Select TerraTech LocalMods directory')).rejects.toThrow(
				'Failed to browse for a path'
			);
		});

		expect(result.current.selectingDirectory).toBe(false);
	});

	it('restores modal-scoped settings edits when a modal is cancelled', () => {
		const appState = createAppState();
		const { result } = renderHook(() => useSettingsForm(appState), {
			wrapper: createTestWrapper()
		});

		act(() => {
			result.current.openWorkshopIdModal();
			result.current.setField(AppConfigKeys.MANAGER_ID, BigInt(42));
		});

		expect(result.current.editingConfig.workshopID).toBe(BigInt(42));

		act(() => {
			result.current.closeModal({ restoreSnapshot: true });
		});

		expect(result.current.modalType).toBe(SettingsViewModalType.NONE);
		expect(result.current.editingConfig.workshopID).toBe(appState.config.workshopID);
	});
});
