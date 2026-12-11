// @vitest-environment node

import net from 'node:net';
import os from 'node:os';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { assertConfiguredPortAvailable } from '../../../scripts/check-port-in-use';

let openServers: net.Server[] = [];

function listen(port = 0, host = 'localhost') {
	return new Promise<net.Server>((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(port, host, () => {
			openServers.push(server);
			resolve(server);
		});
	});
}

function closeServer(server: net.Server) {
	return new Promise<void>((resolve, reject) => {
		server.close((error) => {
			if (error) {
				reject(error);
				return;
			}
			resolve();
		});
	});
}

function getServerPort(server: net.Server) {
	const address = server.address();
	if (!address || typeof address === 'string') {
		throw new Error('Expected server to listen on an IP port.');
	}
	return address.port;
}

function runPortCheck(port: string | number) {
	return assertConfiguredPortAvailable({
		rawPort: String(port)
	});
}

async function waitForPortCheck(port: string | number) {
	return waitForPortCheckAttempt(port, 0);
}

async function waitForPortCheckAttempt(port: string | number, attempt: number): Promise<void> {
	try {
		await runPortCheck(port);
	} catch (error) {
		if (attempt >= 9) {
			throw error;
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
		await waitForPortCheckAttempt(port, attempt + 1);
	}
}

function getMachineIpAddress() {
	return Object.values(os.networkInterfaces())
		.flatMap((addresses) => addresses ?? [])
		.find((address) => !address.internal && address.family === 'IPv4')?.address;
}

afterEach(async () => {
	const servers = openServers;
	openServers = [];
	await Promise.all(servers.map((server) => closeServer(server)));
});

describe('check-port-in-use', () => {
	it('exits cleanly when the requested localhost port is free', async () => {
		const server = await listen();
		const port = getServerPort(server);
		openServers = [];
		await closeServer(server);

		await expect(waitForPortCheck(port)).resolves.toBeUndefined();
	});

	it('fails when the requested localhost port is already in use', async () => {
		const server = await listen();
		const port = getServerPort(server);

		await expect(runPortCheck(port)).rejects.toThrow(/already in use/);
	});

	it('fails when the requested IPv4 loopback port is already in use', async () => {
		const server = await listen(0, '127.0.0.1');
		const port = getServerPort(server);

		await expect(runPortCheck(port)).rejects.toThrow(/already in use/);
	});

	it('fails when the requested wildcard IPv4 port is already in use', async () => {
		const server = await listen(0, '0.0.0.0');
		const port = getServerPort(server);

		await expect(runPortCheck(port)).rejects.toThrow(/already in use/);
	});

	it('fails when the requested machine IP port is already in use', async (ctx) => {
		const machineIpAddress = getMachineIpAddress();
		if (!machineIpAddress) {
			ctx.skip();
			return;
		}
		const server = await listen(0, machineIpAddress);
		const port = getServerPort(server);

		await expect(runPortCheck(port)).rejects.toThrow(/already in use/);
	});

	it('fails when the requested IPv6 loopback port is already in use', async (ctx) => {
		let server: net.Server;
		try {
			server = await listen(0, '::1');
		} catch (error) {
			if (error instanceof Error && 'code' in error && error.code === 'EADDRNOTAVAIL') {
				ctx.skip();
				return;
			}
			throw error;
		}
		const port = getServerPort(server);

		await expect(runPortCheck(port)).rejects.toThrow(/already in use/);
	});

	it('parses PORT the same way as the Vite config', async () => {
		const server = await listen();
		const port = getServerPort(server);

		await expect(runPortCheck(`${port}abc`)).rejects.toThrow(/already in use/);
	});
});
