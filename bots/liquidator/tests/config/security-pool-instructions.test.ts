import { expect, test } from 'bun:test'
import { parseSecurityPoolInstructions, serializeSecurityPoolInstructions } from '#config/security-pool-instructions'

const scope = { id: 'branch-bid-1', securityPool: '0x0000000000000000000000000000000000000011', universeId: '2' }
const bid = { ...scope, action: 'auction-bid', lots: '3', minimumRepPerLot: '5', maximumCollateral: '0.1' }

test('explicit bid and branch instructions round trip using decimal token amounts', () => {
	const input = [
		bid,
		{ ...scope, id: 'reduce', action: 'capital-reduce', targetCommitmentCollateral: '70' },
		{ ...scope, id: 'choose-branch', action: 'fork-choice', outcome: '1' },
		{ ...scope, id: 'withdraw-capital', action: 'capital-withdraw', amountRep: '0.0123' },
		{ ...scope, id: 'set-health', action: 'capital-health', targetHealthFactorBps: '15000' },
		{ ...scope, id: 'claim-bids', action: 'auction-claim', bidIds: ['4', '7'] },
	]
	expect(parseSecurityPoolInstructions(input)[0]).toMatchObject({ minimumAttoRepPerLot: 5000000000000000000n, maximumRawCollateral: 100000000000000000n })
	expect(parseSecurityPoolInstructions(input)[1]).toMatchObject({ commitmentRawCollateral: 70n * 10n ** 18n })
	expect(serializeSecurityPoolInstructions(parseSecurityPoolInstructions(input))).toEqual(input)
	expect(parseSecurityPoolInstructions(undefined)).toEqual([])
})

test('rejects duplicate identities, fractional lots, invalid health, and unbounded integers', () => {
	for (const [input, message] of [
		[[bid, bid], 'Duplicate security pool instruction id'],
		[[{ ...bid, lots: '0.5' }], 'Instruction lots must be a uint128 decimal string'],
		[[{ ...scope, action: 'capital-health', targetHealthFactorBps: '9999' }], 'Instruction health must be between 100% and 10000%'],
		[[{ ...scope, action: 'vault-withdraw', vault: scope.securityPool, amountAttoRep: '1' }], 'Unsupported security pool instruction action'],
		[[{ ...bid, universeId: (2n ** 256n).toString() }], 'Instruction universeId must be a uint256 decimal string'],
		[[{ ...bid, maximumCollateral: '0' }], 'Auction bid limits must be positive'],
		[[{ ...scope, action: 'auction-claim', bidIds: [] }], 'Instruction bidIds must list 1–64 bid IDs'],
		[[{ ...scope, action: 'auction-claim', bidIds: ['0'] }], 'Instruction bidIds must be positive uint256 decimal strings'],
		[[{ ...scope, action: 'auction-claim', bidIds: ['3', '3'] }], 'Instruction bidIds must not repeat a bid'],
		[[{ ...scope, action: 'auction-claim', bidIds: Array.from({ length: 65 }, (_, index) => String(index + 1)) }], 'Instruction bidIds must list 1–64 bid IDs'],
		[[{ ...scope, action: 'auction-activate', bidId: '1' }], 'Unsupported security pool instruction action'],
	] as const)
		expect(() => parseSecurityPoolInstructions(input)).toThrow(message)
})
