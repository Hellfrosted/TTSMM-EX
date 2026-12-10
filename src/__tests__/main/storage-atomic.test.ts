import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Effect } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';
import { writeBytesFileAtomicEffect, writeUtf8FileAtomicEffect } from '../../main/storage';

let directory = '';

afterEach(() => {
	vi.restoreAllMocks();
	if (directory) {
		fs.rmSync(directory, { recursive: true, force: true });
		directory = '';
	}
});

function createDirectory() {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsmm-atomic-'));
	return directory;
}

it('replaces an existing file without first removing its pathname', () => {
	const dir = createDirectory();
	const file = path.join(dir, 'config.json');
	fs.writeFileSync(file, 'old');
	const rename = fs.renameSync;
	const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((source, destination) => {
		expect(fs.readFileSync(file, 'utf8')).toBe('old');
		return rename(source, destination);
	}) as typeof fs.renameSync);
	Effect.runSync(writeUtf8FileAtomicEffect(file, 'new'));
	expect(fs.readFileSync(file, 'utf8')).toBe('new');
	expect(spy).toHaveBeenCalledTimes(1);
});

it('fsyncs the temp file before renaming it into place', () => {
	const dir = createDirectory();
	const file = path.join(dir, 'config.json');
	const fsync = fs.fsyncSync;
	const fsyncSpy = vi.spyOn(fs, 'fsyncSync').mockImplementation(((fd) => fsync(fd)) as typeof fs.fsyncSync);
	const renameSpy = vi.spyOn(fs, 'renameSync');
	Effect.runSync(writeUtf8FileAtomicEffect(file, 'new'));
	expect(fs.readFileSync(file, 'utf8')).toBe('new');
	expect(fsyncSpy.mock.invocationCallOrder[0]).toBeLessThan(renameSpy.mock.invocationCallOrder[0]!);
});

it('makes no unlinkSync calls on the happy path when no stale temp siblings exist', () => {
	const dir = createDirectory();
	const file = path.join(dir, 'config.json');
	const unlinkSpy = vi.spyOn(fs, 'unlinkSync');
	Effect.runSync(writeUtf8FileAtomicEffect(file, 'new'));
	expect(fs.readFileSync(file, 'utf8')).toBe('new');
	expect(unlinkSpy).not.toHaveBeenCalled();
});

it('sweeps orphaned temp siblings for the target file only', () => {
	const dir = createDirectory();
	const file = path.join(dir, 'config.json');
	const orphan = `${file}.123-456.tmp`;
	const unrelated = path.join(dir, 'other.json.123-456.tmp');
	fs.writeFileSync(file, 'old');
	fs.writeFileSync(orphan, 'stale');
	fs.writeFileSync(unrelated, 'keep');
	Effect.runSync(writeUtf8FileAtomicEffect(file, 'new'));
	expect(fs.readFileSync(file, 'utf8')).toBe('new');
	expect(fs.existsSync(orphan)).toBe(false);
	expect(fs.existsSync(unrelated)).toBe(true);
});

it('writes binary contents atomically', () => {
	const dir = createDirectory();
	const file = path.join(dir, 'preview.jpg');
	Effect.runSync(writeBytesFileAtomicEffect(file, new Uint8Array([1, 2, 3])));
	expect(fs.readFileSync(file)).toEqual(Buffer.from([1, 2, 3]));
});
