import { Effect } from 'effect';
import { Edit3, Folder, Plus, X } from 'lucide-react';
import type { AppState } from 'model';
import { AppConfigKeys, LogLevel, SettingsViewModalType } from 'model';
import {
	type AriaAttributes,
	Children,
	cloneElement,
	isValidElement,
	memo,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useRef,
	useState
} from 'react';
import api from 'renderer/Api';
import {
	DesktopButton,
	DesktopInlineControls,
	DesktopInput,
	DesktopDialog as SettingsDialog,
	DesktopSelect as SettingsSelect,
	DesktopSwitch as SettingsSwitch
} from 'renderer/components/DesktopControls';
import { useNotifications } from 'renderer/hooks/collections/useNotifications';
import { useSettingsForm } from 'renderer/hooks/useSettingsForm';
import { type RendererElectron, runRenderer } from 'renderer/runtime';
import { APP_LOG_LEVEL_OPTIONS, getSettingsFormErrors, NLOG_LEVEL_OPTIONS } from 'renderer/settings-validation';
import { formatErrorMessage } from 'renderer/util/error-message';
import { validateSettingsPath } from 'renderer/util/Validation';
import { DEFAULT_WORKSHOP_ID } from 'shared/app-config-defaults';

type SettingsViewAppState = Pick<AppState, 'config' | 'configErrors' | 'madeConfigEdits' | 'savingConfig' | 'updateState'>;

interface SettingsViewProps {
	appState: SettingsViewAppState;
}

type SettingsConfigErrors = Record<string, string>;

const MAX_WORKSHOP_ID_DIGITS = 20;
const EMPTY_CONFIG_ERRORS: SettingsConfigErrors = {};

interface SettingsFieldProps {
	id: string;
	label: string;
	required?: boolean;
	error?: string;
	extra?: ReactNode;
	tooltip?: string;
	children: ReactNode;
}

interface SettingsFieldControlProps extends AriaAttributes {
	children?: ReactNode;
	className?: string;
	id?: string;
}

function formatLogLevelLabel(level: string) {
	return level.toUpperCase();
}

function parseWorkshopIDInput(value: string) {
	const digits = value.replace(/[^\d]/g, '').slice(0, MAX_WORKSHOP_ID_DIGITS);
	if (!digits) {
		return DEFAULT_WORKSHOP_ID;
	}
	const workshopID = BigInt(digits);
	return workshopID > 0n ? workshopID : DEFAULT_WORKSHOP_ID;
}

function joinFieldClassNames(...classNames: Array<string | false | undefined>) {
	return classNames.filter(Boolean).join(' ');
}

const getSettingsPathError = Effect.fnUntraced(function* (
	field: AppConfigKeys,
	value: string | undefined
): Effect.fn.Return<string | undefined, unknown, RendererElectron> {
	if (!value || value.length === 0) {
		if (field === AppConfigKeys.LOCAL_DIR || field === AppConfigKeys.LOGS_DIR) {
			return undefined;
		}
		return 'Path is required';
	}

	return yield* validateSettingsPath(field, value);
});

function mergeAriaDescribedBy(currentValue: AriaAttributes['aria-describedby'], nextValue: string | undefined) {
	const current = typeof currentValue === 'string' ? currentValue.trim() : '';
	const next = nextValue?.trim() ?? '';
	return [current, next].filter(Boolean).join(' ') || undefined;
}

function enhanceSettingsFieldChildren(
	children: ReactNode,
	fieldId: string,
	describedBy: string | undefined,
	invalid: boolean,
	required: boolean
): ReactNode {
	if (!describedBy && !invalid && !required) {
		return children;
	}

	return Children.map(children, (child) => {
		if (!isValidElement<SettingsFieldControlProps>(child)) {
			return child;
		}

		const childChildren = child.props.children;
		const nextChildren =
			childChildren === undefined ? undefined : enhanceSettingsFieldChildren(childChildren, fieldId, describedBy, invalid, required);
		const nextProps: SettingsFieldControlProps = {};

		if (nextChildren !== childChildren) {
			nextProps.children = nextChildren;
		}

		if (child.props.id === fieldId) {
			if (describedBy) {
				nextProps['aria-describedby'] = mergeAriaDescribedBy(child.props['aria-describedby'], describedBy);
			}
			if (invalid) {
				nextProps['aria-invalid'] = true;
				nextProps.className = joinFieldClassNames(child.props.className, 'border-error focus:border-error');
			}
			if (required) {
				nextProps['aria-required'] = true;
			}
		}

		return Object.keys(nextProps).length > 0 ? cloneElement(child, nextProps) : child;
	});
}

function SettingsField({ id, label, required, error, extra, tooltip, children }: SettingsFieldProps) {
	const helpId = `${id}-help`;
	const errorId = `${id}-error`;
	const describedBy = [extra ? helpId : undefined, error ? errorId : undefined].filter(Boolean).join(' ') || undefined;
	const enhancedChildren = enhanceSettingsFieldChildren(children, id, describedBy, !!error, !!required);

	return (
		<div className="SettingsField mb-4 grid w-full grid-cols-[minmax(10rem,0.42fr)_minmax(0,0.58fr)] items-start gap-x-4 gap-y-2 last:mb-0 max-[1199px]:grid-cols-1">
			<label
				className="min-h-control whitespace-normal pt-2 text-body leading-[var(--app-leading-ui)] text-text"
				htmlFor={id}
				title={tooltip}
			>
				{required ? (
					<>
						<span aria-hidden="true" className="mr-1 text-error">
							*
						</span>
						<span className="sr-only">Required. </span>
					</>
				) : null}
				{label}
			</label>
			<div className="flex min-w-0 flex-col gap-1.5">
				{enhancedChildren}
				{extra ? (
					<div className="text-caption leading-[var(--app-leading-ui)] text-text-muted" id={helpId}>
						{extra}
					</div>
				) : null}
				{error ? (
					<div className="text-caption font-[650] leading-[var(--app-leading-ui)] text-error" id={errorId} role="alert">
						{error}
					</div>
				) : null}
			</div>
		</div>
	);
}

type SettingsFormState = ReturnType<typeof useSettingsForm>;
type SettingsPathTarget = AppConfigKeys.LOCAL_DIR | AppConfigKeys.LOGS_DIR | AppConfigKeys.GAME_EXEC;
type OpenSettingsNotification = ReturnType<typeof useNotifications>['openNotification'];

function useLoggingOverridesAutoOpen(editingLogConfigCount: number, setLoggingOverridesOpen: (open: boolean) => void) {
	const [previousEditingLogConfigCount, setPreviousEditingLogConfigCount] = useState(0);
	if (editingLogConfigCount !== previousEditingLogConfigCount) {
		setPreviousEditingLogConfigCount(editingLogConfigCount);
		if (editingLogConfigCount > 0) {
			setLoggingOverridesOpen(true);
		}
	}
}

function useSettingsModalFocus(
	modalType: SettingsViewModalType,
	loggerIdInputRef: RefObject<HTMLInputElement | null>,
	workshopIdInputRef: RefObject<HTMLInputElement | null>
) {
	useEffect(() => {
		if (modalType === SettingsViewModalType.LOG_EDIT) {
			window.requestAnimationFrame(() => {
				loggerIdInputRef.current?.focus();
				loggerIdInputRef.current?.select();
			});
		} else if (modalType === SettingsViewModalType.WORKSHOP_ID_EDIT) {
			window.requestAnimationFrame(() => {
				workshopIdInputRef.current?.focus();
				workshopIdInputRef.current?.select();
			});
		}
	}, [loggerIdInputRef, modalType, workshopIdInputRef]);
}

function useSettingsConfigErrors(appConfigErrors: SettingsViewAppState['configErrors'], updateState: SettingsViewAppState['updateState']) {
	const configErrors = appConfigErrors || EMPTY_CONFIG_ERRORS;

	const commitConfigErrors = useCallback(
		(nextErrors: SettingsConfigErrors) => {
			updateState({ configErrors: nextErrors });
		},
		[updateState]
	);

	const updateConfigErrors = useCallback(
		(field: string, error?: string) => {
			const currentError = configErrors?.[field];
			if (currentError === error) {
				return;
			}

			const nextErrors = { ...configErrors };
			if (error) {
				nextErrors[field] = error;
			} else {
				delete nextErrors[field];
			}
			commitConfigErrors(nextErrors);
		},
		[commitConfigErrors, configErrors]
	);

	const clearLoggingOverrideErrors = useCallback(() => {
		const nextErrors = { ...configErrors };
		let changed = false;
		for (const field of Object.keys(nextErrors)) {
			if (field.startsWith('editingLogConfig.')) {
				delete nextErrors[field];
				changed = true;
			}
		}
		if (changed) {
			commitConfigErrors(nextErrors);
		}
	}, [commitConfigErrors, configErrors]);

	return { clearLoggingOverrideErrors, commitConfigErrors, configErrors, updateConfigErrors };
}

function useSettingsFileValidation(updateConfigErrors: (field: string, error?: string) => void) {
	const validateFile = useCallback(
		async (field: AppConfigKeys, value: string) => {
			try {
				const error = await runRenderer(getSettingsPathError(field, value));
				if (error) {
					updateConfigErrors(field, error);
					throw new Error(error);
				}

				updateConfigErrors(field);
			} catch (error) {
				const message = formatErrorMessage(error);
				updateConfigErrors(field, message);
				throw new Error(message, { cause: error });
			}
		},
		[updateConfigErrors]
	);

	return validateFile;
}

function useSettingsValidationBeforeSave({
	commitConfigErrors,
	editingConfig,
	isLinux
}: {
	commitConfigErrors: (nextErrors: SettingsConfigErrors) => void;
	editingConfig: SettingsFormState['editingConfig'];
	isLinux: boolean;
}) {
	const validateSettingsBeforeSave = useCallback(async () => {
		const nextErrors: SettingsConfigErrors = {};
		const [localDirError, logsDirError, gameExecError] = await runRenderer(
			Effect.all(
				[
					getSettingsPathError(AppConfigKeys.LOCAL_DIR, editingConfig.localDir),
					getSettingsPathError(AppConfigKeys.LOGS_DIR, editingConfig.logsDir),
					isLinux ? Effect.void : getSettingsPathError(AppConfigKeys.GAME_EXEC, editingConfig.gameExec)
				],
				{ concurrency: 3 }
			)
		);
		if (localDirError) {
			nextErrors[AppConfigKeys.LOCAL_DIR] = localDirError;
		}
		if (logsDirError) {
			nextErrors[AppConfigKeys.LOGS_DIR] = logsDirError;
		}
		if (gameExecError) {
			nextErrors[AppConfigKeys.GAME_EXEC] = gameExecError;
		}

		Object.assign(nextErrors, getSettingsFormErrors(editingConfig));

		commitConfigErrors(nextErrors);
		return Object.keys(nextErrors).length === 0;
	}, [commitConfigErrors, editingConfig, isLinux]);

	return validateSettingsBeforeSave;
}

function useSettingsPathSelection({
	openNotification,
	selectPath,
	validateFile
}: {
	openNotification: OpenSettingsNotification;
	selectPath: SettingsFormState['selectPath'];
	validateFile: (field: AppConfigKeys, value: string) => Promise<void>;
}) {
	const handleSelectPath = useCallback(
		async (target: SettingsPathTarget, directory: boolean, title: string) => {
			try {
				const selectedPath = await selectPath(target, directory, title);
				if (!selectedPath) {
					return;
				}

				void validateFile(target, selectedPath).catch(() => undefined);
			} catch (error) {
				openNotification(
					{
						message: 'Could not open the file picker',
						description: formatErrorMessage(error),
						placement: 'bottomLeft',
						duration: null
					},
					'error'
				);
			}
		},
		[openNotification, selectPath, validateFile]
	);

	return handleSelectPath;
}

function useSettingsSaveHandler({
	openNotification,
	saveChanges,
	validateSettingsBeforeSave
}: {
	openNotification: OpenSettingsNotification;
	saveChanges: SettingsFormState['saveChanges'];
	validateSettingsBeforeSave: () => Promise<boolean>;
}) {
	const handleSaveChanges = useCallback(async () => {
		const valid = await validateSettingsBeforeSave();
		if (!valid) {
			openNotification(
				{
					message: 'Could not save settings',
					description: 'Fix the highlighted settings first.',
					placement: 'bottomLeft',
					duration: 3
				},
				'error'
			);
			return;
		}

		const result = await saveChanges();
		if (result.ok) {
			openNotification(
				{
					message: 'Settings saved',
					description: result.reloadRequired
						? 'Mod data will refresh using the updated paths and manager settings.'
						: 'Your changes are available now.',
					placement: 'bottomLeft',
					duration: 2
				},
				'success'
			);
			return;
		}

		openNotification(
			{
				message: 'Could not save settings',
				description: result.message,
				placement: 'bottomLeft',
				duration: null
			},
			'error'
		);
	}, [openNotification, saveChanges, validateSettingsBeforeSave]);

	return handleSaveChanges;
}

function useSettingsSaveShortcut({
	handleSaveChanges,
	madeConfigEdits,
	modalType,
	savingConfig
}: {
	handleSaveChanges: () => Promise<void>;
	madeConfigEdits: boolean | undefined;
	modalType: SettingsViewModalType;
	savingConfig: boolean | undefined;
}) {
	useEffect(() => {
		const handleKeyDown = (event: globalThis.KeyboardEvent) => {
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
				event.preventDefault();
				if (modalType === SettingsViewModalType.NONE && madeConfigEdits && !savingConfig) {
					void handleSaveChanges();
				}
			}
		};

		window.addEventListener('keydown', handleKeyDown);
		return () => {
			window.removeEventListener('keydown', handleKeyDown);
		};
	}, [handleSaveChanges, madeConfigEdits, modalType, savingConfig]);
}

function useSettingsViewController({ appState }: SettingsViewProps) {
	const { config, configErrors: appConfigErrors, madeConfigEdits, savingConfig, updateState } = appState;
	const isLinux = api.platform === 'linux';
	const { openNotification } = useNotifications();
	const [loggingOverridesOpen, setLoggingOverridesOpen] = useState(false);
	const loggerIdInputRef = useRef<HTMLInputElement>(null);
	const workshopIdInputRef = useRef<HTMLInputElement>(null);
	const { clearLoggingOverrideErrors, commitConfigErrors, configErrors, updateConfigErrors } = useSettingsConfigErrors(
		appConfigErrors,
		updateState
	);
	const settingsForm = useSettingsForm(appState);
	const { editingConfig, modalType, saveChanges, selectPath } = settingsForm;

	useLoggingOverridesAutoOpen(editingConfig.editingLogConfig.length, setLoggingOverridesOpen);
	useSettingsModalFocus(modalType, loggerIdInputRef, workshopIdInputRef);

	const validateFile = useSettingsFileValidation(updateConfigErrors);
	const validateSettingsBeforeSave = useSettingsValidationBeforeSave({ commitConfigErrors, editingConfig, isLinux });
	const handleSelectPath = useSettingsPathSelection({ openNotification, selectPath, validateFile });
	const handleSaveChanges = useSettingsSaveHandler({ openNotification, saveChanges, validateSettingsBeforeSave });

	useSettingsSaveShortcut({ handleSaveChanges, madeConfigEdits, modalType, savingConfig });

	return {
		...settingsForm,
		appState,
		clearLoggingOverrideErrors,
		config,
		configErrors,
		handleSaveChanges,
		handleSelectPath,
		isLinux,
		loggerIdInputRef,
		loggingOverridesOpen,
		madeConfigEdits,
		savingConfig,
		setLoggingOverridesOpen,
		updateConfigErrors,
		validateFile,
		workshopIdInputRef
	};
}

type SettingsViewController = ReturnType<typeof useSettingsViewController>;

interface SettingsControllerProps {
	controller: SettingsViewController;
}

function LoggerIdModal({ controller }: SettingsControllerProps) {
	const { editingContext, editingContextIndex, modalType } = controller;
	if (modalType !== SettingsViewModalType.LOG_EDIT || !editingContext) {
		return null;
	}

	return (
		<SettingsDialog
			key="logger-name-modal"
			title="Edit Logger ID"
			open
			onCancel={() => {
				controller.closeModal({ restoreSnapshot: true });
			}}
			footer={
				<>
					<DesktopButton
						key="cancel-settings"
						onClick={() => {
							controller.closeModal({ restoreSnapshot: true });
						}}
					>
						Cancel
					</DesktopButton>
					<DesktopButton
						key="save-settings"
						variant="primary"
						onClick={() => {
							controller.closeModal();
						}}
					>
						Done
					</DesktopButton>
				</>
			}
		>
			<div className="LoggerNameForm flex min-w-0 flex-col gap-3">
				<SettingsField
					id="logger-id"
					label="Logger ID"
					error={controller.configErrors?.[`editingLogConfig.${editingContextIndex}.loggerID`]}
				>
					<DesktopInput
						id="logger-id"
						ref={controller.loggerIdInputRef}
						value={editingContext.loggerID}
						onKeyDown={(event) => {
							if (event.key === 'Enter') {
								event.preventDefault();
								controller.closeModal();
							}
						}}
						onChange={(event) => {
							if (editingContextIndex === undefined) {
								return;
							}

							controller.updateLogConfig(editingContextIndex, {
								loggerID: event.target.value
							});
							controller.clearLoggingOverrideErrors();
						}}
					/>
				</SettingsField>
			</div>
		</SettingsDialog>
	);
}

function WorkshopIdModal({ controller }: SettingsControllerProps) {
	const { editingConfig, modalType } = controller;
	if (modalType !== SettingsViewModalType.WORKSHOP_ID_EDIT) {
		return null;
	}

	return (
		<SettingsDialog
			key="workshop-id-modal"
			title="Select Mod Manager Workshop Item"
			open
			onCancel={() => {
				controller.closeModal({ restoreSnapshot: true });
			}}
			footer={
				<>
					<DesktopButton
						variant="primary"
						key="no-changes"
						onClick={() => {
							controller.setField(AppConfigKeys.MANAGER_ID, controller.config.workshopID);
							controller.closeModal();
						}}
					>
						Keep Current Manager
					</DesktopButton>
					<DesktopButton
						key="cancel-edit"
						onClick={() => {
							controller.closeModal({ restoreSnapshot: true });
						}}
					>
						Cancel
					</DesktopButton>
					<DesktopButton
						key="save-settings"
						variant="primary"
						onClick={() => {
							controller.closeModal();
						}}
					>
						Save Manager ID
					</DesktopButton>
				</>
			}
		>
			<div className="WorkshopIDForm flex min-w-0 flex-col gap-3">
				<SettingsField id="workshop-id" label="Workshop item ID" required>
					<DesktopInput
						id="workshop-id"
						ref={controller.workshopIdInputRef}
						inputMode="numeric"
						maxLength={MAX_WORKSHOP_ID_DIGITS}
						pattern="[0-9]*"
						value={editingConfig.workshopID.toString()}
						onKeyDown={(event) => {
							if (event.key === 'Enter') {
								event.preventDefault();
								controller.closeModal();
							}
						}}
						onChange={(event) => {
							controller.setField(AppConfigKeys.MANAGER_ID, parseWorkshopIDInput(event.target.value));
						}}
					/>
				</SettingsField>
			</div>
		</SettingsDialog>
	);
}

interface SettingsPathFieldProps {
	blurValue: string;
	browseLabel: string;
	controller: SettingsViewController;
	directory: boolean;
	extra: string;
	field: SettingsPathTarget;
	id: string;
	label: string;
	required?: boolean;
	selectTitle: string;
	selectingLabel: string;
	tooltip?: string;
	value: string;
}

function SettingsPathField(props: SettingsPathFieldProps) {
	const { handleSelectPath, selectingDirectory, selectingPathTarget, setField, updateConfigErrors, validateFile } = props.controller;
	const error = props.controller.configErrors?.[props.field];

	return (
		<SettingsField id={props.id} label={props.label} required={props.required} error={error} extra={props.extra} tooltip={props.tooltip}>
			<DesktopInlineControls>
				<DesktopInput
					id={props.id}
					disabled={selectingDirectory}
					value={props.value}
					onBlur={() => {
						void validateFile(props.field, props.blurValue).catch(() => undefined);
					}}
					onChange={(event) => {
						setField(props.field, event.target.value);
						if (error) {
							updateConfigErrors(props.field);
						}
					}}
				/>
				<DesktopButton
					aria-label={selectingPathTarget === props.field ? props.selectingLabel : props.browseLabel}
					disabled={selectingDirectory && selectingPathTarget !== props.field}
					icon={<Folder size={16} />}
					loading={selectingPathTarget === props.field}
					onClick={() => {
						void handleSelectPath(props.field, props.directory, props.selectTitle);
					}}
				/>
			</DesktopInlineControls>
		</SettingsField>
	);
}

function LocalDirField({ controller }: SettingsControllerProps) {
	return (
		<SettingsPathField
			blurValue={controller.editingConfig.localDir || ''}
			browseLabel="Browse for the Local Mods directory"
			controller={controller}
			directory
			extra="Optional. Use this when developing or testing local mods."
			field={AppConfigKeys.LOCAL_DIR}
			id="localDir"
			label="Local Mods Folder"
			selectTitle="Select TerraTech LocalMods directory"
			selectingLabel="Selecting the Local Mods directory"
			tooltip="Optional. Use this only when you develop or test local mods."
			value={controller.editingConfig.localDir ?? ''}
		/>
	);
}

function GameExecField({ controller }: SettingsControllerProps) {
	if (controller.isLinux) {
		return (
			<SettingsField
				id="gameExec"
				label="TerraTech Executable"
				error={controller.configErrors?.gameExec}
				extra="Unused on Linux. TerraTech is launched through Steam."
			>
				<DesktopInput id="gameExec" disabled value="Launched through Steam on Linux" />
			</SettingsField>
		);
	}

	return (
		<SettingsPathField
			blurValue={controller.editingConfig.gameExec}
			browseLabel="Browse for the TerraTech executable"
			controller={controller}
			directory={false}
			extra="Required on Windows. Choose the TerraTech executable this app should launch."
			field={AppConfigKeys.GAME_EXEC}
			id="gameExec"
			label="TerraTech Executable"
			required
			selectTitle="Select TerraTech Executable"
			selectingLabel="Selecting the TerraTech executable"
			value={controller.editingConfig.gameExec ?? ''}
		/>
	);
}

function LogsDirField({ controller }: SettingsControllerProps) {
	return (
		<SettingsPathField
			blurValue={controller.editingConfig.logsDir}
			browseLabel="Browse for the logs directory"
			controller={controller}
			directory
			extra="Optional. Leave empty to use the default app data logs folder."
			field={AppConfigKeys.LOGS_DIR}
			id="logsDir"
			label="Logs Folder"
			selectTitle="Select directory for logs"
			selectingLabel="Selecting the logs directory"
			tooltip="Optional. Use this if you want TTSMM-EX to write logs somewhere other than the default app data folder."
			value={controller.editingConfig.logsDir ?? ''}
		/>
	);
}

function LaunchBehaviorFields({ controller }: SettingsControllerProps) {
	const { editingConfig, setField } = controller;

	return (
		<>
			<SettingsField id="closeOnLaunch" label="Close on Game Launch">
				<SettingsSwitch
					id="closeOnLaunch"
					aria-label="Close the app after launching TerraTech"
					checked={editingConfig.closeOnLaunch}
					onChange={(event) => {
						setField('closeOnLaunch', event.target.checked);
					}}
				/>
			</SettingsField>
			<SettingsField
				id="pureVanilla"
				label="Pure Vanilla"
				tooltip="Launch TerraTech without the integrated mod loader when no other mods are enabled."
			>
				<SettingsSwitch
					id="pureVanilla"
					aria-label="Launch TerraTech without the integrated mod loader when no other mods are enabled"
					checked={!!editingConfig.pureVanilla}
					onChange={(event) => {
						setField('pureVanilla', event.target.checked);
					}}
				/>
			</SettingsField>
			<SettingsField
				id="treatNuterraSteamBetaAsEquivalent"
				label="Match NuterraSteam and NuterraSteam Beta"
				tooltip="Treat NuterraSteam and NuterraSteam Beta as the same dependency target during collection validation."
			>
				<SettingsSwitch
					id="treatNuterraSteamBetaAsEquivalent"
					aria-label="Treat NuterraSteam and NuterraSteam Beta as equivalent"
					checked={editingConfig.treatNuterraSteamBetaAsEquivalent}
					onChange={(event) => {
						setField('treatNuterraSteamBetaAsEquivalent', event.target.checked);
					}}
				/>
			</SettingsField>
		</>
	);
}

function LogLevelField({ controller }: SettingsControllerProps) {
	const { editingConfig, setField } = controller;

	return (
		<SettingsField id="logLevel" label="App Log Level" tooltip="Controls how much this desktop app logs.">
			<SettingsSelect
				id="logLevel"
				aria-label="App logging level"
				value={editingConfig.logLevel || LogLevel.INFO}
				onChange={(event) => {
					const selectedLevel = APP_LOG_LEVEL_OPTIONS.find((level) => {
						const optionValue: string = level;
						return optionValue === event.target.value;
					});
					if (selectedLevel) {
						setField('logLevel', selectedLevel);
					}
				}}
			>
				{APP_LOG_LEVEL_OPTIONS.map((level) => (
					<option key={level} value={level}>
						{formatLogLevelLabel(level)}
					</option>
				))}
			</SettingsSelect>
		</SettingsField>
	);
}

function WorkshopIdField({ controller }: SettingsControllerProps) {
	const { editingConfig, openWorkshopIdModal } = controller;

	return (
		<SettingsField
			id="workshopID"
			label="Manager Workshop ID"
			required
			extra="Steam Workshop item ID for the manager package TTSMM-EX launches with."
			tooltip="The Steam Workshop item ID for the mod manager package this app should launch with."
		>
			<DesktopInlineControls>
				<DesktopInput
					id="workshopID"
					aria-label="Current mod manager workshop item ID"
					value={editingConfig.workshopID.toString()}
					disabled
				/>
				<DesktopButton
					aria-label="Edit the mod manager workshop item ID"
					icon={<Edit3 size={16} />}
					variant="primary"
					onClick={() => {
						openWorkshopIdModal();
					}}
				/>
			</DesktopInlineControls>
		</SettingsField>
	);
}

function MiscAppSettingsPanel({ controller }: SettingsControllerProps) {
	return (
		<div key="misc-app-settings" className="SettingsPanelWrap">
			<div className="SettingsPanel">
				<LocalDirField controller={controller} />
				<GameExecField controller={controller} />
				<LogsDirField controller={controller} />
				<LaunchBehaviorFields controller={controller} />
				<LogLevelField controller={controller} />
				<WorkshopIdField controller={controller} />
			</div>
		</div>
	);
}

interface LoggingOverrideRowProps {
	controller: SettingsViewController;
	field: SettingsViewController['logConfigFields'][number];
	index: number;
}

function LoggingOverrideRow({ controller, field, index }: LoggingOverrideRowProps) {
	const { clearLoggingOverrideErrors, configErrors, editingConfig, openLogEditModal, removeLogConfig, updateLogConfig } = controller;
	const logConfig = editingConfig.editingLogConfig[index] ?? field;
	const id = `editingLogConfig.${index}.loggerID`;

	return (
		<SettingsField id={id} label={`Override ${index + 1}`} error={configErrors?.[id]}>
			<div className="flex w-full flex-wrap gap-2">
				<SettingsSelect
					id={`${id}.level`}
					className="flex-[1_1_12rem]"
					aria-label={`Logging level for override ${index + 1}`}
					value={logConfig.level}
					onChange={(event) => {
						const selectedLevel = NLOG_LEVEL_OPTIONS.find((level) => {
							const optionValue: string = level;
							return optionValue === event.target.value;
						});
						if (selectedLevel) {
							updateLogConfig(index, {
								level: selectedLevel
							});
						}
					}}
				>
					{NLOG_LEVEL_OPTIONS.map((level) => (
						<option key={level} value={level}>
							{formatLogLevelLabel(level)}
						</option>
					))}
				</SettingsSelect>
				<DesktopInlineControls className="flex-[2_1_16rem] [&_.DesktopInput]:flex-auto">
					<DesktopInput id={id} value={logConfig.loggerID} disabled />
					<DesktopButton
						aria-label={`Edit logger override ${index + 1}`}
						icon={<Edit3 size={16} />}
						variant="primary"
						onClick={() => {
							openLogEditModal(index);
						}}
					/>
				</DesktopInlineControls>
				<DesktopButton
					aria-label={`Remove logger override ${index + 1}`}
					icon={<X size={16} />}
					danger
					variant="primary"
					onClick={() => {
						removeLogConfig(index);
						clearLoggingOverrideErrors();
					}}
				/>
			</div>
		</SettingsField>
	);
}

function LoggingOverridesSection({ controller }: SettingsControllerProps) {
	const { addLogConfig, clearLoggingOverrideErrors, logConfigFields, loggingOverridesOpen, setLoggingOverridesOpen } = controller;

	return (
		<details
			className="mt-0.5 border-t border-border pt-1"
			open={loggingOverridesOpen}
			onToggle={(event) => {
				setLoggingOverridesOpen(event.currentTarget.open);
			}}
		>
			<summary className="min-h-control cursor-pointer select-none py-2.25 font-[650] leading-tight text-text marker:text-text-muted focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--app-color-text-base)_78%,var(--app-color-primary)_22%)] focus-visible:ring-offset-2 focus-visible:ring-offset-background">
				Logging Overrides
			</summary>
			<div className="pt-3">
				{logConfigFields.map((field, index) => (
					<LoggingOverrideRow key={field.id} controller={controller} field={field} index={index} />
				))}
				<div className="flex justify-start">
					<DesktopButton
						icon={<Plus size={16} />}
						onClick={() => {
							addLogConfig();
							clearLoggingOverrideErrors();
						}}
						variant="primary"
					>
						Add Override
					</DesktopButton>
				</div>
			</div>
		</details>
	);
}

function AdditionalCommandsPanel({ controller }: SettingsControllerProps) {
	const { editingConfig, setField } = controller;

	return (
		<div key="additional-commands" className="SettingsPanelWrap">
			<div className="SettingsPanel">
				<SettingsField id="extraParams" label="Launch Arguments" extra="Passed to TerraTech when launching from TTSMM-EX.">
					<DesktopInput
						id="extraParams"
						value={editingConfig.extraParams ?? ''}
						onChange={(event) => {
							setField('extraParams', event.target.value);
						}}
					/>
				</SettingsField>
				<LoggingOverridesSection controller={controller} />
			</div>
		</div>
	);
}

function SettingsFormActions({ controller }: SettingsControllerProps) {
	const { cancelChanges, madeConfigEdits, savingConfig } = controller;

	return (
		<div className="SettingsActions">
			<span
				className={joinFieldClassNames('SettingsDirtyState', !madeConfigEdits && !savingConfig && 'text-text-muted')}
				aria-live="polite"
			>
				{savingConfig ? 'Saving settings...' : madeConfigEdits ? 'Unsaved changes' : 'No changes to save'}
			</span>
			<DesktopButton disabled={!madeConfigEdits || savingConfig} type="button" onClick={cancelChanges}>
				Reset Changes
			</DesktopButton>
			<DesktopButton loading={savingConfig} disabled={!madeConfigEdits || savingConfig} variant="primary" type="submit">
				Save Changes
			</DesktopButton>
		</div>
	);
}

function renderSettingsViewContent(controller: SettingsViewController) {
	const submitSettings = () => {
		void controller.handleSaveChanges();
	};

	return (
		<div className="SettingsView">
			<LoggerIdModal controller={controller} />
			<WorkshopIdModal controller={controller} />
			<main className="SettingsShell bg-background text-text">
				<div className="SettingsHeader">
					<h1 className="SettingsTitle">Settings</h1>
					<p className="SettingsIntro">Manage game paths, launch behavior, and logging for this TerraTech install.</p>
				</div>
				<form onSubmit={controller.form.handleSubmit(submitSettings, submitSettings)} autoComplete="off" className="SettingsForm">
					<div className="SettingsPanels">
						<MiscAppSettingsPanel controller={controller} />
						<AdditionalCommandsPanel controller={controller} />
					</div>
					<SettingsFormActions controller={controller} />
				</form>
			</main>
		</div>
	);
}

function SettingsViewComponent(props: SettingsViewProps) {
	return renderSettingsViewContent(useSettingsViewController(props));
}

export const SettingsView = memo(SettingsViewComponent);
