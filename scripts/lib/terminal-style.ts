import { styleText } from 'node:util';

type TerminalStyleFormat = Parameters<typeof styleText>[0];

const paint = (format: TerminalStyleFormat, message: string) => styleText(format, message);

const sentence = (text: string) => text.trim().replace(/\.+$/, '');

export const printAndAssertSmokeOutput = (output: { error?: string }, status: number | null, testName: string) => {
	console.log(JSON.stringify(output, null, 2));
	if (status !== 0 || output.error) {
		throw new Error(output.error || `${testName} smoke test failed with exit code ${status}`);
	}
};

export const fenceMessage = (what: string, why: string, fix: string) => `${sentence(what)}. ${sentence(why)}. Fix: ${sentence(fix)}`;

export const terminalStyle = {
	bold: (message: string) => paint('bold', message),
	cyan: (message: string) => paint('cyan', message),
	danger: (message: string) => paint(['whiteBright', 'bgRed', 'bold'], message),
	error: (message: string) => paint('red', message),
	success: (message: string) => paint('green', message),
	successCommand: (message: string) => paint(['whiteBright', 'bgGreen', 'bold'], message),
	warning: (message: string) => paint('yellow', message),
	warningBanner: (message: string) => paint(['whiteBright', 'bgYellow', 'bold'], message)
};
