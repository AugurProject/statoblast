import { reserveFromHistory } from '../auditUnderwriterLedgerModel'
import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact, test_statoblast_CommitmentIndexHarness_CommitmentIndexHarness as harnessArtifact } from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployCommitmentIndexHarness } from './securityPoolCommitmentIndexHarness'

type Position = { lastReport: bigint; id: bigint; rep: bigint; commitment: bigint; price: bigint; batch: bigint; remaining: bigint; order: bigint; released: bigint; paid: bigint; eth: bigint; paidEth: bigint }
const sum = (positions: Position[], value: (position: Position) => bigint) => positions.reduce((total, position) => total + value(position), 0n)
const priority = (a: Position, b: Position) => {
	if (a.order < b.order) return -1
	return a.order > b.order ? 1 : 0
}

// The oracle is a flat owner list. It has no nodes, rotations, lazy fee tags,
// subtree aggregates, or production preview calls. Exact divisible fee budgets
// isolate entitlement errors from the tree's intentionally flexible rounding.
describe('Statoblast: replayable mixed reduction reference model', () => {
	const node = useIsolatedAnvilNode()
	let client: WriteClient
	let harness: Address
	let index: Address
	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		client = createWriteClient(node.getAnvilWindowEthereum(), TEST_ADDRESSES[0])
		const deployment = await deployCommitmentIndexHarness(client)
		harness = deployment.harness
		index = deployment.index
		await node.setBaselineSnapshot()
	})
	const configuredSeed = process.env['CAPITAL_MODEL_SEED']
	const seeds = configuredSeed === undefined ? [19n, 0x1164n, 0xc0ffeen] : [BigInt(configuredSeed)]
	for (const initialSeed of seeds) {
		test(`mixed actions preserve independent owner accounting and priority (seed ${initialSeed})`, async () => {
			let seed = initialSeed
			const random = (maximum: bigint) => {
				seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n)
				return seed % maximum
			}
			const entries: Position[] = []
			const trace: string[] = []
			let current = 0n
			let next = 1n
			let lastOrder = 0n
			let price = 5n
			let feePrice = 0n
			const history: { price: bigint; time: bigint }[] = []
			let principal = 0n
			let fundedEth = 0n
			let unassigned = 0n
			const live = () => entries.filter(entry => entry.commitment !== 0n)
			const healthy = () => live().filter(entry => entry.price >= price)
			const queued = () =>
				live()
					.filter(entry => entry.batch !== 0n)
					.sort(priority)
			const pick = (values: Position[]) => (values.length === 0 ? undefined : values[Number(random(BigInt(values.length)))])
			const promote = () => {
				if (live().some(entry => entry.batch === current && current !== 0n)) return
				current = 0n
				if (live().some(entry => entry.batch === next)) {
					current = next
					next++
				}
			}
			const reduce = (entry: Position, amount: bigint) => {
				entry.commitment -= amount
				if (entry.commitment === 0n) {
					entry.released += entry.rep
					entry.rep = 0n
				} else if (entry.remaining !== 0n && entry.commitment === entry.remaining) {
					entry.remaining = 0n
					entry.batch = 0n
					entry.lastReport = 0n
				}
			}
			// Synthetic underbacked keys have zero backing units in this
			// harness, so a complete exit can release a sub-minimum position.
			const liquidating = (target: Position, demand: bigint, eligible: bigint) => {
				const smallExit = target.remaining === 0n && target.price < price && eligible >= demand
				return !smallExit && target.lastReport > target.price
			}
			const reserveAllows = (demand: bigint, ahead: bigint, reduction: bigint) => {
				const stress = reserveFromHistory(history)
				if (demand === 0n || stress <= price) return true
				// With the harness's tiny synthetic prices every pledge individually
				// supports its entire commitment, but only eligible keys count in the pool.
				const eligible = live().filter(entry => entry.price >= stress)
				return sum(eligible, entry => entry.commitment) >= demand + ahead + reduction
			}
			const tryExecuteReduction = (demand: bigint, target?: Position) => {
				if (target === undefined) return
				if (target !== undefined) promote()
				const eligible = sum(healthy(), entry => entry.commitment)
				if (eligible < demand) return
				const available = eligible - demand
				if (target !== undefined) {
					const ahead = sum(
						queued().filter(entry => entry.order < target.order),
						entry => entry.commitment - entry.remaining,
					)
					const reduction = target.commitment - target.remaining
					if (reserveAllows(demand, ahead, reduction) && !liquidating(target, demand, eligible) && available >= ahead + (target.price >= price ? reduction : 0n) && sum(live(), entry => entry.commitment) >= demand + ahead + reduction) reduce(target, reduction)
					return
				}
			}
			const check = async () => {
				const actual = await Promise.all(entries.map(entry => client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [entry.id] })))
				for (let i = 0; i < entries.length; i++) {
					const entry = entries[i]
					const state = actual[i]
					if (entry === undefined || state === undefined) throw new Error('Model entry missing')
					expect(state).toMatchObject({ rep: entry.rep, commitment: entry.commitment, releasedRep: entry.released, feesRawCollateral: entry.eth })
					if (entry.commitment !== 0n) expect(state).toMatchObject({ batch: entry.batch, maxHealthyPrice: entry.price, targetCommitment: entry.remaining })
				}
				expect([...(await client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'totals' }))]).toEqual([sum(live(), entry => entry.rep), sum(live(), entry => entry.commitment)])
				expect(await client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'healthyCommitment', args: [price] })).toBe(sum(healthy(), entry => entry.commitment))
				const targets = sum(healthy(), entry => (entry.batch === 0n ? entry.commitment : entry.remaining))
				// The synthetic undercovered leaves here contribute zero backing.
				const activeShort = live().filter(entry => entry.batch === 0n && entry.price < price).length
				const rounded = targets - BigInt(queued().filter(entry => entry.price < price).length + Math.max(0, activeShort - 1))
				const net = sum(healthy(), entry => entry.commitment) - sum(queued(), entry => entry.commitment - entry.remaining)
				const retained = [0n, rounded, net].reduce((a, b) => (a > b ? a : b))
				expect(await client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'healthyCommitmentForNewDemand', args: [price] })).toBe(retained)
				expect(sum(entries, entry => entry.rep + entry.released + entry.paid)).toBe(principal)
				expect(sum(entries, entry => entry.eth + entry.paidEth) + unassigned).toBe(fundedEth)
				expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'unassignedRawCollateral' })).toBe(unassigned)
				await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'validateAll' })
			}
			try {
				for (let step = 0; step < 100; step++) {
					const operation = step < 12 ? 0 : step % 10
					if (operation === 0 || live().length === 0) {
						const commitment = random(20n) + 2n
						const rep = commitment * (random(7n) + 1n)
						const threshold = random(12n) + 1n
						const id = BigInt(entries.length + 1)
						trace.push(`${step}:create(${id},${rep},${commitment},${threshold})`)
						await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'create', args: [addressString(0x1000n + id), rep, commitment, threshold] }))
						entries.push({ lastReport: 0n, id, rep, commitment, price: threshold, batch: 0n, remaining: 0n, order: 0n, released: 0n, paid: 0n, eth: 0n, paidEth: 0n })
						principal += rep
					} else if (operation === 1) {
						price = random(12n) + 1n
						feePrice = price
						for (const entry of live()) entry.lastReport = price
						trace.push(`${step}:price(${price})`)
						await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recordObservation', args: [price] }))
						history.push({ price, time: (await client.getBlock()).timestamp })
					} else if (operation === 2 || operation === 3) {
						const entry = pick(live().filter(entry => entry.batch === 0n))
						if (entry !== undefined) {
							entry.remaining = operation === 2 ? entry.commitment / 2n : 0n
							entry.batch = next
							entry.order = ++lastOrder
							trace.push(`${step}:request(${entry.id},${entry.remaining})`)
							await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requestPartial', args: [entry.id, entry.remaining] }))
						}
					} else if (operation === 4) {
						const entry = pick(live().filter(entry => entry.batch === 0n && entry.commitment >= 3n))
						if (entry !== undefined) {
							entry.remaining = entry.commitment / 3n
							entry.batch = next
							entry.order = ++lastOrder
							trace.push(`${step}:request(${entry.id},${entry.remaining})`)
							await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requestPartial', args: [entry.id, entry.remaining] }))
						}
					} else if (operation === 5 || operation === 6) {
						const demand = random(sum(healthy(), entry => entry.commitment) + 2n)
						const target = pick(queued())
						trace.push(`${step}:tryExecuteReduction(${price},${demand},${target?.id ?? 0n})`)
						if (target !== undefined) {
							const eligible = sum(healthy(), entry => entry.commitment)
							const spare = eligible > demand ? eligible - demand : 0n
							const ahead = sum(
								queued().filter(entry => entry.order < target.order),
								entry => entry.commitment - entry.remaining,
							)
							const reduction = target.commitment - target.remaining
							let status = 5n
							if (liquidating(target, demand, eligible)) status = 6n
							else if (eligible < demand) status = 2n
							else if (spare < ahead) status = 3n
							else if (!reserveAllows(demand, ahead, reduction) || (target.price >= price && spare - ahead < reduction) || sum(live(), entry => entry.commitment) < demand + ahead + reduction) status = 4n
							expect(await client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'previewReduction', args: [target.id, price, demand] })).toMatchObject({
								status,
								healthyCommitment: eligible,
								spareCommitment: spare,
								queuedAheadCommitment: ahead,
								commitmentReduction: reduction,
								releasedRep: target.remaining === 0n ? target.rep : 0n,
							})
						}
						if (target === undefined) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecuteReduction', args: [price, demand] }))
						else await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecutePositionReduction', args: [target.id, price, demand] }))
						tryExecuteReduction(demand, target)
					} else if (operation === 7) {
						const ethRate = random(5n) + 1n
						const backed = live().filter(entry => entry.price >= feePrice)
						// Harness demand is zero. Keep the budget exactly divisible by
						// all backed weights, or send a positive amount to burn if empty.
						const amount = backed.length === 0 ? ethRate : sum(backed, entry => entry.commitment) * ethRate
						trace.push(`${step}:fees(${amount})`)
						await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'credit', args: [amount] }))
						fundedEth += amount
						if (backed.length === 0) unassigned += amount
						for (const entry of backed) entry.eth += entry.commitment * ethRate
					} else if (operation === 8) {
						const entry = pick(live())
						if (entry === undefined) throw new Error('Live rekey absent')
						// The harness rekeys directly without pinning a liquidation.
						// Both earnings and liquidation reflect the new key at the last report.
						entry.price = random(12n) + 1n
						const added = random(17n)
						entry.rep += added
						principal += added
						trace.push(`${step}:rekey(${entry.id},${entry.rep},${entry.price})`)
						await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'updatePosition', args: [entry.id, entry.rep, entry.commitment, entry.price] }))
					} else {
						const entry = pick(entries)
						if (entry === undefined) throw new Error('Claim owner absent')
						trace.push(`${step}:claim(${entry.id})`)
						await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'claim', args: [entry.id] }))
						entry.paid += entry.released
						entry.released = 0n
						entry.paidEth += entry.eth
						entry.eth = 0n
						for (const [functionName, expected] of [
							['paidRep', entry.paid],
							['paidFeesRawCollateral', entry.paidEth],
						] as const)
							expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName, args: [entry.id] })).toBe(expected)
					}
					await check()
				}
			} catch (cause) {
				throw new Error(`Replay CAPITAL_MODEL_SEED=${initialSeed}\n${trace.join('\n')}`, { cause })
			}
		})
	}
})
