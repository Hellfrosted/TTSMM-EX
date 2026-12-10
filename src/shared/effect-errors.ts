function getCauseMessage(cause: unknown): string | undefined {
	if (cause instanceof Error) {
		return cause.message;
	}
	if (cause && typeof cause === 'object' && 'message' in cause && typeof cause.message === 'string') {
		return cause.message;
	}
	return undefined;
}

function getFallbackCauseMessage(cause: unknown, operation: string): string {
	if (!cause) {
		return `Effect operation failed: ${operation}`;
	}
	if (
		typeof cause === 'string' ||
		typeof cause === 'number' ||
		typeof cause === 'boolean' ||
		typeof cause === 'bigint' ||
		typeof cause === 'symbol'
	) {
		return String(cause);
	}
	return `Effect operation failed: ${operation}`;
}

class EffectOperationError extends Error {
	readonly _tag = 'EffectOperationError';

	constructor(
		readonly operation: string,
		readonly cause: unknown,
		message?: string
	) {
		super(message ?? getCauseMessage(cause) ?? getFallbackCauseMessage(cause, operation));
		this.name = 'EffectOperationError';
	}
}

export function toEffectOperationError(operation: string, cause: unknown, message?: string) {
	return new EffectOperationError(operation, cause, message);
}
