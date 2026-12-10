import { describe, expect, it } from 'vite-plus/test';
import api from '../../renderer/Api';
import { createGameLaunchCommand } from '../../renderer/game-launch-command';
import { ipcInvokeChannels, ipcSendChannels, ipcSubscriptionChannels } from '../../shared/ipc-contract';

function apiMethodFor(method: keyof typeof ipcInvokeChannels): 'gameRunning' | Exclude<keyof typeof ipcInvokeChannels, 'isGameRunning'> {
	return method === 'isGameRunning' ? 'gameRunning' : method;
}

function isInvokeChannel(name: string): name is keyof typeof ipcInvokeChannels {
	return Object.hasOwn(ipcInvokeChannels, name);
}

function isSendChannel(name: string): name is keyof typeof ipcSendChannels {
	return Object.hasOwn(ipcSendChannels, name);
}

function isSubscriptionChannel(name: string): name is keyof typeof ipcSubscriptionChannels {
	return Object.hasOwn(ipcSubscriptionChannels, name);
}

describe('renderer API helpers', () => {
	it('projects every invoke contract method onto the renderer API', () => {
		for (const method of Object.keys(ipcInvokeChannels).filter(isInvokeChannel)) {
			expect(typeof api[apiMethodFor(method)]).toBe('function');
		}
	});

	it('projects every send and subscription contract method onto the renderer API', () => {
		for (const method of Object.keys(ipcSendChannels).filter(isSendChannel)) {
			expect(typeof api[method]).toBe('function');
		}
		for (const method of Object.keys(ipcSubscriptionChannels).filter(isSubscriptionChannel)) {
			expect(typeof api[method]).toBe('function');
		}
	});

	it('builds TerraTech launch arguments outside the IPC adapter', () => {
		expect(
			createGameLaunchCommand({
				workshopID: BigInt(2571814511),
				modList: [
					{
						uid: 'workshop:2571814511',
						id: 'ModManager',
						type: 'workshop',
						workshopID: BigInt(2571814511)
					},
					{ uid: 'local:My Mod', id: 'MyMod', type: 'local' }
				],
				logParams: {
					'': 'debug',
					Blocks: 'info'
				},
				extraParams: `  "quoted arg"   'another arg' +flag  `
			})
		).toEqual({
			workshopID: '2571814511',
			args: [
				'+ttsmm_mod_list',
				'[[local:My:/%20Mod]]',
				'+log_level',
				'debug',
				'+log_level_Blocks',
				'info',
				'quoted arg',
				'another arg',
				'+flag'
			]
		});
	});

	it('omits the workshop id for pure vanilla launches with only Mod Manager selected', () => {
		expect(
			createGameLaunchCommand({
				workshopID: BigInt(2571814511),
				modList: [
					{
						uid: 'workshop:2571814511',
						id: 'ModManager',
						type: 'workshop',
						workshopID: BigInt(2571814511)
					}
				],
				pureVanilla: true
			})
		).toEqual({
			workshopID: null,
			args: []
		});
	});
});
