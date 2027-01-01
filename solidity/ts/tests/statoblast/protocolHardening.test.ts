import { describe, expect, test } from 'bun:test'
import { encodeDeployData } from '@zoltar/core-shared/evm/ethereum'
import { deployContract } from '../../testSupport/deployContract'
import * as artifacts from '../../types/contractArtifact'
import { existsSync } from 'node:fs'
import { deployEscalationGameMath } from '../../testSupport/simulator/utils/contracts/escalationGame'
import { useSecurityPoolFixture } from './securityPoolFixture'

describe('protocol boundary hardening', () => {
	const fixture = useSecurityPoolFixture()
	test('#1357 accepts the complete clock domain and rejects timestamp truncation', async () => {
		const artifact = artifacts.test_CheckedCastHarness_CheckedCastHarness
		const address = await deployContract(fixture.owner(), encodeDeployData({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` }))
		const target = { abi: artifact.abi, address }
		for (const value of [0n, 1n, (1n << 48n) - 1n]) expect(await fixture.owner().readContract({ ...target, functionName: 'toUint48', args: [value] })).toBe(value)
		for (const value of [1n << 48n, (1n << 256n) - 1n]) await expect(fixture.owner().readContract({ ...target, functionName: 'toUint48', args: [value] })).rejects.toThrow('Timestamp exceeds uint48')
	})
	test('#1357 handles full-width logarithm inputs without overflowing the normalization loop', async () => {
		const result = await fixture.owner().readContract({ ...(await deployEscalationGameMath(fixture.owner())), functionName: 'computeLnRatioScaled', args: [1n, (1n << 256n) - 1n] })
		expect(result).toBeGreaterThan(177_000_000n)
		expect(result).toBeLessThan(178_000_000n)
	})
	test('#1356 excludes the unused per-pool migration proxy from production sources', () => {
		expect(existsSync(new URL('../../../contracts/statoblast/QuestionLedgerMigrationProxy.sol', import.meta.url))).toBe(false)
		expect(Object.keys(artifacts).some(name => name.includes('QuestionLedgerMigrationProxy'))).toBe(false)
	})
})
