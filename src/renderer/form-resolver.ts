import type { FieldErrors, Resolver } from 'react-hook-form';

export type FormErrorMap = Record<string, string>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assignFieldError(errors: FieldErrors, fieldPath: string, message: string) {
	const path = fieldPath.split('.').filter(Boolean);
	if (path.length === 0) {
		(errors as Record<string, unknown>).root = { type: 'validate', message };
		return;
	}

	let target: Record<string, unknown> = errors;
	path.slice(0, -1).forEach((segment) => {
		const existing = target[segment];
		if (isRecord(existing)) {
			target = existing;
		} else {
			const nextTarget: Record<string, unknown> = {};
			target[segment] = nextTarget;
			target = nextTarget;
		}
	});
	target[path[path.length - 1]] = { type: 'validate', message };
}

export function createFormResolver<TValues extends object>(validate: (values: TValues) => FormErrorMap): Resolver<TValues> {
	return async (values) => {
		const validationErrors = validate(values);
		const errors: FieldErrors<TValues> = {};
		Object.entries(validationErrors).forEach(([fieldPath, message]) => {
			assignFieldError(errors, fieldPath, message);
		});

		return {
			values: Object.keys(validationErrors).length === 0 ? values : {},
			errors
		};
	};
}
