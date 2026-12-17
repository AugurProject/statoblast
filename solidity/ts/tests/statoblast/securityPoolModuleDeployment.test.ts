import { describe, expect, test } from 'bun:test'
import { encodeAbiParameters, parseAbiParameters, getCreateAddress, keccak256, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_reporting_SecurityPoolReporterLedger_SecurityPoolReporterLedger as reporterArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams as streamsArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as questionArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterOperationsDelegate_SecurityPoolUnderwriterOperationsDelegate as lifecycleArtifact,
} from '../../types/contractArtifact'
import { getRepTokenAddress, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { useSecurityPoolFixture } from './securityPoolFixture'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'

const eip170RuntimeCodeLimitBytes = 24_576

describe('Statoblast: production security pool module deployment', () => {
	// The fixture measures the single deployment and setup receipt against Osaka's
	// transaction cap, including every module clone it creates.
	const fixture = useSecurityPoolFixture()
	test('pool configuration preserves the twelve-word wire layout and every getter', async () => {
		const economics = { annualFeeBps: 321n, minimumPurchaseFeeRawCollateral: 17n, minimumCommitmentRawCollateral: 12345n, minimumOutcomeRate: 1234567890123456n, purchaseFeePeriod: 2n * 86400n, resolutionFeePeriod: 9n * 86400n }
		const origin = { collateralToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as const, minimumReportCollateral: 123456789n, universeId: fixture.base.genesisUniverse, securityMultiplierBps: 23456n, reportPriorityFeeAttoEthPerGas: 11000000000n }
		const client = fixture.owner()
		const address = await fixture.deploySecurityPool(fixture.questionAdmissionPolicy, economics, origin)
		const pool = { abi: securityPoolArtifact.abi, address }
		const expected = [
			origin.collateralToken,
			origin.minimumReportCollateral,
			origin.universeId,
			origin.securityMultiplierBps,
			origin.reportPriorityFeeAttoEthPerGas,
			fixture.questionAdmissionPolicy,
			economics.annualFeeBps,
			economics.minimumPurchaseFeeRawCollateral,
			economics.minimumCommitmentRawCollateral,
			economics.minimumOutcomeRate,
			economics.purchaseFeePeriod,
			economics.resolutionFeePeriod,
		] as const
		const code = await client.getCode({ address })
		if (code === undefined) throw new Error('Pool clone runtime missing')
		expect(`0x${code.slice(2 + 45 * 2)}`).toBe(encodeAbiParameters(parseAbiParameters('address,uint256,uint248,uint256,uint256,address,uint256,uint256,uint256,uint256,uint48,uint48'), expected))
		const actual = await Promise.all([
			client.readContract({ ...pool, functionName: 'collateralToken' }),
			client.readContract({ ...pool, functionName: 'minimumReportCollateral' }),
			client.readContract({ ...pool, functionName: 'originUniverseId' }),
			client.readContract({ ...pool, functionName: 'statoblastSecurityMultiplierBps' }),
			client.readContract({ ...pool, functionName: 'initialReportPriorityFeeAttoEthPerGas' }),
			client.readContract({ ...pool, functionName: 'questionAdmissionPolicy' }),
			client.readContract({ ...pool, functionName: 'annualFeeBps' }),
			client.readContract({ ...pool, functionName: 'minimumPurchaseFeeRawCollateral' }),
			client.readContract({ ...pool, functionName: 'minimumCommitmentRawCollateral' }),
			client.readContract({ ...pool, functionName: 'minimumOutcomeRate' }),
			client.readContract({ ...pool, functionName: 'purchaseFeePeriod' }).then(BigInt),
			client.readContract({ ...pool, functionName: 'resolutionFeePeriod' }).then(BigInt),
		])
		expect(actual).toEqual([...expected])
	})

	test('question ledger bindings match the eight ABI words and getters', async () => {
		const client = fixture.owner()
		const { genesisUniverse, questionId } = fixture.base
		const { questionLedger, shareToken, priceFeed } = fixture.poolFor(questionId)
		const multiplier = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'statoblastSecurityMultiplierBps' })
		const expected = [fixture.securityPool, zeroAddress, shareToken, priceFeed, getRepTokenAddress(genesisUniverse), genesisUniverse, questionId, multiplier] as const
		const code = await client.getCode({ address: questionLedger })
		if (code === undefined) throw new Error('Question ledger clone runtime missing')
		expect(`0x${code.slice(2 + 45 * 2)}`).toBe(encodeAbiParameters(parseAbiParameters('address,address,address,address,address,uint248,uint256,uint256'), expected))
		const getters = ['securityPool', 'parent', 'shareToken', 'priceFeed', 'repToken', 'universeId', 'questionId', 'statoblastSecurityMultiplierBps'] as const
		expect(await Promise.all(getters.map(functionName => client.readContract({ abi: questionArtifact.abi, address: questionLedger, functionName })))).toEqual([...expected])
	})

	test('each accounting module resolves its own authority and economic bindings', async () => {
		const client = fixture.owner()
		const root = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const settlement = { abi: settlementArtifact.abi, address: await client.readContract({ ...root, functionName: 'collateralCustody' }) }
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await client.readContract({ ...settlement, functionName: 'claimLedger' }) }
		const reporters = { abi: reporterArtifact.abi, address: await client.readContract({ ...root, functionName: 'reporters' }) }
		const forks = { abi: forkArtifact.abi, address: await client.readContract({ ...root, functionName: 'forkController' }) }
		const index = { abi: indexArtifact.abi, address: await client.readContract({ ...capital, functionName: 'commitmentIndex' }) }
		const streams = { abi: streamsArtifact.abi, address: await client.readContract({ ...capital, functionName: 'feeStreams' }) }

		// All universes share the claim ledger, but only registered universes have a record.
		const origin = fixture.base.genesisUniverse
		expect(await client.readContract({ ...settlement, functionName: 'collateralStateIds', args: [origin] })).toBeGreaterThan(0n)
		expect(await client.readContract({ ...settlement, functionName: 'collateralStateIds', args: [origin + 1n] })).toBe(0n)
		expect(await client.readContract({ ...claimLedger, functionName: 'settlementAuthority' })).toBe(settlement.address)
		expect(await client.readContract({ ...settlement, functionName: 'securityPool' })).toBe(root.address)
		expect(await client.readContract({ ...reporters, functionName: 'securityPool' })).toBe(root.address)
		expect(await client.readContract({ ...forks, functionName: 'securityPool' })).toBe(root.address)
		expect(await client.readContract({ ...index, functionName: 'underwriterLedger' })).toBe(capital.address)
		expect(await client.readContract({ ...streams, functionName: 'underwriterLedger' })).toBe(capital.address)

		expect(await client.readContract({ ...reporters, functionName: 'zoltar' })).toBe(getZoltarAddress())
		expect(await client.readContract({ ...forks, functionName: 'zoltar' })).toBe(getZoltarAddress())
		expect(await client.readContract({ ...forks, functionName: 'originUniverseId' })).toBe(fixture.base.genesisUniverse)
		expect(await client.readContract({ ...settlement, functionName: 'collateralToken' })).toBe(await client.readContract({ ...root, functionName: 'collateralToken' }))
		expect(await client.readContract({ ...claimLedger, functionName: 'minimumOutcomeExchangeRate' })).toBe(await client.readContract({ ...root, functionName: 'minimumOutcomeRate' }))
		expect(await client.readContract({ ...streams, functionName: 'rewardDuration', args: [0] })).toBe(await client.readContract({ ...root, functionName: 'purchaseFeePeriod' }))
		expect(await client.readContract({ ...streams, functionName: 'rewardDuration', args: [1] })).toBe(await client.readContract({ ...root, functionName: 'resolutionFeePeriod' }))
	})

	test('capital clone bindings retain the exact nine-word wire layout and getters', async () => {
		const client = fixture.owner()
		const infrastructure = getInfraContractAddresses()
		const pool = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const rep = getRepTokenAddress(fixture.base.genesisUniverse)
		const multiplier = await client.readContract({ ...pool, functionName: 'statoblastSecurityMultiplierBps' })
		const minimum = await client.readContract({ ...pool, functionName: 'minimumCommitmentRawCollateral' })
		const settlement = await client.readContract({ ...pool, functionName: 'collateralCustody' })
		const forks = await client.readContract({ ...pool, functionName: 'forkController' })
		const expected = [fixture.base.genesisUniverse, rep, fixture.securityPool, getZoltarAddress(), multiplier, minimum, infrastructure.securityPoolUnderwriterOperationsDelegate, settlement, forks] as const
		const code = await client.getCode({ address: fixture.underwriterLedger })
		if (code === undefined) throw new Error('Capital clone runtime missing')
		expect(`0x${code.slice(2 + 45 * 2)}`).toBe(encodeAbiParameters(parseAbiParameters('uint248,address,address,address,uint256,uint256,address,address,address'), expected))
		const actual = await Promise.all([
			client.readContract({ ...capital, functionName: 'universeId' }),
			client.readContract({ ...capital, functionName: 'repToken' }),
			client.readContract({ ...capital, functionName: 'securityPool' }),
			client.readContract({ ...capital, functionName: 'zoltar' }),
			client.readContract({ ...capital, functionName: 'securityMultiplierBps' }),
			client.readContract({ ...capital, functionName: 'minimumCommitmentRawCollateral' }),
			client.readContract({ ...capital, functionName: 'underwriterOperationsDelegate' }),
			client.readContract({ ...capital, functionName: 'collateralCustody' }),
			client.readContract({ ...capital, functionName: 'forkAuthority' }),
		])
		expect(actual).toEqual([...expected])
	})

	test('#1547: independent security pools share stateless delegates with isolated host state', async () => {
		const client = fixture.owner()
		const second = await fixture.deploySecurityPool()
		const firstCapital = fixture.underwriterLedger
		const secondCapital = await client.readContract({ abi: securityPoolArtifact.abi, address: second, functionName: 'underwriterLedger', args: [fixture.base.genesisUniverse] })
		expect(secondCapital).not.toBe(firstCapital)
		for (const functionName of ['underwriterOperationsDelegate'] as const) {
			const first = await client.readContract({ abi: capitalArtifact.abi, address: firstCapital, functionName })
			expect(await client.readContract({ abi: capitalArtifact.abi, address: secondCapital, functionName })).toBe(first)
		}
		await fixture.deposit()
		expect(await client.readContract({ abi: capitalArtifact.abi, address: secondCapital, functionName: 'totalFreeAttoRep' })).toBe(0n)
		await fixture.deposit(200n, client, second)
		await client.writeContract({ abi: capitalArtifact.abi, address: firstCapital, functionName: 'setHealthTarget', args: [15_000n] }).then(hash => client.waitForTransactionReceipt({ hash }))
		const firstOwner = await client.readContract({ abi: capitalArtifact.abi, address: firstCapital, functionName: 'ownerAccount', args: [client.account.address] })
		const secondOwner = await client.readContract({ abi: capitalArtifact.abi, address: secondCapital, functionName: 'ownerAccount', args: [client.account.address] })
		expect(firstOwner.targetHealthFactorBps).toBe(15_000n)
		expect(secondOwner.targetHealthFactorBps).not.toBe(15_000n)
		expect(secondOwner.freeAttoRep).toBe(200n)
		const lifecycle = await client.readContract({ abi: capitalArtifact.abi, address: firstCapital, functionName: 'underwriterOperationsDelegate' })
		await expect(client.writeContract({ abi: lifecycleArtifact.abi, address: lifecycle, functionName: 'setHealthTarget', args: [client.account.address, 15_000n] })).rejects.toThrow('Only capital delegatecall')
	})

	test('setup binds module clones correctly and all deployed modules fit the EIP-170 runtime limit', async () => {
		const client = fixture.owner()
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const settlement = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const lifecycle = await client.readContract({ ...capital, functionName: 'underwriterOperationsDelegate' })
		expect(await client.readContract({ ...capital, functionName: 'securityPool' })).toBe(fixture.securityPool)
		expect(await client.readContract({ ...capital, functionName: 'collateralCustody' })).toBe(settlement)
		expect(await client.readContract({ abi: lifecycleArtifact.abi, address: lifecycle, functionName: 'implementation' })).toBe(lifecycle)
		const observations = []
		for (const [name, address] of [
			['capital clone', fixture.underwriterLedger],
			['capital implementation', getInfraContractAddresses().securityPoolUnderwriterLedgerImplementation],
			['settlement clone', settlement],
			['settlement policy', getCreateAddress({ from: getInfraContractAddresses().securityPoolCollateralCustodyImplementation, nonce: 1n })],
			['settlement implementation', getInfraContractAddresses().securityPoolCollateralCustodyImplementation],
			['claim ledger implementation', getInfraContractAddresses().securityPoolClaimLedgerImplementation],
			['lifecycle', lifecycle],
		] as const) {
			const code = await client.getCode({ address })
			if (code === undefined || code === '0x') throw new Error(`Production ${name} runtime missing`)
			const runtimeBytes = (code.length - 2) / 2
			expect(runtimeBytes, name).toBeLessThanOrEqual(eip170RuntimeCodeLimitBytes)
			observations.push({ name, address, runtimeBytes, runtimeHash: keccak256(code) })
		}
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ productionSecurityPoolModules: observations })
	})
})
