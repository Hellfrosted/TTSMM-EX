const FALLBACK_ERROR_MESSAGE = 'The app received an unexpected error response.';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function formatNamedMessage(value: unknown, depth = 0): string | undefined {
	if (typeof value === 'string' && value.trim()) {
		return value.trim();
	}

	if (value instanceof Error && value.message.trim()) {
		return value.message.trim();
	}

	if (isRecord(value) && depth < 3) {
		return stringifyErrorRecord(value, depth + 1);
	}

	return undefined;
}

function stringifyErrorRecord(record: Record<string, unknown>, depth = 0): string | undefined {
	const namedMessage = record.message ?? record.error ?? record.reason ?? record.detail;
	const formattedNamedMessage = formatNamedMessage(namedMessage, depth);
	if (formattedNamedMessage) {
		return formattedNamedMessage;
	}

	try {
		const serialized = JSON.stringify(record);
		return serialized && serialized !== '{}' ? serialized : undefined;
	} catch {
		return undefined;
	}
}

export function formatErrorMessage(error: unknown, fallback = FALLBACK_ERROR_MESSAGE): string {
	if (error instanceof Error && error.message.trim()) {
		return error.message.trim();
	}

	if (typeof error === 'string' && error.trim()) {
		return error.trim();
	}

	if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') {
		return String(error);
	}

	if (isRecord(error)) {
		return stringifyErrorRecord(error) ?? fallback;
	}

	return fallback;
}
