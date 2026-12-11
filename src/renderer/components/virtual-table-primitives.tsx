import {
	type Key,
	memo,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	type RefObject,
	type ThHTMLAttributes,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState
} from 'react';
import { createPortal } from 'react-dom';
import { focusMenuItem, handleMenuKeyboardNavigation } from 'renderer/menu-keyboard';
import { markPerfInteraction } from 'renderer/perf';

const VIRTUAL_TABLE_HEADER_KEYBOARD_RESIZE_STEP = 16;
const VIRTUAL_TABLE_HEADER_MENU_ESTIMATED_WIDTH = 196;
const VIRTUAL_TABLE_HEADER_MENU_VIEWPORT_PADDING = 8;

const INTERACTIVE_ROW_TARGET_SELECTOR =
	'a[href],button,input,select,textarea,[role="button"],[role="checkbox"],[role="switch"],[tabindex]:not([tabindex="-1"])';

function isInteractiveRowTarget(target: EventTarget | null, currentTarget: HTMLElement) {
	if (!(target instanceof Element)) {
		return false;
	}

	const interactiveTarget = target.closest(INTERACTIVE_ROW_TARGET_SELECTOR);
	return !!interactiveTarget && interactiveTarget !== currentTarget && currentTarget.contains(interactiveTarget);
}

interface VirtualTableBodyProps {
	children: ReactNode;
	className: string;
	height: number;
	width: number;
}

export function VirtualTableBody({ children, className, height, width }: VirtualTableBodyProps) {
	return (
		<tbody className={className} style={{ height, width }}>
			{children}
		</tbody>
	);
}

interface VirtualTableRowProps {
	'aria-label'?: string;
	'aria-selected'?: boolean;
	children: ReactNode;
	className: string;
	dataIndex: number;
	keyboardShortcuts?: string;
	onActivate?: (event: ReactMouseEvent<HTMLTableRowElement> | ReactKeyboardEvent<HTMLTableRowElement>) => void;
	onContextMenu?: () => void;
	onDoubleClick?: () => void;
	onKeyDown?: (event: ReactKeyboardEvent<HTMLTableRowElement>) => void;
	rowHeight?: number;
	start: number;
	tabIndex?: number;
	width: number;
}

export const VirtualTableRow = memo(function VirtualTableRow({
	children,
	className,
	dataIndex,
	keyboardShortcuts,
	onActivate,
	onContextMenu,
	onDoubleClick,
	onKeyDown,
	rowHeight,
	start,
	tabIndex,
	width,
	...props
}: VirtualTableRowProps) {
	const activateFromClick = (event: ReactMouseEvent<HTMLTableRowElement>) => {
		if (event.defaultPrevented || isInteractiveRowTarget(event.target, event.currentTarget)) {
			return;
		}

		event.currentTarget.focus();
		onActivate?.(event);
	};

	const handleKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>) => {
		onKeyDown?.(event);
		if (event.defaultPrevented) {
			return;
		}

		if (isInteractiveRowTarget(event.target, event.currentTarget)) {
			return;
		}

		if (event.key !== 'Enter' && event.key !== ' ') {
			return;
		}

		event.preventDefault();
		onActivate?.(event);
	};
	const resolvedTabIndex = tabIndex ?? (onActivate ? 0 : undefined);

	return (
		<tr
			{...props}
			aria-rowindex={dataIndex + 2}
			data-index={dataIndex}
			className={className}
			style={{ height: rowHeight, transform: `translateY(${start}px)`, width }}
			aria-keyshortcuts={keyboardShortcuts ?? (onActivate ? 'Enter Space' : undefined)}
			aria-roledescription={onActivate ? 'selectable row' : undefined}
			tabIndex={resolvedTabIndex}
			onClick={activateFromClick}
			onContextMenu={onContextMenu}
			onDoubleClick={onDoubleClick}
			onKeyDown={handleKeyDown}
		>
			{children}
		</tr>
	);
});

export interface VirtualTableHeaderMenuItem {
	key?: Key;
	label?: ReactNode;
	type?: 'divider';
	disabled?: boolean;
}

export interface VirtualTableHeaderMenu {
	items: VirtualTableHeaderMenuItem[];
	onClick: (info: { key: Key }) => void;
}

export interface VirtualTableHeaderCellProps extends ThHTMLAttributes<HTMLTableCellElement> {
	'data-column-title'?: string;
	'data-column-key'?: string;
	headerMenu?: VirtualTableHeaderMenu;
	label?: string;
	width?: number | string;
	resizeWidth?: number;
	minWidth?: number;
	onResize?: (nextWidth: number) => void;
	onResizeEnd?: (nextWidth: number) => void;
	resizePerfPrefix: string;
	menuOpenEvent: string;
	menuEstimatedHeight: number;
}

interface VirtualTableHeaderMenuPortalProps {
	items: VirtualTableHeaderMenuItem[];
	menuRef: RefObject<HTMLDivElement | null>;
	position: { x: number; y: number };
	resizeLabel: string;
	onClick: (key: Key) => void;
}

function getVirtualTableHeaderMenuPosition(x: number, y: number, estimatedHeight: number) {
	if (typeof window === 'undefined') {
		return { x, y };
	}

	return {
		x: Math.min(
			Math.max(VIRTUAL_TABLE_HEADER_MENU_VIEWPORT_PADDING, x),
			Math.max(VIRTUAL_TABLE_HEADER_MENU_VIEWPORT_PADDING, window.innerWidth - VIRTUAL_TABLE_HEADER_MENU_ESTIMATED_WIDTH)
		),
		y: Math.min(
			Math.max(VIRTUAL_TABLE_HEADER_MENU_VIEWPORT_PADDING, y),
			Math.max(VIRTUAL_TABLE_HEADER_MENU_VIEWPORT_PADDING, window.innerHeight - estimatedHeight)
		)
	};
}

function VirtualTableHeaderMenuPortal({ items, menuRef, position, resizeLabel, onClick }: VirtualTableHeaderMenuPortalProps) {
	return createPortal(
		<div
			ref={menuRef}
			className="MainCollectionHeaderMenu"
			role="menu"
			aria-label={`${resizeLabel} column options`}
			tabIndex={-1}
			style={{ left: position.x, top: position.y }}
		>
			{items.map((item, index) => {
				if (item.type === 'divider') {
					const nextItemKey = items.slice(index + 1).find((nextItem) => nextItem.key !== undefined)?.key;
					const previousItemKey = items
						.slice(0, index)
						.toReversed()
						.find((previousItem) => previousItem.key !== undefined)?.key;
					return (
						<hr
							key={`divider-${String(previousItemKey ?? 'start')}-${String(nextItemKey ?? 'end')}`}
							className="MainCollectionHeaderMenuDivider"
						/>
					);
				}

				const itemKey = item.key;
				if (itemKey === undefined) {
					return null;
				}

				return (
					<button
						key={itemKey.toString()}
						type="button"
						className="MainCollectionHeaderMenuItem"
						role="menuitem"
						disabled={item.disabled}
						onClick={() => onClick(itemKey)}
					>
						{item.label}
					</button>
				);
			})}
		</div>,
		document.body
	);
}

interface VirtualTableHeaderMenuOptions {
	headerMenu?: VirtualTableHeaderMenu;
	menuEstimatedHeight: number;
	menuOpenEvent: string;
}

function useVirtualTableHeaderMenu({ headerMenu, menuEstimatedHeight, menuOpenEvent }: VirtualTableHeaderMenuOptions) {
	const menuRef = useRef<HTMLDivElement | null>(null);
	const menuOpenerRef = useRef<HTMLElement | null>(null);
	const menuInstanceId = `virtual-table-header-menu-${useId().replaceAll(':', '')}`;
	const [menuPosition, setMenuPosition] = useState<{
		x: number;
		y: number;
	} | null>(null);

	const openMenu = useCallback(
		(opener: HTMLElement, x: number, y: number) => {
			window.dispatchEvent(new CustomEvent(menuOpenEvent, { detail: menuInstanceId }));
			menuOpenerRef.current = opener;
			setMenuPosition(getVirtualTableHeaderMenuPosition(x, y, menuEstimatedHeight));
		},
		[menuEstimatedHeight, menuInstanceId, menuOpenEvent]
	);

	useEffect(() => {
		if (!menuPosition) {
			return undefined;
		}
		const focusFirstMenuItem = window.requestAnimationFrame(() => {
			focusMenuItem(menuRef.current, 'first');
		});
		const closeMenu = (restoreFocus = true) => {
			setMenuPosition(null);
			if (restoreFocus) {
				menuOpenerRef.current?.focus();
			}
			menuOpenerRef.current = null;
		};
		const closeSiblingMenu = (event: Event) => {
			if (!(event instanceof CustomEvent) || event.detail === menuInstanceId) {
				return;
			}
			closeMenu(false);
		};
		const closeMenuFromPointer = () => {
			closeMenu(false);
		};
		const closeMenuOnEscape = (event: KeyboardEvent) => {
			handleMenuKeyboardNavigation(event, {
				closeMenu,
				closeMenuOnTab: () => {
					closeMenu(false);
				},
				menu: menuRef.current
			});
		};
		window.addEventListener('click', closeMenuFromPointer);
		window.addEventListener('contextmenu', closeMenuFromPointer);
		window.addEventListener(menuOpenEvent, closeSiblingMenu);
		window.addEventListener('keydown', closeMenuOnEscape);
		return () => {
			window.cancelAnimationFrame(focusFirstMenuItem);
			window.removeEventListener('click', closeMenuFromPointer);
			window.removeEventListener('contextmenu', closeMenuFromPointer);
			window.removeEventListener(menuOpenEvent, closeSiblingMenu);
			window.removeEventListener('keydown', closeMenuOnEscape);
		};
	}, [menuInstanceId, menuOpenEvent, menuPosition]);

	const handleContextMenu = useCallback(
		(event: ReactMouseEvent<HTMLTableCellElement>) => {
			if (!headerMenu) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			openMenu(event.currentTarget, event.clientX, event.clientY);
		},
		[headerMenu, openMenu]
	);

	const handleHeaderKeyDownCapture = useCallback(
		(event: ReactKeyboardEvent<HTMLTableCellElement>) => {
			if (!headerMenu || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const bounds = event.currentTarget.getBoundingClientRect();
			openMenu(event.target instanceof HTMLElement ? event.target : event.currentTarget, bounds.left + 8, bounds.bottom);
		},
		[headerMenu, openMenu]
	);

	const handleHeaderMenuClick = useCallback(
		(key: Key) => {
			headerMenu?.onClick({ key });
			setMenuPosition(null);
			menuOpenerRef.current?.focus();
			menuOpenerRef.current = null;
		},
		[headerMenu]
	);

	return {
		handleContextMenu,
		handleHeaderKeyDownCapture,
		handleHeaderMenuClick,
		menuPosition,
		menuRef
	};
}

interface VirtualTableHeaderResizeOptions {
	currentResizeWidth: number;
	minWidth: number;
	onResize?: (nextWidth: number) => void;
	onResizeEnd?: (nextWidth: number) => void;
	resizeLabel: string;
	resizePerfPrefix: string;
}

function useVirtualTableHeaderResize({
	currentResizeWidth,
	minWidth,
	onResize,
	onResizeEnd,
	resizeLabel,
	resizePerfPrefix
}: VirtualTableHeaderResizeOptions) {
	const cleanupRef = useRef<(() => void) | null>(null);
	const resizeHandleRef = useRef<HTMLButtonElement | null>(null);
	const widthRef = useRef(currentResizeWidth);
	const syncResizeHandleValue = useCallback(
		(nextWidth: number) => {
			widthRef.current = nextWidth;
			const resizeHandle = resizeHandleRef.current;
			if (!resizeHandle) {
				return;
			}
			resizeHandle.setAttribute('aria-valuenow', `${nextWidth}`);
			resizeHandle.setAttribute('aria-valuetext', `${nextWidth}px wide`);
			resizeHandle.setAttribute('aria-valuemax', `${Math.max(minWidth, nextWidth + 1024)}`);
		},
		[minWidth]
	);

	useEffect(() => {
		syncResizeHandleValue(currentResizeWidth);
	}, [currentResizeWidth, syncResizeHandleValue]);

	useEffect(() => {
		return () => {
			cleanupRef.current?.();
		};
	}, []);

	const startResize = useCallback(
		(startX: number) => {
			const startWidth = Math.max(minWidth, widthRef.current || minWidth);
			let nextWidth = startWidth;
			const previousBodyCssText = document.body.style.cssText;
			markPerfInteraction(`${resizePerfPrefix}.start`, {
				column: resizeLabel,
				width: startWidth
			});
			const updateWidth = (clientX: number) => {
				nextWidth = Math.max(minWidth, Math.round(startWidth + clientX - startX));
				syncResizeHandleValue(nextWidth);
				onResize?.(nextWidth);
			};
			const stopResize = () => {
				window.removeEventListener('mousemove', handleMouseMove);
				window.removeEventListener('mouseup', handleMouseUp);
				document.body.style.cssText = previousBodyCssText;
				cleanupRef.current = null;
				markPerfInteraction(`${resizePerfPrefix}.end`, {
					column: resizeLabel,
					width: nextWidth
				});
				onResizeEnd?.(nextWidth);
			};
			const handleMouseMove = (event: MouseEvent) => {
				updateWidth(event.clientX);
			};
			const handleMouseUp = () => {
				stopResize();
			};
			document.body.style.cssText = `${previousBodyCssText};cursor: col-resize; user-select: none;`;
			window.addEventListener('mousemove', handleMouseMove);
			window.addEventListener('mouseup', handleMouseUp);
			cleanupRef.current = stopResize;
		},
		[minWidth, onResize, onResizeEnd, resizeLabel, resizePerfPrefix, syncResizeHandleValue]
	);

	const handleMouseDown = useCallback(
		(event: ReactMouseEvent<HTMLButtonElement>) => {
			event.preventDefault();
			event.stopPropagation();
			startResize(event.clientX);
		},
		[startResize]
	);

	const handleKeyDown = useCallback(
		(event: ReactKeyboardEvent<HTMLButtonElement>) => {
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const direction = event.key === 'ArrowRight' ? 1 : -1;
			const nextWidth = Math.max(
				minWidth,
				Math.round((widthRef.current || minWidth) + direction * VIRTUAL_TABLE_HEADER_KEYBOARD_RESIZE_STEP)
			);
			markPerfInteraction(`${resizePerfPrefix}.keyboard`, {
				column: resizeLabel,
				width: nextWidth
			});
			syncResizeHandleValue(nextWidth);
			onResize?.(nextWidth);
			onResizeEnd?.(nextWidth);
		},
		[minWidth, onResize, onResizeEnd, resizeLabel, resizePerfPrefix, syncResizeHandleValue]
	);

	return { handleKeyDown, handleMouseDown, resizeHandleRef };
}

interface VirtualTableHeaderResizeHandleProps {
	currentResizeWidth: number;
	minWidth: number;
	onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
	onMouseDown: (event: ReactMouseEvent<HTMLButtonElement>) => void;
	resizeHandleRef: RefObject<HTMLButtonElement | null>;
	resizeLabel: string;
	width?: number | string;
}

function VirtualTableHeaderResizeHandle({
	currentResizeWidth,
	minWidth,
	onKeyDown,
	onMouseDown,
	resizeHandleRef,
	resizeLabel,
	width
}: VirtualTableHeaderResizeHandleProps) {
	if (!width) {
		return null;
	}
	return (
		<button
			type="button"
			ref={resizeHandleRef}
			className="CollectionTableResizeHandle"
			role="slider"
			aria-label={`Resize ${resizeLabel}`}
			aria-orientation="horizontal"
			aria-valuemin={minWidth}
			aria-valuenow={currentResizeWidth}
			aria-valuemax={Math.max(minWidth, currentResizeWidth + 1024)}
			aria-valuetext={`${currentResizeWidth}px wide`}
			onClick={(event) => {
				event.preventDefault();
				event.stopPropagation();
			}}
			onMouseDown={onMouseDown}
			onKeyDown={onKeyDown}
		/>
	);
}

function resolveVirtualTableHeaderResizeLabel(
	label: string | undefined,
	rest: Pick<VirtualTableHeaderCellProps, 'data-column-title' | 'data-column-key'>
): string {
	if (label !== undefined) {
		return label;
	}
	return rest['data-column-title'] ?? rest['data-column-key'] ?? 'column';
}

function resolveVirtualTableHeaderCurrentResizeWidth(
	resizeWidth: number | undefined,
	width: number | string | undefined,
	minWidth: number
): number {
	if (resizeWidth !== undefined) {
		return resizeWidth;
	}
	return typeof width === 'number' ? width : minWidth;
}

interface VirtualTableHeaderMenuLayerProps {
	headerMenu?: VirtualTableHeaderMenu;
	menuPosition: { x: number; y: number } | null;
	menuRef: RefObject<HTMLDivElement | null>;
	onClick: (key: Key) => void;
	resizeLabel: string;
}

function VirtualTableHeaderMenuLayer({ headerMenu, menuPosition, menuRef, onClick, resizeLabel }: VirtualTableHeaderMenuLayerProps) {
	if (!headerMenu || !menuPosition) {
		return null;
	}
	return (
		<VirtualTableHeaderMenuPortal
			items={headerMenu.items}
			menuRef={menuRef}
			position={menuPosition}
			resizeLabel={resizeLabel}
			onClick={onClick}
		/>
	);
}

export function VirtualTableHeaderCell({
	headerMenu,
	label,
	width,
	resizeWidth,
	minWidth = 80,
	onResize,
	onResizeEnd,
	resizePerfPrefix,
	menuOpenEvent,
	menuEstimatedHeight,
	children,
	style,
	...rest
}: VirtualTableHeaderCellProps) {
	const currentResizeWidth = resolveVirtualTableHeaderCurrentResizeWidth(resizeWidth, width, minWidth);
	const resizeLabel = resolveVirtualTableHeaderResizeLabel(label, rest);
	const { handleKeyDown, handleMouseDown, resizeHandleRef } = useVirtualTableHeaderResize({
		currentResizeWidth,
		minWidth,
		onResize,
		onResizeEnd,
		resizeLabel,
		resizePerfPrefix
	});
	const { handleContextMenu, handleHeaderKeyDownCapture, handleHeaderMenuClick, menuPosition, menuRef } = useVirtualTableHeaderMenu({
		headerMenu,
		menuEstimatedHeight,
		menuOpenEvent
	});

	return (
		<th
			{...rest}
			style={{ ...style, width, position: 'relative' }}
			onContextMenu={handleContextMenu}
			onKeyDownCapture={handleHeaderKeyDownCapture}
		>
			<div className="CollectionTableHeaderInner">
				<div className="CollectionTableHeaderContextTarget">
					<div className="CollectionTableHeaderCell">{children}</div>
				</div>
				<VirtualTableHeaderResizeHandle
					currentResizeWidth={currentResizeWidth}
					minWidth={minWidth}
					onKeyDown={handleKeyDown}
					onMouseDown={handleMouseDown}
					resizeHandleRef={resizeHandleRef}
					resizeLabel={resizeLabel}
					width={width}
				/>
			</div>
			<VirtualTableHeaderMenuLayer
				headerMenu={headerMenu}
				menuPosition={menuPosition}
				menuRef={menuRef}
				onClick={handleHeaderMenuClick}
				resizeLabel={resizeLabel}
			/>
		</th>
	);
}

interface VirtualTableRowSource {
	getTotalSize: () => number;
	getVirtualItems: () => readonly { index: number; start: number }[];
}

export function getRenderedVirtualRows(rowVirtualizer: VirtualTableRowSource, sortedRowCount: number, estimatedRowHeight: number) {
	const virtualRows = rowVirtualizer.getVirtualItems();
	const renderedVirtualRows =
		virtualRows.length > 0
			? virtualRows
			: Array.from({ length: Math.min(sortedRowCount, 50) }, (_, index) => ({ index, start: index * estimatedRowHeight }));
	return {
		renderedVirtualRows,
		virtualBodyHeight: Math.max(rowVirtualizer.getTotalSize(), sortedRowCount * estimatedRowHeight)
	};
}
