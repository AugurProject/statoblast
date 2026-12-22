import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { privateKeyToAccount } from '../src/ethereum.ts'
import { acquireBotProcessLocks, createBotShutdownController, runBotMain, throwLockAcquisitionCause, withBotProcessLocks, type BotProcessLockOptions } from '../src/execution/bot-process-locks.ts'
import { tryNativeFileLock } from '../src/execution/native-file-lock.ts'
import { acquireExecutionSignerLock } from '../src/execution/process-lock.ts'

const directories: string[] = []
const releases: (() => Promise<void>)[] = []

afterEach(async () => {
	for (const release of releases.splice(0).reverse()) await release()
	await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

async function stateFile(name: string) {
	const directory = await mkdtemp(join(tmpdir(), 'zoltar-bot-lock-'))
	directories.push(directory)
	return join(directory, name)
}

const CHAOS: BotProcessLockOptions = { label: 'chaos-bot' }
const acquireChaosProcessLocks = (settings: Parameters<typeof acquireBotProcessLocks>[0], acquirers?: BotProcessLockOptions['acquirers']) => acquireBotProcessLocks(settings, acquirers === undefined ? CHAOS : { ...CHAOS, acquirers })

const botProcessLocksModuleUrl = pathToFileURL(resolve(import.meta.dir, '../src/execution/bot-process-locks.ts')).href

function spawnLockSubprocess(script: string) {
	return Bun.spawn([process.execPath, '--eval', script], { cwd: resolve(import.meta.dir, '..'), stderr: 'pipe', stdout: 'pipe' })
}

/** Runs `script` in a Bun subprocess, drives it with `interact`, and always reaps the subprocess afterwards. */
async function withLockSubprocess(script: string, interact: (child: ReturnType<typeof spawnLockSubprocess>) => Promise<void>) {
	const child = spawnLockSubprocess(script)
	try {
		await interact(child)
	} finally {
		if (child.exitCode === null) child.kill('SIGKILL')
		await child.exited
	}
}

describe('bot process locks', () => {
	test('opens a dashboard session on signer contention while retaining state ownership and requiring a fresh lock to resume', async () => {
		const privateKey = `0x${'70'.repeat(32)}` as const
		const address = privateKeyToAccount(privateKey).address
		const signerLockRoot = await stateFile('locks')
		const owner = await acquireBotProcessLocks({ chainId: 1, execute: true, privateKey, signerLockRoot, stateFile: await stateFile('owner.json') }, { label: 'open-oracle-arbitrager' })
		releases.push(owner.release)
		const settings = { chainId: 1, execute: true, privateKey, signerLockRoot, stateFile: await stateFile('dashboard.json') }
		const dashboard = await acquireBotProcessLocks(settings, { ...CHAOS, allowSignerConflict: true })
		releases.push(dashboard.release)
		expect(dashboard.startupSignerConflict).toContain('open-oracle-arbitrager')
		expect(dashboard.startupSignerConflict).not.toContain(signerLockRoot)
		await expect(acquireChaosProcessLocks({ ...settings, execute: false, privateKey: undefined })).rejects.toThrow('already locked')
		await expect(dashboard.acquireSigner(address)).rejects.toThrow('already locked')
		await owner.release()
		await dashboard.commitSigner(address, await dashboard.acquireSigner(address))
		expect(dashboard.startupSignerConflict).toBeUndefined()
		await expect(acquireChaosProcessLocks({ ...settings, stateFile: await stateFile('contender.json') })).rejects.toThrow('already locked')
	})

	for (const execute of [true, false]) {
		test(`identifies its signer lock owner after ${execute ? 'live' : 'dry-run dashboard'} startup and signer changes`, async () => {
			const privateKey = `0x${'68'.repeat(32)}` as const
			const address = privateKeyToAccount(privateKey).address
			const signerLockRoot = await stateFile('locks')
			const locks = await acquireBotProcessLocks({ chainId: 11_155_111, execute, privateKey, signerLockRoot, stateFile: await stateFile('owner.json') }, { ...CHAOS, allowSignerConflict: !execute })
			releases.push(locks.release)
			const path = join(signerLockRoot, `11155111-${address.toLowerCase()}.lock`)
			expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ bot: CHAOS.label, chainId: 11_155_111, pid: process.pid, signer: address })
			await expect(acquireChaosProcessLocks({ chainId: 11_155_111, execute: true, privateKey, signerLockRoot, stateFile: await stateFile('competitor.json') })).rejects.toThrow(`"bot":"${CHAOS.label}"`)
			const nextAddress = privateKeyToAccount(`0x${'69'.repeat(32)}`).address
			const nextLock = await locks.acquireSigner(nextAddress)
			await locks.commitSigner(nextAddress, nextLock)
			expect(JSON.parse(await readFile(join(signerLockRoot, `11155111-${nextAddress.toLowerCase()}.lock`), 'utf8'))).toMatchObject({ bot: CHAOS.label, signer: nextAddress })
		})
	}

	test('retains a partially acquired state lock when its first cleanup attempt fails', async () => {
		let stateReleases = 0
		const stateLock = {
			path: 'state.lock',
			release: async () => {
				stateReleases += 1
				if (stateReleases === 1) throw new Error('transient state cleanup failure')
			},
		}
		await expect(
			acquireChaosProcessLocks(
				{ chainId: 1, execute: true, privateKey: `0x${'11'.repeat(32)}`, stateFile: 'state.json' },
				{
					acquireSigner: async () => {
						throw new Error('signer already locked')
					},
					acquireState: async () => stateLock,
				},
			).catch(throwLockAcquisitionCause),
		).rejects.toThrow('signer already locked')
		expect(stateReleases).toBe(2)
	})

	test('reuses a provisional signer lock after its first cleanup attempt fails', async () => {
		const firstKey = `0x${'11'.repeat(32)}` as const
		const secondKey = `0x${'22'.repeat(32)}` as const
		const firstAddress = privateKeyToAccount(firstKey).address
		const secondAddress = privateKeyToAccount(secondKey).address
		let signerAcquisitions = 0
		let secondReleases = 0
		const firstLock = { path: 'first.lock', release: async () => undefined }
		const secondLock = {
			path: 'second.lock',
			release: async () => {
				secondReleases += 1
				if (secondReleases === 1) throw new Error('transient signer cleanup failure')
			},
		}
		const locks = await acquireChaosProcessLocks(
			{ chainId: 1, execute: true, privateKey: firstKey, stateFile: 'state.json' },
			{
				acquireSigner: async (_chainId, address) => {
					signerAcquisitions += 1
					return address.toLowerCase() === firstAddress.toLowerCase() ? firstLock : secondLock
				},
				acquireState: async () => ({ path: 'state.lock', release: async () => undefined }),
			},
		)
		const provisional = await locks.acquireSigner(secondAddress)
		await expect(locks.discardSigner(secondAddress, provisional)).rejects.toThrow('transient signer cleanup failure')
		const reused = await locks.acquireSigner(secondAddress)
		expect(reused).toBe(secondLock)
		expect(signerAcquisitions).toBe(2)
		await locks.commitSigner(secondAddress, reused)
		await locks.release()
		expect(secondReleases).toBe(2)
	})

	test('allows only one live process to use a signer on a chain and releases a partially acquired state lock', async () => {
		const privateKey = `0x${'11'.repeat(32)}` as const
		const firstState = await stateFile('first.json')
		const secondState = await stateFile('second.json')
		const first = await acquireChaosProcessLocks({ chainId: 1, execute: true, privateKey, stateFile: firstState })
		releases.push(first.release)
		await expect(acquireChaosProcessLocks({ chainId: 1, execute: true, privateKey, stateFile: secondState })).rejects.toThrow('already locked')
		const recoveredStateLock = await acquireChaosProcessLocks({ chainId: 1, execute: false, privateKey: undefined, stateFile: secondState })
		releases.push(recoveredStateLock.release)
	})

	test('transfers signer exclusivity when the active signer changes', async () => {
		const firstKey = `0x${'11'.repeat(32)}` as const
		const secondKey = `0x${'22'.repeat(32)}` as const
		const competingKey = `0x${'33'.repeat(32)}` as const
		const firstState = await stateFile('first.json')
		const competingState = await stateFile('competing.json')
		const first = await acquireChaosProcessLocks({ chainId: 1, execute: true, privateKey: firstKey, stateFile: firstState })
		releases.push(first.release)
		const competing = await acquireChaosProcessLocks({ chainId: 1, execute: true, privateKey: competingKey, stateFile: competingState })
		releases.push(competing.release)
		const firstAddress = privateKeyToAccount(firstKey).address
		await expect(competing.acquireSigner(firstAddress)).rejects.toThrow('already locked')
		const secondAddress = privateKeyToAccount(secondKey).address
		const nextLock = await first.acquireSigner(secondAddress)
		await first.commitSigner(secondAddress, nextLock)
		const releasedFirstSigner = await competing.acquireSigner(firstAddress)
		await releasedFirstSigner?.release()
	})

	test('releases state and signer locks after graceful SIGTERM shutdown and dashboard drain', async () => {
		const state = await stateFile('state.json')
		const privateKey = `0x${'44'.repeat(32)}` as const
		const script = `
			import { acquireBotProcessLocks, createBotShutdownController, botDashboardLifecycle } from ${JSON.stringify(botProcessLocksModuleUrl)}
			{
				using shutdown = createBotShutdownController()
				const locks = await acquireBotProcessLocks({ chainId: 1, execute: true, privateKey: ${JSON.stringify(privateKey)}, stateFile: ${JSON.stringify(state)} }, { label: 'chaos-bot' })
				try {
					await using dashboardLifecycle = botDashboardLifecycle({
						stop: async () => {
							console.log('draining')
							await Bun.sleep(250)
						},
					})
					console.log('ready')
					while (!shutdown.isRequested()) await shutdown.wait(60_000)
				} finally {
					await locks.release()
				}
			}
		`
		await withLockSubprocess(script, async child => {
			const reader = child.stdout.getReader()
			const decoder = new TextDecoder()
			let output = ''
			const readUntil = async (target: string) => {
				while (!output.includes(target)) {
					const next = await reader.read()
					if (next.done) throw new Error(`Lock subprocess stopped before reporting ${target}: ${await new Response(child.stderr).text()}`)
					output += decoder.decode(next.value, { stream: true })
				}
			}
			await readUntil('ready')
			child.kill('SIGTERM')
			await readUntil('draining')
			await expect(acquireChaosProcessLocks({ chainId: 1, execute: true, privateKey, stateFile: state })).rejects.toThrow('already locked')
			reader.releaseLock()
			expect(await child.exited).toBe(0)
		})
		const replacement = await acquireChaosProcessLocks({ chainId: 1, execute: true, privateKey, stateFile: state })
		releases.push(replacement.release)
	})

	test('cleans up when SIGTERM arrives before asynchronous lock acquisition returns', async () => {
		const state = await stateFile('state.json')
		const privateKey = `0x${'55'.repeat(32)}` as const
		const script = `
			import { acquireBotProcessLocks, createBotShutdownController, withBotProcessLocks } from ${JSON.stringify(botProcessLocksModuleUrl)}
			using shutdown = createBotShutdownController()
			const options = { label: 'chaos-bot' }
			const settings = { chainId: 1, execute: true, privateKey: ${JSON.stringify(privateKey)}, stateFile: ${JSON.stringify(state)} }
			await withBotProcessLocks(settings, options, shutdown, async () => {
				throw new Error('locked work must not run after shutdown')
			}, async (current, currentOptions) => {
				const acquired = await acquireBotProcessLocks(current, currentOptions)
				console.log('locked-before-return')
				await shutdown.wait(60_000)
				return acquired
			})
		`
		await withLockSubprocess(script, async child => {
			const reader = child.stdout.getReader()
			const next = await reader.read()
			if (next.done || !new TextDecoder().decode(next.value).includes('locked-before-return')) throw new Error(`Lock subprocess stopped before acquisition pause: ${await new Response(child.stderr).text()}`)
			reader.releaseLock()
			child.kill('SIGTERM')
			expect(await child.exited).toBe(0)
		})
		const replacement = await acquireChaosProcessLocks({ chainId: 1, execute: true, privateKey, stateFile: state })
		releases.push(replacement.release)
	})

	test('wakes the scheduler wait without requesting shutdown', async () => {
		using shutdown = createBotShutdownController()
		const waiting = shutdown.wait(60_000)
		shutdown.wake()
		await waiting
		expect(shutdown.isRequested()).toBe(false)
		await shutdown.wait(1)
	})

	test('allows only one chaos process to own a durable state journal', async () => {
		const state = await stateFile('state.json')
		const first = await acquireChaosProcessLocks({ chainId: 1, execute: false, privateKey: undefined, stateFile: state })
		releases.push(first.release)
		await expect(acquireChaosProcessLocks({ chainId: 1, execute: false, privateKey: undefined, stateFile: state })).rejects.toThrow('already locked')
	})

	test('uses a configured durable lock root to coordinate one signer across instances', async () => {
		const privateKey = `0x${'66'.repeat(32)}` as const
		const lockRoot = join(await mkdtemp(join(tmpdir(), 'zoltar-chaos-signer-lock-')), 'locks')
		directories.push(lockRoot.slice(0, -'/locks'.length))
		const first = await acquireChaosProcessLocks({ chainId: 11_155_111, execute: true, privateKey, signerLockRoot: lockRoot, stateFile: await stateFile('durable-first.json') })
		releases.push(first.release)
		await expect(acquireChaosProcessLocks({ chainId: 11_155_111, execute: true, privateKey, signerLockRoot: lockRoot, stateFile: await stateFile('durable-second.json') })).rejects.toThrow('already locked')
	})

	test('places signer locks under ZOLTAR_BOT_SIGNER_LOCK_ROOT when no explicit root is supplied', async () => {
		const privateKey = `0x${'67'.repeat(32)}` as const
		const address = privateKeyToAccount(privateKey).address
		const parent = await mkdtemp(join(tmpdir(), 'zoltar-env-signer-lock-'))
		directories.push(parent)
		const lockRoot = join(parent, 'locks')
		const previous = process.env['ZOLTAR_BOT_SIGNER_LOCK_ROOT']
		process.env['ZOLTAR_BOT_SIGNER_LOCK_ROOT'] = lockRoot
		try {
			const direct = await acquireExecutionSignerLock(11_155_111, address, 'test-bot')
			expect(direct.path).toBe(join(lockRoot, `11155111-${address.toLowerCase()}.lock`))
			await direct.release()
			const locks = await acquireChaosProcessLocks({ chainId: 11_155_111, execute: true, privateKey, stateFile: await stateFile('env-root.json') })
			releases.push(locks.release)
			await expect(acquireExecutionSignerLock(11_155_111, address, 'test-bot', lockRoot)).rejects.toThrow('already locked')
		} finally {
			if (previous === undefined) delete process.env['ZOLTAR_BOT_SIGNER_LOCK_ROOT']
			else process.env['ZOLTAR_BOT_SIGNER_LOCK_ROOT'] = previous
		}
	})

	test('acquires global signer exclusivity when a dry-run process transitions to live execution', async () => {
		const privateKey = `0x${'55'.repeat(32)}` as const
		const address = privateKeyToAccount(privateKey).address
		const first = await acquireChaosProcessLocks({ chainId: 1, execute: false, privateKey, stateFile: await stateFile('dry-run.json') })
		releases.push(first.release)
		const liveSignerLock = await first.acquireSigner(address)
		await first.commitSigner(address, liveSignerLock)
		const competitor = await acquireChaosProcessLocks({ chainId: 1, execute: false, privateKey, stateFile: await stateFile('competitor.json') })
		releases.push(competitor.release)
		await expect(competitor.acquireSigner(address)).rejects.toThrow('already locked')
	})

	test('shutdown request interrupts a long polling wait and remains idempotent', async () => {
		using shutdown = createBotShutdownController()
		const startedAt = Date.now()
		const waiting = shutdown.wait(60_000)
		shutdown.requestShutdown()
		shutdown.requestShutdown()
		// The bounds only need to separate an interrupted wait from the 60 s one, so loaded runners get ample headroom.
		await expect(Promise.race([waiting.then(() => 'stopped'), Bun.sleep(2_000).then(() => 'timed-out')])).resolves.toBe('stopped')
		expect(Date.now() - startedAt).toBeLessThan(10_000)
		expect(shutdown.isRequested()).toBe(true)
	})

	test('holds process locks only while the locked work runs', async () => {
		const settings = { chainId: 1, execute: false, privateKey: undefined, stateFile: await stateFile('locked.json') }
		const result = await withBotProcessLocks(settings, CHAOS, { isRequested: () => false }, async () => {
			await expect(acquireChaosProcessLocks(settings)).rejects.toThrow('already locked')
			return 'finished'
		})
		expect(result).toBe('finished')
		const successor = await acquireChaosProcessLocks(settings)
		await successor.release()
	})

	test('skips locked work when shutdown was requested during lock acquisition', async () => {
		const settings = { chainId: 1, execute: false, privateKey: undefined, stateFile: await stateFile('stopping.json') }
		let ran = false
		const result = await withBotProcessLocks(settings, CHAOS, { isRequested: () => true }, async () => {
			ran = true
		})
		expect(result).toBeUndefined()
		expect(ran).toBe(false)
		const successor = await acquireChaosProcessLocks(settings)
		await successor.release()
	})

	test('rethrows a lock acquisition failure that retained nothing unchanged', async () => {
		const unrelated = new Error('unrelated')
		await expect(throwLockAcquisitionCause(unrelated)).rejects.toBe(unrelated)
	})

	test('reports a failed bot entry point by message and exit code', async () => {
		const previousExitCode = process.exitCode
		const originalError = console.error
		const messages: unknown[] = []
		console.error = (...values: unknown[]) => {
			messages.push(...values)
		}
		try {
			runBotMain(async () => {
				throw new Error('startup failed')
			})
			await Bun.sleep(0)
			expect(messages).toEqual(['startup failed'])
			expect(process.exitCode).toBe(1)
		} finally {
			console.error = originalError
			// Bun keeps a failing exit code when it is reset to undefined, so restore an explicit success code.
			process.exitCode = previousExitCode ?? 0
		}
	})
})

test('an invalid descriptor is a native lock error, not contention', () => {
	expect(() => tryNativeFileLock(-1)).toThrow('EBADF')
})
