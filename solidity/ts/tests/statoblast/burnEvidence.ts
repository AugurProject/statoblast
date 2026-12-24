import { expect } from 'bun:test'
import { keccak256, decodeEventLog, parseAbi, toEventSelector, type Hash, type Address, getAddress } from '@zoltar/core-shared/evm/ethereum'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import type { ReadClient } from '../../testSupport/simulator/utils/clients'
import { BURN_ADDRESS } from '../../testSupport/simulator/utils/constants'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact } from '../../types/contractArtifact'

// Follow external calls in execution order, skipping the delegatecall that repeats each clone's calldata.
export function traceCalls(frame: unknown): string[] {
	if (typeof frame !== 'object' || frame === null) return []
	const calls: unknown = Reflect.get(frame, 'calls')
	const input: unknown = Reflect.get(frame, 'input')
	const to: unknown = Reflect.get(frame, 'to')
	const result = Reflect.get(frame, 'type') === 'CALL' && typeof input === 'string' && typeof to === 'string' ? [to.toLowerCase() + input.slice(0, 10)] : []
	if (Array.isArray(calls)) result.push(...calls.flatMap(traceCalls))
	return result
}

// The redemption reuses the pre-burn checkpoint. Inspect the unfiltered
// CALL sequence so even a new receiver hook with an unknown selector fails.
export async function expectCheckpointedBurn(client: ReadClient, calls: string[], capital: Address, token: Address, settlement: Address, signature: 'burnCompleteSets(uint256,address,uint256)' | 'burnTokenId(uint256,uint8,address)') {
	const call = (address: Address, method: string) => address.toLowerCase() + keccak256(method).slice(0, 10)
	const burn = call(token, signature)
	const index = calls.indexOf(burn)
	expect(index).toBeGreaterThan(0)
	// Rounding carry can credit the commitment index inside applySettlement.
	// Allow only that exact call, and no extra calls during the burn.
	const apply = call(capital, 'applySettlement(uint256,uint256)')
	const commitmentIndex = await client.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'commitmentIndex' })
	const allocate = call(commitmentIndex, 'creditProportionalFees(uint256,uint256,uint256)')
	const checkpoint = calls[index - 1] === allocate ? [apply, allocate] : [apply]
	expect(calls.slice(index - checkpoint.length, index + 2)).toEqual([...checkpoint, burn, call(settlement, 'redeemQuestionSettlement(address,uint256)')])
}

const burnAddress = addressString(BURN_ADDRESS)

const unassignedBurnEvent = capitalArtifact.abi.find(item => item.type === 'event' && item.name === 'UnassignedFeesBurned')
if (unassignedBurnEvent === undefined) throw new Error('UnassignedFeesBurned event missing from underwriter ledger ABI')
const unassignedBurnSelector = toEventSelector(unassignedBurnEvent).toLowerCase()

const collateralAbi = parseAbi(['function collateralToken() view returns (address)', 'function balanceOf(address owner) view returns (uint256)'])
export async function collateralBalance(client: ReadClient, configuration: Address, account: Address) {
	const token = await client.readContract({ abi: collateralAbi, address: configuration, functionName: 'collateralToken' })
	if (typeof token !== 'string') throw new Error('Collateral token address missing')
	const balance = await client.readContract({ abi: collateralAbi, address: getAddress(token), functionName: 'balanceOf', args: [account] })
	if (typeof balance !== 'bigint') throw new Error('Collateral balance missing')
	return balance
}
export const burnedCollateralBalance = (client: ReadClient, configuration: Address) => collateralBalance(client, configuration, burnAddress)

/** Sum every unassigned-fee burn a transaction reports. */
export const receiptBurns = async (client: ReadClient, hash: Hash) => {
	const receipt = await client.getTransactionReceipt({ hash })
	let unassignedRawCollateral = 0n
	for (const log of receipt.logs) {
		if (log.topics[0]?.toLowerCase() !== unassignedBurnSelector) continue
		const decoded = decodeEventLog({ abi: capitalArtifact.abi, data: log.data, topics: log.topics })
		if (decoded.eventName !== 'UnassignedFeesBurned') throw new Error('Unexpected capital burn event')
		unassignedRawCollateral += decoded.args.amountRawCollateral
	}
	return { unassignedRawCollateral }
}
