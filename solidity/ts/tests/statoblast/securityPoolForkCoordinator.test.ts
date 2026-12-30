import { leftoverRepOf, sharedLeftoverRep } from '../../testSupport/leftoverRep'
import { readOwnerCollateral, writeForkChoice } from '../../testSupport/capitalLens'
import { collateralBalance } from './burnEvidence'
import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, parseAbi, zeroAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import {
	test_statoblast_SecurityPoolForkHarness_SecurityPoolForkHarness as rootArtifact,
	test_statoblast_SecurityPoolForkHarness_SecurityPoolForkZoltarMock as zoltarArtifact,
	statoblast_tokens_ShareToken_ShareToken as sharesArtifact,
	test_statoblast_ShareTokenMigrationTestPool_ShareTokenMigrationTestPool as poolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as servicesArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { deploySecurityPoolForkHarness } from './securityPoolForkHarnessFixture'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'

const E = 10n ** 18n
const week = 7n * 24n * 60n * 60n

describe('Statoblast: composed shared fork capital and collateral', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let owner: WriteClient
	let alice: WriteClient
	let bob: WriteClient
	let buyer: WriteClient
	let root: Address
	let zoltar: Address
	let forks: Address
	let capital: Address
	let engine: Address
	let shares: Address
	let forkTime: bigint
	const forkTarget = () => ({ abi: forkArtifact.abi, address: forks })
	const rootTarget = () => ({ abi: rootArtifact.abi, address: root })
	const zoltarTarget = () => ({ abi: zoltarArtifact.abi, address: zoltar })
	const ledger = (address: Address) => ({ abi: capitalArtifact.abi, address })
	const deploy = async (data: Hex) => {
		const receipt = await owner.waitForTransactionReceipt({ hash: await owner.sendTransaction({ data }) })
		if (receipt.contractAddress === undefined) throw new Error('Fork test deployment address missing')
		return receipt.contractAddress
	}
	const moveTo = async (timestamp: bigint) => {
		const now = (await owner.getBlock()).timestamp
		if (timestamp > now) await getAnvilWindowEthereum().advanceTime(timestamp - now)
	}
	const childId = (outcome: bigint) => owner.readContract({ ...zoltarTarget(), functionName: 'getChildUniverseId', args: [0n, outcome] })
	const lockedForkCash = () => owner.readContract({ ...forkTarget(), functionName: 'lockedForkCash', args: [0n] })
	const choose = (client: WriteClient, outcome: bigint) => writeContractAndWait(client, () => writeForkChoice(client, forkTarget().address, 0n, outcome))
	const start = (outcome: bigint) => writeContractAndWait(owner, () => owner.writeContract({ ...forkTarget(), functionName: 'startBranch', args: [0n, outcome] }))
	const finalize = (child: bigint) => writeContractAndWait(owner, () => owner.writeContract({ ...forkTarget(), functionName: 'activateBranch', args: [child] }))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		owner = createWriteClient(ethereum, TEST_ADDRESSES[0])
		alice = createWriteClient(ethereum, TEST_ADDRESSES[1])
		bob = createWriteClient(ethereum, TEST_ADDRESSES[2])
		buyer = createWriteClient(ethereum, TEST_ADDRESSES[3])
		const harness = await deploySecurityPoolForkHarness(owner)
		zoltar = harness.zoltar
		root = harness.root
		engine = harness.engine
		forks = harness.forks
		capital = harness.capital
		shares = await deploy(encodeDeployData({ abi: sharesArtifact.abi, bytecode: `0x${sharesArtifact.evm.bytecode.object}`, args: [owner.account.address, zoltar, 1n] }))
		const pool = await deploy(encodeDeployData({ abi: poolArtifact.abi, bytecode: `0x${poolArtifact.evm.bytecode.object}`, args: [shares, 0n, zeroAddress, root] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: sharesArtifact.abi, address: shares, functionName: 'registerQuestionLedger', args: [0n, pool] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'registerQuestion', args: [0n, 1n, pool] }))
		const now = (await owner.getBlock()).timestamp
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'setPrice', args: [0n, (3n * E) / 5n, Number(now + 100n * 24n * 60n * 60n)] }))
		const token = await owner.readContract({ ...zoltarTarget(), functionName: 'getRepToken', args: [0n] })
		for (const client of [alice, bob]) {
			await writeContractAndWait(owner, () => owner.writeContract({ ...zoltarTarget(), functionName: 'mint', args: [0n, client.account.address, 150n * E] }))
			await writeContractAndWait(client, () => client.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, 150n * E] }))
			await writeContractAndWait(client, () => client.writeContract({ ...ledger(capital), functionName: 'deposit', args: [150n * E] }))
			await writeContractAndWait(client, () => client.writeContract({ ...ledger(capital), functionName: 'setHealthTarget', args: [12_000n] }))
			await writeContractAndWait(client, () => client.writeContract({ ...ledger(capital), functionName: 'setCommitment', args: [100n * E] }))
		}
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'mintQuestion', args: [1n], value: 200n * E }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: poolArtifact.abi, address: pool, functionName: 'mintCompleteSets', args: [buyer.account.address, 200n * E] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...zoltarTarget(), functionName: 'setFork', args: [0n, 2n] }))
		forkTime = await owner.readContract({ ...zoltarTarget(), functionName: 'getForkTime', args: [0n] })
		await setBaselineSnapshot()
	})

	test('choice limits leave the position available after a stale quote', async () => {
		const [rep, commitment] = (await alice.simulateContract({ ...forkTarget(), functionName: 'choose', args: [0n, 1n, 150n * E, 100n * E, forkTime + week] })).result
		expect([rep, commitment]).toEqual([150n * E, 100n * E])
		const select = (stake: bigint, cover: bigint, deadline: bigint) => writeContractAndWait(alice, () => alice.writeContract({ ...forkTarget(), functionName: 'choose', args: [0n, 1n, stake, cover, deadline] }))
		await expect(select(rep, commitment, forkTime - 1n)).rejects.toThrow('Execution deadline passed')
		await expect(select(rep + 1n, commitment, forkTime + week)).rejects.toThrow('Fork position changed')
		await expect(select(rep, commitment - 1n, forkTime + week)).rejects.toThrow('Fork position changed')
		await select(rep, commitment, forkTime + week)
		expect((await owner.readContract({ ...forkTarget(), functionName: 'forks', args: [0n] })).chosenCommitment).toBe(commitment)
	})

	test('missing the choice cutoff cannot move the unchosen principal', async () => {
		await choose(alice, 1n)
		await moveTo(forkTime + 8n * week)
		await expect(choose(bob, 1n)).rejects.toThrow('Fork choice window closed')
		expect(await collateralBalance(bob, root, capital)).toBe(0n)
	})

	test('a fully chosen branch activates without an auction or a zero-value recap transaction', async () => {
		await choose(alice, 1n)
		await choose(bob, 1n)
		const child = await childId(1n)
		await moveTo(forkTime + 9n * week)
		await finalize(child)
		expect(await owner.readContract({ ...forkTarget(), functionName: 'isReady', args: [child] })).toBe(true)
		const childCapital = await owner.readContract({ ...rootTarget(), functionName: 'underwriterLedger', args: [child] })
		expect(await owner.readContract({ ...ledger(childCapital), functionName: 'demandRawCollateral' })).toBe(200n * E)
		expect((await alice.readContract({ ...ledger(childCapital), functionName: 'ownerAccount', args: [alice.account.address] })).targetHealthFactorBps).toBe(12_000n)
		expect((await alice.readContract({ ...ledger(capital), functionName: 'ownerAccount', args: [alice.account.address] })).freeAttoRep).toBe(0n)
	})

	test('branch cash uses cumulative chosen commitment and leaves only floor dust after all owners choose', async () => {
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'redeemQuestion', args: [0n, 1n, 1n, buyer.account.address] }))
		for (const sameBranch of [false, true]) {
			for (const order of [
				[alice, bob],
				[bob, alice],
			] as const) {
				const snapshot = await getAnvilWindowEthereum().anvilSnapshot()
				for (const client of order) {
					const outcome = client === alice || sameBranch ? 1n : 2n
					await choose(client, outcome)
					const fork = await owner.readContract({ ...forkTarget(), functionName: 'forks', args: [0n] })
					const branch = await owner.readContract({ ...forkTarget(), functionName: 'branches', args: [await childId(outcome)] })
					expect(fork.cash).toBe(200n * E - 1n)
					expect(branch.parentCash).toBe((fork.cash * branch.chosenCommitment) / fork.commitment)
				}
				const fork = await owner.readContract({ ...forkTarget(), functionName: 'forks', args: [0n] })
				expect(fork.chosenCommitment).toBe(fork.commitment)
				expect(await lockedForkCash()).toBe(0n)
				const carried = await Promise.all([1n, 2n].map(async outcome => (await owner.readContract({ ...forkTarget(), functionName: 'branches', args: [await childId(outcome)] })).parentCash))
				expect(fork.cash - carried.reduce((total, cash) => total + cash, 0n)).toBe(sameBranch ? 0n : 1n)
				await getAnvilWindowEthereum().anvilRevert(snapshot)
			}
		}
	})
	test('different choices split cash once while each branch receives its complete nominal liabilities', async () => {
		await choose(alice, 1n)
		await choose(bob, 2n)
		await expect(choose(alice, 2n)).rejects.toThrow('Fork choice already recorded')
		await moveTo(forkTime + 8n * week)
		await start(1n)
		await start(2n)
		const first = await childId(1n)
		const second = await childId(2n)
		for (const child of [first, second]) expect(await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'collateralStateIds', args: [child] })).toBe(0n)
		expect((await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'universes', args: [0n] }))[1]).toBe(200n * E)
		await moveTo(forkTime + 9n * week)
		await finalize(first)
		await finalize(second)
		const claimLedgerAddress = await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'claimLedger' })
		for (const child of [first, second]) {
			const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'collateralStateIds', args: [child] })
			expect((await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedgerAddress, functionName: 'totals', args: [collateralStateId] })).slice(0, 2)).toEqual([100n * E, 200n * E])
		}
		expect((await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'universes', args: [0n] }))[1]).toBe(0n)
		expect(await collateralBalance(owner, root, engine)).toBe(200n * E)
	})

	test('an unsold repair auction gives the unchosen child REP to the owner who chose the branch instead of holding it for claimants', async () => {
		await choose(alice, 1n)
		await choose(bob, 2n)
		const child = await childId(1n)
		await moveTo(forkTime + 9n * week)
		await finalize(child)
		const token = await owner.readContract({ ...zoltarTarget(), functionName: 'getRepToken', args: [child] })
		const childCapital = await owner.readContract({ ...rootTarget(), functionName: 'underwriterLedger', args: [child] })
		const rep = (holder: Address) => owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [holder] })
		// Bob's backing found no buyer, so Alice receives it for choosing the branch. None of it is burned.
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'totalSupply' })).toBe(300n * E)
		expect(await rep(childCapital)).toBe(300n * E)
		expect(await leftoverRepOf(owner, childCapital, alice.account.address)).toBe(sharedLeftoverRep(150n * E, 10_500n))
		expect(await leftoverRepOf(owner, childCapital, bob.account.address)).toBe(0n)
		for (const holder of [engine, forks]) expect(await rep(holder)).toBe(0n)
	})

	test('a stale source price burns an unchosen branch inventory without requiring a recap buyer', async () => {
		const expiry = await owner.readContract({ ...ledger(capital), functionName: 'priceValidUntil' })
		await moveTo(BigInt(expiry) + 1n)
		const staleForkTime = (await owner.getBlock()).timestamp
		await writeContractAndWait(owner, () => owner.writeContract({ ...zoltarTarget(), functionName: 'setForkTimestamp', args: [0n, staleForkTime] }))
		await choose(alice, 2n)
		await choose(bob, 2n)
		await moveTo(staleForkTime + 9n * week)
		await start(1n)
		const child = await childId(1n)
		await finalize(child)
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'registerQuestion', args: [child, 1n, buyer.account.address] }))
		const token = await owner.readContract({ ...zoltarTarget(), functionName: 'getRepToken', args: [child] })
		const cashBefore = await collateralBalance(owner, root, buyer.account.address)
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'redeemQuestion', args: [child, 1n, 200n * E, buyer.account.address] }))
		// Nobody chose this branch, so its claims hold no collateral and receive no REP.
		expect(await collateralBalance(owner, root, buyer.account.address)).toBe(cashBefore)
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [buyer.account.address] })).toBe(0n)
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'totalSupply' })).toBe(0n)
	})

	test('a shortfall below the minimum commitment offers one minimum lot, and activation shares the inventory it did not sell', async () => {
		// Leave 1,000 attoETH of claims, so the unchosen half of the cash is far below the minimum commitment.
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'redeemQuestion', args: [0n, 1n, 200n * E - 1_000n, buyer.account.address] }))
		await choose(alice, 1n)
		await choose(bob, 2n)
		await moveTo(forkTime + 8n * week)
		await start(1n)
		const child = await childId(1n)
		const auction = (await owner.readContract({ ...forkTarget(), functionName: 'branches', args: [child] })).repairAuction
		expect(auction).not.toBe(zeroAddress)
		const minimum = await owner.readContract({ ...rootTarget(), functionName: 'minimumCommitmentRawCollateral' })
		expect(await owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'targetLots' })).toBe(1n)
		expect(await owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'lotRawCollateral' })).toBe(minimum)
		const token = await owner.readContract({ ...zoltarTarget(), functionName: 'getRepToken', args: [child] })
		const inventory = await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [forks] })
		expect(inventory).toBe(150n * E)
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'totalSupply' })).toBe(300n * E)
		await moveTo(forkTime + 9n * week)
		await finalize(child)
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [engine] })).toBe(0n)
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'totalSupply' })).toBe(300n * E)
		const childCapital = await owner.readContract({ ...rootTarget(), functionName: 'underwriterLedger', args: [child] })
		expect(await leftoverRepOf(owner, childCapital, alice.account.address)).toBe(sharedLeftoverRep(inventory, 10_500n))
	})

	test('cash-rounded baskets reopen for collateral-only minting', async () => {
		await choose(alice, 1n)
		await choose(bob, 2n)
		const child = await childId(1n)
		await moveTo(forkTime + 9n * week)
		await finalize(child)
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'registerQuestion', args: [child, 1n, buyer.account.address] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'redeemQuestion', args: [child, 1n, 200n * E - 1n, buyer.account.address] }))
		const claimLedgerAddress = await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'claimLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'collateralStateIds', args: [child] })
		expect((await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedgerAddress, functionName: 'totals', args: [collateralStateId] })).slice(0, 2)).toEqual([1n, 1n])
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'setPrice', args: [child, E, Number(forkTime + 10n * week)] }))
		expect(await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedgerAddress, functionName: 'isCashFunded', args: [collateralStateId] })).toBe(true)
		expect(await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedgerAddress, functionName: 'quoteMint', args: [collateralStateId, 1n, E] })).toBe(E)
		expect(await owner.readContract({ abi: servicesArtifact.abi, address: engine, functionName: 'availableMintCapacity', args: [child] })).toBeGreaterThan(0n)
	})

	test('a later fork migrates chosen backing with its share of the unsold REP and never moves REP into settlement custody', async () => {
		await choose(alice, 1n)
		await choose(bob, 2n)
		const child = await childId(1n)
		await moveTo(forkTime + 9n * week)
		await finalize(child)
		const childToken = await owner.readContract({ ...zoltarTarget(), functionName: 'getRepToken', args: [child] })
		// Three units are less than one step of the REP grid. They stay in the first child's ledger, owned by nobody.
		const backing = 150n * E + sharedLeftoverRep(150n * E, 10_500n)
		expect(backing).toBe(300n * E - 3n)
		await writeContractAndWait(owner, () => owner.writeContract({ ...zoltarTarget(), functionName: 'setFork', args: [child, 3n] }))
		const secondTime = await owner.readContract({ ...zoltarTarget(), functionName: 'getForkTime', args: [child] })
		await writeContractAndWait(alice, () => writeForkChoice(alice, forkTarget().address, child, 1n))
		await moveTo(secondTime + 9n * week)
		for (const outcome of [1n, 2n]) {
			await writeContractAndWait(owner, () => owner.writeContract({ ...forkTarget(), functionName: 'startBranch', args: [child, outcome] }))
			const descendant = await owner.readContract({ ...zoltarTarget(), functionName: 'getChildUniverseId', args: [child, outcome] })
			await finalize(descendant)
			const token = await owner.readContract({ ...zoltarTarget(), functionName: 'getRepToken', args: [descendant] })
			expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [engine] })).toBe(0n)
			// Alice's backing and the share she earned reach her branch. Nobody chose the other branch, so its unsold inventory is burned.
			expect(await owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'totalSupply' })).toBe(outcome === 1n ? backing : 0n)
			const descendantCapital = await owner.readContract({ ...rootTarget(), functionName: 'underwriterLedger', args: [descendant] })
			expect((await readOwnerCollateral(owner, descendantCapital, alice.account.address)).principal).toBe(outcome === 1n ? backing : 0n)
		}
		expect(await owner.readContract({ abi: tokenArtifact.abi, address: childToken, functionName: 'balanceOf', args: [engine] })).toBe(0n)
		expect(await owner.readContract({ ...zoltarTarget(), functionName: 'getMigrationRepBalanceAttoRep', args: [forks, child] })).toBe(backing)
	})

	test('#1661 source migration preparation is available before fork choices close', async () => {
		await writeContractAndWait(owner, () =>
			owner.writeContract({
				abi: parseAbi(['function prepareSourceMigration(uint256 source)']),
				address: forks,
				functionName: 'prepareSourceMigration',
				args: [0n],
			}),
		)
		expect((await owner.readContract({ ...forkTarget(), functionName: 'forks', args: [0n] })).migrationPrepared).toBe(true)
		await choose(alice, 1n)
		await choose(bob, 2n)
		await moveTo(forkTime + 9n * week)
		await start(1n)
		await finalize(await childId(1n))
	})

	test('frozen source backing is released once even when the ledger holds other REP', async () => {
		const token = await owner.readContract({ ...zoltarTarget(), functionName: 'getRepToken', args: [0n] })
		// The underwriter ledger releases on every call, so this spare REP would fund a second release.
		await writeContractAndWait(owner, () => owner.writeContract({ ...zoltarTarget(), functionName: 'mint', args: [0n, buyer.account.address, 1_000n * E] }))
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'transfer', args: [capital, 1_000n * E] }))
		const capitalRep = () => owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })
		const migrationRep = () => owner.readContract({ ...zoltarTarget(), functionName: 'getMigrationRepBalanceAttoRep', args: [forks, 0n] })
		const prepare = () => writeContractAndWait(owner, () => owner.writeContract({ abi: parseAbi(['function prepareSourceMigration(uint256 source)']), address: forks, functionName: 'prepareSourceMigration', args: [0n] }))
		const before = await capitalRep()
		await prepare()
		const { pledgedAttoRep } = await owner.readContract({ ...forkTarget(), functionName: 'forks', args: [0n] })
		expect(pledgedAttoRep).toBeGreaterThan(0n)
		const released = await capitalRep()
		expect(released).toBe(before - pledgedAttoRep)
		expect(released).toBeGreaterThanOrEqual(pledgedAttoRep)
		const migrating = await migrationRep()
		expect(migrating).toBe(pledgedAttoRep)
		await prepare()
		expect([await capitalRep(), await migrationRep()]).toEqual([released, migrating])
		await choose(alice, 1n)
		await choose(bob, 2n)
		await moveTo(forkTime + 9n * week)
		await start(1n)
		const afterFirst = await migrationRep()
		await start(2n)
		expect([await capitalRep(), await migrationRep()]).toEqual([released, afterFirst])
	})

	test('already final floor-backed questions cannot migrate shares', async () => {
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'setQuestionFee', args: [0n, 1n, ((200n * E - 200n * 10n ** 12n) * 1_000_000_000n) / 10n, Number(forkTime + 10n)] }))
		await moveTo(forkTime + 10n)
		const finalAfter = (await owner.getBlock()).timestamp
		await writeContractAndWait(owner, () => owner.writeContract({ ...zoltarTarget(), functionName: 'setForkTimestamp', args: [0n, finalAfter] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'scheduleQuestionFinality', args: [0n, 1n, Number(finalAfter)] }))
		await moveTo(finalAfter + 1n)
		const finalForkTime = (await owner.getBlock()).timestamp
		await writeContractAndWait(owner, () => owner.writeContract({ ...zoltarTarget(), functionName: 'setForkTimestamp', args: [0n, finalForkTime] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...forkTarget(), functionName: 'freeze', args: [0n] }))
		expect(await owner.readContract({ abi: sharesArtifact.abi, address: shares, functionName: 'isForkMigrationEligible', args: [0n] })).toBe(false)
	})

	test('collateral above the carried limit stays locked in settlement after the branch activates', async () => {
		await choose(alice, 1n)
		await moveTo(forkTime + 8n * week)
		// At a 1.05x multiplier the limit is 0.63 of commitment, below Alice's own share of a full pool.
		expect(await lockedForkCash()).toBe(100n * E)
		await start(1n)
		await moveTo(forkTime + 9n * week)
		const child = await childId(1n)
		await finalize(child)
		expect((await owner.readContract({ ...forkTarget(), functionName: 'branches', args: [child] })).parentCash).toBe(100n * E)
		expect(await lockedForkCash()).toBe(100n * E)
		expect((await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'universes', args: [0n] }))[1]).toBe(100n * E)
		expect(await collateralBalance(owner, root, engine)).toBe(200n * E)
		expect(await collateralBalance(owner, root, forks)).toBe(0n)
	})

	test('chosen commitment carries unchosen collateral only up to the limit', async () => {
		// Just under half the pool is used. Alice alone may carry 100 x 1.05 x 0.6 = 63.
		await writeContractAndWait(owner, () => owner.writeContract({ ...rootTarget(), functionName: 'redeemQuestion', args: [0n, 1n, 100n * E + 1n, buyer.account.address] }))
		await choose(alice, 1n)
		const branch = async (outcome: bigint) => (await owner.readContract({ ...forkTarget(), functionName: 'branches', args: [await childId(outcome)] })).parentCash
		expect([await branch(1n), await lockedForkCash()]).toEqual([63n * E, 37n * E - 1n])
		// With both owners choosing, each half of the odd cash balance falls below the limit and rounds down.
		await choose(bob, 2n)
		const fork = await owner.readContract({ ...forkTarget(), functionName: 'forks', args: [0n] })
		expect(fork.chosenCommitment).toBe(fork.commitment)
		const first = await branch(1n)
		const second = await branch(2n)
		expect([first, second]).toEqual([fork.cash / 2n, fork.cash / 2n])
		expect(fork.cash - first - second).toBe(1n)
		expect(await lockedForkCash()).toBe(0n)
	})

	test('a fork nobody chooses locks all of its collateral', async () => {
		await moveTo(forkTime + 9n * week)
		await start(1n)
		const child = await childId(1n)
		await finalize(child)
		expect((await owner.readContract({ ...forkTarget(), functionName: 'branches', args: [child] })).parentCash).toBe(0n)
		expect(await lockedForkCash()).toBe(200n * E)
		expect(await collateralBalance(owner, root, engine)).toBe(200n * E)
	})
})
