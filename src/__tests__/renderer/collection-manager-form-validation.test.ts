import { describe, expect, it } from 'vite-plus/test';
import { createMainTableSettingsFormValues } from '../../renderer/collection-manager-form-validation';

describe('collection-manager-form-validation', () => {
	// Unknown-column dropping, width clamping, and Name/ID visibility are
	// normalizeMainCollectionConfig rules guarded in view-config-persistence.test.ts;
	// these cases only pin what this wrapper adds on top of normalization.
	it('creates empty form values with small rows off when no config is saved', () => {
		expect(createMainTableSettingsFormValues()).toEqual({
			smallRows: false,
			columnActiveConfig: {},
			columnWidthConfig: {}
		});
	});

	it('preserves the small-rows toggle in form values', () => {
		expect(createMainTableSettingsFormValues({ smallRows: true }).smallRows).toBe(true);
	});
});
