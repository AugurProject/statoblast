import { deploymentConfigurationFixture } from '../support/deploymentConfigurationFixture.js'
import { expect, test } from 'bun:test'
import { createPublicClient, custom, isHex, encodeAbiParameters, keccak256, stringToHex } from '@zoltar/core-shared/evm/ethereum'
import { estimatePurchaseCharges, loadBudgetMint, loadBudgetMintState, requireTokenMintFunding } from '../../protocol/minting.js'
import { feeAccountingRpcResult } from '../support/feeAccountingRpc.js'
import { smallReserveMarketFixture } from '../support/liveMarketFixture.js'

function mintClient(current: ReturnType<typeof smallReserveMarketFixture>, funding?: { balance: bigint; allowance: bigint; fee: bigint; quoteError?: string; available?: boolean }) {
	return createPublicClient({
		transport: custom({
			async request({ method, params }) {
				if (method === 'eth_blockNumber') return '0x1'
				if (method === 'eth_getBlockByNumber') return { number: '0x1', hash: `0x${'01'.repeat(32)}`, timestamp: '0x1', transactions: [] }
				if (method !== 'eth_call' || !Array.isArray(params)) throw new Error(`Unexpected RPC ${method}`)
				const call: unknown = params[0]
				if (typeof call !== 'object' || call === null || !('data' in call) || typeof call.data !== 'string' || !isHex(call.data)) throw new Error('Missing call data')
				if (funding !== undefined) {
					const selector = (signature: string) => keccak256(stringToHex(signature)).slice(0, 10)
					if (call.data.startsWith(selector('purchaseQuote(uint256,uint256,uint256)'))) return encodeAbiParameters([{ type: 'uint256' }], [funding.fee])
					if (call.data.startsWith(selector('balanceOf(address)'))) return encodeAbiParameters([{ type: 'uint256' }], [funding.balance])
					if (call.data.startsWith(selector('allowance(address,address)'))) return encodeAbiParameters([{ type: 'uint256' }], [funding.allowance])
				}
				const result = feeAccountingRpcResult(`0x${call.data.slice(2)}`, current, 1n, undefined, undefined, funding?.fee, funding?.quoteError, funding?.available)
				if (result === undefined) throw new Error('Unexpected contract call')
				return result
			},
		}),
	})
}

test('final token funding uses actual spend and rechecks fee, balance and allowance (#1768)', async () => {
	const account = '0x0000000000000000000000000000000000000001'
	const market = smallReserveMarketFixture({ collateral: { token: account, symbol: 'USDC', decimals: 6, native: false } })
	const funding = { balance: 99n, allowance: 99n, fee: 9n }
	const client = mintClient(market, funding)
	const validate = () => requireTokenMintFunding(client, deploymentConfigurationFixture(), market, account, 90n, 100n)
	await expect(validate()).resolves.toBeUndefined()
	funding.allowance = 98n
	await expect(validate()).rejects.toThrow('approval')
	funding.allowance = 99n
	funding.balance = 98n
	await expect(validate()).rejects.toThrow('balance')
	funding.balance = 99n
	funding.fee = 11n
	await expect(validate()).rejects.toThrow('budget')
})

test('#1773 a rejected purchase quote suppresses a mint quote while a valid control proceeds', async () => {
	const market = smallReserveMarketFixture()
	const funding = { balance: 100n, allowance: 100n, fee: 0n, quoteError: 'Settlement purchase below unit precision' }
	await expect(loadBudgetMint(mintClient(market, funding), market, 10n, 1n)).rejects.toThrow('Settlement purchase below unit precision')
	await expect(loadBudgetMint(mintClient(market), market, 10n, 1n)).resolves.toBeGreaterThan(0n)
})

test('a question without a holding-fee budget explains why minting stopped', async () => {
	const market = smallReserveMarketFixture()
	await expect(loadBudgetMint(mintClient(market, { balance: 100n, allowance: 100n, fee: 0n, available: false }), market, 100n, 1n)).rejects.toThrow('cannot cover holding fees')
})

test('the reporting fee estimate belongs to the final quoted amount and budget', async () => {
	const market = smallReserveMarketFixture()
	const { cash, fee, estimatedResolutionFee } = await loadBudgetMintState(mintClient(market, { balance: 1_000n, allowance: 1_000n, fee: 300n }), market, 1_000n, 1n)
	// The first seed ignored the 300 fee, so the search re-quoted 700.
	expect({ cash, fee, estimatedResolutionFee }).toEqual({ cash: 700n, fee: 300n, estimatedResolutionFee: 14n })
	const quoted = { ...market, requiresMintQuote: true, mintQuote: { budget: 1_000n, cash, fee, estimatedResolutionFee } }
	expect(estimatePurchaseCharges(quoted, 1_000n)).toEqual({ cash, fee, spent: 1_000n, estimatedResolutionFee: 14n })
	expect(estimatePurchaseCharges(quoted, 999n)).toBeUndefined()
})

test('#1640 budget sizing uses authoritative fees when rounded local inputs underestimate the charge', async () => {
	const market = smallReserveMarketFixture()
	const cash = await loadBudgetMint(mintClient(market, { balance: 100n, allowance: 100n, fee: 3n }), market, 10n, 1n)
	expect(cash).toBe(7n)
	expect(cash + 3n).toBe(10n)
})
