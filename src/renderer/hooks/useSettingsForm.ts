import type { AppState } from 'model';
import { AppConfig, AppConfigKeys, NLogLevel, SettingsViewModalType } from 'model';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Path, PathValue } from 'react-hook-form';
import { useFieldArray, useForm, useFormState, useWatch } from 'react-hook-form';
import api from 'renderer/Api';
import { useWriteConfigMutation } from 'renderer/config-cache';
import { type EditingConfig, type LogConfig, settingsFormResolver } from 'renderer/settings-validation';
import { formatErrorMessage } from 'renderer/util/error-message';

function cloneEditingConfig(config: EditingConfig): EditingConfig {
	return {
		...config,
		editingLogConfig: config.editingLogConfig.map((logConfig) => ({
			...logConfig
		}))
	};
}

type SaveSettingsResult =
	| {
			ok: true;
			reloadRequired: boolean;
	  }
	| {
			ok: false;
			message: string;
	  };

type SettingsPathTarget = AppConfigKeys.LOCAL_DIR | AppConfigKeys.LOGS_DIR | AppConfigKeys.GAME_EXEC;

type SettingsFormUiState = {
	selectingDirectory: boolean;
	selectingPathTarget?: SettingsPathTarget;
	modalType: SettingsViewModalType;
	editingContextIndex?: number;
	modalSnapshot?: EditingConfig;
};

const defaultSettingsFormUiState: SettingsFormUiState = {
	selectingDirectory: false,
	modalType: SettingsViewModalType.NONE
};

function createEditingConfig(config: AppConfig): EditingConfig {
	const editingLogConfig = Object.entries(config.logParams || {}).map(([loggerID, level]) => ({
		loggerID,
		level
	}));

	return {
		...config,
		editingLogConfig
	};
}

function createLogParams(editingLogConfig: LogConfig[]) {
	if (editingLogConfig.length === 0) {
		return undefined;
	}

	return editingLogConfig.reduce<{ [loggerID: string]: NLogLevel }>((nextLogParams, logConfig) => {
		nextLogParams[logConfig.loggerID.trim()] = logConfig.level;
		return nextLogParams;
	}, {});
}

export function useSettingsForm(appState: Pick<AppState, 'config' | 'updateState'>) {
	const { config, updateState } = appState;
	const writeConfigMutation = useWriteConfigMutation();
	const form = useForm<EditingConfig>({
		defaultValues: createEditingConfig(config),
		mode: 'onSubmit',
		resolver: settingsFormResolver
	});
	const watchedEditingConfig = useWatch({ control: form.control });
	const {
		fields: logConfigFields,
		append: appendLogConfig,
		remove: removeLogConfigField
	} = useFieldArray({
		control: form.control,
		name: 'editingLogConfig'
	});
	const { isDirty } = useFormState({ control: form.control });
	const editingConfig = useMemo(() => {
		const baseEditingConfig = createEditingConfig(config);
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- useWatch returns DeepPartial<EditingConfig>; overlaying it on the full createEditingConfig defaults restores the required fields the partial may omit.
		return {
			...baseEditingConfig,
			...watchedEditingConfig,
			logParams: baseEditingConfig.logParams,
			editingLogConfig: (watchedEditingConfig.editingLogConfig ?? baseEditingConfig.editingLogConfig).map((logConfig, index) => ({
				loggerID: logConfig.loggerID ?? baseEditingConfig.editingLogConfig[index]?.loggerID ?? '',
				level: logConfig.level ?? baseEditingConfig.editingLogConfig[index]?.level ?? NLogLevel.ERROR
			}))
		} as EditingConfig;
	}, [config, watchedEditingConfig]);
	const [uiState, setUiState] = useState<SettingsFormUiState>(defaultSettingsFormUiState);
	const { selectingDirectory, selectingPathTarget, modalType, editingContextIndex, modalSnapshot } = uiState;

	useEffect(() => {
		// Adopt the newly published config for untouched fields while keeping
		// dirty edits: a slow table-settings write (or any other publisher)
		// must not discard an unsaved Settings draft when it completes.
		form.reset(createEditingConfig(config), { keepDirty: true, keepDirtyValues: true });
		// oxlint-disable-next-line react/set-state-in-effect -- resetting RHF + UI state on external config replacement is an external-store sync; deriving during render would call form.reset in render.
		setUiState(defaultSettingsFormUiState);
	}, [config, form]);

	useEffect(() => {
		updateState({ madeConfigEdits: isDirty });
	}, [isDirty, updateState]);

	useEffect(() => () => updateState({ madeConfigEdits: false, configErrors: {} }), [updateState]);

	const setField = useCallback(
		<K extends keyof EditingConfig>(field: K, value: EditingConfig[K]) => {
			const formField = field as Path<EditingConfig>;
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- RHF setValue is generic over the field path; K is already constrained to EditingConfig keys by the callback signature.
			form.setValue(formField, value as PathValue<EditingConfig, typeof formField>, {
				shouldDirty: true,
				shouldValidate: false
			});
		},
		[form]
	);

	const updateLogConfig = useCallback(
		(index: number, updates: Partial<LogConfig>) => {
			if (updates.loggerID !== undefined) {
				form.setValue(`editingLogConfig.${index}.loggerID`, updates.loggerID, {
					shouldDirty: true
				});
			}
			if (updates.level !== undefined) {
				form.setValue(`editingLogConfig.${index}.level`, updates.level, {
					shouldDirty: true
				});
			}
		},
		[form]
	);

	const addLogConfig = useCallback(() => {
		appendLogConfig({ loggerID: '', level: NLogLevel.ERROR });
		setUiState((current) => ({
			...current,
			modalType: SettingsViewModalType.NONE,
			editingContextIndex: undefined
		}));
	}, [appendLogConfig]);

	const removeLogConfig = useCallback(
		(index: number) => {
			removeLogConfigField(index);
			setUiState((current) => ({
				...current,
				modalType: SettingsViewModalType.NONE,
				editingContextIndex: undefined
			}));
		},
		[removeLogConfigField]
	);

	const selectPath = useCallback(
		async (target: SettingsPathTarget, directory: boolean, title: string) => {
			if (selectingDirectory) {
				return null;
			}

			setUiState((current) => ({
				...current,
				selectingDirectory: true,
				selectingPathTarget: target
			}));
			try {
				const selectedPath = await api.selectPath(directory, title);
				if (selectedPath) {
					form.setValue(target, selectedPath, {
						shouldDirty: true,
						shouldValidate: false
					});
				}
				return selectedPath;
			} catch (error) {
				api.logger.error(error);
				throw error instanceof Error ? error : new Error('Failed to browse for a path');
			} finally {
				setUiState((current) => ({
					...current,
					selectingDirectory: false,
					selectingPathTarget: undefined
				}));
			}
		},
		[form, selectingDirectory]
	);

	const saveChanges = useCallback(async (): Promise<SaveSettingsResult> => {
		const valid = await form.trigger();
		if (!valid) {
			return {
				ok: false,
				message: 'Fix highlighted settings first'
			};
		}

		const submittedEditingConfig = form.getValues();
		const { editingLogConfig, ...nextConfig } = submittedEditingConfig;
		const configToSave: AppConfig = {
			...nextConfig
		};
		delete configToSave.logParams;
		const nextLogParams = createLogParams(editingLogConfig);
		if (nextLogParams) {
			configToSave.logParams = nextLogParams;
		}

		const shouldReloadMods =
			config.localDir !== configToSave.localDir ||
			config.workshopID !== configToSave.workshopID ||
			config.treatNuterraSteamBetaAsEquivalent !== configToSave.treatNuterraSteamBetaAsEquivalent;
		const nextLogLevel = configToSave.logLevel;
		const shouldUpdateLogLevel = config.logLevel !== nextLogLevel && nextLogLevel !== undefined;

		updateState({ savingConfig: true });
		try {
			const persistedConfig = await writeConfigMutation.mutateAsync({
				nextConfig: configToSave,
				baseConfig: config
			});
			if (shouldUpdateLogLevel && persistedConfig.logLevel !== undefined) {
				api.updateLogLevel(persistedConfig.logLevel);
			}
			const nextState: {
				config: AppConfig;
				madeConfigEdits: boolean;
				configErrors: {};
				loadingMods?: boolean;
				forceReloadMods?: boolean;
			} = {
				config: persistedConfig,
				madeConfigEdits: false,
				configErrors: {}
			};
			if (shouldReloadMods) {
				nextState.loadingMods = true;
				nextState.forceReloadMods = true;
			}
			updateState({
				...nextState
			});
			// Clean reset: the republish effect above preserves dirty fields
			// (keepDirty), which would otherwise leave the form dirty against
			// the just-saved values and re-lock navigation with nothing to save.
			form.reset(createEditingConfig(persistedConfig));
			return {
				ok: true,
				reloadRequired: shouldReloadMods
			};
		} catch (error) {
			api.logger.error(error);
			return {
				ok: false,
				message: formatErrorMessage(error, 'Failed to save settings')
			};
		} finally {
			updateState({ savingConfig: false });
		}
	}, [config, form, updateState, writeConfigMutation]);

	const cancelChanges = useCallback(() => {
		form.reset(createEditingConfig(config));
		setUiState(defaultSettingsFormUiState);
		updateState({ madeConfigEdits: false, configErrors: {} });
	}, [config, form, updateState]);

	const closeModal = useCallback(
		(options?: { restoreSnapshot?: boolean }) => {
			if (options?.restoreSnapshot && modalSnapshot) {
				form.reset(cloneEditingConfig(modalSnapshot), {
					keepDefaultValues: true
				});
			}
			setUiState((current) => ({
				...current,
				modalType: SettingsViewModalType.NONE,
				editingContextIndex: undefined,
				modalSnapshot: undefined
			}));
		},
		[form, modalSnapshot]
	);

	return {
		form,
		logConfigFields,
		editingConfig,
		selectingDirectory,
		selectingPathTarget,
		modalType,
		editingContextIndex,
		editingContext: editingContextIndex !== undefined ? editingConfig.editingLogConfig[editingContextIndex] : undefined,
		setField,
		updateLogConfig,
		addLogConfig,
		removeLogConfig,
		selectPath,
		saveChanges,
		cancelChanges,
		openLogEditModal: (index: number) => {
			setUiState((current) => ({
				...current,
				modalSnapshot: cloneEditingConfig(editingConfig),
				modalType: SettingsViewModalType.LOG_EDIT,
				editingContextIndex: index
			}));
		},
		openWorkshopIdModal: () => {
			setUiState((current) => ({
				...current,
				modalSnapshot: cloneEditingConfig(editingConfig),
				modalType: SettingsViewModalType.WORKSHOP_ID_EDIT,
				editingContextIndex: undefined
			}));
		},
		closeModal
	};
}
