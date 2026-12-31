import { describe, expect, test } from 'bun:test'
import { encodeAbiParameters, encodeDeployData, encodeFunctionData, parseAbiItem, toFunctionSelector, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { encodeReceiveBasedRedeemRequest } from '../../../../ui/trading/ts/protocol/authorization.js'
import {
	statoblast_escalation_EscalationGame_EscalationGame as gameArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as ledgerArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as poolArtifact,
	statoblast_securityPool_reporting_SecurityPoolReporterLedger_SecurityPoolReporterLedger as reporterArtifact,
	statoblast_tokens_ShareToken_ShareToken as shareTokenArtifact,
	test_statoblast_HookedCollateralToken_HookedCollateralToken as hookedTokenArtifact,
	test_statoblast_ScriptedCallTarget_ScriptedCallTarget as scriptArtifact,
	trading_TwoWayConstantProductFactory_TwoWayConstantProductFactory as tradingFactoryArtifact,
	trading_TwoWayConstantProductRouter_TwoWayConstantProductRouter as routerArtifact,
	Zoltar_Zoltar as zoltarArtifact,
} from '../../types/contractArtifact'
import { deployContract } from '../../testSupport/deployContract'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { GENESIS_REPUTATION_TOKEN, MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { redeemCompleteSet } from '../../testSupport/simulator/utils/contracts/questionLedger'
import { balanceOfShares, openOracleSettle } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress, getZoltarAddress, getZoltarNonDecisionThreshold } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, overrideGenesisTheoreticalSupply } from '../../testSupport/simulator/utils/utilities'
import { securityPoolEconomics, unit, useSecurityPoolFixture } from './securityPoolFixture'

describe('Statoblast: security pool entry and payout guards', () => {
	const fixture = useSecurityPoolFixture()

	/** A pool with hook-capable ERC20 collateral in which the trader holds complete sets worth `cash`. */
	async function mintInHookedPool(cash: bigint) {
		const owner = fixture.owner()
		const trader = fixture.other()
		const { genesisUniverse, questionId, mockWindow } = fixture.base
		const token = await deployContract(owner, `0x${hookedTokenArtifact.evm.bytecode.object}`)
		const pool = await fixture.deploySecurityPool(undefined, securityPoolEconomics, { collateralToken: token })
		await fixture.register(questionId, pool)
		for (const holder of [owner, trader]) await writeContractAndWait(owner, () => owner.writeContract({ abi: hookedTokenArtifact.abi, address: token, functionName: 'mint', args: [holder.account.address, 1_000_000n * unit] }))
		await fixture.deposit(1_000n * unit, owner, pool)
		const { questionLedger, shareToken, priceFeed } = fixture.poolFor(questionId, genesisUniverse, zeroAddress, pool)
		const feed = { abi: feedArtifact.abi, address: priceFeed }
		for (const asset of [token, getRepTokenAddress(genesisUniverse)]) await approveToken(owner, asset, priceFeed)
		const bounty = await owner.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' })
		await writeContractAndWait(owner, () => owner.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [unit, 100n * unit, bounty, MAX_UINT256], value: bounty }))
		const report = await owner.readContract({ ...feed, functionName: 'pendingReportId' })
		await mockWindow.advanceTime(481n)
		await openOracleSettle(owner, report)
		await fixture.authorize(100n * unit, owner, pool)
		await fixture.mint(cash, questionId, { namespace: pool })
		const balanceOf = (account: Address) => trader.readContract({ abi: hookedTokenArtifact.abi, address: token, functionName: 'balanceOf', args: [account] })
		const [shares] = await balanceOfShares(trader, shareToken, genesisUniverse, trader.account.address)
		return { token: { abi: hookedTokenArtifact.abi, address: token }, pool, questionLedger, shareToken, shares, balanceOf }
	}

	test('a purchase cannot enter from the collateral transfer of a redemption', async () => {
		const trader = fixture.other()
		const { genesisUniverse, questionId } = fixture.base
		const { token, pool, questionLedger, shares, balanceOf } = await mintInHookedPool(10n * unit)
		// Without a fee budget the purchase fails as soon as it is past the settlement lock, so the reason shows which check stopped it.
		const purchase = encodeFunctionData({ abi: poolArtifact.abi, functionName: 'createCompleteSet', args: [genesisUniverse, questionId, unit, trader.account.address, 0n, 0n] })
		await expect(trader.call({ to: pool, data: purchase })).rejects.toThrow('Purchase fee exceeds budget')
		await writeContractAndWait(trader, () => trader.writeContract({ ...token, functionName: 'callOnNextTransfer', args: [pool, purchase] }))

		const before = await balanceOf(trader.account.address)
		await redeemCompleteSet(trader, questionLedger, shares)
		expect(await balanceOf(trader.account.address)).toBeGreaterThan(before)
		expect(await trader.readContract({ ...token, functionName: 'hookCalled' })).toBe(true)
		expect(await trader.readContract({ ...token, functionName: 'hookRevertReason' })).toBe('Settlement operation active')
	})

	test('the router pays a redemption in the pool collateral when that is not WETH', async () => {
		const owner = fixture.owner()
		const trader = fixture.other()
		const { genesisUniverse, questionId } = fixture.base
		const { questionLedger, shareToken, shares, balanceOf } = await mintInHookedPool(10n * unit)
		const factory = await deployContract(owner, encodeDeployData({ abi: tradingFactoryArtifact.abi, bytecode: `0x${tradingFactoryArtifact.evm.bytecode.object}`, args: [getInfraContractAddresses().securityPoolFactory, 30n] }))
		const router = await deployContract(owner, encodeDeployData({ abi: routerArtifact.abi, bytecode: `0x${routerArtifact.evm.bytecode.object}`, args: [factory] }))
		const recipient = addressString(0xbeefn)
		const minimum = 9n * unit
		const request = encodeReceiveBasedRedeemRequest({ shareToken, pool: questionLedger, pair: zeroAddress, universeId: genesisUniverse, questionId }, shares, minimum, recipient, MAX_UINT256)
		const ids = [getShareId(genesisUniverse, 0), getShareId(genesisUniverse, 1), getShareId(genesisUniverse, 2)]
		await writeContractAndWait(trader, () => trader.writeContract({ abi: shareTokenArtifact.abi, address: shareToken, functionName: 'safeBatchTransferFrom', args: [trader.account.address, router, ids, [shares, shares, shares], request] }))
		expect(await balanceOf(recipient)).toBeGreaterThanOrEqual(minimum)
		expect(await balanceOf(router)).toBe(0n)
		expect(await trader.getBalance({ address: recipient })).toBe(0n)
		expect(await balanceOfShares(trader, shareToken, genesisUniverse, trader.account.address)).toEqual([0n, 0n, 0n])
	})

	test('registration needs a non-decision threshold strictly above the first escalation deposit', async () => {
		const owner = fixture.owner()
		const { secondQuestionId } = fixture
		const { mockWindow } = fixture.base
		// The first deposit is at least 1 REP. With the canonical divisor the minimum REP supply keeps the threshold
		// above it, so run the same Zoltar with a divisor that makes them meet at that supply.
		const steep = await deployContract(owner, encodeDeployData({ abi: zoltarArtifact.abi, bytecode: `0x${zoltarArtifact.evm.bytecode.object}`, args: [getInfraContractAddresses().zoltarQuestionData, addressString(GENESIS_REPUTATION_TOKEN), 50n, 5n] }))
		const code = await owner.getCode({ address: steep })
		if (code === undefined) throw new Error('Zoltar runtime code missing')
		await mockWindow.request({ method: 'anvil_setCode', params: [getZoltarAddress(), code] })
		const setSupply = (supply: bigint) => overrideGenesisTheoreticalSupply(mockWindow, owner, addressString(GENESIS_REPUTATION_TOKEN), supply)
		const pool = await fixture.deploySecurityPool()

		await setSupply(100n * unit)
		expect(await getZoltarNonDecisionThreshold(owner, fixture.base.genesisUniverse)).toBe(unit)
		await expect(fixture.register(secondQuestionId, pool)).rejects.toThrow('Escalation threshold too low')
		await setSupply(100n * unit + 1n)
		expect(await getZoltarNonDecisionThreshold(owner, fixture.base.genesisUniverse)).toBe(unit + 1n)
		await fixture.register(secondQuestionId, pool)
	})

	test('the reporter ledger reports no balance for a game its pool does not recognize', async () => {
		const owner = fixture.owner()
		const { genesisUniverse, questionId, questionData, mockWindow } = fixture.base
		const { questionLedger } = fixture.poolFor(questionId)
		const stake = 5n * unit
		await mockWindow.setTime(questionData.endTime + 1n)
		await approveToken(owner, getRepTokenAddress(genesisUniverse), questionLedger)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: ledgerArtifact.abi, address: questionLedger, functionName: 'depositWalletRepToEscalationGame', args: [1n, stake] }))
		const reporters = await owner.readContract({ abi: poolArtifact.abi, address: fixture.securityPool, functionName: 'reporters' })
		const balanceOfGame = (game: Address) => owner.readContract({ abi: reporterArtifact.abi, address: reporters, functionName: 'balanceOfGame', args: [game] })
		const game = await owner.readContract({ abi: ledgerArtifact.abi, address: questionLedger, functionName: 'escalationGame' })
		const balance = await balanceOfGame(game)
		expect(balance).toBeGreaterThan(0n)
		expect(await owner.readContract({ abi: gameArtifact.abi, address: game, functionName: 'questionLedger' })).toBe(questionLedger)

		// An impostor that names the real ledger, and one that is its own ledger for the same question.
		const impostor = await deployContract(owner, `0x${scriptArtifact.evm.bytecode.object}`)
		const respond = (signature: string, value: bigint) => writeContractAndWait(owner, () => owner.writeContract({ abi: scriptArtifact.abi, address: impostor, functionName: 'setResponse', args: [toFunctionSelector(parseAbiItem(`function ${signature}`)), encodeAbiParameters([{ type: 'uint256' }], [value])] }))
		await respond('questionLedger()', BigInt(questionLedger))
		expect(await balanceOfGame(impostor)).toBe(0n)
		await respond('questionLedger()', BigInt(impostor))
		await respond('escalationGame()', BigInt(impostor))
		await respond('universeId()', genesisUniverse)
		await respond('questionId()', questionId)
		expect(await balanceOfGame(impostor)).toBe(0n)
	})
})
