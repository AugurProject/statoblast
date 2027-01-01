import { erc20Abi } from '@zoltar/bot-shared/contracts/abi'
import type { Address } from '@zoltar/bot-shared/ethereum'
import type { CollateralMetadata } from '../operations/security-pool-types.ts'
import type { ChaosReadClient } from './discovery-client.ts'

export async function discoverCollateralMetadata(client: ChaosReadClient, collateralToken: Address, blockNumber: bigint) {
	const metadata: CollateralMetadata = { collateralToken }
	// Missing ERC-20 metadata disables manual amount entry without preventing discovery.
	const token = { address: collateralToken, blockNumber }
	const [decimals, symbol] = await Promise.all([client.readContract({ ...token, abi: erc20Abi, functionName: 'decimals' }).catch(() => undefined), client.readContract({ ...token, abi: erc20Abi, functionName: 'symbol' }).catch(() => undefined)])
	if (typeof decimals === 'bigint' && decimals >= 0n && decimals <= 255n) metadata.collateralDecimals = Number(decimals)
	if (typeof symbol === 'string' && symbol.trim() !== '') metadata.collateralSymbol = symbol
	return metadata
}
