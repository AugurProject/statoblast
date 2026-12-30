import { encodeFunctionData, parseAbi, type Address } from '@zoltar/core-shared/evm/ethereum'
import { getMulticall3Address } from '@zoltar/ui-zoltar-shared/protocol/zoltarDeploymentHelpers.js'

const abi = parseAbi(['function tryExecuteReduction(uint96 id)', 'function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[] results)'])

/**
 * Run this before other reads of the same multicall. It releases the demand of questions that are already final, as a purchase
 * does before it checks capacity. Position 0 does not exist, so nothing else changes. The call reverts in an inactive universe,
 * so it is nested with failure allowed, and the later reads then see the stored state.
 */
export function reserveFinalClaims(underwriterLedger: Address) {
	return { address: getMulticall3Address(), abi, functionName: 'aggregate3', args: [[{ target: underwriterLedger, allowFailure: true, callData: encodeFunctionData({ abi, functionName: 'tryExecuteReduction', args: [0n] }) }]] } as const
}
