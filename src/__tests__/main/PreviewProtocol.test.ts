import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
	clearPreviewAllowlist,
	createBlockLookupPreviewImageUrl,
	registerPreviewImage,
	registerPreviewProtocol,
	resolveBlockLookupPreviewImageRequest,
	resolvePreviewImageRequest
} from '../../main/preview-protocol';
import { createTempDir } from './test-utils';

describe('preview protocol', () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = createTempDir('ttsmm-preview-test-');
		clearPreviewAllowlist();
	});

	afterEach(() => {
		clearPreviewAllowlist();
	});

	it('allowlists preview images from the current scan only', () => {
		const previewPath = path.join(tempDir, 'KnownMod', 'preview.png');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');

		const previewUrl = registerPreviewImage(previewPath);

		expect(resolvePreviewImageRequest(previewUrl)).toBe(path.resolve(previewPath));
		expect(resolvePreviewImageRequest('image://preview/not-registered')).toBeNull();
		expect(resolvePreviewImageRequest(`image://preview/${encodeURIComponent(previewPath)}`)).toBeNull();
	});

	it('allowlists Steam Workshop preview images named after a bundle', () => {
		const previewPath = path.join(tempDir, 'KnownMod', 'KnownMod_bundle preview.png');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');

		const previewUrl = registerPreviewImage(previewPath);

		expect(resolvePreviewImageRequest(previewUrl)).toBe(path.resolve(previewPath));
	});

	it('keeps the previous preview allowlist alive for one refresh cycle', () => {
		const previewPath = path.join(tempDir, 'KnownMod', 'preview.png');
		const refreshedPreviewPath = path.join(tempDir, 'RefreshedMod', 'preview.png');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.mkdirSync(path.dirname(refreshedPreviewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');
		fs.writeFileSync(refreshedPreviewPath, 'preview');

		const previewUrl = registerPreviewImage(previewPath);
		clearPreviewAllowlist();
		const refreshedPreviewUrl = registerPreviewImage(refreshedPreviewPath);

		expect(resolvePreviewImageRequest(previewUrl)).toBe(path.resolve(previewPath));
		expect(resolvePreviewImageRequest(refreshedPreviewUrl)).toBe(path.resolve(refreshedPreviewPath));

		clearPreviewAllowlist();
		expect(resolvePreviewImageRequest(previewUrl)).toBeNull();
	});

	it('rejects preview registrations whose real path escapes the mod directory', () => {
		const previewPath = path.join(tempDir, 'KnownMod', 'preview.png');
		const escapedPreviewPath = path.join(tempDir, 'OtherMod', 'preview.png');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');

		const realpathSpy = vi.spyOn(fs, 'realpathSync').mockReturnValue(escapedPreviewPath);

		expect(registerPreviewImage(previewPath)).toBeUndefined();

		realpathSpy.mockRestore();
	});

	it('rejects preview requests whose real path escapes the mod directory at request time', () => {
		const previewPath = path.join(tempDir, 'KnownMod', 'preview.png');
		const escapedPreviewPath = path.join(tempDir, 'OtherMod', 'preview.png');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');

		const previewUrl = registerPreviewImage(previewPath);
		const realpathSpy = vi.spyOn(fs, 'realpathSync').mockReturnValue(escapedPreviewPath);

		expect(resolvePreviewImageRequest(previewUrl!)).toBeNull();

		realpathSpy.mockRestore();
		expect(resolvePreviewImageRequest(previewUrl!)).toBe(path.resolve(previewPath));
	});

	it('rejects Block Lookup preview requests whose real path escapes the cache', () => {
		const previewPath = path.join(tempDir, 'block-lookup-rendered-previews', 'vanilla', 'cab.png');
		const escapedPreviewPath = path.join(tempDir, 'outside.png');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');

		const previewUrl = createBlockLookupPreviewImageUrl('vanilla/cab.png');
		const realpathSpy = vi.spyOn(fs, 'realpathSync').mockReturnValue(escapedPreviewPath);

		expect(resolveBlockLookupPreviewImageRequest(previewUrl!, tempDir)).toBeNull();

		realpathSpy.mockRestore();
		expect(resolveBlockLookupPreviewImageRequest(previewUrl!, tempDir)).toBe(path.resolve(previewPath));
	});

	it('returns Electron not-found responses for unregistered preview requests', () => {
		const protocol = {
			registerFileProtocol:
				vi.fn<
					(scheme: string, handler: (request: { url: string }, callback: (response: string | { error: number }) => void) => void) => void
				>()
		};
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub implements only registerFileProtocol; a full Electron Protocol cannot be constructed in tests.
		registerPreviewProtocol(protocol as unknown as Parameters<typeof registerPreviewProtocol>[0]);
		const handler = protocol.registerFileProtocol.mock.calls[0]?.[1];
		const callback = vi.fn<(response: string | { error: number }) => void>();

		if (!handler) throw new Error('missing registered preview handler');
		handler({ url: 'image://preview/not-registered' }, callback);

		expect(callback).toHaveBeenCalledWith({ error: -6 });
	});

	it('resolves Block Lookup preview images from the dedicated cache namespace', () => {
		const previewPath = path.join(tempDir, 'block-lookup-rendered-previews', 'vanilla', 'cab.png');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');

		const previewUrl = createBlockLookupPreviewImageUrl('vanilla/cab.png');

		expect(previewUrl).toBe('image://block-preview/vanilla/cab.png');
		expect(resolveBlockLookupPreviewImageRequest(previewUrl!, tempDir)).toBe(path.resolve(previewPath));
		expect(resolvePreviewImageRequest(previewUrl!)).toBeNull();
	});

	it('rejects Block Lookup preview paths outside the dedicated cache namespace', () => {
		const escapedPath = path.join(tempDir, 'outside.png');
		fs.writeFileSync(escapedPath, 'preview');

		expect(createBlockLookupPreviewImageUrl('../outside.png')).toBeUndefined();
		expect(resolveBlockLookupPreviewImageRequest('image://block-preview/../outside.png', tempDir)).toBeNull();
		expect(resolveBlockLookupPreviewImageRequest('image://block-preview/missing.png', tempDir)).toBeNull();
	});

	it('routes Block Lookup preview protocol requests through the dedicated resolver', () => {
		const previewPath = path.join(tempDir, 'block-lookup-rendered-previews', 'json', 'wheel.webp');
		fs.mkdirSync(path.dirname(previewPath), { recursive: true });
		fs.writeFileSync(previewPath, 'preview');
		const protocol = {
			registerFileProtocol:
				vi.fn<
					(scheme: string, handler: (request: { url: string }, callback: (response: string | { error: number }) => void) => void) => void
				>()
		};
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stub implements only registerFileProtocol; a full Electron Protocol cannot be constructed in tests.
		registerPreviewProtocol(protocol as unknown as Parameters<typeof registerPreviewProtocol>[0], {
			getUserDataPath: () => tempDir
		});
		const handler = protocol.registerFileProtocol.mock.calls[0]?.[1];
		const callback = vi.fn<(response: string | { error: number }) => void>();

		if (!handler) throw new Error('missing registered preview handler');
		handler({ url: createBlockLookupPreviewImageUrl('json/wheel.webp')! }, callback);

		expect(callback).toHaveBeenCalledWith(path.resolve(previewPath));
	});
});
