import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { concatHex, encodeFunctionData, hexToBytes } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams as streamsArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterOperationsDelegate_SecurityPoolUnderwriterOperationsDelegate as delegateArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_UnderwriterLedgerHarness_UnderwriterLedgerHarness as harnessArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'
import { collateralBalance, burnedCollateralBalance } from './burnEvidence'

describe('Statoblast: composed capital economics and fork intent', () => {
	const fixture = useCapitalTestFixture()
	test('lifecycle delegate rejects direct updates and isolates foreign storage', async () => {
		const sender = fixture.client()
		const delegate = await sender.readContract({ ...fixture.capital, functionName: 'underwriterOperationsDelegate' })
		const delegateAbi = delegateArtifact.abi
		expect(await sender.readContract({ abi: delegateAbi, address: delegate, functionName: 'implementation' })).toBe(delegate)
		const ownerUpdates = [encodeFunctionData({ abi: delegateAbi, functionName: 'setHealthTarget', args: [sender.account.address, 10_000n] })]
		for (const data of [
			...ownerUpdates,
			encodeFunctionData({ abi: delegateAbi, functionName: 'acceptPrice', args: [E, 1_000_000, 1n, 0n, 1n, sender.account.address, 0n] }),
			encodeFunctionData({ abi: delegateAbi, functionName: 'creditEarlierReport', args: [E, 0n, 1n, sender.account.address] }),
			encodeFunctionData({ abi: delegateAbi, functionName: 'authorize', args: [sender.account.address, E, 0n, false, 0n, 0n] }),
		])
			await expect(sender.call({ to: delegate, data })).rejects.toThrow('Only capital delegatecall')
		// Migration runs in the ledger itself. Every entry must authenticate the fork authority.
		for (const data of [
			encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'beginForkImport' }),
			encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'importChoice', args: [sender.account.address, { rep: 2n * E, commitment: E, batch: 0n, targetCommitment: 0n, reductionOrder: 0n }, 10_000n] }),
			encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'exportChoice', args: [sender.account.address] }),
			encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'finishForkImport', args: [0n] }),
			encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'recordActivationPrice' }),
		]) {
			await expect(sender.call({ to: fixture.capital.address, data })).rejects.toThrow('Only fork authority')
			await expect(sender.call({ to: delegate, data })).rejects.toThrow()
		}
		const runtime = await sender.getCode({ address: fixture.capital.address })
		if (runtime === undefined) throw new Error('Ledger runtime unavailable for foreign-context regression')
		const foreign = '0x000000000000000000000000000000000000f00d' as const
		await fixture.getAnvilWindowEthereum().addStateOverrides({ [foreign]: { code: hexToBytes(runtime) } })
		await expect(sender.call({ account: fixture.harness.address, to: foreign, data: encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'beginForkImport' }) })).rejects.toThrow('Capital not initialized')
		// A foreign delegatecall host can only write its own state.
		const forwardingRuntime = concatHex(['0x363d3d373d3d3d363d73', delegate, '0x5af43d82803e903d91602b57fd5bf3'])
		await fixture.getAnvilWindowEthereum().addStateOverrides({ [foreign]: { code: hexToBytes(forwardingRuntime) } })
		const owner = sender.account.address
		const before = await sender.readContract({ ...fixture.capital, functionName: 'ownerAccount', args: [owner] })
		const setTarget = ownerUpdates[0]
		if (setTarget === undefined) throw new Error('Missing health target call')
		await writeContractAndWait(sender, () => sender.sendTransaction({ to: foreign, data: setTarget }))
		expect(await sender.readContract({ ...fixture.capital, functionName: 'ownerAccount', args: [owner] })).toEqual(before)
	})
	test('fork backing release leaves free principal and already released cash separately withdrawable', async () => {
		const sender = fixture.client()
		await fixture.fundOwners()
		await fixture.deposit(0, 210n * E)
		await fixture.deposit(1, 105n * E)
		await fixture.deposit(2, 315n * E)
		await fixture.authorize(0, 100n * E)
		const released = await fixture.authorize(2, 100n * E)
		await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'setDemandForPurchase', args: [200n * E] }))
		await writeContractAndWait(fixture.client(2), () => fixture.client(2).writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [0n] }))
		await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'setDemandForPurchase', args: [100n * E] }))
		await writeContractAndWait(fixture.client(2), () => fixture.client(2).writeContract({ ...fixture.capital, functionName: 'tryExecuteReduction', args: [released] }))
		expect(await fixture.position(released)).toMatchObject({ commitment: 0n, releasedRep: 315n * E })
		expect(await sender.readContract({ ...fixture.capital, functionName: 'pendingCreditAttoRep' })).toBe(315n * E)
		await writeContractAndWait(sender, async () => sender.writeContract({ ...fixture.harness, functionName: 'setFork', args: [(await sender.getBlock()).timestamp] }))
		await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'releaseForkBacking' }))
		expect(await sender.readContract({ ...fixture.token, functionName: 'balanceOf', args: [fixture.harness.address] })).toBe(210n * E)
		expect(await sender.readContract({ ...fixture.token, functionName: 'balanceOf', args: [fixture.capital.address] })).toBe(420n * E)
		for (const owner of [0, 1, 2]) await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'exportChoice', args: [fixture.client(owner).account.address] }))
		expect((await fixture.owner(1)).freeAttoRep).toBe(105n * E)
		expect((await fixture.owner(2)).freeAttoRep).toBe(315n * E)
		expect(await sender.readContract({ ...fixture.capital, functionName: 'pendingCreditAttoRep' })).toBe(0n)
		for (const [owner, amount] of [
			[1, 105n * E],
			[2, 315n * E],
		] as const) {
			const holder = fixture.client(owner)
			const before = await sender.readContract({ ...fixture.token, functionName: 'balanceOf', args: [holder.account.address] })
			await writeContractAndWait(holder, () => holder.writeContract({ ...fixture.capital, functionName: 'withdrawPrincipal', args: [amount, holder.account.address] }))
			expect(await sender.readContract({ ...fixture.token, functionName: 'balanceOf', args: [holder.account.address] })).toBe(before + amount)
		}
		expect(await sender.readContract({ ...fixture.token, functionName: 'balanceOf', args: [fixture.capital.address] })).toBe(0n)
		expect(await sender.readContract({ ...fixture.capital, functionName: 'totalFreeAttoRep' })).toBe(0n)
	})
	for (const scale of [1n, 3n]) {
		test(`mixed custody actions conserve principal, income and fork reduction intent (scale ${scale})`, async () => {
			const sender = fixture.client()
			const ethereum = fixture.getAnvilWindowEthereum()
			const U = E * scale
			const expected = [
				{ principal: 126n * U, commitment: 100n * U, remaining: 0n, queued: false },
				{ principal: 420n * U, commitment: 100n * U, remaining: 0n, queued: false },
				{ principal: 500n * U, commitment: 0n, remaining: 0n, queued: false },
				{ principal: 315n * U, commitment: 100n * U, remaining: 0n, queued: false },
			]
			const alice = expected[0]
			const bob = expected[1]
			const keeper = expected[2]
			const carol = expected[3]
			if (alice === undefined || bob === undefined || keeper === undefined || carol === undefined) throw new Error('Missing economic model owner')
			await fixture.fundOwners()
			for (let i = 0; i < expected.length; i++) {
				const entry = expected[i]
				if (entry === undefined) throw new Error('Missing principal model')
				await fixture.deposit(i, entry.principal)
				if (entry.commitment !== 0n) await fixture.authorize(i, entry.commitment)
			}
			const ids = await Promise.all([0, 1, 2, 3].map(async i => (await fixture.owner(i)).positionId))
			const aliceId = ids[0]
			const bobId = ids[1]
			const carolId = ids[3]
			if (aliceId === undefined || bobId === undefined || carolId === undefined) throw new Error('Missing economic model position')
			let price = E
			let fundedEth = 0n
			let paidEth = 0n
			const principal = 1361n * U
			const initialSupply = await sender.readContract({ ...fixture.token, functionName: 'totalSupply' })
			const initialBurnedEth = await burnedCollateralBalance(sender, fixture.harness.address)
			const streams = { abi: streamsArtifact.abi, address: await sender.readContract({ ...fixture.capital, functionName: 'feeStreams' }) }
			const trace: string[] = []
			const check = async () => {
				let feesEth = 0n
				let healthy = 0n
				let active = 0n
				let requested = 0n
				let totalK = 0n
				for (let i = 0; i < expected.length; i++) {
					const entry = expected[i]
					if (entry === undefined) throw new Error('Missing custody expectation')
					const owner = await fixture.owner(i)
					const position = await fixture.position(owner.positionId)
					const collateral = await readOwnerCollateral(sender, fixture.capital.address, fixture.client(i).account.address)
					expect(collateral[0]).toBe(entry.principal)
					expect(collateral[1]).toBe(entry.commitment)
					expect(position.targetCommitment).toBe(entry.remaining)
					if (entry.commitment !== 0n) expect(position.batch !== 0n).toBe(entry.queued)
					feesEth += owner.feesRawCollateral + position.feesRawCollateral
					totalK += entry.commitment
					// Only Alice can be underbacked in this trace, so there is no aggregate rounding loss.
					const supported = (((entry.principal * 10_000n) / 10_500n) * E) / price
					const backed = supported < entry.commitment ? supported : entry.commitment
					healthy += backed
					if (entry.queued) {
						requested += entry.commitment - entry.remaining
						active += backed === entry.commitment ? entry.remaining : -1n
					} else active += backed
				}
				// Schedule 0 holds the purchase fees this ledger custodies.
				const outstandingRawCollateral = await sender.readContract({ ...streams, functionName: 'outstandingRawCollateral', args: [0] })
				const custodyRep = (await sender.readContract({ ...fixture.token, functionName: 'balanceOf', args: [fixture.capital.address] })) + (await sender.readContract({ ...fixture.token, functionName: 'balanceOf', args: [fixture.harness.address] }))
				expect((await sender.readContract({ ...fixture.capital, functionName: 'totals' }))[1]).toBe(totalK)
				expect(await sender.readContract({ ...fixture.commitments, functionName: 'healthyCommitment', args: [price] })).toBe(healthy)
				expect(await sender.readContract({ ...fixture.commitments, functionName: 'healthyCommitmentForNewDemand', args: [price] })).toBe([0n, active, healthy - requested].reduce((a, b) => (a > b ? a : b)))
				// REP custody is principal only, and no path burns REP.
				expect(custodyRep).toBe(principal)
				expect(await sender.readContract({ ...fixture.token, functionName: 'totalSupply' })).toBe(initialSupply)
				const pendingBurn = await sender.readContract({ ...fixture.capital, functionName: 'pendingBurnCash' })
				expect(await collateralBalance(sender, fixture.harness.address, fixture.capital.address)).toBe(feesEth + outstandingRawCollateral + pendingBurn)
				// Unassigned income is burned; nothing is retained by the harness authority.
				expect(await collateralBalance(sender, fixture.harness.address, fixture.harness.address)).toBe(0n)
				const burnedEth = (await burnedCollateralBalance(sender, fixture.harness.address)) - initialBurnedEth
				expect((await collateralBalance(sender, fixture.harness.address, fixture.capital.address)) + burnedEth + paidEth).toBe(fundedEth)
			}
			const action = async (label: string, execute: () => Promise<unknown>, update: () => void = () => {}) => {
				trace.push(label)
				try {
					await execute()
					update()
					await check()
				} catch (cause) {
					throw new Error(`Economic trace scale=${scale}\n${trace.join('\n')}`, { cause })
				}
			}
			const demand = (value: bigint) => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'setDemandForPurchase', args: [value] }))
			await check()
			await action('limit spare commitment to the reward-free hard floor', () => demand(260n * U))
			await action('target alice 12000', () => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.capital, functionName: 'setHealthTarget', args: [12_000n] })))
			await action(
				'adverse price with unused nominal capacity',
				() => fixture.price(2n * E),
				() => {
					price = 2n * E
				},
			)
			await action(
				'alice lowers to her backed amount; the capacity-limited removal reaches the exact floor without charging REP',
				() => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [60n * U] })),
				() => {
					alice.commitment = 60n * U
				},
			)
			await action(
				'recovery before fresh authorization',
				() => fixture.price(E),
				() => {
					price = E
				},
			)
			await action(
				'authorize restored capacity with existing REP',
				() => fixture.authorize(0, 100n * U),
				() => {
					alice.commitment = 100n * U
				},
			)
			// A fresh lower report after two buckets retires the adverse quote.
			await ethereum.advanceTime(14_400n)
			price = (3n * E) / 5n
			await action('renew before selling full capacity', () => fixture.price(price))
			await action('demand 300', () => demand(300n * U))
			await action(
				'fund ETH fees',
				() => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'fundFees', value: 30n * U })),
				() => {
					fundedEth += 30n * U
				},
			)
			await action(
				'alice partial exit',
				() => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [60n * U] })),
				() => {
					alice.remaining = 60n * U
					alice.queued = true
				},
			)
			await action(
				'bob full exit newer batch',
				() => writeContractAndWait(fixture.client(1), () => fixture.client(1).writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [0n] })),
				() => {
					bob.queued = true
				},
			)
			await ethereum.advanceTime(600n)
			await action(
				'adverse price',
				() => fixture.price((24n * E) / 10n),
				() => {
					price = (24n * E) / 10n
				},
			)
			await action('repeating her request cannot remove unbacked commitment without nominal headroom', () => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [60n * U] })))
			await action('raise healthy owner target', () => writeContractAndWait(fixture.client(3), () => fixture.client(3).writeContract({ ...fixture.capital, functionName: 'setHealthTarget', args: [12_000n] })))
			await ethereum.advanceTime(7201n)
			await action(
				'takeover transfers queued reduction and inherited residual intent',
				async () => writeContractAndWait(fixture.client(2), async () => fixture.client(2).sendTransaction(await takeoverRequest(fixture.client(2), fixture.capital.address, aliceId, 50n * U, 0n, 500n * U))),
				() => {
					alice.principal = 63n * U
					alice.commitment = 50n * U
					alice.remaining = 0n
					alice.queued = false
					keeper.principal = 563n * U
					keeper.commitment = 50n * U
					keeper.remaining = 10n * U
					keeper.queued = true
				},
			)
			await action(
				'price recovery',
				() => fixture.price(E),
				() => {
					price = E
				},
			)
			await action('demand release leaves requests for their owners', () => demand(150n * U))
			const keeperId = (await fixture.owner(2)).positionId
			await action(
				'later keeper claims only its own reduction while reserving bob’s earlier full exit',
				() => writeContractAndWait(fixture.client(2), () => fixture.client(2).writeContract({ ...fixture.capital, functionName: 'tryExecuteReduction', args: [keeperId] })),
				() => {
					keeper.commitment = 10n * U
					keeper.remaining = 0n
					keeper.queued = false
				},
			)
			await action(
				'carol requests partial reduction',
				() => writeContractAndWait(fixture.client(3), () => fixture.client(3).writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [50n * U] })),
				() => {
					carol.queued = true
					carol.remaining = 50n * U
				},
			)
			await expect(writeContractAndWait(fixture.client(3), () => fixture.client(3).writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [carol.commitment] }))).rejects.toThrow('Reduction pending')
			await ethereum.advanceTime(86_401n)
			await action('flush quarantined collateral', () => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.capital, functionName: 'flushBurn' })))
			await action('checkpoint all mature income', () => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.capital, functionName: 'checkpoint' })))
			const forkTime = (await sender.getBlock()).timestamp
			await action('freeze parent', () => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'setFork', args: [forkTime] })))
			const child = await fixture.deploy()
			const childHarness = { abi: harnessArtifact.abi, address: child.address }
			await writeContractAndWait(sender, () => sender.writeContract({ ...childHarness, functionName: 'setPrice', args: [(price * 4n) / 5n, Number(forkTime + 1_000_000n)] }))
			await writeContractAndWait(sender, () => sender.writeContract({ ...childHarness, functionName: 'beginImport' }))
			const current = await sender.readContract({ ...fixture.commitments, functionName: 'currentBatch' })
			for (let i = 0; i < expected.length; i++) {
				const owner = await fixture.owner(i)
				const position = await fixture.position(owner.positionId)
				const reductionOrder = await sender.readContract({ ...fixture.commitments, functionName: 'reductionOrder', args: [owner.positionId] })
				let importedBatch = 0n
				if (position.batch !== 0n) importedBatch = position.batch === current ? 1n : 2n
				await action(`export choice owner ${i}`, () => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'exportChoice', args: [fixture.client(i).account.address] })))
				await expect(writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'exportChoice', args: [fixture.client(i).account.address] }))).rejects.toThrow('Fork choice unavailable')
				await writeContractAndWait(sender, () =>
					sender.writeContract({
						...childHarness,
						functionName: 'importChoice',
						args: [fixture.client(i).account.address, { rep: position.rep, commitment: position.commitment, batch: importedBatch, targetCommitment: position.targetCommitment, reductionOrder }, owner.targetHealthFactorBps || 10_000n],
					}),
				)
			}
			await action('release exact frozen backing', () => writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'releaseForkBacking' })))
			await writeContractAndWait(sender, () => sender.writeContract({ ...childHarness, functionName: 'mint', args: [child.ledger, principal] }))
			await writeContractAndWait(sender, () => sender.writeContract({ ...childHarness, functionName: 'finishImport', args: [250n * U] }))
			for (let i = 0; i < expected.length; i++) {
				const entry = expected[i]
				if (entry === undefined) throw new Error('Child model owner missing')
				const owner = await sender.readContract({ abi: capitalArtifact.abi, address: child.ledger, functionName: 'ownerAccount', args: [fixture.client(i).account.address] })
				expect(await sender.readContract({ abi: indexArtifact.abi, address: child.index, functionName: 'accountOf', args: [owner.positionId] })).toMatchObject({ rep: entry.principal, commitment: entry.commitment, targetCommitment: entry.remaining, feesRawCollateral: 0n })
			}
			await writeContractAndWait(sender, () => sender.writeContract({ ...childHarness, functionName: 'setDemandForPurchase', args: [160n * U] }))
			await writeContractAndWait(fixture.client(1), () => fixture.client(1).writeContract({ abi: capitalArtifact.abi, address: child.ledger, functionName: 'tryExecuteReduction', args: [2n] }))
			expect(await sender.readContract({ abi: indexArtifact.abi, address: child.index, functionName: 'accountOf', args: [2n] })).toMatchObject({ commitment: 0n, releasedRep: 420n * U })
			expect(await sender.readContract({ abi: indexArtifact.abi, address: child.index, functionName: 'accountOf', args: [4n] })).toMatchObject({ commitment: 100n * U, targetCommitment: 50n * U, batch: 1n })
			await writeContractAndWait(sender, () => sender.writeContract({ ...childHarness, functionName: 'setDemandForPurchase', args: [110n * U] }))
			await writeContractAndWait(fixture.client(3), () => fixture.client(3).writeContract({ abi: capitalArtifact.abi, address: child.ledger, functionName: 'tryExecuteReduction', args: [4n] }))
			expect(await sender.readContract({ abi: indexArtifact.abi, address: child.index, functionName: 'accountOf', args: [4n] })).toMatchObject({ commitment: 50n * U, rep: 315n * U, targetCommitment: 0n, batch: 0n })
			expect(await sender.readContract({ abi: tokenArtifact.abi, address: child.token, functionName: 'balanceOf', args: [child.ledger] })).toBe(principal)
			await writeContractAndWait(fixture.client(1), () => fixture.client(1).writeContract({ abi: capitalArtifact.abi, address: child.ledger, functionName: 'withdrawPrincipal', args: [420n * U, fixture.client(1).account.address] }))
			expect(await sender.readContract({ abi: tokenArtifact.abi, address: child.token, functionName: 'balanceOf', args: [fixture.client(1).account.address] })).toBe(420n * U)
			expect(await sender.readContract({ abi: tokenArtifact.abi, address: child.token, functionName: 'balanceOf', args: [child.ledger] })).toBe(principal - 420n * U)
			expect(await sender.readContract({ abi: capitalArtifact.abi, address: child.ledger, functionName: 'ownerAccount', args: [fixture.client(1).account.address] })).toMatchObject({ positionId: 0n, freeAttoRep: 0n })
			for (let i = 0; i < expected.length; i++) {
				const owner = await fixture.owner(i)
				const position = await fixture.position(owner.positionId)
				const eth = owner.feesRawCollateral + position.feesRawCollateral
				await action(
					`claim old parent income ${i}`,
					() => writeContractAndWait(fixture.client(i), () => fixture.client(i).writeContract({ ...fixture.capital, functionName: 'claimEarnings', args: [fixture.client(i).account.address] })),
					() => {
						paidEth += eth
					},
				)
			}
		})
	}
})
