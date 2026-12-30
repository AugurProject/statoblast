import { BPS, MINC, WAD, DAY, HOUR, MAX_UINT, PRICE_HISTORY, requiredRep, type Operation } from './auditUnderwriterLedgerModel'

// Fixed model inputs cover price and queue transitions the random generator rarely combines.
// Owner 0 is liquidating at 2 WAD, so its three healthy lots stay in a separate position.
const parkedBid = (until: bigint): Operation[] => [
	{ c: 'beginImport' },
	{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, 2n * WAD, BPS), commitmentPerLot: MINC },
	{ c: 'setBid', bid: 1n, o: 0, lots: 3n },
	{ c: 'importChoice', o: 0, rep: requiredRep(10n * MINC, WAD, BPS), k: 10n * MINC, order: 0n, remaining: 0n, target: BPS },
	{ c: 'importChoice', o: 1, rep: 10n * MINC, k: MINC, order: 0n, remaining: 0n, target: BPS },
	{ c: 'finishImport', demand: 10n * MINC },
	{ c: 'price', price: 2n * WAD, until },
	{ c: 'materialize', o: 0, bid: 1n },
]

export const ledgerRegressionScenarios: { name: string; requireSuccess?: boolean; trace: (genesis: bigint) => Operation[] }[] = [
	{
		name: '#2097 takeover of a claimed bid uses the latest price after partial recovery',
		requireSuccess: true,
		trace: genesis => {
			const until = genesis + DAY
			return [
				...parkedBid(until),
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: (5n * WAD) / 2n, until },
				{ c: 'takeoverBid', o: 1, bid: 1n, k: 3n * MINC, minimumTakeoverReward: 0n, maxOwn: MAX_UINT, bounds: { maximumOwnerPrincipal: MAX_UINT, maximumOwnerCommitment: MAX_UINT, expectedTargetHealthFactorBps: BPS, expectedAcceptedPriceEpoch: 3n, liquidationEpoch: 2n } },
			]
		},
	},
	{
		name: '#2256 a stranger’s claim after a fork leaves short lots apart, and the bidder then merges and exports them',
		requireSuccess: true,
		trace: genesis => [...parkedBid(genesis + DAY), { c: 'price', price: 3n * WAD, until: genesis + DAY }, { c: 'fork', back: 0n, freeze: true }, { c: 'materialize', o: 1, bid: 1n }, { c: 'materialize', o: 0, bid: 1n }, { c: 'export', o: 0 }],
	},
	{
		name: '#2097 a post-fork claim merges healthy parked lots into a liquidating position',
		requireSuccess: true,
		trace: genesis => [...parkedBid(genesis + DAY), { c: 'fork', back: 0n, freeze: true }, { c: 'materialize', o: 0, bid: 1n }],
	},
	{
		name: '#2162 only the bidder can claim or join fully backed lots, so nobody else pledges its free REP',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'setBid', bid: 2n, o: 0, lots: 2n },
				{ c: 'finishImport', demand: 3n * MINC },
				{ c: 'deposit', o: 0, amount: MINC },
				{ c: 'materialize', o: 1, bid: 1n },
				// In liquidation a stranger's claims leave the free REP alone, and the second bid's lots stay separate.
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'price', price: WAD, until },
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'withdraw', o: 0, to: 0, amount: MINC / 2n },
				{ c: 'materialize', o: 0, bid: 2n },
			]
		},
	},
	{
		name: 'a takeover prices the source with its share of the leftover REP',
		requireSuccess: true,
		trace: genesis => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 0, rep: requiredRep(10n * MINC, WAD, BPS), k: 10n * MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'importChoice', o: 1, rep: requiredRep(10n * MINC, WAD, BPS), k: MINC, order: 0n, remaining: 0n, target: BPS },
			// Owner 0 gets ten elevenths of it, which leaves it short at the doubled price.
			{ c: 'shareLeftover', amount: requiredRep(2n * MINC, WAD, BPS) },
			{ c: 'finishImport', demand: 11n * MINC },
			{ c: 'price', price: 2n * WAD, until: genesis + DAY },
			{ c: 'deposit', o: 2, amount: 100n * MINC },
			{ c: 'time', dt: 2n * HOUR },
			{ c: 'takeover', o: 2, id: 1n, k: 4n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
			{ c: 'takeover', o: 2, id: 1n, k: 6n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
		],
	},
	{
		name: 'a price between the tree key and the exact health price of a position offers no takeover',
		trace: genesis => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 2, rep: 24_680_659_501_015_666_591n, k: 6_885_000_000_000_000_446n, order: 16n, remaining: 0n, target: BPS },
			{ c: 'importChoice', o: 0, rep: 38_268_049_051_574_820_252n, k: 8_979_000_000_000_000_805n, order: 0n, remaining: 0n, target: BPS },
			{ c: 'shareLeftover', amount: 35_943_712_583_529_168_923n },
			{ c: 'finishImport', demand: 9_590_000_000_000_000_000n },
			// Owner 2's REP backs all of its commitment here, but the tree compares a slightly lower price.
			{ c: 'price', price: 5_571_848_413_050_756_833n, until: genesis + 30n * DAY },
			{ c: 'deposit', o: 1, amount: 100n * WAD },
			{ c: 'time', dt: 2n * HOUR },
			{ c: 'takeover', o: 1, id: 1n, k: 274_281_740_135_281_414n, minimumTakeoverReward: 0n, maxOwn: MAX_UINT, bounds: undefined },
			{ c: 'settleFreeCut', o: 2, id: 1n },
			// Its next change stores the exact price.
			{ c: 'deposit', o: 2, amount: 1n },
		],
	},
	{
		name: 'leftover REP that covers a short owner lets a claimed bid join its position',
		requireSuccess: true,
		trace: genesis => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 0, rep: requiredRep(10n * MINC, WAD, BPS), k: 10n * MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'shareLeftover', amount: requiredRep(20n * MINC, WAD, BPS) },
			{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, 2n * WAD, BPS), commitmentPerLot: MINC },
			{ c: 'setBid', bid: 1n, o: 0, lots: 3n },
			{ c: 'finishImport', demand: 10n * MINC },
			{ c: 'price', price: 2n * WAD, until: genesis + DAY },
			{ c: 'materialize', o: 0, bid: 1n },
		],
	},
	{
		name: 'a fork releases the shared leftover REP, and each owner exports its own share',
		requireSuccess: true,
		trace: () => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 0, rep: 5n * MINC + 1n, k: MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'importChoice', o: 1, rep: 7n * MINC, k: 2n * MINC, order: 1n, remaining: MINC, target: BPS },
			{ c: 'importChoice', o: 2, rep: 11n * MINC, k: MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'shareLeftover', amount: MINC + 1n },
			{ c: 'finishImport', demand: 0n },
			{ c: 'fork', back: 0n, freeze: true },
			{ c: 'releaseBacking' },
			{ c: 'export', o: 0 },
			{ c: 'export', o: 1 },
			{ c: 'export', o: 2 },
		],
	},
	{
		name: 'a transient adverse report restricts sales and withdrawals until two accepted bucket transitions',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * WAD, WAD, 12_000n) },
				{ c: 'commit', o: 0, value: 10n * WAD },
				{ c: 'demand', value: 7n * WAD },
				{ c: 'price2', first: 3n * WAD, second: WAD, until },
				// The next report itself advances one second.
				{ c: 'time', dt: 2n * HOUR - 1n },
				{ c: 'price', price: WAD, until },
				{ c: 'time', dt: 2n * HOUR },
				// Wall time alone cannot release the old peak.
				{ c: 'demand', value: 7n * WAD + 1n },
				{ c: 'withdraw', o: 0, to: 0, amount: WAD / 10n },
				{ c: 'price', price: WAD, until },
				{ c: 'demand', value: 7n * WAD + 1n },
				{ c: 'withdraw', o: 0, to: 0, amount: WAD / 10n },
				{ c: 'commit', o: 0, value: 7n * WAD },
				{ c: 'syncDemand', value: 7n * WAD },
				{ c: 'tryExecuteReduction', o: 0, id: 1n },
			]
		},
	},
	{
		name: 'a complete repair uses subminimum spare and caps a fully vested reward at twice the remaining shortfall',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const cap = (945n * MINC) / 1000n
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: (19n * MINC) / 2n },
				{ c: 'price', price: (11n * WAD) / 10n, until },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'creditTimed', amount: WAD },
				// The 0.0005 cut leaves a 0.0004725 REP shortfall. Probe one unit above the cap, then exactly at it.
				{ c: 'takeover', o: 1, id: 1n, k: 10n * MINC, minimumTakeoverReward: cap + 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'takeover', o: 1, id: 1n, k: 10n * MINC, minimumTakeoverReward: cap, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'a minimum-sized transfer cannot raise the reward above the repair needed after the raw allowance',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const commitment = (3n * MINC) / 2n
			const cap = (21n * MINC) / 100n
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(commitment, WAD, BPS) },
				{ c: 'commit', o: 0, value: commitment },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: (4n * MINC) / 5n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'time', dt: 2n * HOUR },
				// The allowance is 0.7 minimums, but only 0.5 can be cut before the transfer.
				{ c: 'takeover', o: 1, id: 1n, k: commitment, minimumTakeoverReward: cap + 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'takeover', o: 1, id: 1n, k: commitment, minimumTakeoverReward: cap, maxOwn: MAX_UINT, bounds: undefined },
			]
		},
	},
	{
		name: 'only the bidder can join a distressed isolated bid at a fresh price and its chosen target',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 1n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'importChoice', o: 0, rep: requiredRep(MINC, 3n * WAD, BPS), k: MINC, order: 0n, remaining: 0n, target: 11_000n },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: 2n * WAD, until: genesis + 100n },
				{ c: 'materialize', o: 1, bid: 1n },
				// The combined pledge exactly covers the floor, but falls short of the chosen buffer.
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'target', o: 0, target: BPS },
				{ c: 'time', dt: 101n },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'an empty account adopts its isolated bid unchanged and keeps previously released REP free',
		trace: genesis => {
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 1n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'importChoice', o: 0, rep: requiredRep(MINC, 2n * WAD, BPS), k: MINC, order: 0n, remaining: 0n, target: BPS },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: 2n * WAD, until: genesis + 30n * DAY },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'deposit', o: 0, amount: requiredRep(MINC, WAD, BPS) },
			]
		},
	},
	{
		name: 'a new pool shortage restarts vesting without counting the reward paid on the old clock',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'deposit', o: 2, amount: 50n * MINC },
				{ c: 'seedDemand', value: 10n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'time', dt: HOUR / 2n },
				{ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'syncDemand', value: 6n * MINC },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'time', dt: HOUR / 4n },
				{ c: 'takeover', o: 2, id: 1n, k: MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
			]
		},
	},
	{
		name: 'a covered subminimum position can honor its queued withdrawal without paying a takeover reward',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const principal = requiredRep(MINC, WAD, BPS)
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: principal },
				{ c: 'commit', o: 0, value: MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: MINC },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'syncDemand', value: 0n },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'takeover', o: 1, id: 1n, k: MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'withdraw', o: 0, to: 0, amount: principal },
			]
		},
	},
	{
		name: 'an exit requested after recovery ends the pinned clock and payouts of an earlier partial fill',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: 10n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'price', price: WAD, until },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'a partial transfer keeps the source queued when its share of the cut is less than the queued reduction',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 20n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'deposit', o: 2, amount: 50n * MINC },
				{ c: 'seedDemand', value: 15n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				// A full 5-unit cut would clear the 4-unit request. The partial cut leaves it queued.
				{ c: 'commit', o: 0, value: 16n * MINC },
				{ c: 'time', dt: HOUR / 2n },
				{ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'syncDemand', value: 14n * MINC },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'takeover', o: 2, id: 1n, k: 16n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
			]
		},
	},
	{
		name: 'a stranger can never cut a position, queued or not, at any price',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 20n * MINC },
				{ c: 'deposit', o: 1, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 1, value: 20n * MINC },
				{ c: 'seedDemand', value: 38n * MINC },
				{ c: 'commit', o: 0, value: 5n * MINC },
				{ c: 'price', price: 2n * WAD, until: genesis + HOUR },
				{ c: 'syncDemand', value: 10n * MINC },
				{ c: 'settleFreeCut', o: 2, id: 2n },
				{ c: 'takeover', o: 2, id: 2n, k: 20n * MINC, minimumTakeoverReward: 0n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'settleFreeCut', o: 2, id: 1n },
				// Purchases still use the last accepted price after it expires.
				{ c: 'demand', value: 12n * MINC },
				{ c: 'demand', value: 20n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'settleFreeCut', o: 2, id: 2n },
				{ c: 'settleFreeCut', o: 2, id: 1n },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'owner reductions queue without consuming peer allowances during a shortage',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 20n * MINC },
				{ c: 'deposit', o: 1, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 1, value: 20n * MINC },
				{ c: 'seedDemand', value: 30n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'syncDemand', value: 19n * MINC },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'settleFreeCut', o: 0, id: 1n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'syncDemand', value: 10n * MINC },
				{ c: 'tryExecuteReduction', o: 0, id: 1n },
			]
		},
	},
	{
		name: 'active pledges back new demand at the current conservative price',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: requiredRep(12n * MINC, WAD, BPS) },
				{ c: 'commit', o: 1, value: 12n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'demand', value: 6n * MINC },
				{ c: 'checkpoint', o: 0 },
				{ c: 'settleFreeCut', o: 0, id: 2n },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'price2', first: 2n * WAD, second: 3n * WAD, until },
				// An improving report counts more of the remaining commitment without a settlement.
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'settleFreeCut', o: 0, id: 1n },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'settleFreeCut', o: 1, id: 2n },
			]
		},
	},
	{
		name: 'auction lots earn on current backing before a claim and after each bidder cuts its own lots',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 4n, repPerLot: requiredRep(4n * MINC, WAD, BPS), commitmentPerLot: 4n * MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'setBid', bid: 2n, o: 1, lots: 2n },
				{ c: 'setBid', bid: 3n, o: 0, lots: 1n },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'checkpoint', o: 0 },
				{ c: 'tryExecuteReduction', o: 0, id: 0n },
				{ c: 'demand', value: 0n },
				{ c: 'settleFreeCut', o: 0, id: 1n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'materialize', o: 0, bid: 3n },
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'settleFreeCut', o: 0, id: 2n },
				{ c: 'settleFreeCut', o: 0, id: 3n },
				{ c: 'settleFreeCut', o: 0, id: 4n },
				{ c: 'settleFreeCut', o: 1, id: 4n },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'a recovery through price alone ends the first start, and no other report may be named',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const bounds = (liquidationEpoch: bigint) => ({ maximumOwnerPrincipal: MAX_UINT, maximumOwnerCommitment: MAX_UINT, expectedTargetHealthFactorBps: BPS, expectedAcceptedPriceEpoch: 6n, liquidationEpoch })
			const takeover = (liquidationEpoch: bigint): Operation => ({ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: bounds(liquidationEpoch) })
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, 2n * WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 2, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 2, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 100n * MINC },
				{ c: 'seedDemand', value: 20n * MINC },
				// Both owners fall short at report two. Report four restores only owner 0, so the pool stays short.
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'time', dt: HOUR },
				// Later reports of the same shortage and reports that do not exist are refused.
				takeover(6n),
				takeover(3n),
				takeover(7n),
				takeover(5n),
				// The paid fill pinned its start, so a later one may name any report.
				takeover(1n),
			]
		},
	},
	{
		name: 'a start older than every kept report stays open for a first and for a later paid fill',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const takeover = (expectedAcceptedPriceEpoch: bigint, liquidationEpoch: bigint): Operation => ({
				c: 'takeover',
				o: 1,
				id: 1n,
				k: MINC,
				minimumTakeoverReward: 0n,
				maxOwn: MAX_UINT,
				bounds: { maximumOwnerPrincipal: MAX_UINT, maximumOwnerCommitment: MAX_UINT, expectedTargetHealthFactorBps: BPS, expectedAcceptedPriceEpoch, liquidationEpoch },
			})
			const reports = Array.from({ length: PRICE_HISTORY }, (): Operation[] => [
				{ c: 'time', dt: 480n },
				{ c: 'price', price: 3n * WAD, until },
			]).flat()
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, 2n * WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 100n * MINC },
				{ c: 'seedDemand', value: 10n * MINC },
				{ c: 'price', price: 3n * WAD, until },
				...reports,
				// Report two started the liquidation and has just left the history. Later reports of the shortage are still refused.
				takeover(BigInt(PRICE_HISTORY) + 2n, 5n),
				takeover(BigInt(PRICE_HISTORY) + 2n, 2n),
				...reports,
				// Every report since the paid fill is kept, so its start still applies.
				takeover(2n * BigInt(PRICE_HISTORY) + 2n, 2n),
				// A price recovery ends that start for good, also after its own report is gone.
				{ c: 'price', price: WAD, until },
				...reports,
				{ c: 'price', price: 3n * WAD, until },
				takeover(3n * BigInt(PRICE_HISTORY) + 4n, 2n),
			]
		},
	},
	{
		name: 'a two-lot bid can be cut although a single lot supports less than the minimum',
		trace: genesis => {
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'setBid', bid: 2n, o: 1, lots: 2n },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: (3n * WAD) / 2n, until: genesis + 30n * DAY },
				// Each lot supports less than the minimum. Grouping two lots also recovers one rounding unit.
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'settleFreeCut', o: 0, id: 3n },
			]
		},
	},
	{
		name: '#1463 an owner exit with a sub-minimum deficit keeps its supported commitment and queues it',
		trace: genesis => {
			const commitment = 10n * MINC
			const until = genesis + 30n * DAY
			// A 5% price rise leaves owner 0 about half the economic minimum short. Demand leaves one minimum of
			// spare that a cut could use, and keeps the queued exit from executing immediately.
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(commitment, WAD, 10_000n) },
				{ c: 'commit', o: 0, value: commitment },
				{ c: 'deposit', o: 1, amount: 2n * requiredRep(100n * MINC, WAD, 10_000n) },
				{ c: 'commit', o: 1, value: 100n * MINC },
				{ c: 'seedDemand', value: 109n * MINC },
				{ c: 'price', price: WAD, until },
				{ c: 'price', price: (WAD * 105n) / 100n, until },
				{ c: 'commit', o: 0, value: 0n },
			]
		},
	},
]
