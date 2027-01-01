import { expect, test } from 'bun:test'
import { loadCentralSecurityPoolQuestion } from '@zoltar/ui-statoblast-shared/protocol/securityPoolState.js'
import { createMockLoaderClient } from '@zoltar/ui-core-shared/tests/testUtils/protocolTestSupport.js'
import { capital, centralSecurityPoolRead, owner, securityPool, token, type CentralSecurityPoolMode } from '../features/security-pools/capitalFixture.js'

test.each<CentralSecurityPoolMode>(['active', 'stale', 'runoff', 'sealed', 'disabled', 'frozen'])('bound question previews use native fee time and central inherited supply while %s', async mode => {
	const blocks: (bigint | undefined)[] = []
	const client = createMockLoaderClient({
		getBlock: async () => ({ timestamp: 5_000n }),
		readContract: request => {
			throw new Error(`Unexpected direct read ${request.functionName}`)
		},
		multicall: async request => {
			blocks.push(request.blockNumber)
			return request.contracts.map(call => centralSecurityPoolRead(call.functionName, mode))
		},
	})
	expect(await loadCentralSecurityPoolQuestion(client, owner, 99n)).toEqual({
		centralSettlement: true,
		priceValidUntil: mode === 'stale' ? 4999n : 6000n,
		centralCheckpointTimestamp: 5_000n,
		securityPoolAddress: securityPool,
		collateralCustodyAddress: token,
		underwriterLedgerAddress: capital,
		feePrincipalRawCollateral: 100n,
		settlementRawCollateral: 60n,
		shareTokenSupplyAttoShares: 100n,
		mintingCapacityRawCollateral: 80n,
		totalPoolHeldAttoRep: 300n,
		totalUnderwritingLimitRawCollateral: 200n,
		healthyUnderwritingLimitRawCollateral: 120n,
		lastFeeCheckpointNativeTime: 1000n,
		linearFee: { rateRawCollateralPerSecond: mode === 'active' || mode === 'stale' ? 2_000_000_000n : 0n, rateScale: 1_000_000_000n, endTime: 2000n },
		feeEndTimestamp: 2000n,
	})
	expect(blocks).toEqual([99n, 99n, 99n, 99n])
})

test('cash funding is read from the ledger predicate independently of its internal unit index', async () => {
	const client = createMockLoaderClient({
		getBlock: async () => ({ timestamp: 5_000n }),
		readContract: request => {
			throw new Error(`Unexpected direct read ${request.functionName}`)
		},
		multicall: async request =>
			request.contracts.map(call => {
				if (call.functionName !== 'collateralStates') return centralSecurityPoolRead(call.functionName, 'active')
				const state = centralSecurityPoolRead('collateralStates', 'active')
				if (!Array.isArray(state)) throw new Error('Missing claimLedger fixture')
				const indexed = [...state]
				indexed[0] = 1n
				indexed[1] = 10n ** 30n
				return indexed
			}),
	})
	expect((await loadCentralSecurityPoolQuestion(client, owner, 99n)).linearFee.rateRawCollateralPerSecond).toBe(2_000_000_000n)
})
