import {
	AppConfig,
	CollectionErrors,
	CollectionManagerModalType,
	CollectionViewType,
	createModManagerUid,
	getByUID,
	MainCollectionConfig,
	MainColumnTitles,
	ModData,
	NotificationProps
} from 'model';
import { InputHTMLAttributes, memo, ReactNode, useEffect, useMemo, useState } from 'react';
import { useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import api from 'renderer/Api';
import {
	createMainTableSettingsFormValues,
	type MainCollectionTableSettingsFormValues,
	type ModOverrideFormValues,
	mainCollectionTableSettingsResolver,
	modOverrideResolver,
	setMainTableSettingsColumnWidth,
	toMainCollectionConfig
} from 'renderer/collection-manager-form-validation';
import { getValidationIssueList } from 'renderer/collection-validation-run';
import { DesktopButton, DesktopDialog, DesktopInput, DesktopSwitch } from 'renderer/components/DesktopControls';
import { canSetMainColumnVisibility } from 'renderer/main-column-visibility';
import type { CollectionWorkspaceAppState } from 'renderer/state/app-state';
import { persistConfigChange } from 'renderer/util/config-write';
import { getResolvedMainColumnMinWidth } from 'shared/main-collection-view-config';

const VALIDATION_ISSUES_HEADING_ID = 'collection-validation-issues-heading';
const DEFAULT_MAIN_CONFIG: MainCollectionConfig = {};
const MODAL_COPY_STACK_CLASS_NAME = 'grid gap-3';
const MODAL_COPY_CLASS_NAME = 'm-0 max-w-[72ch] text-body leading-[var(--app-leading-body)] text-text';
type ValidationIssueSummaryList = ReturnType<typeof getValidationIssueList>;

function ValidationIssueList({ validationIssueSummaries }: { validationIssueSummaries: ValidationIssueSummaryList }) {
	if (validationIssueSummaries.length === 0) {
		return null;
	}

	return (
		<section className="mt-5 grid gap-2.5" aria-labelledby={VALIDATION_ISSUES_HEADING_ID} aria-live="polite">
			<h3 id={VALIDATION_ISSUES_HEADING_ID} className="m-0 text-body font-semibold leading-[var(--app-leading-ui)] text-text">
				Mods to review
			</h3>
			<div>
				<ul className="m-0 grid gap-2.5 p-0">
					{validationIssueSummaries.map((summary) => (
						<li key={summary.uid} className="grid gap-1 rounded-sm border border-border bg-surface-alt px-3 py-2.5">
							<strong className="block text-ui font-[650] leading-[var(--app-leading-ui)] text-text">{summary.label}</strong>
							<span className="block text-caption leading-[var(--app-leading-ui)] text-text-muted">UID: {summary.uid}</span>
							<ul className="m-0 grid gap-1 pl-4 text-ui leading-[var(--app-leading-ui)] text-text">
								{summary.issues.map((issue) => (
									<li key={`${summary.uid}-${issue}`}>{issue}</li>
								))}
							</ul>
						</li>
					))}
				</ul>
			</div>
		</section>
	);
}

interface CollectionManagerModalProps {
	appState: CollectionWorkspaceAppState;
	modalType: CollectionManagerModalType;
	launchGameWithErrors: boolean;
	currentView: CollectionViewType;
	collectionErrors?: CollectionErrors;
	launchAnyway: () => void;
	openNotification: (props: NotificationProps, type?: 'info' | 'error' | 'success' | 'warn') => void;
	closeModal: () => void;
	currentRecord?: ModData;
	deleteCollection: () => void;
}

interface CollectionDialogProps {
	children: ReactNode;
	footer?: ReactNode;
	onCancel: () => void;
	title: string;
	variant?: 'default' | 'settings' | 'validation';
	width?: number;
	wrapClassName?: string;
}

interface CollectionModalButtonProps {
	children: ReactNode;
	danger?: boolean;
	disabled?: boolean;
	loading?: boolean;
	onClick: () => void;
	variant?: 'default' | 'primary';
}

interface CollectionSwitchProps {
	'aria-label': string;
	checked: boolean;
	disabled?: boolean;
	onChange: (checked: boolean) => void;
}

interface CollectionNumberInputProps {
	'aria-label': string;
	min: number;
	onChange: (value?: number) => void;
	placeholder: string;
	step: number;
	value?: number;
}

function CollectionTextInput(props: InputHTMLAttributes<HTMLInputElement>) {
	return <DesktopInput {...props} />;
}

function CollectionDialog({ children, footer, onCancel, title, variant = 'default', width = 520, wrapClassName }: CollectionDialogProps) {
	const bodyClassName = [
		variant === 'validation' ? 'max-h-[calc(100vh-224px)]' : undefined,
		variant === 'settings' ? 'pb-3 pt-2.5' : undefined
	]
		.filter(Boolean)
		.join(' ');
	const panelClassName = [
		'max-h-[calc(100vh-48px)] max-w-[calc(100vw-32px)]',
		width >= 900 ? 'w-[min(920px,calc(100vw-32px))]' : width >= 760 ? 'w-[min(760px,calc(100vw-32px))]' : undefined
	]
		.filter(Boolean)
		.join(' ');

	return (
		<DesktopDialog
			open
			title={title}
			titleClassName="text-subheading font-bold"
			closeLabel="Close modal"
			onCancel={onCancel}
			overlayClassName={wrapClassName}
			panelClassName={panelClassName}
			panelStyle={{ width: `min(${width}px, calc(100vw - 32px))` }}
			bodyClassName={bodyClassName}
			footer={footer}
		>
			<div className="w-full min-w-0">{children}</div>
		</DesktopDialog>
	);
}

function CollectionModalButton({ children, danger, disabled, loading, onClick, variant = 'default' }: CollectionModalButtonProps) {
	return (
		<DesktopButton danger={danger} disabled={disabled} loading={loading} onClick={onClick} type="button" variant={variant}>
			{children}
		</DesktopButton>
	);
}

function CollectionSwitch({ checked, disabled, onChange, ...props }: CollectionSwitchProps) {
	return (
		<DesktopSwitch
			{...props}
			aria-checked={checked}
			className="m-0"
			checked={checked}
			disabled={disabled}
			onChange={(event) => {
				onChange(event.target.checked);
			}}
			role="switch"
			type="checkbox"
		/>
	);
}

function CollectionNumberInput({ min, onChange, placeholder, step, value, ...props }: CollectionNumberInputProps) {
	return (
		<DesktopInput
			{...props}
			min={min}
			onChange={(event) => {
				const nextValue = event.target.valueAsNumber;
				onChange(Number.isFinite(nextValue) ? nextValue : undefined);
			}}
			placeholder={placeholder}
			step={step}
			type="number"
			value={value ?? ''}
		/>
	);
}

function ValidationLaunchDialog({
	blocking,
	closeModal,
	launchAnyway,
	launchGameWithErrors,
	onReviewIssues,
	validationIssueSummaries
}: {
	blocking: boolean;
	closeModal: () => void;
	launchAnyway: () => void;
	launchGameWithErrors: boolean;
	onReviewIssues: () => void;
	validationIssueSummaries: ValidationIssueSummaryList;
}) {
	const affectedModCount = validationIssueSummaries.length;
	const affectedModCopy = affectedModCount === 1 ? '1 mod needs review.' : `${affectedModCount} mods need review.`;

	return (
		<CollectionDialog
			key={blocking ? 'error-modal' : 'warning-modal'}
			variant="validation"
			title={blocking ? 'Collection has blocking issues' : 'Collection has warnings'}
			width={760}
			onCancel={closeModal}
			footer={
				<>
					<CollectionModalButton variant="primary" disabled={launchGameWithErrors} onClick={onReviewIssues}>
						Review Issues
					</CollectionModalButton>
					<CollectionModalButton
						danger
						variant="primary"
						disabled={launchGameWithErrors}
						loading={launchGameWithErrors}
						onClick={launchAnyway}
					>
						{blocking ? 'Launch With Blocking Issues' : 'Launch With Warnings'}
					</CollectionModalButton>
				</>
			}
		>
			{blocking ? (
				<div className={MODAL_COPY_STACK_CLASS_NAME}>
					<p className={MODAL_COPY_CLASS_NAME}>
						Enabled mods have missing dependencies or conflicts that can stop TerraTech from loading this collection correctly.
					</p>
					<p className={MODAL_COPY_CLASS_NAME}>Launching anyway can cause missing content, startup failures, or damaged saves.</p>
					<p className={MODAL_COPY_CLASS_NAME}>
						Mods with the same Mod ID are mutually incompatible. TerraTech loads the first match it finds and ignores the others.
					</p>
					<p className="m-0 text-ui font-[650] leading-[var(--app-leading-ui)] text-error">{affectedModCopy}</p>
					<ValidationIssueList validationIssueSummaries={validationIssueSummaries} />
					<p className={MODAL_COPY_CLASS_NAME}>Review the affected mods before launching.</p>
				</div>
			) : (
				<div className={MODAL_COPY_STACK_CLASS_NAME}>
					<p className={MODAL_COPY_CLASS_NAME}>Some enabled mods could not be fully validated.</p>
					<p className={MODAL_COPY_CLASS_NAME}>
						This usually means a Workshop item is not subscribed, not installed yet, or still downloading from Steam.
					</p>
					<p className="m-0 text-ui font-[650] leading-[var(--app-leading-ui)] text-warning">{affectedModCopy}</p>
					<ValidationIssueList validationIssueSummaries={validationIssueSummaries} />
					<p className={MODAL_COPY_CLASS_NAME}>Launching is allowed, but review these mods if this collection needs to be stable.</p>
				</div>
			)}
		</CollectionDialog>
	);
}

function MainTableSettingsForm({
	mainConfigDraft,
	setColumnActive,
	setColumnWidth,
	setSmallRows
}: {
	mainConfigDraft: MainCollectionTableSettingsFormValues;
	setColumnActive: (id: MainColumnTitles, checked: boolean) => void;
	setColumnWidth: (id: MainColumnTitles, value?: number) => void;
	setSmallRows: (checked: boolean) => void;
}) {
	return (
		<form className="grid w-full max-w-full gap-3" noValidate>
			<div className="grid w-full grid-cols-[1fr_auto] items-center gap-4 max-[620px]:grid-cols-1 max-[620px]:items-start">
				<div className="flex min-w-0 items-center">
					<h3 className="m-0 text-body font-semibold leading-[var(--app-leading-ui)] text-text">Table layout</h3>
				</div>
				<div className="inline-flex min-w-0 items-center gap-2.5">
					<div className="min-w-0">
						<strong>Compact rows</strong>
					</div>
					<CollectionSwitch
						aria-label="Use extra-compact rows in the main collection table"
						checked={mainConfigDraft.smallRows}
						onChange={setSmallRows}
					/>
				</div>
			</div>
			<div className="grid w-full grid-cols-[repeat(2,minmax(260px,1fr))] gap-x-5 pb-0.5 max-[760px]:hidden" aria-hidden>
				{[0, 1].map((columnGroupIndex) => (
					<div
						className="[&>span]:font-[650] grid grid-cols-[minmax(0,1fr)_auto_minmax(136px,152px)] items-center gap-2 [&>span]:text-caption [&>span]:uppercase [&>span]:text-text-muted [&>span:nth-child(2)]:justify-self-start [&>span:nth-child(3)]:justify-self-start"
						key={columnGroupIndex}
					>
						<span>Column</span>
						<span>Show</span>
						<span>Saved width</span>
					</div>
				))}
			</div>
			<div className="grid w-full grid-cols-[repeat(2,minmax(260px,1fr))] gap-x-5 gap-y-2 max-[760px]:grid-cols-1">
				{Object.values(MainColumnTitles).map((id: MainColumnTitles) => {
					const columnActiveConfig = mainConfigDraft.columnActiveConfig || {};
					const isChecked = columnActiveConfig[id] === undefined ? true : columnActiveConfig[id];
					const cannotDisable = isChecked && !canSetMainColumnVisibility(id, false, columnActiveConfig);
					const minimumWidth = getResolvedMainColumnMinWidth(id);

					return (
						<div
							className="grid grid-cols-[minmax(0,1fr)_auto_minmax(136px,152px)] items-center gap-2 py-1 max-[520px]:grid-cols-[minmax(0,1fr)_auto] max-[520px]:gap-y-1"
							key={id}
						>
							<div className="flex min-w-0 flex-col gap-0.5">
								<strong>{id}</strong>
								{cannotDisable ? <span className="text-caption leading-[var(--app-leading-ui)]">Name or ID must stay visible.</span> : null}
							</div>
							<div className="flex min-h-11 w-13 items-center justify-start">
								<CollectionSwitch
									aria-label={`Show ${id} column`}
									checked={isChecked}
									disabled={cannotDisable}
									onChange={(checked: boolean) => {
										setColumnActive(id, checked);
									}}
								/>
							</div>
							<div className="w-full max-[520px]:col-span-2">
								<CollectionNumberInput
									aria-label={`Saved width for ${id} column`}
									min={minimumWidth}
									step={16}
									value={mainConfigDraft.columnWidthConfig?.[id]}
									placeholder={`Auto (${minimumWidth}px min)`}
									onChange={(value) => {
										setColumnWidth(id, typeof value === 'number' ? value : undefined);
									}}
								/>
							</div>
						</div>
					);
				})}
			</div>
		</form>
	);
}

function DeleteCollectionDialog({
	activeCollectionName,
	closeModal,
	deleteCollection,
	launchGameWithErrors
}: {
	activeCollectionName: string;
	closeModal: () => void;
	deleteCollection: () => void;
	launchGameWithErrors: boolean;
}) {
	return (
		<CollectionDialog
			key="warning-modal"
			title={`Delete "${activeCollectionName}"?`}
			onCancel={closeModal}
			footer={
				<>
					<CollectionModalButton variant="primary" disabled={launchGameWithErrors} onClick={closeModal}>
						Keep Collection
					</CollectionModalButton>
					<CollectionModalButton
						danger
						variant="primary"
						disabled={launchGameWithErrors}
						loading={launchGameWithErrors}
						onClick={() => {
							deleteCollection();
							closeModal();
						}}
					>
						Delete Collection
					</CollectionModalButton>
				</>
			}
		>
			<div className={MODAL_COPY_STACK_CLASS_NAME}>
				<p className={MODAL_COPY_CLASS_NAME}>Delete the saved collection from TTSMM-EX.</p>
				<p className={MODAL_COPY_CLASS_NAME}>Installed mods and Steam subscriptions stay unchanged.</p>
				<p className="m-0 text-ui font-[650] leading-[var(--app-leading-ui)] text-error">This cannot be undone.</p>
			</div>
		</CollectionDialog>
	);
}

function managerDisplayName(name: string | undefined) {
	return name || 'Unavailable';
}

function toBooleanColumnActiveConfig(columnActiveConfig: Record<string, unknown> | undefined) {
	const booleanColumnActiveConfig: Record<string, boolean> = {};
	for (const [columnTitle, isActive] of Object.entries(columnActiveConfig ?? {})) {
		if (typeof isActive === 'boolean') {
			booleanColumnActiveConfig[columnTitle] = isActive;
		}
	}
	return booleanColumnActiveConfig;
}

function createConfigWithMainTableSettings(config: AppConfig, values: MainCollectionTableSettingsFormValues) {
	const nextConfig = structuredClone(config);
	nextConfig.viewConfigs.main = toMainCollectionConfig(values, config.viewConfigs.main);
	return nextConfig;
}

function createConfigWithModOverride(config: AppConfig, recordUid: string, overrideIdValue: string) {
	const nextConfig = structuredClone(config);
	const nextOverride = nextConfig.userOverrides.get(recordUid) || {};
	const nextOverrideId = overrideIdValue.trim();
	if (nextOverrideId) {
		nextOverride.id = nextOverrideId;
		nextConfig.userOverrides.set(recordUid, nextOverride);
	} else {
		delete nextOverride.id;
		if (Object.keys(nextOverride).length === 0) {
			nextConfig.userOverrides.delete(recordUid);
		} else {
			nextConfig.userOverrides.set(recordUid, nextOverride);
		}
	}
	return nextConfig;
}

function useCollectionManagerConfigSaver({
	appState,
	openNotification
}: {
	appState: CollectionWorkspaceAppState;
	openNotification: CollectionManagerModalProps['openNotification'];
}) {
	const [savingConfig, setSavingConfig] = useState(false);

	const saveConfig = async (nextConfig: AppConfig, afterSave?: () => void) => {
		setSavingConfig(true);
		try {
			await persistConfigChange(nextConfig, (persistedConfig) => appState.updateState({ config: persistedConfig }), appState.config);
			afterSave?.();
		} catch (error) {
			api.logger.error(error);
			openNotification(
				{
					message: 'Failed to update config',
					placement: 'bottomLeft',
					duration: null
				},
				'error'
			);
		} finally {
			setSavingConfig(false);
		}
	};

	return { saveConfig, savingConfig };
}

function useCollectionManagerFormResets({
	currentRecord,
	mainViewConfig,
	modalType,
	overrideForm,
	tableSettingsForm
}: {
	currentRecord: ModData | undefined;
	mainViewConfig: AppConfig['viewConfigs']['main'];
	modalType: CollectionManagerModalType;
	overrideForm: UseFormReturn<ModOverrideFormValues>;
	tableSettingsForm: UseFormReturn<MainCollectionTableSettingsFormValues>;
}) {
	useEffect(() => {
		if (modalType === CollectionManagerModalType.VIEW_SETTINGS) {
			tableSettingsForm.reset(createMainTableSettingsFormValues(mainViewConfig));
		}
		if (modalType === CollectionManagerModalType.EDIT_OVERRIDES) {
			overrideForm.reset({ overrideId: currentRecord?.overrides?.id || '' });
		}
	}, [currentRecord, mainViewConfig, modalType, overrideForm, tableSettingsForm]);
}

function ModManagerDialog({
	closeModal,
	mods,
	workshopID
}: {
	closeModal: () => void;
	mods: CollectionWorkspaceAppState['mods'];
	workshopID: AppConfig['workshopID'];
}) {
	const managerData = getByUID(mods, createModManagerUid(workshopID));

	return (
		<CollectionDialog
			key="manager-warning-modal"
			title="Mod manager must stay enabled"
			onCancel={closeModal}
			footer={
				<CollectionModalButton variant="primary" onClick={closeModal}>
					OK
				</CollectionModalButton>
			}
		>
			<div className={MODAL_COPY_STACK_CLASS_NAME}>
				<p className={MODAL_COPY_CLASS_NAME}>TTSMM-EX needs one mod manager package enabled so TerraTech can load managed mods reliably.</p>
				<p className={MODAL_COPY_CLASS_NAME}>Current manager: {`${managerDisplayName(managerData?.name)} (${workshopID})`}.</p>
				<p className={MODAL_COPY_CLASS_NAME}>
					To switch managers, update the workshop item ID in Settings instead of disabling the current one here.
				</p>
			</div>
		</CollectionDialog>
	);
}

function TableSettingsDialog({
	closeModal,
	mainConfigDraft,
	savingConfig,
	setColumnActive,
	setColumnWidth,
	setSmallRows,
	submitTableSettings
}: {
	closeModal: () => void;
	mainConfigDraft: MainCollectionTableSettingsFormValues;
	savingConfig: boolean;
	setColumnActive: (id: MainColumnTitles, checked: boolean) => void;
	setColumnWidth: (id: MainColumnTitles, width?: number | null) => void;
	setSmallRows: (checked: boolean) => void;
	submitTableSettings: () => void;
}) {
	return (
		<CollectionDialog
			key="settings-modal"
			variant="settings"
			wrapClassName="p-6"
			title="Collection table settings"
			width={920}
			onCancel={closeModal}
			footer={
				<>
					<CollectionModalButton disabled={savingConfig} onClick={closeModal}>
						Cancel
					</CollectionModalButton>
					<CollectionModalButton loading={savingConfig} disabled={savingConfig} variant="primary" onClick={submitTableSettings}>
						Save Table Settings
					</CollectionModalButton>
				</>
			}
		>
			<MainTableSettingsForm
				mainConfigDraft={mainConfigDraft}
				setSmallRows={setSmallRows}
				setColumnActive={setColumnActive}
				setColumnWidth={setColumnWidth}
			/>
		</CollectionDialog>
	);
}

function EditOverridesDialog({
	closeModal,
	currentRecord,
	overrideForm,
	overrideFormDirty,
	overrideIdError,
	savingConfig,
	submitOverrideSettings
}: {
	closeModal: () => void;
	currentRecord: ModData;
	overrideForm: UseFormReturn<ModOverrideFormValues>;
	overrideFormDirty: boolean;
	overrideIdError: string | undefined;
	savingConfig: boolean;
	submitOverrideSettings: () => void;
}) {
	const overrideIdInputId = 'collection-override-id';
	const overrideIdHelpId = 'collection-override-id-help';
	const overrideIdErrorId = 'collection-override-id-error';
	const currentUserTagsInputId = 'collection-current-user-tags';
	const currentUserTagsHelpId = 'collection-current-user-tags-help';

	return (
		<CollectionDialog
			key="manager-override-modal"
			title={`Edit Overrides For ${currentRecord.name}`}
			width={620}
			onCancel={closeModal}
			footer={
				<>
					<CollectionModalButton disabled={savingConfig} onClick={closeModal}>
						Cancel
					</CollectionModalButton>
					<CollectionModalButton
						loading={savingConfig}
						disabled={savingConfig || !overrideFormDirty || !!overrideIdError}
						variant="primary"
						onClick={submitOverrideSettings}
					>
						Save Settings
					</CollectionModalButton>
				</>
			}
		>
			<form className="mt-1 grid gap-4" onSubmit={submitOverrideSettings} noValidate aria-busy={savingConfig}>
				<p className={MODAL_COPY_CLASS_NAME}>
					Override the mod ID when you need this entry to satisfy a specific dependency target without changing the original mod metadata.
				</p>
				<div className="grid grid-cols-2 gap-4 max-[620px]:grid-cols-1">
					<div className="h-full rounded-sm border border-border bg-surface-alt px-4.5 py-4">
						<label className="flex flex-col gap-2" htmlFor={overrideIdInputId}>
							<span className="font-[650] text-text">Override ID</span>
							<CollectionTextInput
								id={overrideIdInputId}
								className="aria-invalid:border-error"
								{...overrideForm.register('overrideId')}
								aria-describedby={overrideIdError ? `${overrideIdHelpId} ${overrideIdErrorId}` : overrideIdHelpId}
								aria-invalid={overrideIdError ? 'true' : 'false'}
								placeholder={currentRecord.id || 'DependencyTarget'}
							/>
						</label>
						<p id={overrideIdHelpId} className="mb-0 mt-2 text-caption leading-[var(--app-leading-ui)] text-text-muted">
							Leave blank to remove the override. Spaces at the start or end are not saved.
						</p>
						{overrideIdError ? (
							<p id={overrideIdErrorId} className="mb-0 mt-2 text-caption leading-[var(--app-leading-ui)] text-error" role="alert">
								{overrideIdError}
							</p>
						) : null}
					</div>
					<div className="h-full rounded-sm border border-border bg-surface-alt px-4.5 py-4">
						<label className="flex flex-col gap-2" htmlFor={currentUserTagsInputId}>
							<span className="font-[650] text-text">Current User Tags</span>
							<CollectionTextInput
								id={currentUserTagsInputId}
								aria-describedby={currentUserTagsHelpId}
								disabled
								value={currentRecord.overrides?.tags?.join(', ') || 'No user tags set'}
							/>
						</label>
						<p id={currentUserTagsHelpId} className="mb-0 mt-2 text-caption leading-[var(--app-leading-ui)] text-text-muted">
							User tags are shown here for reference and are managed from the mod details panel.
						</p>
					</div>
				</div>
			</form>
		</CollectionDialog>
	);
}

function useCollectionManagerController(props: CollectionManagerModalProps) {
	const { appState, collectionErrors, currentRecord, modalType, openNotification } = props;
	const { saveConfig, savingConfig } = useCollectionManagerConfigSaver({ appState, openNotification });
	const tableSettingsForm = useForm<MainCollectionTableSettingsFormValues>({
		defaultValues: createMainTableSettingsFormValues(DEFAULT_MAIN_CONFIG),
		mode: 'onChange',
		resolver: mainCollectionTableSettingsResolver
	});
	const overrideForm = useForm<ModOverrideFormValues>({
		defaultValues: { overrideId: '' },
		mode: 'onSubmit',
		resolver: modOverrideResolver
	});
	const watchedMainConfigDraft = useWatch({
		control: tableSettingsForm.control
	});
	const mainConfigDraft: MainCollectionTableSettingsFormValues = {
		smallRows: watchedMainConfigDraft.smallRows ?? false,
		columnActiveConfig: toBooleanColumnActiveConfig(watchedMainConfigDraft.columnActiveConfig),
		columnWidthConfig: { ...watchedMainConfigDraft.columnWidthConfig }
	};
	const activeCollectionName = appState.activeCollection?.name || 'this collection';

	useCollectionManagerFormResets({
		currentRecord,
		mainViewConfig: appState.config.viewConfigs.main,
		modalType,
		overrideForm,
		tableSettingsForm
	});

	const validationIssueSummaries = useMemo(
		() => getValidationIssueList(collectionErrors, appState.mods),
		[appState.mods, collectionErrors]
	);
	const overrideIdError = overrideForm.formState.errors.overrideId?.message;
	const overrideFormDirty = overrideForm.formState.isDirty;

	const setDraftColumnWidth = (columnId: MainColumnTitles, width?: number | null) => {
		tableSettingsForm.reset(setMainTableSettingsColumnWidth(tableSettingsForm.getValues(), columnId, width), { keepDefaultValues: true });
	};
	const setSmallRows = (checked: boolean) => {
		tableSettingsForm.setValue('smallRows', checked, {
			shouldDirty: true,
			shouldValidate: true
		});
	};
	const setColumnActive = (id: MainColumnTitles, checked: boolean) => {
		tableSettingsForm.setValue(`columnActiveConfig.${id}`, checked, {
			shouldDirty: true,
			shouldValidate: true
		});
	};

	return {
		...props,
		activeCollectionName,
		mainConfigDraft,
		overrideForm,
		overrideFormDirty,
		overrideIdError,
		saveConfig,
		savingConfig,
		setColumnActive,
		setColumnWidth: setDraftColumnWidth,
		setSmallRows,
		tableSettingsForm,
		validationIssueSummaries
	};
}

type CollectionManagerModalController = ReturnType<typeof useCollectionManagerController>;

function CollectionManagerModalView({ controller }: { controller: CollectionManagerModalController }) {
	const { modalType } = controller;

	switch (modalType) {
		case CollectionManagerModalType.WARN_DELETE:
			return (
				<DeleteCollectionDialog
					activeCollectionName={controller.activeCollectionName}
					closeModal={controller.closeModal}
					deleteCollection={controller.deleteCollection}
					launchGameWithErrors={controller.launchGameWithErrors}
				/>
			);
		case CollectionManagerModalType.DESELECTING_MOD_MANAGER:
			return (
				<ModManagerDialog
					closeModal={controller.closeModal}
					mods={controller.appState.mods}
					workshopID={controller.appState.config.workshopID}
				/>
			);
		case CollectionManagerModalType.ERRORS_FOUND:
		case CollectionManagerModalType.WARNINGS_FOUND:
			return (
				<ValidationLaunchDialog
					blocking={modalType === CollectionManagerModalType.ERRORS_FOUND}
					closeModal={controller.closeModal}
					launchAnyway={controller.launchAnyway}
					launchGameWithErrors={controller.launchGameWithErrors}
					onReviewIssues={controller.closeModal}
					validationIssueSummaries={controller.validationIssueSummaries}
				/>
			);
		case CollectionManagerModalType.VIEW_SETTINGS: {
			if (controller.currentView !== CollectionViewType.MAIN) {
				return null;
			}
			const submitTableSettings = controller.tableSettingsForm.handleSubmit((values) => {
				void controller.saveConfig(createConfigWithMainTableSettings(controller.appState.config, values), controller.closeModal);
			});

			return (
				<TableSettingsDialog
					closeModal={controller.closeModal}
					mainConfigDraft={controller.mainConfigDraft}
					savingConfig={controller.savingConfig}
					setSmallRows={controller.setSmallRows}
					setColumnActive={controller.setColumnActive}
					setColumnWidth={controller.setColumnWidth}
					submitTableSettings={submitTableSettings}
				/>
			);
		}
		case CollectionManagerModalType.EDIT_OVERRIDES: {
			const nextRecord = controller.currentRecord;
			if (!nextRecord) {
				return null;
			}
			const submitOverrideSettings = controller.overrideForm.handleSubmit((values) => {
				const nextConfig = createConfigWithModOverride(controller.appState.config, nextRecord.uid, values.overrideId);
				void controller.saveConfig(nextConfig, () => {
					controller.closeModal();
					controller.appState.updateState({ loadingMods: true });
				});
			});

			return (
				<EditOverridesDialog
					closeModal={controller.closeModal}
					currentRecord={nextRecord}
					overrideForm={controller.overrideForm}
					overrideFormDirty={controller.overrideFormDirty}
					overrideIdError={controller.overrideIdError}
					savingConfig={controller.savingConfig}
					submitOverrideSettings={submitOverrideSettings}
				/>
			);
		}
		default:
			return null;
	}
}

function CollectionManagerModal(props: CollectionManagerModalProps) {
	const controller = useCollectionManagerController(props);

	return <CollectionManagerModalView controller={controller} />;
}

export default memo(CollectionManagerModal);
