import { expect, test } from 'bun:test'
import { parseAbi, zeroAddress, getAddress } from '@zoltar/core-shared/evm/ethereum'
import { resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { createBootstrappedSimulationBackendWithRetry, simulationSetupTimeoutMs } from '@zoltar/ui-core-shared/tests/simulation/testUtils.js'
import { loadSecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { securityPoolReadClient } from '@zoltar/ui-statoblast-shared/protocol/securityPool.js'
import { loadStatoblastQuestion } from '@zoltar/ui-statoblast-shared/protocol/questionLedgers.js'

const abi = parseAbi([
	'function securityPool() view returns (address)',
	'function underwriterLedger(uint248 universeId) view returns (address)',
	'function priceFeed() view returns (address)',
	'function totals() view returns (uint256 rep,uint256 commitment,uint256 healthy)',
	'function aggregateExposureRawCollateral() view returns (uint256)',
	'function acceptedExposureLimitRawCollateral() view returns (uint256)',
])

test(
	'security pool simulation funds accepted oracle capacity before authorizing and minting both questions',
	async () => {
		const backend = await createBootstrappedSimulationBackendWithRetry('securitypoolx2', 1, 'statoblast')
		try {
			const client = backend.createReadClient()
			const seed = backend.seededSecurityPool
			if (seed === undefined) throw new Error('Missing seeded security pool')
			const pools = await Promise.all(seed.questionIds.map(async id => (await loadStatoblastQuestion(client, seed.address, id, 0n)).question))
			let securityPoolQuestions = 0
			const feeds = new Set<string>()
			for (const pool of pools) {
				const securityPool = await client.readContract({ address: pool.questionLedgerAddress, abi, functionName: 'securityPool' })
				if (typeof securityPool !== 'string') throw new Error('Missing security pool address')
				const capitalValue = await client.readContract({ address: getAddress(securityPool), abi, functionName: 'underwriterLedger', args: [pool.universeId] })
				if (typeof capitalValue !== 'string') throw new Error('Missing capital address')
				const capital = getAddress(capitalValue)
				if (capital === zeroAddress) continue
				securityPoolQuestions++
				const totals = await client.readContract({ address: capital, abi, functionName: 'totals' })
				if (!Array.isArray(totals) || typeof totals[1] !== 'bigint') throw new Error('Invalid capital totals')
				const commitment = totals[1]
				const feedValue = await client.readContract({ address: pool.questionLedgerAddress, abi, functionName: 'priceFeed' })
				if (typeof feedValue !== 'string') throw new Error('Missing feed address')
				const feed = getAddress(feedValue)
				feeds.add(feed)
				const limit = await client.readContract({ address: feed, abi, functionName: 'acceptedExposureLimitRawCollateral' })
				const exposure = await client.readContract({ address: feed, abi, functionName: 'aggregateExposureRawCollateral' })
				if (typeof limit !== 'bigint' || typeof exposure !== 'bigint') throw new Error('Invalid feed exposure')
				expect(commitment).toBe(10n * 10n ** 18n)
				expect(limit).toBeGreaterThanOrEqual(commitment)
				expect(exposure).toBeLessThanOrEqual(limit)
				expect(pool.shareTokenSupplyAttoShares).toBeGreaterThan(0n)
			}
			expect(securityPoolQuestions).toBe(2)
			expect(feeds.size).toBe(1)
			const snapshot = () => loadSecurityPoolCapitalSnapshot({ client: securityPoolReadClient(client), securityPool: seed.address })
			const fresh = await snapshot()
			expect(fresh.reservePrice).toBe((fresh.conservativePrice * 5n + 2n) / 3n)
			expect(fresh.reserveBackingRawCollateral).toBe(fresh.totalCommitmentRawCollateral)
			expect(fresh.reserveActiveRawCollateral).toBe(fresh.reserveBackingRawCollateral)
			expect(fresh.availableMintCapacityRawCollateral).toBeGreaterThan(0n)
			await backend.advanceTime(fresh.priceValidUntil - fresh.timestamp + 1n)
			const stale = await snapshot()
			expect(stale.priceValid).toBeFalse()
			expect(stale.reservePrice).toBe(fresh.reservePrice)
			expect(stale.availableMintCapacityRawCollateral).toBe(0n)
		} finally {
			await backend.dispose()
			resetActiveEnvironmentForTesting()
		}
	},
	simulationSetupTimeoutMs,
)
