import { beforeAll } from 'bun:test'
import { encodeDeployData, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capital,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as commitments,
	test_statoblast_UnderwriterLedgerHarness_UnderwriterLedgerHarness as harnessArtifact,
	ReputationToken_ReputationToken as rep,
} from '../../types/contractArtifact'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { readLedgerPrice, type LedgerPrice } from '../../testSupport/ledgerPrices'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployCapitalTestComponents } from './securityPoolCapitalTestComponents'

export const capitalUnit = 10n ** 18n

type CapitalTestOptions = {
	/** How long a price set without an explicit duration stays valid. */
	readonly priceDurationSeconds?: bigint
	/** Fund every client in the baseline snapshot, so tests need no `fundOwners` call. */
	readonly funded?: boolean
}

/**
 * An underwriter ledger behind a harness that sets prices and demand directly. Owner operations take the acting
 * client's offset first, so a suite can name its owners: `const alice = 0`.
 */
export function useCapitalTestFixture(initialPrice = capitalUnit, { priceDurationSeconds = 10_000_000n, funded = false }: CapitalTestOptions = {}) {
	const node = useIsolatedAnvilNode()
	let clients: WriteClient[] = []
	let harness: Address
	let ledger: Address
	let index: Address
	let token: Address
	let componentsAddress: Address
	const client = (offset = 0) => {
		const selected = clients[offset]
		if (selected === undefined) throw new Error(`Capital test client ${offset} unavailable`)
		return selected
	}
	const deploy = async () => {
		const receipt = await client().waitForTransactionReceipt({ hash: await client().sendTransaction({ data: encodeDeployData({ abi: harnessArtifact.abi, bytecode: `0x${harnessArtifact.evm.bytecode.object}`, args: [componentsAddress] }) }) })
		if (receipt.contractAddress === undefined) throw new Error('Capital harness deployment failed')
		const address = receipt.contractAddress
		const capitalAddress = await client().readContract({ abi: harnessArtifact.abi, address, functionName: 'ledger' })
		return { address, ledger: capitalAddress, index: await client().readContract({ abi: capital.abi, address: capitalAddress, functionName: 'commitmentIndex' }), token: await client().readContract({ abi: harnessArtifact.abi, address, functionName: 'token' }) }
	}
	const harnessContract = () => ({ abi: harnessArtifact.abi, address: harness })
	const ledgerContract = () => ({ abi: capital.abi, address: ledger })
	const indexContract = () => ({ abi: commitments.abi, address: index })
	const timestamp = async () => (await client().getBlock()).timestamp

	// Harness controls
	const price = async (value: bigint, durationSeconds = priceDurationSeconds) => writeContractAndWait(client(), async () => client().writeContract({ ...harnessContract(), functionName: 'setPrice', args: [value, Number((await timestamp()) + durationSeconds)] }))
	const priceError = (error: bigint) => writeContractAndWait(client(), () => client().writeContract({ ...harnessContract(), functionName: 'setPriceError', args: [error] }))
	/** Sets demand like a purchase does: more than the healthy commitment reverts. */
	const demand = (amount: bigint) => writeContractAndWait(client(), () => client().writeContract({ ...harnessContract(), functionName: 'setDemandForPurchase', args: [amount] }))
	/** Sets demand without the safety buffer that a purchase leaves. */
	const seedDemand = (amount: bigint) => writeContractAndWait(client(), () => client().writeContract({ ...harnessContract(), functionName: 'seedDemand', args: [amount] }))
	const fundFees = (value: bigint) => writeContractAndWait(client(), () => client().writeContract({ ...harnessContract(), functionName: 'fundFees', value }))

	// Ledger reads
	const owner = (offset: number) => client().readContract({ ...ledgerContract(), functionName: 'ownerAccount', args: [client(offset).account.address] })
	const position = (id: bigint) => client().readContract({ ...indexContract(), functionName: 'accountOf', args: [id] })
	const ownerCollateral = async (offset: number) => {
		const { principal, commitment, withdrawable } = await readOwnerCollateral(client(), ledger, client(offset).account.address)
		return { principal, commitment, withdrawable }
	}
	const requiredRep = (commitment: bigint) => client().readContract({ ...ledgerContract(), functionName: 'requiredRep', args: [commitment, 10_000n] })
	const liquidationStarted = (id: bigint) => client().readContract({ ...ledgerContract(), functionName: 'liquidationStarted', args: [id] })
	const liquidationTerms = async (id: bigint) => {
		const { liquidation, conservative, spare, elapsed, paidAttoRep, reporter, reporterBudgetAttoRep, liquidationEpoch, started } = await client().readContract({ ...indexContract(), functionName: 'liquidationTerms', args: [id] })
		return { liquidation, conservative, spare, elapsed, paidAttoRep, reporter, reporterBudgetAttoRep, liquidationEpoch, started }
	}
	const readLedger = <const Name extends 'demandRawCollateral' | 'isPriceValid' | 'pendingBurnCash' | 'remainingActiveCapacity' | 'totalFreeAttoRep'>(functionName: Name) => client().readContract({ ...ledgerContract(), functionName })
	const readPrice = (name: LedgerPrice) => readLedgerPrice(client(), ledger, name)
	const totals = () => client().readContract({ ...ledgerContract(), functionName: 'totals' })
	const repBalance = (holder: Address) => client().readContract({ abi: rep.abi, address: token, functionName: 'balanceOf', args: [holder] })

	// Owner operations
	const deposit = (offset: number, amount: bigint) => writeContractAndWait(client(offset), () => client(offset).writeContract({ ...ledgerContract(), functionName: 'deposit', args: [amount] }))
	const withdraw = (offset: number, amount: bigint) => writeContractAndWait(client(offset), () => client(offset).writeContract({ ...ledgerContract(), functionName: 'withdrawPrincipal', args: [amount, client(offset).account.address] }))
	const setCommitment = (offset: number, amount: bigint, gasPrice?: bigint) => writeContractAndWait(client(offset), () => client(offset).writeContract({ ...ledgerContract(), functionName: 'setCommitment', args: [amount], ...(gasPrice === undefined ? {} : { gasPrice }) }))
	/** Sets the commitment and returns the owner's position. */
	const authorize = async (offset: number, amount: bigint) => {
		await setCommitment(offset, amount)
		const { positionId } = await owner(offset)
		if (amount !== 0n && positionId === 0n) throw new Error('Authorized position missing')
		return positionId
	}
	const setHealthTarget = (offset: number, targetBps: bigint) => writeContractAndWait(client(offset), () => client(offset).writeContract({ ...ledgerContract(), functionName: 'setHealthTarget', args: [targetBps] }))
	const settleFreeCut = (offset: number, id: bigint) => writeContractAndWait(client(offset), () => client(offset).writeContract({ ...ledgerContract(), functionName: 'settleFreeCut', args: [id] }))
	const tryExecuteReduction = (offset: number, id: bigint) => writeContractAndWait(client(offset), () => client(offset).writeContract({ ...ledgerContract(), functionName: 'tryExecuteReduction', args: [id] }))
	const checkpoint = (offset: number) => writeContractAndWait(client(offset), () => client(offset).writeContract({ ...ledgerContract(), functionName: 'checkpoint' }))
	const takeOver = (offset: number, id: bigint, commitment: bigint, minimumTakeoverReward: bigint, maximumOwnAttoRep: bigint) => writeContractAndWait(client(offset), async () => client(offset).sendTransaction(await takeoverRequest(client(offset), ledger, id, commitment, minimumTakeoverReward, maximumOwnAttoRep)))

	const fundOwners = async () => {
		for (const sender of clients) {
			await writeContractAndWait(client(), () => client().writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [sender.account.address, 10_000n * capitalUnit] }))
			await writeContractAndWait(sender, () => sender.writeContract({ abi: rep.abi, address: token, functionName: 'approve', args: [ledger, 10_000n * capitalUnit] }))
		}
	}
	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		clients = TEST_ADDRESSES.slice(0, 4).map(address => createWriteClient(node.getAnvilWindowEthereum(), address))
		const receipt = await deployCapitalTestComponents(client())
		if (receipt.contractAddress === undefined) throw new Error('Capital test components deployment failed')
		componentsAddress = receipt.contractAddress
		const deployed = await deploy()
		harness = deployed.address
		ledger = deployed.ledger
		index = deployed.index
		token = deployed.token
		if (funded) await fundOwners()
		await price(initialPrice)
		await node.setBaselineSnapshot()
	})
	return {
		...node,
		client,
		deploy,
		timestamp,
		fundOwners,
		price,
		priceError,
		demand,
		seedDemand,
		fundFees,
		owner,
		position,
		ownerCollateral,
		requiredRep,
		liquidationStarted,
		liquidationTerms,
		readLedger,
		readPrice,
		totals,
		repBalance,
		deposit,
		withdraw,
		setCommitment,
		authorize,
		setHealthTarget,
		settleFreeCut,
		tryExecuteReduction,
		checkpoint,
		takeOver,
		get harness() {
			return harnessContract()
		},
		get capital() {
			return ledgerContract()
		},
		get commitments() {
			return indexContract()
		},
		get token() {
			return { abi: rep.abi, address: token }
		},
	}
}
