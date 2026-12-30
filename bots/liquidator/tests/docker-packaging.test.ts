import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { assertBotDockerPackaging, expectComposeLauncher } from '../../../tooling/testing/packaging-parsers.ts'

const botDirectory = join(import.meta.dir, '..')

describe('Docker packaging', () => {
	test('the Windows launcher creates the shared signer-lock volume before Compose runs', async () => {
		await expectComposeLauncher(join(botDirectory, 'start.bat'), { signerLockVolume: true })
	})

	test('packages the shared bot image contract and starts without host UID, GID, or .env configuration', async () => {
		const { service } = await assertBotDockerPackaging({
			botDirectory,
			composeService: 'liquidator',
			copiedScripts: ['check-process-lock-runtime.mts'],
			entrypointSource: 'bots/shared/scripts/docker-entrypoint.sh',
			packageName: '@zoltar/liquidator',
			port: 4183,
			runtimeChecks: ['check-process-lock-runtime.mts'],
		})
		expect(service.environment).not.toHaveProperty('LIQUIDATOR_UID')
		expect(service.environment).not.toHaveProperty('LIQUIDATOR_GID')
	})
})
