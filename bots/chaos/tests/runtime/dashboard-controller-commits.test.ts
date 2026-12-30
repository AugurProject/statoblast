import { describe, expect, test } from 'bun:test'
import type { Hex } from '@zoltar/bot-shared/ethereum'
import { ConfigurationCommitIndeterminate, ConfigurationCommittedSafelyPaused } from '../../src/runtime/configuration-commit.ts'
import { settings, secondPrivateKey, configuredSettings, settingsUpdate, runtimeState, completeSignerScan, noopController, captureFailure } from '../support/dashboard-controller.ts'

describe('chaos dashboard configuration commits', () => {
	test('does not begin a resume when the pre-configuration safety checkpoint cannot persist', async () => {
		const current = configuredSettings(true, true)
		const state = runtimeState(current)
		completeSignerScan(state, current)
		let configurationSaveCount = 0
		let lockCommitCount = 0
		let lockDiscardCount = 0
		const { configuration, controller } = noopController(current, state, {
			locks: {
				commitSigner: async () => {
					lockCommitCount += 1
				},
				discardSigner: async () => {
					lockDiscardCount += 1
				},
			},
			saveConfiguration: async () => {
				configurationSaveCount += 1
				return 'revision:unexpected'
			},
			saveState: async () => {
				throw new Error('injected pre-configuration state failure')
			},
		})

		await expect(controller.setPaused({ paused: false, revision: 'revision' })).rejects.toThrow('injected pre-configuration state failure')
		expect(configurationSaveCount).toBe(0)
		expect(lockCommitCount).toBe(0)
		expect(lockDiscardCount).toBe(1)
		expect(configuration.revision).toBe('revision')
		expect(configuration.settings.paused).toBeTrue()
		expect(state.paused).toBeTrue()
		expect(state.safetyPaused).toBeFalse()
		expect(state.status).toBe('paused')
	})

	test('latches a durable pause when a live-enable configuration save is indeterminate', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		completeSignerScan(state, current)
		const durableCheckpoints: Array<{
			paused: boolean
			safetyPaused: boolean
			schedulerStatus: string
			status: string
		}> = []
		let lockCommitCount = 0
		let lockDiscardCount = 0
		const { configuration, controller } = noopController(current, state, {
			locks: {
				commitSigner: async () => {
					lockCommitCount += 1
				},
				discardSigner: async () => {
					lockDiscardCount += 1
				},
			},
			saveConfiguration: async () => {
				throw new Error('injected configuration failure')
			},
			saveState: async (_path, candidate) => {
				durableCheckpoints.push({
					paused: candidate.paused,
					safetyPaused: candidate.safetyPaused,
					schedulerStatus: candidate.scheduler.status,
					status: candidate.status,
				})
			},
		})

		const failure = await captureFailure(() => controller.setSettings(settingsUpdate(current, 'revision', true)))
		expect(failure).toBeInstanceOf(ConfigurationCommitIndeterminate)
		expect(failure).toHaveProperty('message', expect.stringContaining('Treat the requested configuration as committed'))
		expect(durableCheckpoints).toEqual([
			{
				paused: true,
				safetyPaused: true,
				schedulerStatus: 'paused',
				status: 'paused',
			},
			{
				paused: true,
				safetyPaused: true,
				schedulerStatus: 'paused',
				status: 'paused',
			},
		])
		expect(lockCommitCount).toBe(0)
		expect(lockDiscardCount).toBe(1)
		expect(configuration.revision).toBe('revision')
		expect(configuration.settings.runtime.execute).toBeFalse()
		expect(state).toMatchObject({
			paused: true,
			safetyPaused: true,
			status: 'paused',
		})
		expect(state.error).toContain('owner-file save outcome is indeterminate')
		expect(state.scheduler.status).toBe('paused')
	})

	test('explicitly reports a remembered signer committed before a signer-lock failure', async () => {
		const current = settings()
		const state = runtimeState(current)
		let discarded = false
		let persistedSigner: Hex | undefined
		const { configuration, controller } = noopController(current, state, {
			locks: {
				commitSigner: async () => {
					throw new Error('injected signer-lock commit failure')
				},
				discardSigner: async () => {
					discarded = true
				},
			},
			saveConfiguration: async (_path, candidate) => {
				persistedSigner = candidate.privateKey
				return 'revision:committed'
			},
		})

		const failure = await captureFailure(() =>
			controller.setSigner({
				privateKey: secondPrivateKey,
				remember: true,
				revision: 'revision',
			}),
		)
		expect(failure).toBeInstanceOf(ConfigurationCommittedSafelyPaused)
		expect(failure).toHaveProperty('message', expect.stringContaining('configuration was committed'))
		expect(persistedSigner).toBe(secondPrivateKey)
		expect(discarded).toBeFalse()
		expect(configuration).toMatchObject({
			rememberSigner: true,
			revision: 'revision:committed',
		})
		expect(configuration.settings.privateKey).toBe(secondPrivateKey)
		expect(state).toMatchObject({
			paused: true,
			safetyPaused: true,
			status: 'paused',
		})
		expect(state.error).toContain('signer-lock activation failed')
	})

	test('treats a remembered signer save that throws after commit as committed and safety-paused', async () => {
		const current = settings()
		const state = runtimeState(current)
		let ownerFileSigner: Hex | undefined
		const { configuration, controller } = noopController(current, state, {
			saveConfiguration: async (_path, candidate) => {
				ownerFileSigner = candidate.privateKey
				throw new Error('injected post-rename directory-sync failure')
			},
		})

		const failure = await captureFailure(() =>
			controller.setSigner({
				privateKey: secondPrivateKey,
				remember: true,
				revision: 'revision',
			}),
		)
		expect(failure).toBeInstanceOf(ConfigurationCommitIndeterminate)
		expect(failure).toHaveProperty('message', expect.stringContaining('Treat the requested configuration as committed'))
		expect(ownerFileSigner).toBe(secondPrivateKey)
		expect(configuration.settings.privateKey).toBeUndefined()
		expect(configuration.revision).toBe('revision')
		expect(state).toMatchObject({
			paused: true,
			safetyPaused: true,
			status: 'paused',
		})
	})

	test('keeps a committed live resume durably safety-paused when the final state commit fails', async () => {
		const current = configuredSettings(true, true)
		const state = runtimeState(current)
		completeSignerScan(state, current)
		const durableCheckpoints: Array<{
			paused: boolean
			safetyPaused: boolean
		}> = []
		let stateSaveCount = 0
		let lockCommitted = false
		const { configuration, controller } = noopController(current, state, {
			locks: {
				commitSigner: async () => {
					lockCommitted = true
				},
			},
			saveConfiguration: async () => 'revision:committed',
			saveState: async (_path, candidate) => {
				stateSaveCount += 1
				if (stateSaveCount === 2) {
					throw new Error('injected final state commit failure')
				}
				durableCheckpoints.push({
					paused: candidate.paused,
					safetyPaused: candidate.safetyPaused,
				})
			},
		})

		const failure = await captureFailure(() => controller.setPaused({ paused: false, revision: 'revision' }))
		expect(failure).toBeInstanceOf(ConfigurationCommittedSafelyPaused)
		expect(failure).toHaveProperty('message', expect.stringContaining('final runtime-state and audit commit'))
		expect(lockCommitted).toBeTrue()
		expect(durableCheckpoints).toEqual([
			{ paused: true, safetyPaused: true },
			{ paused: true, safetyPaused: true },
		])
		expect(stateSaveCount).toBe(3)
		expect(configuration.revision).toBe('revision:committed')
		expect(configuration.settings.paused).toBeFalse()
		expect(configuration.settings.runtime.execute).toBeTrue()
		expect(state).toMatchObject({
			paused: true,
			safetyPaused: true,
			status: 'paused',
		})
		expect(state.scheduler.status).toBe('paused')
	})

	test('compensates through the owner file when both final and safety-checkpoint state writes fail', async () => {
		const current = configuredSettings(true, true)
		const state = runtimeState(current)
		completeSignerScan(state, current)
		const ownerFileCandidates: Array<{
			execute: boolean
			paused: boolean
		}> = []
		let stateSaveCount = 0
		const { configuration, controller } = noopController(current, state, {
			saveConfiguration: async (_path, candidate) => {
				ownerFileCandidates.push({
					execute: candidate.runtime.execute,
					paused: candidate.paused,
				})
				return ownerFileCandidates.length === 1 ? 'revision:live' : 'revision:safe'
			},
			saveState: async () => {
				stateSaveCount += 1
				if (stateSaveCount > 1) {
					throw new Error('injected runtime-state filesystem failure')
				}
			},
		})

		const failure = await captureFailure(() => controller.setPaused({ paused: false, revision: 'revision' }))
		expect(failure).toBeInstanceOf(ConfigurationCommittedSafelyPaused)
		expect(ownerFileCandidates).toEqual([
			{ execute: true, paused: false },
			{ execute: false, paused: true },
		])
		expect(configuration.revision).toBe('revision:safe')
		expect(configuration.settings.paused).toBeTrue()
		expect(configuration.settings.runtime.execute).toBeFalse()
		expect(state).toMatchObject({
			paused: true,
			safetyPaused: true,
			status: 'paused',
		})
	})

	test('commits configuration and audit before publishing a new CAS revision', async () => {
		const current = settings()
		const state = runtimeState(current)
		const expectedRevisions: Array<string | undefined> = []
		let lockAcquireCount = 0
		let lockCommitCount = 0
		let stateSaveCount = 0
		const commitBoundaries: string[] = []
		const { configuration, controller } = noopController(current, state, {
			locks: {
				acquireSigner: async () => {
					lockAcquireCount += 1
					return undefined
				},
				commitSigner: async () => {
					lockCommitCount += 1
					commitBoundaries.push('signer-lock')
				},
			},
			saveConfiguration: async (_path, _candidate, expectedRevision) => {
				expectedRevisions.push(expectedRevision)
				commitBoundaries.push('owner-file')
				return 'revision:next'
			},
			saveState: async () => {
				stateSaveCount += 1
				commitBoundaries.push(stateSaveCount === 1 ? 'safety-checkpoint' : 'runtime-and-audit')
			},
		})

		await controller.setSettings(settingsUpdate(current, 'revision', false, 90))
		expect(expectedRevisions).toEqual(['revision'])
		expect(lockAcquireCount).toBe(1)
		expect(lockCommitCount).toBe(1)
		expect(stateSaveCount).toBe(2)
		expect(commitBoundaries).toEqual(['safety-checkpoint', 'owner-file', 'signer-lock', 'runtime-and-audit'])
		expect(configuration.revision).toBe('revision:next')
		expect(configuration.settings.scheduler.minimumDelaySeconds).toBe(90)
		expect(state.safetyPaused).toBeFalse()
		expect(state.activities[0]?.message).toBe('Execution policy updated')

		await expect(controller.setSettings(settingsUpdate(configuration.settings, 'revision', false, 120))).rejects.toThrow('configuration changed after this editor loaded')
		expect(expectedRevisions).toEqual(['revision'])
		expect(lockAcquireCount).toBe(1)
		expect(lockCommitCount).toBe(1)
		expect(stateSaveCount).toBe(2)
		expect(configuration.settings.scheduler.minimumDelaySeconds).toBe(90)
	})
})
