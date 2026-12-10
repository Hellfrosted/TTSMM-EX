import net from 'node:net';
import os from 'node:os';
import { isExecutedDirectly } from './lib/is-main';
import { fenceMessage, terminalStyle } from './lib/terminal-style';

interface PortCheckOptions {
	hosts?: Array<string | undefined>;
	port?: number;
	rawPort?: string;
}

export function parseConfiguredPort(rawPort = process.env.PORT || '1212') {
	return Number.parseInt(rawPort, 10);
}

export function getMachineHosts(networkInterfaces = os.networkInterfaces()) {
	return Object.values(networkInterfaces).flatMap((addresses) =>
		(addresses ?? []).flatMap((address) => (!address.internal && address.family === 'IPv4' ? [address.address] : []))
	);
}

export function createProbeHosts(machineHosts = getMachineHosts()) {
	return [undefined, '0.0.0.0', '127.0.0.1', 'localhost', '::1', ...machineHosts];
}

export function assertPortAvailable(port: number, host: string | undefined) {
	return new Promise<void>((resolve, reject) => {
		const server = net.createServer();
		server.once('error', (error: NodeJS.ErrnoException) => {
			if (error.code === 'EADDRINUSE') {
				reject(
					new Error(
						fenceMessage(
							`Port "${port}" on "localhost" is already in use`,
							'Another process is already listening on that port',
							'use another port, for example `PORT=4343 pnpm run dev`'
						)
					)
				);
				return;
			}

			if (error.code === 'EADDRNOTAVAIL') {
				resolve();
				return;
			}

			reject(error);
		});
		const onListening = () => {
			server.close((error) => {
				if (error) {
					reject(error);
					return;
				}
				resolve();
			});
		};
		if (host === undefined) {
			server.listen(port, onListening);
			return;
		}
		server.listen(port, host, onListening);
	});
}

export async function assertConfiguredPortAvailable(options: PortCheckOptions = {}) {
	const port = options.port ?? parseConfiguredPort(options.rawPort);
	const hosts = options.hosts ?? createProbeHosts();
	await hosts.reduce((previousCheck, host) => previousCheck.then(() => assertPortAvailable(port, host)), Promise.resolve());
}

export async function runCheckPortInUseCli(options: PortCheckOptions = {}) {
	try {
		await assertConfiguredPortAvailable(options);
		return 0;
	} catch (error) {
		console.error(terminalStyle.danger(error instanceof Error ? error.message : String(error)));
		return 1;
	}
}

if (isExecutedDirectly(import.meta.url)) {
	void runCheckPortInUseCli().then((exitCode) => {
		process.exit(exitCode);
	});
}
