import { writeForkChoice } from '../../testSupport/capitalLens'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { beforeAll, expect } from 'bun:test'
import { encodeDeployData, encodeFunctionData, parseAbi, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { buildSecurityPoolDeploymentRequest, securityPoolAddressFromDeploymentLogs, type SecurityPoolEconomicsConfig } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { DEFAULT_ORACLE_INITIAL_REPORT_PRIORITY_FEE_ATTO_ETH_PER_GAS } from '@zoltar/statoblast-shared/initialReport/oracleInitialReport'
import { getQuestionId, type ZoltarQuestionData } from '@zoltar/zoltar-shared/questions/questionId'
import {
	ZoltarQuestionData_ZoltarQuestionData as questionDataArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_admission_SecurityPoolHorizonAdmissionPolicy_SecurityPoolHorizonAdmissionPolicy as horizonAdmissionArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
} from '../../types/contractArtifact'
import { deployContract } from '../../testSupport/deployContract'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { sendInSharedBlocks } from '../../testSupport/simulator/utils/sharedBlocks'
import { DAY, TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses, getQuestionLedgerAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { createQuestion, makeQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { forkUniverse, getRepTokenAddress, getUniverseData, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { manipulatePriceOracle } from '../../testSupport/simulator/utils/contracts/statoblastTestUtils'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { useSecurityPoolProtocolFixture } from './securityPoolProtocolFixture'
import { settlementOf } from '../../testSupport/securityPoolModules'

export const unit = 10n ** 18n
export const maximumQuestionHorizonSeconds = 20n * 365n * DAY
export const securityPoolEconomics: SecurityPoolEconomicsConfig = {
	annualFeeBps: 1_000n,
	minimumPurchaseFeeRawCollateral: unit / 1_000n,
	minimumCommitmentRawCollateral: unit,
	minimumOutcomeRate: 10n ** 15n,
	purchaseFeePeriod: DAY,
	resolutionFeePeriod: 7n * DAY,
}

/** Allows the fee to rise 1% between the quote and the purchase. */
const maximumPurchaseFee = (quote: bigint) => (quote * 10_100n + 9_999n) / 10_000n

export function useSecurityPoolFixture(economicsOverrides: Partial<SecurityPoolEconomicsConfig> = {}, multiplierOverride?: bigint) {
	const economics = { ...securityPoolEconomics, ...economicsOverrides }
	const base = useSecurityPoolProtocolFixture()
	const securityMultiplierBps = multiplierOverride ?? base.statoblastSecurityMultiplierBps
	let securityPool: Address
	let underwriterLedger: Address
	let questionAdmissionPolicy: Address
	let secondQuestionId: bigint
	let secondEndTime: bigint
	const owner = () => base.client
	const other = () => createWriteClient(base.mockWindow, TEST_ADDRESSES[1])
	const poolFor = (questionId: bigint, universeId = base.genesisUniverse, parent = zeroAddress, namespace = securityPool) => getQuestionLedgerAddresses(parent, universeId, questionId, securityMultiplierBps, namespace)
	const deploySecurityPool = async (policy = questionAdmissionPolicy, configuration = economics, originOverrides: Partial<{ collateralToken: Address; minimumReportCollateral: bigint; universeId: bigint; securityMultiplierBps: bigint; reportPriorityFeeAttoEthPerGas: bigint }> = {}) => {
		const infrastructure = getInfraContractAddresses()
		const origin = {
			collateralToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as const,
			minimumReportCollateral: 10n ** 16n,
			universeId: base.genesisUniverse,
			securityMultiplierBps,
			reportPriorityFeeAttoEthPerGas: DEFAULT_ORACLE_INITIAL_REPORT_PRIORITY_FEE_ATTO_ETH_PER_GAS,
			...originOverrides,
		}
		const request = buildSecurityPoolDeploymentRequest({
			owner: owner().account.address,
			factory: infrastructure.securityPoolFactory,
			origin,

			questionAdmissionPolicy: policy,
			economics: configuration,
		})
		const receipt = await owner().waitForTransactionReceipt({ hash: await owner().sendTransaction({ ...request, gas: 16_777_216n }) })
		if (receipt.status !== 'success') {
			// Replay a failed deployment to surface the contract's revert reason.
			await owner().call({ ...request, gas: 16_777_216n })
			throw new Error('Security pool deployment must succeed within the transaction gas limit')
		}
		expect(receipt.gasUsed).toBeLessThanOrEqual(16_777_216n)
		const created = securityPoolAddressFromDeploymentLogs(receipt.logs, infrastructure.securityPoolFactory)
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ securityPoolSetupGas: receipt.gasUsed })
		return created
	}
	const capitalFor = (namespace = securityPool) => owner().readContract({ abi: securityPoolArtifact.abi, address: namespace, functionName: 'underwriterLedger', args: [base.genesisUniverse] })
	const register = (questionId: bigint, namespace = securityPool, sender = other()) => writeContractAndWait(sender, () => sender.writeContract({ abi: securityPoolArtifact.abi, address: namespace, functionName: 'addQuestion', args: [questionId] }))
	/** Creates and registers many questions in shared blocks, for tests that need a populated pool. */
	const registerNewQuestions = async (questions: readonly ZoltarQuestionData[]) => {
		const ids = questions.map(question => getQuestionId(question, base.outcomes))
		const registry = getInfraContractAddresses().zoltarQuestionData
		await sendInSharedBlocks(
			base.mockWindow,
			questions.map(question => ({ from: owner().account.address, to: registry, data: encodeFunctionData({ abi: questionDataArtifact.abi, functionName: 'createQuestion', args: [question, base.outcomes] }) })),
		)
		await sendInSharedBlocks(
			base.mockWindow,
			ids.map(id => ({ from: other().account.address, to: securityPool, data: encodeFunctionData({ abi: securityPoolArtifact.abi, functionName: 'addQuestion', args: [id] }) })),
		)
		return ids
	}
	const refreshPrice = (questionId = base.questionId, price = unit, namespace = securityPool, requestedInitialRawCollateral = 100n * unit) => manipulatePriceOracle(owner(), base.mockWindow, poolFor(questionId, base.genesisUniverse, zeroAddress, namespace).priceFeed, price, requestedInitialRawCollateral)
	const deposit = async (amount = 1_000n * unit, sender = owner(), namespace = securityPool) => {
		const capital = await capitalFor(namespace)
		await approveToken(sender, getRepTokenAddress(base.genesisUniverse), capital)
		return writeContractAndWait(sender, () => sender.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [amount] }))
	}
	const authorize = async (commitment = 100n * unit, sender = owner(), namespace = securityPool) => {
		const capital = await capitalFor(namespace)
		return writeContractAndWait(sender, () => sender.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'setCommitment', args: [commitment] }))
	}
	const prepare = async (rep = 1_000n * unit, commitment = 200n * unit) => {
		await deposit(rep)
		await refreshPrice()
		await authorize(commitment)
	}
	const mint = async (amount = 10n * unit, question = base.questionId, options: { sender?: WriteClient; namespace?: Address; minimumShares?: bigint; budget?: bigint; recipient?: Address } = {}) => {
		const sender = options.sender ?? other()
		const namespace = options.namespace ?? securityPool
		const [quote] = await sender.readContract({ ...(await settlementOf(sender, namespace)), functionName: 'purchasePreview', args: [base.genesisUniverse, question, amount] })
		const token = await sender.readContract({ abi: securityPoolArtifact.abi, address: namespace, functionName: 'collateralToken' })
		const services = await sender.readContract({ abi: securityPoolArtifact.abi, address: namespace, functionName: 'collateralCustody' })
		const allowance = await sender.readContract({ abi: parseAbi(['function allowance(address,address) view returns (uint256)']), address: token, functionName: 'allowance', args: [sender.account.address, services] })
		if (typeof allowance !== 'bigint') throw new Error('Collateral allowance unavailable')
		if (allowance < amount + quote) {
			if (allowance !== 0n) await writeContractAndWait(sender, () => sender.writeContract({ abi: parseAbi(['function approve(address,uint256) returns (bool)']), address: token, functionName: 'approve', args: [services, 0n] }))
			await approveToken(sender, token, services)
		}
		const fee = options.budget ?? maximumPurchaseFee(quote)
		return writeContractAndWait(sender, () => sender.writeContract({ abi: securityPoolArtifact.abi, address: namespace, functionName: 'createCompleteSet', args: [base.genesisUniverse, question, amount, options.recipient ?? sender.account.address, options.minimumShares ?? 0n, amount + fee - amount], value: 0n }))
	}
	/** Mints the same amount for many questions in shared blocks. The sender must already have approved collateral through `mint`. */
	const mintEach = async (amount: bigint, questions: readonly bigint[]) => {
		const sender = other()
		const settlement = await settlementOf(sender, securityPool)
		const transactions = await Promise.all(
			questions.map(async question => {
				const [quote] = await sender.readContract({ ...settlement, functionName: 'purchasePreview', args: [base.genesisUniverse, question, amount] })
				const args = [base.genesisUniverse, question, amount, sender.account.address, 0n, maximumPurchaseFee(quote)] as const
				return { from: sender.account.address, to: securityPool, data: encodeFunctionData({ abi: securityPoolArtifact.abi, functionName: 'createCompleteSet', args }) }
			}),
		)
		await sendInSharedBlocks(base.mockWindow, transactions)
	}
	/** Forks the genesis universe on the base question, has the owner choose Yes, and starts that branch 56 days after the fork. `beforeStart` runs between the choice and the start. */
	const forkAndStartYesBranch = async (beforeStart?: (child: bigint) => Promise<void>) => {
		const source = base.genesisUniverse
		const forks = await owner().readContract({ abi: securityPoolArtifact.abi, address: securityPool, functionName: 'forkController' })
		await base.mockWindow.setTime(base.questionData.endTime + 1n)
		await approveToken(owner(), getRepTokenAddress(source), getZoltarAddress())
		await forkUniverse(owner(), source, base.questionId)
		const forkTime = (await getUniverseData(owner(), source)).forkTime
		await writeContractAndWait(owner(), () => writeForkChoice(owner(), forks, source, 1n))
		const child = getChildUniverseId(source, 1)
		if (beforeStart !== undefined) await beforeStart(child)
		await base.mockWindow.setTime(forkTime + 56n * DAY)
		await writeContractAndWait(owner(), () => owner().writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'startBranch', args: [source, 1n] }))
		return { forks, forkTime, child }
	}
	/** The other provider chooses No, which takes its proportional collateral away from Yes. A passive provider would leave no shortfall, because the chosen commitment carries its collateral. */
	const forkAndStartContestedYesBranch = (beforeStart?: (child: bigint) => Promise<void>) =>
		forkAndStartYesBranch(async child => {
			const forks = await owner().readContract({ abi: securityPoolArtifact.abi, address: securityPool, functionName: 'forkController' })
			await writeContractAndWait(other(), () => writeForkChoice(other(), forks, base.genesisUniverse, 2n))
			await beforeStart?.(child)
		})
	beforeAll(async () => {
		await wrapWeth(owner(), 10_000n * unit)
		await wrapWeth(other(), 10_000n * unit)
		questionAdmissionPolicy = await deployContract(owner(), encodeDeployData({ abi: horizonAdmissionArtifact.abi, bytecode: `0x${horizonAdmissionArtifact.evm.bytecode.object}`, args: [getInfraContractAddresses().zoltarQuestionData, maximumQuestionHorizonSeconds] }))
		securityPool = await deploySecurityPool()
		underwriterLedger = await capitalFor()
		await register(base.questionId)
		secondEndTime = base.questionData.endTime + 365n * DAY
		const secondQuestion = { ...makeQuestion('Security pool second question', secondEndTime), startTime: base.questionData.endTime + DAY }
		secondQuestionId = getQuestionId(secondQuestion, base.outcomes)
		await createQuestion(owner(), secondQuestion, base.outcomes)
		await register(secondQuestionId)
		await base.setBaselineSnapshot()
	})
	return {
		base,
		owner,
		other,
		poolFor,
		deploySecurityPool,
		capitalFor,
		register,
		registerNewQuestions,
		refreshPrice,
		deposit,
		authorize,
		prepare,
		mint,
		mintEach,
		forkAndStartYesBranch,
		forkAndStartContestedYesBranch,
		get securityPool() {
			return securityPool
		},
		get underwriterLedger() {
			return underwriterLedger
		},
		get questionAdmissionPolicy() {
			return questionAdmissionPolicy
		},
		get secondQuestionId() {
			return secondQuestionId
		},
		get secondEndTime() {
			return secondEndTime
		},
	}
}
