import { Maximize2, Minimize2, PanelBottom, PanelRight, X } from 'lucide-react';
import type { ReactNode } from 'react';

import missing from '../../../../assets/missing.png';

type ModDetailsHalfLayoutMode = 'side' | 'bottom';

interface DetailIconButtonProps {
	'aria-label': string;
	'aria-pressed'?: boolean;
	children: ReactNode;
	onClick: () => void;
	title?: string;
}

interface ModDetailsFooterHeaderProps {
	bigDetails: boolean;
	halfLayoutMode: ModDetailsHalfLayoutMode;
	identity: string;
	name?: ReactNode;
	onClose: () => void;
	onExpandChange: (expanded: boolean) => void;
	onToggleHalfLayout: () => void;
}

interface ModDetailsPreviewProps {
	altText: string;
	path?: string;
}

export function DetailIconButton({
	'aria-label': ariaLabel,
	'aria-pressed': ariaPressed,
	children,
	onClick,
	title
}: DetailIconButtonProps) {
	return (
		<button
			type="button"
			className="ModDetailIconButton"
			aria-label={ariaLabel}
			aria-pressed={ariaPressed}
			title={title ?? ariaLabel}
			onClick={onClick}
		>
			{children}
		</button>
	);
}

export function ModDetailsFooterHeader({
	bigDetails,
	halfLayoutMode,
	identity,
	name,
	onClose,
	onExpandChange,
	onToggleHalfLayout
}: ModDetailsFooterHeaderProps) {
	return (
		<div
			className="ModDetailFooterHeader"
			style={{
				width: '100%',
				minHeight: 'calc(var(--app-control-height) + 4px)',
				padding: '8px 16px',
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'space-between',
				gap: 16
			}}
		>
			<div>
				<h2 className="ModDetailFooterTitle">{name}</h2>
				<div className="ModDetailFooterIdentity" title={identity}>
					{identity}
				</div>
			</div>
			<div className="ModDetailFooterHeaderActions">
				<DetailIconButton
					aria-label={halfLayoutMode === 'side' ? 'Switch to bottom details panel' : 'Switch to side details panel'}
					aria-pressed={halfLayoutMode === 'side'}
					title={halfLayoutMode === 'side' ? 'Use bottom details panel' : 'Use side details panel'}
					onClick={onToggleHalfLayout}
				>
					{halfLayoutMode === 'side' ? <PanelBottom size={18} aria-hidden="true" /> : <PanelRight size={18} aria-hidden="true" />}
				</DetailIconButton>
				<DetailIconButton
					aria-label={bigDetails ? 'Return details to panel view' : 'Expand details to full view'}
					aria-pressed={bigDetails}
					title={bigDetails ? 'Return to details panel' : 'Expand details to full view'}
					onClick={() => {
						onExpandChange(!bigDetails);
					}}
				>
					{bigDetails ? <Minimize2 size={18} aria-hidden="true" /> : <Maximize2 size={18} aria-hidden="true" />}
				</DetailIconButton>
				<DetailIconButton aria-label="Close details" title="Close details" onClick={onClose}>
					<X size={18} aria-hidden="true" />
				</DetailIconButton>
			</div>
		</div>
	);
}

export function ModDetailsPreview({ altText, path }: ModDetailsPreviewProps) {
	return (
		<div className="ModDetailFooterPreview">
			{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- image error handling swaps in the bundled missing-preview asset. */}
			<img
				src={path || missing}
				alt={altText}
				onError={(event) => {
					event.currentTarget.src = missing;
				}}
			/>
		</div>
	);
}

function toRenderableScalar(value: unknown): string | number | boolean | undefined {
	if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		return value;
	}
	return typeof value === 'bigint' ? value.toString() : undefined;
}

export function toRenderableValue(value: unknown): ReactNode {
	const scalar = toRenderableScalar(value);
	if (scalar !== undefined) {
		return scalar;
	}
	if (!Array.isArray(value)) {
		return undefined;
	}
	const items: ReactNode[] = [];
	for (const item of value) {
		const rendered = toRenderableScalar(item);
		if (rendered === undefined) {
			return undefined;
		}
		items.push(rendered);
	}
	return items;
}
