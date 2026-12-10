// @vitest-environment node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { checkNativeDependencies, runNativeDependencyCheckCli } from '../../../scripts/check-native-dep';
import { fenceMessage } from '../../../scripts/lib/terminal-style';

function addBindingGyp(rootDir: string, dependencyName: string) {
	const dependencyDir = path.join(rootDir, 'node_modules', ...dependencyName.split('/'));
	fs.mkdirSync(dependencyDir, { recursive: true });
	fs.writeFileSync(path.join(dependencyDir, 'binding.gyp'), '{}', 'utf8');
}

describe('check-native-dep', () => {
	let tempDir: string;

	function createPackageRoot(dependencies?: Record<string, string>) {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-native-dep-check-'));
		fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ dependencies }), 'utf8');
		return tempDir;
	}

	afterEach(() => {
		if (tempDir) {
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it('accepts packages without root dependencies', () => {
		const rootDir = createPackageRoot();
		const log = vi.fn<(message: string) => void>();

		expect(checkNativeDependencies({ rootDir, log })).toBe(0);
		expect(log).not.toHaveBeenCalled();
	});

	it('accepts non-native dependencies installed at the repo root', () => {
		const rootDir = createPackageRoot({ plain: '^1.0.0' });
		fs.mkdirSync(path.join(rootDir, 'node_modules', 'plain'), {
			recursive: true
		});
		const log = vi.fn<(message: string) => void>();

		expect(checkNativeDependencies({ rootDir, log })).toBe(0);
		expect(log).not.toHaveBeenCalled();
	});

	it('detects scoped native dependencies installed at the repo root', () => {
		const rootDir = createPackageRoot({ '@scope/native-addon': '^1.0.0' });
		addBindingGyp(rootDir, '@scope/native-addon');
		const log = vi.fn<(message: string) => void>();

		expect(checkNativeDependencies({ rootDir, log })).toBe(1);
		expect(log).toHaveBeenCalledOnce();
	});

	it('detects unscoped native dependencies and reports every root native package', () => {
		const rootDir = createPackageRoot({
			'@scope/native-addon': '^1.0.0',
			'native-addon': '^2.0.0'
		});
		addBindingGyp(rootDir, '@scope/native-addon');
		addBindingGyp(rootDir, 'native-addon');
		const log = vi.fn<(message: string) => void>();

		expect(checkNativeDependencies({ rootDir, log })).toBe(1);
		expect(log).toHaveBeenCalledOnce();
		expect(log.mock.calls[0]?.[0]).toContain('@scope/native-addon');
		expect(log.mock.calls[0]?.[0]).toContain('native-addon');
	});

	it('returns a non-zero exit code when the CLI wrapper cannot read package.json', () => {
		const log = vi.fn<(message: string) => void>();

		expect(
			runNativeDependencyCheckCli({
				log,
				readFileSync: () => {
					throw new Error('read failed');
				}
			})
		).toBe(1);
		expect(log).toHaveBeenCalledWith(expect.stringContaining('Fix:'));
		expect(log).toHaveBeenCalledWith(expect.stringContaining('read failed'));
	});
});

describe('fenceMessage', () => {
	it('joins what, why, and fix without doubling trailing periods', () => {
		expect(fenceMessage('Port is already in use.', 'Another process is listening.', 'use another port.')).toBe(
			'Port is already in use. Another process is listening. Fix: use another port'
		);
	});

	it('adds periods when the parts have none', () => {
		expect(fenceMessage('Port is already in use', 'Another process is listening', 'use another port')).toBe(
			'Port is already in use. Another process is listening. Fix: use another port'
		);
	});
});
