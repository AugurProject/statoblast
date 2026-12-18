// Capital positions of the demo security pool's genesis-universe ledger: one owner open to take-over, one in the
// scanner's warning band, one without commitment, and the take-over, removal of unbacked commitment and report operation between them.
export const demoUnderwriterLedger = `0x${'5'.repeat(40)}`
export const demoCapitalSecurityPool = `0x${'6'.repeat(40)}`
const usdc = { address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', symbol: 'USDC', decimals: 6 }
// The first mainnet rich-list address owns the position at risk, so its profile and rich-list card show it.
export const demoCapitalOwner = '0x00000000000000000000000002468acf13579bde'
const receiver = `0x${'c'.repeat(40)}`
const idle = `0x${'d'.repeat(40)}`
const rep = (whole: bigint) => (whole * 10n ** 18n).toString()
const usdcUnits = (whole: bigint) => (whole * 10n ** 6n).toString()
// attoREP per whole collateral token scaled by 1e18, for a 6-decimal token.
const price = (repPerUsdc: bigint) => (repPerUsdc * 10n ** 30n).toString()

const ledgerFields = {
	securityPool: demoCapitalSecurityPool,
	universeId: '0',
	securityMultiplierBps: '15000',
	acceptedPrice: price(200n),
	conservativePrice: price(210n),
	liquidationPrice: price(190n),
	priceValidUntil: '1767312000',
	priceValid: true,
	frozen: false,
	importing: false,
	universeForked: false,
	collateral: usdc,
}

const ownerState = (owner: string, fields: Record<string, unknown>): { readonly owner: string } & Record<string, unknown> => ({ ...ledgerFields, ledger: demoUnderwriterLedger, ...fields, owner })

const positionStates = [
	ownerState(demoCapitalOwner, {
		positionId: '7',
		principalAttoRep: rep(12_350n),
		commitmentRawCollateral: usdcUnits(50n),
		withdrawableAttoRep: '0',
		freeAttoRep: '0',
		pledgedAttoRep: rep(12_350n),
		targetHealthFactorBps: '12000',
		unclaimedFeesRawCollateral: '1500000',
		ownerConservativePrice: price(210n),
		requiredAttoRep: rep(14_250n),
		healthFactorBps: '8666',
		maxHealthyPrice: price(164n),
		releasedAttoRep: '0',
		reductionBatch: '0',
		targetCommitmentRawCollateral: '0',
		liquidationStartedAt: '1767225600',
		belowLiquidationPrice: true,
		takeoverPreconditionsMet: true,
	}),
	ownerState(receiver, {
		positionId: '12',
		principalAttoRep: rep(13_000n),
		commitmentRawCollateral: usdcUnits(40n),
		withdrawableAttoRep: rep(250n),
		freeAttoRep: '0',
		pledgedAttoRep: rep(13_000n),
		targetHealthFactorBps: '11000',
		unclaimedFeesRawCollateral: '0',
		ownerConservativePrice: price(210n),
		requiredAttoRep: rep(11_400n),
		healthFactorBps: '11403',
		maxHealthyPrice: price(216n),
		releasedAttoRep: '0',
		reductionBatch: '0',
		targetCommitmentRawCollateral: '0',
		liquidationStartedAt: '0',
		belowLiquidationPrice: false,
		takeoverPreconditionsMet: false,
	}),
	ownerState(idle, { positionId: '0', principalAttoRep: rep(700n), commitmentRawCollateral: '0', withdrawableAttoRep: rep(700n), freeAttoRep: rep(700n), pledgedAttoRep: '0', targetHealthFactorBps: '10000', unclaimedFeesRawCollateral: '0', ownerConservativePrice: price(210n) }),
]

const risks = [
	{ protocol_state: 'takeover-preconditions-met', scanner_severity: 'critical', scanner_reason: 'The take-over clock has started. Later prices cannot cancel liquidation. The ledger first removes eligible unbacked commitment for free. If that restores health, no commitment transfers.' },
	{ protocol_state: 'healthy', scanner_severity: 'warning', scanner_reason: 'Health factor is below the scanner warning threshold of 12000 bps.' },
	{ protocol_state: 'uncommitted', scanner_severity: 'healthy', scanner_reason: 'No commitment is authorized, so no principal backs open interest' },
]

export const demoCapitalPositions = (blockNumber: string) =>
	positionStates.map((state, index) => ({
		ledger_address: demoUnderwriterLedger,
		owner_address: state.owner,
		securityPool: demoCapitalSecurityPool,
		universe_id: '0',
		block_number: blockNumber,
		read_status: 'success',
		source_method: 'augurscan.capital-owner-state.v1',
		read_result: state,
		...risks[index],
	}))

export const demoUnderwriterLedgers = (blockNumber: string) => [
	{
		ledger_address: demoUnderwriterLedger,
		securityPool: demoCapitalSecurityPool,
		universe_id: '0',
		owner_count: positionStates.length,
		block_number: blockNumber,
		read_result: { ...ledgerFields, pledgedAttoRep: rep(25_350n), commitmentRawCollateral: usdcUnits(90n), healthyCommitmentRawCollateral: usdcUnits(40n), demandRawCollateral: usdcUnits(60n), priceFeed: `0x${'7'.repeat(40)}`, lastPositionId: '12' },
	},
]

export const demoLiquidations = (blockNumber: string) => {
	const evidence = (eventName: string, logIndex: number, eventData: Record<string, unknown>, owners: { readonly source_owner: string | null; readonly receiver_owner: string | null }) => ({
		event_name: eventName,
		event_data: eventData,
		source_contract: eventName === 'ReportOperationAttempted' ? `0x${'7'.repeat(40)}` : demoUnderwriterLedger,
		block_number: blockNumber,
		block_hash: `0x${'e'.repeat(64)}`,
		tx_hash: `0x${'f'.repeat(63)}${logIndex}`,
		log_index: logIndex,
		ledger_address: demoUnderwriterLedger,
		securityPool: demoCapitalSecurityPool,
		universe_id: '0',
		collateral: usdc,
		...owners,
	})
	return [
		evidence('CommitmentTakenOver', 3, { sourceId: '7', receiverId: '12', commitment: usdcUnits(40n), takeoverRewardAttoRep: rep(300n) }, { source_owner: demoCapitalOwner, receiver_owner: receiver }),
		evidence('UnbackedCommitmentRemoved', 2, { positionId: '7', removedCommitment: usdcUnits(10n) }, { source_owner: demoCapitalOwner, receiver_owner: null }),
		evidence('ReportOperationAttempted', 1, { reportId: '1842', sponsor: receiver, operationIndex: '0', success: true }, { source_owner: null, receiver_owner: null }),
	]
}

/** The address profile and rich-list card of an owner list its latest position per universe ledger. */
export const demoOwnedCapitalPositions = (owner: string, blockNumber: string) =>
	positionStates
		.filter(state => state.owner === owner.toLowerCase())
		.map(state => {
			const text = (key: string) => {
				const value = state[key]
				return typeof value === 'string' ? value : null
			}
			return {
				ledgerAddress: demoUnderwriterLedger,
				securityPool: demoCapitalSecurityPool,
				universeId: '0',
				readStatus: 'success',
				principalAttoRep: text('principalAttoRep'),
				commitmentRawCollateral: text('commitmentRawCollateral'),
				healthFactorBps: text('healthFactorBps'),
				unclaimedFeesRawCollateral: text('unclaimedFeesRawCollateral'),
				collateral: usdc,
				blockNumber,
			}
		})

export const demoCapitalDetail = (ledger: string, owner: string, blockNumber: string, blockHash: string) => {
	const position = demoCapitalPositions(blockNumber).find(item => item.ledger_address === ledger.toLowerCase() && item.owner_address === owner.toLowerCase())
	if (position === undefined) return undefined
	const earlier = { ...position.read_result, principalAttoRep: rep(12_650n), pledgedAttoRep: rep(12_650n), commitmentRawCollateral: usdcUnits(100n), healthFactorBps: '12105', belowLiquidationPrice: false, takeoverPreconditionsMet: false, liquidationStartedAt: '0' }
	const event = (eventName: string, logIndex: number, eventData: Record<string, unknown>) => ({
		universe_id: '0',
		collateral: usdc,
		event_name: eventName,
		event_data: eventData,
		source_contract: demoUnderwriterLedger,
		block_number: String(BigInt(blockNumber) - 40n),
		block_hash: blockHash,
		tx_hash: `0x${'d'.repeat(63)}${logIndex}`,
		log_index: logIndex,
	})
	return {
		...position,
		block_hash: blockHash,
		ledger: demoUnderwriterLedgers(blockNumber)[0],
		history: {
			snapshots: [
				{ block_number: blockNumber, block_hash: blockHash, read_status: 'success', read_result: position.read_result },
				{ block_number: String(BigInt(blockNumber) - 25n), block_hash: blockHash, read_status: 'failed', read_result: null, read_failure_reason: 'execution reverted' },
				{ block_number: String(BigInt(blockNumber) - 50n), block_hash: blockHash, read_status: 'success', read_result: earlier },
			],
			limit: 250,
			truncated: false,
		},
		events: {
			items: [
				...demoLiquidations(blockNumber).filter(item => item.source_owner === position.owner_address || item.receiver_owner === position.owner_address || item.event_data['sponsor'] === position.owner_address),
				event('RepairAuctionBidIsolated', 3, { bidder: position.owner_address, bidId: '4', positionId: '13' }),
				event('EarningsClaimed', 2, { owner: position.owner_address, amountRawCollateral: '2500000' }),
				event('CommitmentAuthorized', 1, { owner: position.owner_address, positionId: position.read_result['positionId'], rep: rep(12_650n), commitment: usdcUnits(100n), targetHealthFactorBps: '12000' }),
				event('PrincipalDeposited', 0, { owner: position.owner_address, amountAttoRep: rep(12_650n) }),
			],
			limit: 100,
			hasMore: false,
		},
	}
}

/** Fee economics of the demo universe and the current fee streams of two of its questions. */
export const demoFeeEconomics = (blockNumber: string) => [
	{
		ledger_address: demoUnderwriterLedger,
		securityPool: demoCapitalSecurityPool,
		universe_id: '0',
		collateral: usdc,
		block_number: blockNumber,
		fees: { annualFeeBps: '200', purchaseFeePeriod: '86400', resolutionFeePeriod: '259200', vestingOutstandingRawCollateral: usdcUnits(700n), resolutionVestingOutstandingRawCollateral: usdcUnits(50n), claimLedger: `0x${'8'.repeat(40)}`, collateralStateId: '1', feesEnabled: true },
		accrued_raw_collateral: usdcUnits(1_250n),
		accrual_count: 41,
		purchase_fees_raw_collateral: usdcUnits(960n),
		purchase_cash_raw_collateral: usdcUnits(320_000n),
		purchase_count: 18,
		claimed_raw_collateral: usdcUnits(1_100n),
		claim_count: 7,
		burned_raw_collateral: usdcUnits(25n),
		burn_count: 2,
	},
]

export const demoQuestionFeeStreams = (blockNumber: string) => [
	{
		ledger_address: demoUnderwriterLedger,
		universe_id: '0',
		collateral: usdc,
		question_id: '42',
		question_title: 'Will the 2030 global mean temperature anomaly exceed 1.5°C?',
		claim_unit_scale: '1000000000',
		rate_claim_units_per_second: '203',
		rate_claim_units_per_year: (203n * 31_536_000n).toString(),
		end_timestamp: '1893456000',
		block_number: blockNumber,
		tx_hash: `0x${'a'.repeat(64)}`,
		log_index: 4,
	},
	{
		ledger_address: demoUnderwriterLedger,
		universe_id: '0',
		collateral: usdc,
		question_id: '44',
		question_title: 'Will the protocol meet its launch reliability target?',
		claim_unit_scale: '1000000000',
		rate_claim_units_per_second: '95',
		rate_claim_units_per_year: (95n * 31_536_000n).toString(),
		end_timestamp: '1704067200',
		block_number: blockNumber,
		tx_hash: `0x${'c'.repeat(64)}`,
		log_index: 6,
	},
	{ ledger_address: demoUnderwriterLedger, universe_id: '0', collateral: usdc, question_id: '43', question_title: null, claim_unit_scale: '1000000000', rate_claim_units_per_second: '0', rate_claim_units_per_year: '0', end_timestamp: '0', block_number: blockNumber, tx_hash: `0x${'b'.repeat(64)}`, log_index: 5 },
]
