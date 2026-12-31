import { readRepairAuctionPositions, readOwnerCollateral } from '../testSupport/capitalLens'
import { takeoverRequest } from '../testSupport/simulator/utils/contracts/takeover'
import { beforeAll, describe, expect, test } from 'bun:test'
import { decodeEventLog, encodeDeployData, getAddress, parseAbiItem, toEventSelector, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { deployCapitalTestComponents } from './statoblast/securityPoolCapitalTestComponents'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_CapitalRepairAuctionHarness_CapitalRepairAuctionHarness as harnessArtifact,
	test_statoblast_CapitalRepairAuctionHarness_CapitalRepairAuctionAdapterMock as adapterArtifact,
	statoblast_WETH9_WETH9 as wethArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../types/contractArtifact'
import { auditFuzzSeed, fuzzBudget, fuzzReplay, fuzzScenarios } from './auditFuzzBudget'
import { createFractionStream } from './auditFuzzRandom'
import { readLedgerPrice } from '../testSupport/ledgerPrices'

// Section C of the audit brief: the capital auction position on the real ledger with a mock adapter.
// Each claimed bid's lots join its bidder's own account; one bidder may hold several bids.
// Long run: AUDIT_FUZZ_SECONDS=20 (budget of the randomized auction position test) AUDIT_FUZZ_SEED=<n> bun ./tooling/testing/bun-test.mts --timeout 600000 solidity/ts/tests/auditUnclaimedAuctionPositionFuzz.test.ts

const FILE = 'auditUnclaimedAuctionPositionFuzz'
const BUDGET = fuzzBudget({ seconds: 3 })
const SEED = auditFuzzSeed()
const { below, pick, restart } = createFractionStream(SEED)
const PINNED_SCENARIOS = 4
const LOT = 10n ** 15n
const UNIT = 10n ** 18n
const GRID = 21n

describe('audit fuzz: capital auction position owned by bidders', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let clients: WriteClient[] = []
	let caller: WriteClient
	let harness: Address
	let capital: Address
	let index: Address
	let adapter: Address
	let token: Address
	let weth: Address
	const deploy = async (data: Hex) => {
		const receipt = await caller.waitForTransactionReceipt({ hash: await caller.sendTransaction({ data }) })
		if (receipt.contractAddress === undefined || receipt.contractAddress === null) throw new Error('Deployment address missing')
		return getAddress(receipt.contractAddress)
	}
	const reasonOf = async (attempt: () => Promise<unknown>) => {
		try {
			await attempt()
		} catch (error) {
			return error instanceof Error ? error.message : String(error)
		}
		return 'no revert'
	}
	const snapshot = async () => {
		const id = await getAnvilWindowEthereum().requestRaw({ method: 'evm_snapshot', params: [] })
		if (typeof id !== 'string') throw new Error('Snapshot identifier missing')
		return id
	}
	const revert = async (id: string) => {
		if ((await getAnvilWindowEthereum().requestRaw({ method: 'evm_revert', params: [id] })) !== true) throw new Error('Snapshot revert failed')
	}

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		clients = TEST_ADDRESSES.map(address => createWriteClient(ethereum, address))
		const first = clients[0]
		if (first === undefined) throw new Error('Test client missing')
		caller = first
		const components = await deployCapitalTestComponents(caller)
		if (components.contractAddress === undefined || components.contractAddress === null) throw new Error('Test components missing')
		harness = await deploy(encodeDeployData({ abi: harnessArtifact.abi, bytecode: `0x${harnessArtifact.evm.bytecode.object}`, args: [components.contractAddress] }))
		capital = await caller.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'ledger' })
		index = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'commitmentIndex' })
		token = await caller.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'token' })
		weth = await caller.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'collateralToken' })
		adapter = await deploy(encodeDeployData({ abi: adapterArtifact.abi, bytecode: `0x${adapterArtifact.evm.bytecode.object}`, args: [capital] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setRepairAuction', args: [adapter] }))
		const now = (await caller.getBlock()).timestamp
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [UNIT, Number(now + 100_000_000n)] }))
		await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImport' }))
		await setBaselineSnapshot()
	})

	// Runs randomized auction position scenarios from the current seed while `more` allows another one.
	const runScenarios = async (seed: number, mayRun: (completed: number) => boolean) => {
		restart(seed)
		// Three bidders for up to five bids: bidders often hold several bids, which join their account together.
		const bidders = clients.slice(1, 4)
		const keeper = clients[6]
		if (keeper === undefined) throw new Error('Keeper client missing')
		const replay = (scenario: number) => fuzzReplay(FILE, { AUDIT_FUZZ_SEED: seed, AUDIT_FUZZ_ROUNDS: scenario })
		await fuzzScenarios(replay, mayRun, async scenarios => {
			const saved = await snapshot()
			let credits = 0
			const exactFees = scenarios % 2 === 1
			const bidCount = 2 + below(4)
			const repPerLot = GRID * (BigInt(below(3)) * 10n ** 14n + 8n * 10n ** 13n + BigInt(below(1_000_000)))
			type Holder = { client: WriteClient; address: Address; takenOver: boolean; takeoverReward: bigint; removed: bigint }
			const holders = new Map<Address, Holder>()
			const bids: { id: bigint; lots: bigint; owner: Holder; claimed: boolean; expectedAttoEthScaled: bigint }[] = []
			for (let position = 0; position < bidCount; position++) {
				const client = pick(bidders)
				const address = client.account.address
				const holder = holders.get(address) ?? { client, address, takenOver: false, takeoverReward: 0n, removed: 0n }
				holders.set(address, holder)
				const id = BigInt(position + 1) + (position % 2 === 0 ? 0n : 1n << 200n)
				const lots = BigInt(1 + below(4))
				await writeContractAndWait(caller, () => caller.writeContract({ abi: adapterArtifact.abi, address: adapter, functionName: 'setBid', args: [id, address, lots] }))
				bids.push({ id, lots, owner: holder, claimed: false, expectedAttoEthScaled: 0n })
			}
			const owners = [...holders.values()]
			const bidsOf = (holder: Holder) => bids.filter(bid => bid.owner === holder)
			const lotsOf = (holder: Holder) => bidsOf(holder).reduce((sum, bid) => sum + bid.lots, 0n)
			const claimedLotsOf = (holder: Holder) => bidsOf(holder).reduce((sum, bid) => sum + (bid.claimed ? bid.lots : 0n), 0n)
			const totalLots = bids.reduce((sum, bid) => sum + bid.lots, 0n)
			const context = () => `repPerLot=${repPerLot} bids=[${bids.map(bid => `#${bid.id % 1000n}:${bid.lots}lots@${bid.owner.address.slice(0, 6)}${bid.claimed ? 'C' : ''}${bid.owner.takenOver ? 'T' : ''}`).join(' ')}]`
			expect(await reasonOf(() => caller.simulateContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, totalLots, repPerLot, LOT] }))).toContain('Auction principal unfunded')
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [capital, totalLots * repPerLot] }))
			expect(await reasonOf(() => caller.simulateContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, totalLots, repPerLot + 1n, LOT] }))).toContain('Auction collateral ratio rounds per vault')
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'installRepairAuction', args: [adapter, totalLots, repPerLot, LOT] }))
			await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [exactFees || scenarios % 4 === 0 ? totalLots * LOT : 0n] }))
			const auctionPositionId = (await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' }))[1]
			let credited = 0n
			let keeperDeposit = 0n
			const setPrice = async (price: bigint) => {
				const now = (await caller.getBlock()).timestamp
				await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [price, Number(now + 100_000_000n)] }))
			}
			const check = async (label: string) => {
				const auctionPosition = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' })
				const remaining = bids.filter(bid => !bid.claimed).reduce((sum, bid) => sum + bid.lots, 0n)
				if (auctionPosition[2] !== remaining) throw new Error(`${label}: auction position remainingLots ${auctionPosition[2]} != ${remaining}: ${context()}`)
				const aggregate = await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [auctionPositionId] })
				if (aggregate.rep !== remaining * repPerLot || aggregate.commitment !== remaining * LOT) throw new Error(`${label}: auction position holds rep ${aggregate.rep} commitment ${aggregate.commitment}, expected ${remaining} lots: ${context()}`)
				const scale = 10n ** 18n
				const increment = aggregate.feesRawCollateral === 0n ? 0n : (aggregate.feesRawCollateral * scale + auctionPosition[7]) / remaining
				const previewPerLot = auctionPosition[6] + increment
				let earned = 0n
				for (const holder of owners) {
					const account = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'ownerAccount', args: [holder.address] })
					const unclaimed = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedRepairAuctionBids', args: [holder.address] })
					const isolated = await Promise.all(bidsOf(holder).map(bid => caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'isolatedBidPosition', args: [bid.id] })))
					let separateRep = 0n
					let separateCommitment = 0n
					const expectedUnclaimed = BigInt(bidsOf(holder).filter((bid, slot) => !bid.claimed || isolated[slot] !== 0n).length)
					if (unclaimed !== expectedUnclaimed) throw new Error(`${label}: bidder ${holder.address} has ${unclaimed} unclaimed bids, expected ${expectedUnclaimed}: ${context()}`)
					let ownerEarned = account.feesRawCollateral
					if (account.positionId !== 0n) ownerEarned += (await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [account.positionId] })).feesRawCollateral
					const views = await readRepairAuctionPositions(
						caller,
						capital,
						bidsOf(holder).map(bid => bid.id),
					)
					for (const [slot, bid] of bidsOf(holder).entries()) {
						const position = views[slot]
						if (position === undefined) throw new Error(`${label}: bid ${bid.id} view missing`)
						const id = isolated[slot]
						if (id !== undefined && id !== 0n) {
							expect(bid.claimed).toBe(true)
							const leaf = await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [id] })
							expect(getAddress(leaf.owner)).toBe(holder.address)
							expect(position).toMatchObject({ claimed: false, principal: leaf.rep, commitment: leaf.commitment, earnedRawCollateral: leaf.feesRawCollateral })
							separateRep += leaf.rep
							separateCommitment += leaf.commitment
							ownerEarned += leaf.feesRawCollateral
							continue
						}
						if (getAddress(position.bidder) !== holder.address || position.claimed !== bid.claimed) throw new Error(`${label}: bid ${bid.id} bidder or claim flag wrong: ${context()}`)
						// A claimed bid's lots and earnings belong to its bidder's own position.
						if (bid.claimed && ((account.positionId === 0n && !holder.takenOver) || position.earnedRawCollateral !== 0n || BigInt(position.liquidationStarted) !== 0n)) throw new Error(`${label}: claimed bid ${bid.id} is not part of its bidder's position ${account.positionId}: ${context()}`)
						if (position.principal !== bid.lots * repPerLot || position.commitment !== bid.lots * LOT) throw new Error(`${label}: bid ${bid.id} principal ${position.principal} commitment ${position.commitment}, expected ${bid.lots} lots: ${context()}`)
						expect(position.earnedRawCollateral).toBe(bid.claimed ? 0n : (bid.lots * previewPerLot) / scale)
						ownerEarned += position.earnedRawCollateral
					}
					const collateral = await readOwnerCollateral(caller, capital, holder.address)
					// Unclaimed lots stay in the auction position, outside the bidder's own account.
					if (collateral[0] + separateRep !== claimedLotsOf(holder) * repPerLot - holder.takeoverReward || collateral[1] + separateCommitment !== claimedLotsOf(holder) * LOT - holder.removed) throw new Error(`${label}: ownerCollateral of ${holder.address} is ${collateral[0]}/${collateral[1]}: ${context()}`)
					earned += ownerEarned
					if (exactFees) {
						// Exact share is the bids' expected scaled earnings / totalLots. Index rounding moves less than an attoETH
						// per credit for the bidder's own position and for the auction position; each of its claimed bids floors once.
						const expectedScaled = bidsOf(holder).reduce((sum, bid) => sum + bid.expectedAttoEthScaled, 0n)
						const scaled = ownerEarned * totalLots - expectedScaled
						const deviation = (scaled < 0n ? -scaled : scaled) / totalLots + 1n
						if (deviation > BigInt(2 * credits + bidsOf(holder).length + 1)) throw new Error(`${label}: bidder ${holder.address} earned ${ownerEarned}, exact ${expectedScaled}/${totalLots}: ${context()}`)
					}
				}
				const keeperPrincipal = await readOwnerCollateral(caller, capital, keeper.account.address)
				expect(keeperPrincipal[0]).toBe(keeperDeposit + owners.reduce((sum, holder) => sum + holder.takeoverReward, 0n))
				const quarantined = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'pendingBurnCash' })
				if (earned + quarantined > credited) throw new Error(`${label}: winners are owed ${earned} with ${quarantined} quarantined of ${credited} credited: ${context()}`)
				const [ledgerCash, deferredCash] = await Promise.all([capital, harness].map(address => caller.readContract({ abi: wethArtifact.abi, address: weth, functionName: 'balanceOf', args: [address] })))
				if (ledgerCash === undefined || deferredCash === undefined) throw new Error('Missing capital fee custody balances')
				const wethBalanceAttoEth = ledgerCash + deferredCash
				// Fees stay in custody until payout, even when a price change puts an auction position in distress.
				if (wethBalanceAttoEth !== credited) throw new Error(`${label}: ledger holds ${wethBalanceAttoEth} collateral for ${credited} credited and ${earned} owed fees: ${context()}`)
				const totals = await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'totals' })
				const free = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'totalFreeAttoRep' })
				const balance = await caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [capital] })
				// The freeze sends the pledged REP to the fork coordinator, which the harness plays.
				const pledged = forked ? await caller.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [harness] }) : totals[0]
				if (balance !== (forked ? free : pledged + free) || pledged + free !== totalLots * repPerLot + keeperDeposit) throw new Error(`${label}: ledger REP ${balance}, pledged ${pledged}, free ${free} (expected ${totalLots * repPerLot + keeperDeposit}): ${context()}`)
				const expectedCommitment = totalLots * LOT - owners.reduce((sum, holder) => sum + holder.removed, 0n)
				if (!owners.some(holder => holder.takenOver) && totals[1] !== expectedCommitment) throw new Error(`${label}: total commitment ${totals[1]} != ${expectedCommitment}: ${context()}`)
			}
			let forked = false
			// A bidder claims any batch of its own bids, already claimed ones included, while a keeper claims only lots in
			// liquidation. Each claim moves only its own bid.
			const materialize = async (bid: (typeof bids)[number]) => {
				const others = bids.filter(other => other !== bid && below(3) === 0)
				const byKeeper = below(2) === 0 && !bid.claimed
				const distressed = (await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'liquidationStarted', args: [auctionPositionId] })) !== 0n
				if (byKeeper && !distressed) expect(await reasonOf(() => keeper.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [[bid.id]] }))).toContain('Only the bidder can claim fully backed lots')
				const keeperClaims = byKeeper && distressed
				const client = keeperClaims ? keeper : bid.owner.client
				const batch = [bid, ...others.filter(other => (keeperClaims ? !other.claimed : other.owner === bid.owner))]
				await writeContractAndWait(client, () => client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [batch.map(entry => entry.id)] }))
				for (const entry of batch) entry.claimed = true
			}
			const removal = toEventSelector(parseAbiItem('event UnbackedCommitmentRemoved(uint96 indexed positionId,uint256 removedCommitment)'))
			// Only a bidder may cut its own position. The unclaimed auction position has no caller that can cut it.
			const cutOwn = async (holder: Holder) => {
				const { positionId } = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'ownerAccount', args: [holder.address] })
				for (const id of [auctionPositionId, positionId]) {
					expect(await reasonOf(() => keeper.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'settleFreeCut', args: [id] }))).toContain('Only the owner can cut commitment')
				}
				if (positionId === 0n) return
				const before = await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [positionId] })
				await writeContractAndWait(holder.client, () => holder.client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'settleFreeCut', args: [positionId] }))
				const after = await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [positionId] })
				if (after.commitment === before.commitment) return
				expect(after.rep).toBe(before.rep)
				// The cut leaves what the REP backs at ten times the price, and never less than the minimum of one lot.
				const backed = (after.rep * 10_000n) / 10_500n / 10n
				expect(after.commitment).toBe(backed > LOT ? backed : LOT)
				holder.removed += before.commitment - after.commitment
			}
			await check('installed')
			const operations = 15 + below(30)
			for (let step = 0; step < operations; step++) {
				const choice = below(exactFees ? 4 : 8)
				const bid = pick(bids)
				if (choice === 0 || choice === 1) await materialize(bid)
				else if (choice === 2 && !forked) {
					const value = pick([1n, BigInt(1 + below(100)), BigInt(1 + below(1_000_000_000))])
					await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditFees', value }))
					credited += value
					credits++
					for (const winner of bids) if (!winner.owner.takenOver) winner.expectedAttoEthScaled += value * winner.lots
				} else if (choice === 3 && !forked) await setPrice(pick([UNIT, UNIT / 2n, (UNIT * 3n) / 4n, UNIT - 1n]))
				else if (choice === 4) {
					// Third parties cannot take over or execute a reduction on the shared auction position.
					expect(await reasonOf(async () => keeper.call(await takeoverRequest(keeper, capital, auctionPositionId, LOT, 0n, 0n)))).not.toBe('no revert')
					expect(await reasonOf(() => keeper.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'tryExecuteReduction', args: [auctionPositionId] }))).not.toBe('no revert')
					expect(await reasonOf(() => keeper.simulateContract({ abi: capitalArtifact.abi, address: capital, functionName: 'registerRepairAuctionBidder', args: [keeper.account.address] }))).toContain('Only the repair auction')
				} else if (choice === 5 && !forked && !bid.owner.takenOver) {
					// Distress every winner, sample the takeover reward ramp, and let a keeper take over one bidder.
					await setPrice(10n * UNIT)
					await getAnvilWindowEthereum().advanceTime(pick([1n, 600n, 3601n, 7200n, 86400n]))
					const holder = bid.owner
					const principal = lotsOf(holder) * repPerLot
					// The keeper takes over at most this bid's commitment at its own 100% target, so it funds that requirement.
					const deposit = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'requiredRep', args: [bid.lots * LOT, 10_000n] })
					await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [keeper.account.address, deposit] }))
					await writeContractAndWait(keeper, () => keeper.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'approve', args: [capital, deposit] }))
					await writeContractAndWait(keeper, () => keeper.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'deposit', args: [deposit] }))
					keeperDeposit += deposit
					const { positionId: holderId, targetHealthFactorBps: target } = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'ownerAccount', args: [holder.address] })
					const isolatedId = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'isolatedBidPosition', args: [bid.id] })
					// Name the start of the leaf that holds the bid now: its own, its owner's once claimed, or the shared one.
					let source = auctionPositionId
					if (isolatedId !== 0n) source = isolatedId
					else if (bid.claimed) source = holderId
					const liquidationEpoch = (await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'liquidationTerms', args: [source] }))[7]
					const bounds = {
						maximumOwnerPrincipal: keeperDeposit + totalLots * repPerLot + principal,
						maximumOwnerCommitment: totalLots * LOT,
						expectedTargetHealthFactorBps: 10_000n,
						expectedAcceptedPriceEpoch: await readLedgerPrice(caller, capital, 'epoch'),
						liquidationEpoch,
					}
					expect(target === 0n || target === 10_000n).toBe(true)
					let takeoverHash: Hex | undefined
					const outcome = await reasonOf(async () => {
						takeoverHash = await writeContractAndWait(keeper, () => keeper.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'takeOverRepairAuctionBid', args: [bid.id, bid.lots * LOT, 0n, keeperDeposit, bounds] }))
					})
					if (outcome !== 'no revert') {
						// An earlier cut can already have ended this holder's liquidation.
						const alreadyCut = holder.removed > 0n && outcome.includes('Adverse observation missing')
						// A cut to the minimum leaves the position in liquidation with less commitment than the bid won.
						const remaining = (await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [source] })).commitment
						const exceedsRemainder = holder.removed > 0n && bid.lots * LOT > remaining && outcome.includes('Invalid takeover commitment')
						if (outcome.includes('Backing already covers demand')) {
							expect(scenarios % 4).toBe(2)
							await cutOwn(holder)
						} else if (!alreadyCut && !exceedsRemainder && !outcome.includes('Position requires additional backing') && !outcome.includes('Receiver commitment below minimum')) throw new Error(`keeper takeover reverted unexpectedly: ${outcome}: ${context()}`)
						await check('minimum repair remains atomic')
						continue
					}
					if (takeoverHash === undefined) throw new Error('Missing takeover receipt')
					const receipt = await keeper.waitForTransactionReceipt({ hash: takeoverHash })
					for (const log of receipt.logs) {
						if (
							getAddress(log.address) !== getAddress(capital) ||
							(log.topics[0] !== toEventSelector(parseAbiItem('event CommitmentTakenOver(uint96 indexed sourceId,uint96 indexed receiverId,uint256 commitment,uint256 takeoverRewardAttoRep)')) &&
								log.topics[0] !== toEventSelector(parseAbiItem('event UnbackedCommitmentRemoved(uint96 indexed positionId,uint256 removedCommitment)')))
						)
							continue
						const event = decodeEventLog({ abi: capitalArtifact.abi, data: log.data, topics: log.topics })
						if (event.eventName === 'CommitmentTakenOver') {
							holder.takeoverReward += event.args.takeoverRewardAttoRep
							holder.removed += event.args.commitment
						} else if (event.eventName === 'UnbackedCommitmentRemoved') holder.removed += event.args.removedCommitment
					}
					bid.claimed = true
					holder.takenOver = true
					// The taken-over bidder's account stays usable.
					const hash = await writeContractAndWait(holder.client, () => holder.client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'checkpoint' }))
					const checkpoint = await holder.client.waitForTransactionReceipt({ hash })
					expect(checkpoint.logs.some(log => getAddress(log.address) === getAddress(capital) && log.topics[0] === removal)).toBe(false)
					await cutOwn(pick(owners))
				} else if (choice === 6 && !forked && step > 2) {
					const timestamp = (await caller.getBlock()).timestamp
					await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
					forked = true
				} else await getAnvilWindowEthereum().advanceTime(BigInt(1 + below(5000)))
				await check(`step ${step} choice ${choice}`)
			}
			// Every remaining bid can still be claimed (also after a fork), in random order, down to an empty auction position.
			for (let rest = bids.filter(bid => !bid.claimed); rest.length !== 0; rest = bids.filter(bid => !bid.claimed)) {
				const bid = rest[below(rest.length)]
				if (bid === undefined) throw new Error('Remaining bid missing')
				await materialize(bid)
				await check(`final claim ${bid.id}`)
			}
			if (!forked) {
				const timestamp = (await caller.getBlock()).timestamp
				await writeContractAndWait(caller, () => caller.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [timestamp] }))
				forked = true
			}
			for (const holder of owners) await writeContractAndWait(holder.client, () => holder.client.writeContract({ abi: capitalArtifact.abi, address: capital, functionName: 'claimRepairAuctionBids', args: [bids.filter(bid => bid.owner === holder).map(bid => bid.id)] }))
			await check('fork settlement')
			for (const holder of owners) expect(await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedRepairAuctionBids', args: [holder.address] })).toBe(0n)
			// Claims pay floors of a per-lot accumulator; only their dust, below one attoETH per bid plus one, stays unallocated.
			const emptied = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'unclaimedAuctionPosition' })
			expect(emptied[2]).toBe(0n)
			if (emptied[5] > BigInt(bids.length)) throw new Error(`auction position keeps ${emptied[5]} unallocated attoETH after ${bids.length} claims: ${context()}`)
			for (const holder of owners) {
				if (holder.takenOver) continue
				const owner = await caller.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'ownerAccount', args: [holder.address] })
				const position = await caller.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [owner.positionId] })
				if (position.rep !== lotsOf(holder) * repPerLot || position.commitment !== lotsOf(holder) * LOT - holder.removed || owner.freeAttoRep !== 0n || (owner.targetHealthFactorBps !== 0n && owner.targetHealthFactorBps !== 10_000n))
					throw new Error(`bidder ${holder.address} holds rep ${position.rep} commitment ${position.commitment} free ${owner.freeAttoRep}: ${context()}`)
			}
			await revert(saved)
		})
	}

	test('C: random auction positions materialize in any order with fee credits, price changes, attacks and takeovers', async () => {
		await runScenarios(SEED, BUDGET.start())
	})

	test('C: pinned seed 2 funds every keeper takeover from the receiver requirement (#1463)', async () => {
		// Seed 2 reaches a takeover at ten times the price in its fourth scenario; four times the principal under-funded it.
		await runScenarios(2, completed => completed < PINNED_SCENARIOS)
	})
})
