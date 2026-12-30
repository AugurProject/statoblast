import { afterEach, describe, expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { networkProfilePath } from '@zoltar/bot-shared/config/profiles'
import { saveOperatorSettings } from '#config/settings-store'
import { assertDistinctPersistentPaths } from '#config/configuration'
import { serveSepoliaChainIdRpc } from '../support/sepolia-rpc.ts'
import { executable, releaseBotProcesses, runSource, settings, startBot, temporaryDirectory, trackedServerUrl, unusedPort, waitForStateValue } from '../support/bot-process.ts'

const deployExecutorSource = join(import.meta.dir, '..', '..', 'src', 'cli', 'deploy-executor.ts')

afterEach(releaseBotProcesses)

async function runToExit(configurationPath: string, arguments_: readonly string[] = [], extraEnvironment: Record<string, string> = {}) {
	const child = Bun.spawn([executable, runSource, ...arguments_], {
		env: { ...process.env, ...extraEnvironment, OPEN_ORACLE_ARBITRAGER_CONFIG: configurationPath },
		stderr: 'pipe',
		stdout: 'pipe',
	})
	const [exitCode, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
	return { exitCode, output: `${stdout}${stderr}` }
}

describe('file-only startup configuration', () => {
	test('documents the saved default and opt-in executor RPC policies', async () => {
		const child = Bun.spawn([executable, deployExecutorSource, '--help'], { env: { ...process.env }, stderr: 'pipe', stdout: 'pipe' })
		const [exitCode, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
		expect(exitCode, stderr).toBe(0)
		expect(stdout).toContain('Optional; saved quorum 2 requires two')
		expect(stdout).toContain('defaults to one reader')
	})

	test('rejects an operator file reused as a runtime persistence file', () => {
		expect(() => assertDistinctPersistentPaths('/state/operator.json', { historyFile: '/state/history.jsonl', positionFile: '/state/positions.json', priceHistoryFile: '/state/nested/../operator.json' })).toThrow('must use distinct paths')
		// The settlement journal is derived from the position file, so the operator file may not sit there either.
		expect(() => assertDistinctPersistentPaths('/state/positions.json.settlements', { historyFile: '/state/history.jsonl', positionFile: '/state/positions.json', priceHistoryFile: '/state/prices.jsonl' })).toThrow('must use distinct paths')
	})

	test('rejects every command-line argument', async () => {
		const directory = await temporaryDirectory()
		const result = await runToExit(join(directory, 'missing.json'), ['--help'])
		expect(result.exitCode).toBe(1)
		expect(result.output).toContain('accepts no command-line arguments')
	})

	test('explains how to create the required configuration file', async () => {
		const directory = await temporaryDirectory()
		const result = await runToExit(join(directory, 'missing.json'))
		expect(result.exitCode).toBe(1)
		expect(result.output).toMatch(/Missing operator configuration.*install -m 600 config\/operator.example.json/)
		expect(result.output).toContain('config/operator.example.json')
	})

	test('reports a failed scan with UTC time and network when the RPC serves the wrong chain', async () => {
		const directory = await temporaryDirectory()
		const saved = settings(trackedServerUrl(serveSepoliaChainIdRpc()), 4173)
		saved.runtime.once = true
		saved.runtime.ui = false
		saved.runtime.positionFile = join(directory, 'positions.json')
		saved.runtime.historyFile = join(directory, 'history.jsonl')
		saved.runtime.priceHistoryFile = join(directory, 'prices.jsonl')
		const path = join(directory, 'operator.json')
		await saveOperatorSettings(path, saved)
		const result = await runToExit(path)
		expect(result.exitCode).toBe(1)
		const summaries = result.output.split('\n').filter(line => line.includes('ProcessedMs='))
		expect(summaries).toHaveLength(1)
		expect(summaries[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} Ethereum mainnet unknown: ProcessedMs=\d+/)
		expect(summaries[0]).toContain('status=failed')
		expect(summaries[0]).not.toContain('activeReports=')
	})

	test('starts from saved RPC settings without an operational environment', async () => {
		const directory = await temporaryDirectory()
		const path = join(directory, 'operator.json')
		await saveOperatorSettings(path, settings('https://saved.example/', 4173))
		const child = Bun.spawn([executable, '-e', "const { loadConfiguration } = await import('./src/config/configuration.ts'); const value = await loadConfiguration(); console.log(JSON.stringify({ connectivity: value.connectivity, quorumRpcUrls: value.quorumRpcUrls, rpcQuorum: value.rpcQuorum }))"], {
			cwd: join(import.meta.dir, '..', '..'),
			env: { OPEN_ORACLE_ARBITRAGER_CONFIG: path, PATH: process.env['PATH'] },
			stderr: 'pipe',
			stdout: 'pipe',
		})
		const [exitCode, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
		expect(exitCode, stderr).toBe(0)
		expect(JSON.parse(stdout)).toEqual({
			connectivity: {
				publicRpcUrls: ['https://saved.example/'],
				readRpcUrl: 'https://saved.example/',
			},
			quorumRpcUrls: [],
			rpcQuorum: 2,
		})
	})

	test('keeps the saved quorum authoritative without rewriting the process environment', async () => {
		const directory = await temporaryDirectory()
		for (const [rpcQuorum, environmentQuorum] of [
			[1, '2'],
			[2, '1'],
		] as const) {
			const path = join(directory, `operator-${rpcQuorum.toString()}.json`)
			const saved = settings('https://saved.example/', 4173)
			await saveOperatorSettings(path, { ...saved, connectivity: { ...saved.connectivity, rpcQuorum } })
			const child = Bun.spawn([executable, '-e', "const { loadConfiguration } = await import('./src/config/configuration.ts'); const value = await loadConfiguration(); console.log(JSON.stringify({ environment: process.env['ZOLTAR_BOT_RPC_QUORUM'], rpcQuorum: value.rpcQuorum }))"], {
				cwd: join(import.meta.dir, '..', '..'),
				env: { ...process.env, OPEN_ORACLE_ARBITRAGER_CONFIG: path, ZOLTAR_BOT_RPC_QUORUM: environmentQuorum },
				stderr: 'pipe',
				stdout: 'pipe',
			})
			const [exitCode, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
			expect(exitCode, stderr).toBe(0)
			expect(JSON.parse(stdout)).toEqual({ environment: environmentQuorum, rpcQuorum })
		}
	})

	test('makes the selected chain profile quorum authoritative for deploy-executor endpoint validation', async () => {
		const directory = await temporaryDirectory()
		for (const [activeRpcQuorum, sepoliaRpcQuorum, environmentQuorum] of [
			[1, 2, '1'],
			[2, 1, '2'],
		] as const) {
			const path = join(directory, `deploy-${activeRpcQuorum.toString()}-${sepoliaRpcQuorum.toString()}.json`)
			const active = settings('http://127.0.0.1:1/', 4173)
			await saveOperatorSettings(path, { ...active, connectivity: { ...active.connectivity, rpcQuorum: activeRpcQuorum } })
			const sepoliaSettings = settings('http://127.0.0.1:1/', 4173)
			sepoliaSettings.centralizedMarkets = { ...sepoliaSettings.centralizedMarkets, assetChainId: 11_155_111 }
			sepoliaSettings.network = 'sepolia'
			sepoliaSettings.connectivity = { ...sepoliaSettings.connectivity, rpcQuorum: sepoliaRpcQuorum }
			await saveOperatorSettings(networkProfilePath(path, 'sepolia'), sepoliaSettings)
			const child = Bun.spawn([executable, deployExecutorSource, '--network=sepolia', '--rpc-url=http://127.0.0.1:1'], {
				env: {
					...process.env,
					OPEN_ORACLE_ARBITRAGER_CONFIG: path,
					PRIVATE_KEY: `0x${'11'.repeat(32)}`,
					ZOLTAR_BOT_RPC_QUORUM: environmentQuorum,
				},
				stderr: 'pipe',
				stdout: 'pipe',
			})
			const [exitCode, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
			const output = `${stdout}${stderr}`
			expect(exitCode).toBe(1)
			if (sepoliaRpcQuorum === 1) expect(output).not.toContain('does not satisfy the saved RPC agreement requirement')
			else expect(output).toContain('does not satisfy the saved RPC agreement requirement')
		}
		const mismatchedPath = join(directory, 'deploy-mismatched-profile.json')
		await saveOperatorSettings(mismatchedPath, settings('http://127.0.0.1:1/', 4173))
		await saveOperatorSettings(networkProfilePath(mismatchedPath, 'sepolia'), settings('http://127.0.0.1:1/', 4173))
		const mismatched = Bun.spawn([executable, deployExecutorSource, '--network=sepolia', '--rpc-url=http://127.0.0.1:1'], {
			env: { ...process.env, OPEN_ORACLE_ARBITRAGER_CONFIG: mismatchedPath, PRIVATE_KEY: `0x${'11'.repeat(32)}` },
			stderr: 'pipe',
			stdout: 'pipe',
		})
		const [mismatchedExitCode, mismatchedStderr] = await Promise.all([mismatched.exited, new Response(mismatched.stderr).text()])
		expect(mismatchedExitCode).toBe(1)
		expect(mismatchedStderr).toContain('The sepolia profile contains mainnet settings')
	})

	test('defaults deploy-executor to one reader when the operator file is missing', async () => {
		const directory = await temporaryDirectory()
		const child = Bun.spawn([executable, deployExecutorSource, '--network=sepolia', '--rpc-url=http://127.0.0.1:1'], {
			env: {
				...process.env,
				OPEN_ORACLE_ARBITRAGER_CONFIG: join(directory, 'missing.json'),
				PRIVATE_KEY: `0x${'11'.repeat(32)}`,
			},
			stderr: 'pipe',
			stdout: 'pipe',
		})
		const [exitCode, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
		expect(exitCode).toBe(1)
		expect(stdout).toContain('predicted=')
		expect(`${stdout}${stderr}`).not.toContain('does not satisfy the saved RPC agreement requirement')
	})

	test('rejects invalid file settings before RPC activity', async () => {
		const directory = await temporaryDirectory()
		const path = join(directory, 'operator.json')
		const value = settings('http://127.0.0.1:1/', 4173)
		await saveOperatorSettings(path, value)
		const document = JSON.parse(await Bun.file(path).text()) as { runtime: { maxHedgeSlippageBps: number } }
		document.runtime.maxHedgeSlippageBps = 1001
		await writeFile(path, JSON.stringify(document), { encoding: 'utf8', mode: 0o600 })
		const result = await runToExit(path)
		expect(result.exitCode).toBe(1)
		expect(result.output).toContain('maxHedgeSlippageBps must be an integer from 0 to 1000')
	})

	test('keeps the dashboard running when the configured RPC is offline at startup', async () => {
		const directory = await temporaryDirectory()
		const dashboardPort = await unusedPort()
		const rpcPort = await unusedPort([dashboardPort])
		const value = settings(`http://127.0.0.1:${rpcPort.toString()}/`, dashboardPort)
		value.runtime.historyFile = join(directory, 'history.jsonl')
		value.runtime.positionFile = join(directory, 'positions.json')
		value.runtime.priceHistoryFile = join(directory, 'prices.jsonl')
		const path = join(directory, 'operator.json')
		await saveOperatorSettings(path, value)
		const { child, origin } = await startBot(path, dashboardPort)
		const snapshot = await waitForStateValue(origin, 'status', 'connectivity-degraded')
		expect(snapshot['status'], JSON.stringify(snapshot)).toBe('connectivity-degraded')
		expect(child.exitCode).toBeNull()
	})
})
