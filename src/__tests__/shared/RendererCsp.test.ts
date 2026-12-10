import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vite-plus/test';
import { applyRendererContentSecurityPolicy, createRendererContentSecurityPolicy } from '../../shared/renderer-csp';

function getDirective(policy: string, directiveName: string) {
	return policy
		.split(';')
		.map((directive) => directive.trim())
		.find((directive) => directive.startsWith(`${directiveName} `));
}

function getDirectiveSources(policy: string, directiveName: string) {
	return getDirective(policy, directiveName)?.split(/\s+/).slice(1) ?? [];
}

function sortedDirectiveSources(policy: string, directiveName: string) {
	return getDirectiveSources(policy, directiveName).toSorted();
}

describe('renderer CSP', () => {
	it('builds a production policy without inline scripts while preserving required app resources', () => {
		const policy = createRendererContentSecurityPolicy({
			isDevelopment: false
		});

		expect(sortedDirectiveSources(policy, 'script-src')).toEqual(["'self'", 'file:'].toSorted());
		expect(sortedDirectiveSources(policy, 'img-src')).toEqual(["'self'", 'data:', 'blob:', 'image:', 'https:'].toSorted());
		expect(sortedDirectiveSources(policy, 'connect-src')).toEqual(["'self'", 'https:'].toSorted());
		expect(sortedDirectiveSources(policy, 'style-src')).toEqual(["'self'", 'file:', "'unsafe-inline'"].toSorted());
		expect(sortedDirectiveSources(policy, 'object-src')).toEqual(["'none'"].toSorted());
	});

	it('keeps development permissions for Vite and local assets', () => {
		const policy = createRendererContentSecurityPolicy({ isDevelopment: true });

		expect(getDirectiveSources(policy, 'script-src')).toEqual(
			expect.arrayContaining(["'self'", "'unsafe-inline'", "'unsafe-eval'", 'http://localhost:*'])
		);
		expect(getDirectiveSources(policy, 'connect-src')).toEqual(
			expect.arrayContaining(["'self'", 'ws://localhost:*', 'http://localhost:*', 'https:'])
		);
		expect(getDirectiveSources(policy, 'img-src')).toEqual(
			expect.arrayContaining(["'self'", 'data:', 'blob:', 'image:', 'http://localhost:*', 'https:'])
		);
	});

	it('injects the production policy into renderer HTML', () => {
		const rendererHtml = fs.readFileSync(path.resolve(__dirname, '../../renderer/index.html'), 'utf8');
		const html = applyRendererContentSecurityPolicy(rendererHtml, {
			isDevelopment: false
		});

		expect(html).toContain('Content-Security-Policy');
		expect(html).toContain("script-src 'self' file:");
		expect(html).toContain("object-src 'none'");
		expect(html).not.toContain("script-src 'self' 'unsafe-inline'");
	});
});
