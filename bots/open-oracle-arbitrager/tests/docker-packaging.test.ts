import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { assertBotDockerPackaging, expectComposeLauncher } from '../../../tooling/testing/packaging-parsers.ts'

const botDirectory = join(import.meta.dir, '..')

describe('Docker packaging', () => {
	test('the Windows launcher creates the shared signer-lock volume before Compose runs', async () => {
		await expectComposeLauncher(join(botDirectory, 'start.bat'), { signerLockVolume: true })
	})

	test('packages the shared bot image contract with a passwordless dashboard published only on host loopback', async () => {
		const { service } = await assertBotDockerPackaging({
			botDirectory,
			composeService: 'arbitrager',
			copiedScripts: ['check-market-fixture.mts'],
			entrypointSource: 'bots/shared/scripts/docker-entrypoint.sh',
			packageName: '@zoltar/open-oracle-arbitrager',
			port: 4173,
			runtimeChecks: [],
		})
		expect(service.environment).toEqual({ ZOLTAR_BOT_COMPOSE_UI_PORT: '4173', ZOLTAR_BOT_DASHBOARD_LOOPBACK_PUBLISHED: 'true', ZOLTAR_BOT_SIGNER_LOCK_ROOT: '.state/process-locks', ZOLTAR_BOT_RPC_QUORUM: '${ZOLTAR_BOT_RPC_QUORUM-1}', ZOLTAR_BOT_VERIFIED_MARKETS: '${ZOLTAR_BOT_VERIFIED_MARKETS-}' })
	})
})
