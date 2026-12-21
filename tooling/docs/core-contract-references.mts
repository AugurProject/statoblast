import { SECURITY_POOL_BINDING_WORDS } from '@zoltar/statoblast-shared/statoblast/securityPool'

import type { ContractReference } from './contract-reference-metadata.mts'
export const coreContractReferences: ContractReference[] = [
	{
		compiledAbiFingerprint: 'fb65e8a3f4c5f13c8996e95081f58b6c5d865d7a90d97c67fcc59db43ef7fddd',
		name: 'ZoltarQuestionData',
		purpose: 'Creates immutable, content-addressed scalar or categorical questions and exposes their display metadata.',
		readAbiFingerprint: '016fcfe414b70b5b5cd21d12287325b4e75ccd861e003316a8c6a26a6dab666e',
		readSurface:
			'Use `getQuestionId` before submission; `questionCreatedTimestamp` and `questions` for direct lookup; `getQuestionCount` and `getQuestions` for indexed or paged discovery; and `getQuestionEndDate`, `getOutcomeLabels`, `isMalformedAnswerOption`, and `getAnswerOptionName` when validating or displaying answers. In the `QuestionData` tuple, `startTime` and `endTime` are `uint48`, while `numTicks` is `uint120`; clients must use these exact widths because they determine the `getQuestionId` and `createQuestion` selectors. An unregistered question has no valid scalar answer: both answer getters treat everything except canonical Invalid as malformed. When a scalar range spans fewer 18-decimal units than it has ticks, a tick whose value is rounded down is named with its index, for example `0 (tick 1 of 2)`, so distinct answers never share a name.',
		readDeclarations: [
			{
				name: 'getQuestionId',
			},
			{
				name: 'getQuestionCount',
			},
			{
				name: 'getQuestions',
			},
			{
				name: 'getQuestionEndDate',
			},
			{
				name: 'getOutcomeLabels',
			},
			{
				name: 'isMalformedAnswerOption',
			},
			{
				name: 'getAnswerOptionName',
			},
		],
		readStorageDeclarations: [
			{
				name: 'questionCreatedTimestamp',
			},
			{
				name: 'questions',
			},
		],
		sourcePath: 'solidity/contracts/ZoltarQuestionData.sol',
		interactions: [
			{
				call: '`createQuestion(questionData, outcomeOptions)`',
				caller: 'Anyone',
				effect: 'Stores the question at its deterministic content hash, records the creation timestamp, appends it to discovery order, and stores categorical labels when supplied.',
				declarations: [
					{
						name: 'createQuestion',
					},
				],
				preconditions:
					'Question ID not already created; end time is on or after start time. Scalar questions use no labels, require display maximum greater than minimum, and positive ticks. For categorical questions, set `numTicks`, `displayValueMin` and `displayValueMax` to zero and leave `answerUnit` empty. Labels use 1–64 printable ASCII characters with single interior spaces, must be unique ignoring ASCII case, and cannot use the reserved protocol names Invalid or Malformed (`Reserved protocol outcome label`). Their `keccak256(abi.encode(label))` values are strictly descending.',
				signals: '`QuestionCreated`',
			},
		],
	},
	{
		compiledAbiFingerprint: 'b5f0ea6cb3858a6d8262ad46a6d300ce21393a16f32229c283141bfe30771b68',
		name: 'Zoltar',
		purpose: 'Registers universe forks, charges the [fork haircut](./glossary.html#fork-haircut), and mints branch-specific [child REP](./glossary.html#child-rep).',
		readAbiFingerprint: '4d2bd40cc0b1cab13197c148121e27bd42d58c2df0afd49e0b083c8c6b9b63eb',
		readSurface:
			'Use `universes`, `forkThresholdDivisor`, `forkBurnDivisor`, `zoltarQuestionData`, `genesisReputationToken`, `childReputationTokenCount`, `getForkTime`, `getRepToken`, `getForkThresholdAttoRep`, `getUniverseTheoreticalSupplyAttoRep`, `getChildUniverseId`, `getDeployedChildUniverses`, `getMigrationRepBalanceAttoRep`, and `getChildMigrationRepAmountsAttoRep` to reconstruct universe and migration state. A universe’s `forkQuestionId` is the question it forked on and stays zero until it forks; the question that created a child universe is its parent’s `forkQuestionId`. Zoltar has no fork cooldown: a child universe can fork as soon as it exists, and `forkUniverse` reverts with `Unknown universe` for an ID with no REP token. Statoblast owner-choice and recapitalization deadlines are not Zoltar state. The child migration getter accepts an array of child universe IDs and returns cumulative amounts in the same order, with zero for unused IDs. Before the first genesis fork, theoretical supply follows the external REP token minus Zoltar burns. The external token’s gross theoretical supply must remain at least the cumulative Zoltar genesis burns and at most 11,000,000 REP (18 decimals). Outside that range, the supply getter and dependent genesis fork and burn calls revert, even if the net supply would fit. At the first genesis fork the net value is frozen; that fork freezes the child admission caps. Later external supply changes do not enlarge them. The fork threshold is the live universe theoretical supply divided by `forkThresholdDivisor`, rounded up, so every nonzero-supply universe has a positive fork cost. `UniverseInitialized` contains the genesis supply snapshot. Read the current supply from `getUniverseTheoreticalSupplyAttoRep` and discover children and their REP tokens through `DeployChild`. The [constructor](solidity/contracts/Zoltar.sol) enforces the genesis REP supply and divisor bounds. Genesis REP uses ordinary ERC-20 approvals because the configured mainnet genesis tokens, Augur V2’s REP Yes and REP No fork child tokens, do not implement ERC-2612 or ERC-3009. [Mainnet genesis tokens](../explanation/zoltar.html#mainnet-genesis-tokens) explains their supply growth and the low REP No fork threshold.',
		securityBoundary: 'Fork eligibility follows the onchain question and time checks. Interpreting an outcome requires [A-UNIQUE-ANSWER](./security-model.html#a-unique-answer). Assess threshold reachability with the [configuration check](./security-model.html#configuration-check).',
		readDeclarations: [
			{
				name: 'getForkTime',
			},
			{
				name: 'getRepToken',
			},
			{
				name: 'getForkThresholdAttoRep',
			},
			{
				name: 'getUniverseTheoreticalSupplyAttoRep',
			},
			{
				name: 'getChildUniverseId',
			},
			{
				name: 'getDeployedChildUniverses',
			},
			{
				name: 'getMigrationRepBalanceAttoRep',
			},
			{
				name: 'getChildMigrationRepAmountsAttoRep',
			},
		],
		readStorageDeclarations: [
			{
				name: 'universes',
			},
			{
				name: 'forkThresholdDivisor',
			},
			{
				name: 'forkBurnDivisor',
			},
			{
				name: 'zoltarQuestionData',
			},
			{
				name: 'genesisReputationToken',
			},
			{
				name: 'childReputationTokenCount',
			},
		],
		sourcePath: 'solidity/contracts/Zoltar.sol',
		interactions: [
			{
				call: '`forkUniverse(universeId, questionId, maximumThresholdAttoRep)`',
				caller: 'Any address able to fund the current fork threshold',
				effect: 'Records the fork, removes threshold REP from the parent universe, and credits the caller with the threshold minus the uncredited fork haircut.',
				declarations: [
					{
						name: 'forkUniverse',
					},
				],
				preconditions: 'Initialized and unforked universe; existing ended question; sufficient caller REP; the live fork threshold must not exceed the caller’s maximum. Genesis REP requires allowance; child REP is burned directly without allowance.',
				signals: 'The REP burn events (genesis REP `Transfer` to the burn address, or child REP `Transfer` and `Burn`), then `UniverseForked`',
			},
			{
				call: '`burnRep(universeId, amountAttoRep)`',
				caller: 'Any REP holder; the caller can burn only its own balance',
				effect: 'Permanently removes REP without creating migration credit; escalation settlement uses this to burn the [escalation haircut](./glossary.html#escalation-haircut) when its own fork has not already paid it.',
				declarations: [
					{
						name: 'burnRep',
					},
				],
				preconditions: 'Initialized universe; positive amount; sufficient caller REP and theoretical supply. Genesis REP requires allowance.',
				signals: 'The REP burn events (genesis REP `Transfer` to the burn address, or child REP `Transfer` and `Burn`), then `RepBurned`',
			},
			{
				call: '`ensureChild(universeId, outcomeIndex)`',
				caller: 'Anyone',
				effect: 'Returns the child universe ID, first deploying the deterministic child REP token and initializing the child universe if the child does not exist yet. An existing child is returned unchanged.',
				declarations: [
					{
						name: 'ensureChild',
					},
				],
				preconditions: 'For a missing child: parent forked and outcome well formed.',
				signals: '`ReputationTokenInitialized` and `DeployChild` only when the child is deployed',
			},
			{
				call: '`addRepToMigrationBalance(universeId, amountAttoRep)`',
				caller: 'Parent REP holder',
				effect: "Burns or sinks additional parent REP and increases the caller's reusable migration balance.",
				declarations: [
					{
						name: 'addRepToMigrationBalance',
					},
				],
				preconditions: 'Universe forked; sufficient caller REP. Genesis REP requires allowance; child REP is burned directly without allowance.',
				signals: 'The REP burn events (genesis REP `Transfer` to the burn address, or child REP `Transfer` and `Burn`), then `MigrationRepAdded`',
			},
			{
				call: '`splitMigrationRep(universeId, amountAttoRep, outcomeIndexes, preparationAttoRep)`',
				caller: 'Migration-balance or parent REP holder',
				effect:
					'When `preparationAttoRep` is positive, first adds it to migration credit as `addRepToMigrationBalance` does; then mints `amountAttoRep` of child REP into every selected branch, deploying missing children lazily. Both steps revert together on failure. Callers compute any preparation shortfall from cumulative child migration amounts, rather than current child token holdings.',
				declarations: [
					{
						name: 'splitMigrationRep',
					},
				],
				preconditions: "Universe forked; positive split amount; nonempty list of well-formed outcomes in any order; sufficient parent REP for the exact `preparationAttoRep` supplied (genesis REP requires allowance; child REP needs none); the cumulative amount per child must not exceed the caller's migration balance.",
				signals: 'The `addRepToMigrationBalance` signals when `preparationAttoRep` is positive; `ReputationTokenInitialized` and `DeployChild` when children are deployed; child REP `Transfer`, then `MigrationRepSplit`, per selected branch',
			},
		],
	},
	{
		compiledAbiFingerprint: '8760cd87bfea4683e3a9c720e71de5fb33bb14e1f4ae5cf56b5b4f8b94478406',
		name: 'ReputationToken',
		purpose: 'Implements universe-specific ERC-20 REP, ERC-2612 permits, and ERC-3009 transfers while enforcing the supply ceiling maintained by Zoltar.',
		readAbiFingerprint: '1cedbd5efbd60e56cb8f88586096eba913a58cbf7fc5d9908649ea4cc8a0658b',
		readSurface:
			'Use `getTotalTheoreticalSupply`, `zoltar`, `universeId`, and `repNumber` to identify the token and its supply ceiling; the standard ERC-20 reads `name`, `symbol`, `decimals`, `totalSupply`, `balanceOf`, and `allowance` for balances; and `nonces`, `DOMAIN_SEPARATOR`, and `authorizationState` to build and check ERC-2612 and ERC-3009 signatures.',
		readDeclarations: [
			{
				name: 'getTotalTheoreticalSupply',
			},
			{
				name: 'name',
				sourcePath: 'solidity/contracts/ERC20.sol',
			},
			{
				name: 'symbol',
				sourcePath: 'solidity/contracts/ERC20.sol',
			},
			{
				name: 'decimals',
				sourcePath: 'solidity/contracts/ERC20.sol',
			},
			{
				name: 'totalSupply',
				sourcePath: 'solidity/contracts/ERC20.sol',
			},
			{
				name: 'balanceOf',
				sourcePath: 'solidity/contracts/ERC20.sol',
			},
			{
				name: 'allowance',
				sourcePath: 'solidity/contracts/ERC20.sol',
			},
			{
				name: 'nonces',
				sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
			},
			{
				name: 'DOMAIN_SEPARATOR',
				sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
			},
			{
				name: 'authorizationState',
				sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
			},
		],
		readStorageDeclarations: [
			{
				name: 'zoltar',
			},
			{
				name: 'universeId',
			},
			{
				name: 'repNumber',
			},
		],
		sourcePath: 'solidity/contracts/ReputationToken.sol',
		interactions: [
			{
				call: '`initialize(universeId, totalTheoreticalSupplyAttoRep, repNumber)`',
				caller: '`Zoltar` only',
				effect: 'Atomically assigns the child universe, global display sequence, name, symbol, and theoretical-supply ceiling used to bound migration mints.',
				declarations: [
					{
						name: 'initialize',
					},
				],
				preconditions: 'Called once by Zoltar as part of child-universe creation, with a nonzero universe. Zoltar always supplies a nonzero REP number and a nonzero theoretical supply of at most 11 million REP.',
				signals: '`ReputationTokenInitialized`',
			},
			{
				call: '`mint(account, valueAttoRep)`',
				caller: '`Zoltar` only',
				effect: 'Mints branch REP to an account.',
				declarations: [
					{
						name: 'mint',
					},
				],
				preconditions: '`account` is nonzero. Zoltar enforces the theoretical supply bound by capping each migrator’s cumulative mints per child at their parent migration credit.',
				signals: 'ERC-20 `Transfer` from the zero address',
			},
			{
				call: '`burn(account, valueAttoRep)`',
				caller: '`Zoltar` only',
				effect: 'Burns account REP and reduces both actual and theoretical supply by the same amount.',
				declarations: [
					{
						name: 'burn',
					},
				],
				preconditions: '`account` is nonzero and has sufficient REP; theoretical supply covers the burn.',
				signals: '`Burn` and ERC-20 `Transfer`',
			},
			{
				call: '`transfer(to, value)`',
				caller: 'REP holder',
				effect: 'Moves REP from the caller without changing actual or theoretical supply.',
				declarations: [
					{
						name: 'transfer',
						sourcePath: 'solidity/contracts/ERC20.sol',
					},
				],
				preconditions: 'Destination is nonzero; caller has sufficient balance.',
				signals: '`Transfer`',
			},
			{
				call: '`approve(spender, value)`',
				caller: 'Any REP account setting its own allowance',
				effect: 'Replaces the named spender allowance without moving REP.',
				declarations: [
					{
						name: 'approve',
						sourcePath: 'solidity/contracts/ERC20.sol',
					},
				],
				preconditions: 'Spender is nonzero.',
				signals: '`Approval`',
			},
			{
				call: '`transferFrom(from, to, value)`',
				caller: 'A spender with sufficient allowance from `from`',
				effect: 'Moves REP from `from`; a finite allowance decreases by `value`, while an infinite allowance remains unchanged. Neither allowance path emits `Approval`.',
				declarations: [
					{
						name: 'transferFrom',
						sourcePath: 'solidity/contracts/ERC20.sol',
					},
				],
				preconditions: 'Source and destination are nonzero; source has sufficient balance; caller has sufficient allowance, including when caller equals source.',
				signals: '`Transfer` only',
			},
			{
				call: '`permit(owner, spender, value, deadline, v, r, s)`',
				caller: "Anyone presenting the owner's valid ERC-2612 signature",
				effect: "Sets the signed allowance and advances the owner's permit nonce.",
				declarations: [
					{
						name: 'permit',
						sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
					},
				],
				preconditions: 'Deadline has not passed; signature matches the current chain, token domain, owner, spender, value, and nonce.',
				signals: '`Approval`',
			},
			{
				call: '`transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)`',
				caller: "Anyone presenting the source's valid ERC-3009 signature",
				effect: 'Consumes the authorization nonce and transfers the exact signed amount to the signed recipient.',
				declarations: [
					{
						name: 'transferWithAuthorization',
						sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
					},
				],
				preconditions: 'The strict validity window is open; the nonce is unused; signature fields and source balance are valid.',
				signals: '`AuthorizationUsed` and `Transfer`',
			},
			{
				call: '`receiveWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)`',
				caller: "The signed recipient presenting the source's valid ERC-3009 signature",
				effect: 'Consumes the authorization nonce and transfers the exact signed amount to the caller-bound recipient.',
				declarations: [
					{
						name: 'receiveWithAuthorization',
						sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
					},
				],
				preconditions: 'Caller equals the signed recipient; the strict validity window is open; the nonce is unused; signature fields and source balance are valid.',
				signals: '`AuthorizationUsed` and `Transfer`',
			},
			{
				call: '`cancelAuthorization(authorizer, nonce, v, r, s)`',
				caller: "Anyone presenting the authorizer's valid ERC-3009 cancellation signature",
				effect: 'Marks the authorization nonce as consumed without transferring tokens.',
				declarations: [
					{
						name: 'cancelAuthorization',
						sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
					},
				],
				preconditions: 'The nonce is unused and the cancellation signature matches the authorizer.',
				signals: '`AuthorizationCanceled`',
			},
		],
	},
	{
		compiledAbiFingerprint: '4e4cc67c479f8bedea4d24bc2c7bd6cbe4437ce2819b10ea02b549839b0960fe',
		name: 'SecurityPoolFactory',
		moduleSections: [
			{
				title: 'Pool configuration and admission',
				paragraphs: [
					'Only the factory initializes a pool. It binds the ERC-20 collateral token, report stake floor, admission policy and economic settings, creates the settlement, reporter and fork modules, and activates the origin with its underwriter ledger and shared feed in the deployment transaction.',
					'The collateral token must report 6 to 18 decimals. `OriginConfig.securityMultiplierBps` sets the protocol backing requirement. `EconomicsConfig` fixes `annualFeeBps` (up to 10,000), `minimumPurchaseFeeRawCollateral`, positive `minimumCommitmentRawCollateral`, and `minimumOutcomeRate` (10¹⁵ to 10¹⁸). The purchase and resolution fee periods are in seconds, respectively 1–30 and 3–30 days. With a positive annual fee, `1e18 − minimumOutcomeRate` must exceed the fee on 1e18 over the resolution fee period plus one day; otherwise creation reverts.',
					'Anyone may register an eligible open question before the origin forks. `isQuestionAllowed` gates both registration and purchases, including purchases on registered questions. Policy denial or failure cannot block exits, claims or fork migration. A horizon policy admits questions within its closing window and retains registered questions. A fixed policy stores a nonempty, duplicate-free list with at most 64 entries per read. Other policies can implement the same interface.',
				],
			},
			{
				title: 'Module authority',
				paragraphs: [
					'The pool creates bound clones with independent storage. [SecurityPoolBoundClones](solidity/contracts/statoblast/libraries/SecurityPoolBoundClones.sol) reads each clone’s bindings from its runtime code. The implementation alone cannot act as the clone. The canonical question ledger is the one registered by the factory for the pool, universe and question. A matching implementation address alone does not establish that relationship.',
					'The [underwriter ledger](#provider-capital) holds provider REP and delegates lifecycle changes to `SecurityPoolUnderwriterOperationsDelegate` in the ledger’s storage. Direct mutation calls to the delegate revert. Auction installation runs in the ledger itself. Bid claims run through the delegate. Only the bound pool or fork coordinator can export or import positions.',
					'[Settlement](./contracts/questionledger.html#settlement-accounting) holds question collateral. Only canonical games can debit their own balances in `SecurityPoolReporterLedger`. A fork can charge admission only to its triggering question. Finalized reporter escrow stays in the source universe while live balances migrate once per branch.',
				],
			},
			{
				title: 'Provider capital',
				paragraphs: [
					'The [underwriter ledger](solidity/contracts/statoblast/securityPool/capital/SecurityPoolUnderwriterLedger.sol) records one primary position per participating owner, pool and universe. Check [isolated bids](./contracts/questionforker.html#auction-claims) separately for additional exposure. `deposit(amount)` adds REP to that position or to idle principal. `setCommitment(commitment)` specifies the entire commitment in raw collateral units. The call compares this total with the commitment at execution, so [a winning bid claimed first](../explanation/collateral-repair-auctions.html#claims-and-commitment-changes) can turn an intended raise into a queued reduction. A raise requires a fresh price, backing at the owner’s target and funded report coverage. `setCommitmentWithReport` can prove extra coverage with a fresh accepted report. Its price floor binds the owner until the next canonical price epoch.',
					'`setHealthTarget` and `depositAndSetHealthTarget` require a fresh price and sufficient backing to raise a live target. The target governs voluntary changes and takeover receipt. The protocol multiplier still determines liquidation eligibility.',
					'The read-only lens at `ledger.lens()` exposes pool totals and mint capacity through `poolState(ledger)`, and the position, credited income and reduction preview through `ownerState(ledger, owner)`. The ledger’s `totals()` and the lens’s `healthyCommitmentRawCollateral` measure backed commitment at the last accepted conservative price. They report zero healthy commitment before the first accepted price. Check `priceValid` separately for [operations requiring a fresh price](../explanation/statoblast.html#rep-price-validity). These reads do not checkpoint income. `ownerCollateral` excludes earnings and unclaimed auction lots.',
				],
			},
			{
				title: 'Reserve price',
				paragraphs: [
					'For the latest conservative price `P` in REP per unit of collateral, the lens reports `reservePrice` as the larger of `⌈5 × P / 3⌉` and the highest conservative price in the current and previous two-hour intervals. The calculation saturates at the largest `uint256`. Each recorded observation counts both the outgoing and incoming prices in the current interval. Intervals begin at multiples of 7,200 seconds since the Unix epoch. Only a new observation advances the intervals. Each child starts its own history at activation if its cached price is fresh, or with the next accepted price otherwise.',
					'With a fresh price, `healthyCommitmentForNewDemand` limits total demand after a purchase. The lens reports the larger of two amounts at the reserve price as `reserveActiveRawCollateral`. Both calculations treat negative results as zero.',
					'The first amount is [pool backing](#liquidation-bounds) (`reserveBackingRawCollateral`) minus the full reductions requested in both queues.',
					'For the second amount, add the retained targets of fully backed queued positions to active backing. Allow one raw collateral unit for rounding per other queued position. Apply the rounding deductions for active and queued positions together before flooring the result at zero.',
					'Fees, liquidation and forced repairs still use the ordinary price bounds.',
					'An owner can voluntarily increase commitment against REP already pledged to cover a shortfall at the reserve price. Only the increase that the pledge can back at that price helps close the gap. The usual authorization, health and report coverage checks still apply.',
				],
			},
			{
				title: 'Withdrawals and commitment reduction',
				paragraphs: [
					'`withdrawPrincipal(amount, recipient)` releases idle principal without a price check. Pledged withdrawals require an unforked position, a fresh price, healthy commitment covering demand and enough remaining REP at `ownerConservativePrice(owner)` to meet the owner’s target.',
					'A reduction through `setCommitment` may remove unbacked commitment immediately at a fresh price when the minimum and capacity allow. When measured backing falls short of demand, the price is stale or the deficit is below the minimum, the full reduction queues without a free cut. Zero requests a full exit. A nonzero residual and a queued reduction must each meet `minimumCommitmentRawCollateral`. A pending request cannot be changed or cancelled through this call.',
					'A voluntary reduction or pledged withdrawal that lowers backing at the [reserve price](#reserve-price) must leave enough at that price for demand and preserve queue priority. A change that leaves this backing intact can proceed during a reserve shortfall if it passes the ordinary checks.',
					'An explicit `tryExecuteReduction` first moves matured claims out of demand. Execution still requires a fresh price. The commitment index’s `previewReduction` gives earlier requests priority for their full amounts. Both total commitment and measured backing must still cover demand and earlier requests after the exit. A position in liquidation can complete a queued full exit only if its REP supports less than the minimum commitment and those checks pass. Anyone may call `tryExecuteReduction(positionId)` for a position. A successful call can leave the request pending if the price is stale or the request is not ready. Withdrawal also attempts the owner’s ready request. A partial exit keeps all principal behind the remaining commitment. A full exit releases it to the owner. Backing top-ups and fork imports preserve queue order. A takeover into a queued receiver moves its request to the tail.',
				],
			},
			{
				title: 'Liquidation bounds',
				paragraphs: [
					'At the latest conservative price, `healthyCommitment` counts fully backed commitments in full. For each other position it takes `⌊pledged attoREP × 10,000 / multiplier in basis points⌋`. For `n` such positions it sums those values, multiplies by 10¹⁸, divides by the price rounding down, then subtracts `n − 1` raw collateral units, with a floor of zero. This last deduction covers rounding each position separately. Each unclaimed auction lot counts separately for the deduction.',
					'For total commitment `T`, measured backing `B` and demand `D`, the cut allowance during a shortage is `⌊unsupported commitment × max(T − D, 0) / (T − B)⌋`. When backing covers demand, the allowance equals the full unsupported amount. The index recalculates the allowance from live balances at the latest repair price, rounding down separately for each position or unclaimed lot. No allowance reserves capacity.',
					'Anyone may call `settleFreeCut(id)` on an open ledger, even after price expiry. The caller pays gas and receives no reward. A missing or healthy position needs no repair. This call applies a cut and emits `UnbackedCommitmentRemoved` only if the cut restores full backing and leaves at least the minimum commitment. Both conditions apply per lot for unclaimed auction lots. An exact repair may be smaller than the minimum. Purchases, checkpoints and unrelated reductions do not settle cuts.',
					'The commitment index’s `liquidationTerms(id)` returns five values in order. They are the triggering liquidation price, the latest conservative repair price, the current cut allowance in raw collateral units, elapsed seconds including time after price expiry, and rewards already paid in attoREP. All five are zero outside liquidation.',
					'The ledger’s `liquidationStarted(id)` returns the later of the position’s trigger time and the last report that moved the pool from sufficient to insufficient backing for demand. It returns zero without an open auction. The index reads the two prices from the same history it searches for breaches and recoveries. Each report has its own timestamp, even if its prices match a previous report.',
					'The liquidation price divides the accepted price by one plus the dispute error and rounds down. The repair price divides it by one minus the error and rounds up. A shortfall at the repair price alone cannot start an auction. The position must fall below the liquidation threshold. A report that fully backs the position at the repair price ends the auction. Direct and sponsored deposits can restore the remainder even after partial transfers. They require a fresh price and full protocol backing at the higher of the repair price and `ownerConservativePrice(owner)`. Earlier transfers and rewards remain final.',
					'`takeOverRepairAuctionBid` applies the [bid claim rules](./contracts/questionforker.html#auction-claims) first. Both it and `takeOverWithBounds` quote a transfer at the latest repair price as if the eligible cut had already occurred. The cut may be smaller than the minimum commitment. The ledger trims it to leave at least the minimum before transfer. When backing covers demand, a minimum commitment that blocks the cut cannot by itself authorize a paid takeover.',
					'If the cut restores backing, a zero minimum reward permits removal alone and a positive minimum reverts the entire call. Owners may submit a free removal but cannot take over their own commitment. A funded transfer checks the price epoch, receiver target, source [reduction batch](./glossary.html#commitment-reduction) after the applied cut, receiver’s own REP and resulting position limits, and minimum reward. Only a [sponsored takeover](./open-oracle.html#sponsor-takeover) can omit the epoch.',
					'`takeOverBatch(legs)` accepts one to eight requests for existing position IDs. The caller is the receiver for every funded transfer. The ledger checkpoints fees once, then processes the requests in order. Each request carries its own commitment, minimum reward, maximum own REP and bounds. Exposure limits apply to the caller’s resulting position after that transfer, including earlier fills. A failed request reverts the whole transaction, including free cuts.',
					'The SDK’s `buildSecurityPoolCapitalTakeOverBatchRequest` encodes the calls. Simulate the complete batch before signing because earlier fills can change later allowances and rewards. For WETH pools the liquidator can combine two to eight direct takeovers using REP already in the ledger. It checks the pledged reward floors against one transaction gas budget and the configured minimum net reward. No projected fee income counts toward this batch threshold.',
					'Report funding limits [commitment growth](./open-oracle.html#shared-report-coverage). The ledger applies no report-based REP cap to an individual takeover or to the sum of rewards paid at one price.',
					'The live REP shortfall `S` is the additional REP needed at the latest repair price to back the remaining commitment minus the full allowance, before trimming the cut for the minimum. The calculation uses the remaining pledge `R`. Let `P` be rewards already paid in the current auction and `t = min(elapsed seconds, 7,200) / 7,200`.',
					'The available reward is the smaller of `max(0, ⌊(R + P) × t⌋ − P)` and `⌊2 × S × t⌋`. Prior payouts count against the pledge limit only. The live shortfall already reflects earlier repairs.',
					'For a funded transfer of `x` units of a full reward-inclusive repair of `F` units, the ledger multiplies both the available reward and the trimmed cut by `x / F`, rounding each down separately. A cut that meets a queued reduction target clears that request before the transfer. On full replacement the source keeps unused principal and all old earnings. An active receiver does not inherit a reduction request. A queued receiver must be in the source reduction batch. See [liquidations](../explanation/liquidations.html) for the transfer sequence.',
				],
			},
		],
		purpose: 'Deploys every security pool as a clone of one implementation with pinned shared module implementations, and deploys and registers their question ledgers and shared price feeds. No standalone deployment entry point exists.',
		readAbiFingerprint: '64e5d4a950590b681eca0eb17711ee70f861fefbea7279c8961a3dd724f662a0',
		readSurface:
			'Each question ledger derives its configured start bond as max(1 REP, universe theoretical REP supply / 10,000,000). The Escalation Game uses that amount [capped below the non-decision threshold](./contracts/escalationgame.html#required-support-threshold). `questionLedgerDeploymentCount` and strict `questionLedgerDeploymentsRange` enumerate canonical question ledgers. `isSecurityPool` is true only for a security pool this factory deployed, and every such pool is an EIP-1167 clone of `securityPoolImplementation`, which this factory\u2019s constructor deploys with the nine pinned module implementations. `securityPoolCount` and strict `securityPoolsRange` enumerate, in deployment order, the security pools this factory deployed; `deploySecurityPool` records each one. The factory holds the only registry of question ledgers: `getQuestionLedger(securityPool, questionId, universeId)` returns a security pool\u2019s canonical ledger of a question in a universe, or zero, and `securityPoolOf` returns the security pool of a canonical ledger and zero for any other address. `sharedPriceFeeds` is indexed by security pool and universe; each feed is a clone of `sharedPriceFeedImplementation`. Every question ledger is a CREATE2 clone of `questionLedgerImplementation`, which this factory\u2019s constructor deploys, salted with `keccak256(abi.encode(securityPool, questionId, universeId))`; a question\u2019s share token is salted with `keccak256(abi.encode(securityPool, questionId))`. `maximumReportCollateral` exposes the largest collateral report floor whose escalation halt fits the oracle amount domain. `maximumReportPriorityFeeAttoEthPerGas` returns the shared price feed implementation\u2019s `maximumReportPriorityFeeAttoEthPerGas`, the ceiling a security pool\u2019s `initialize` uses to reject an over-cap priority fee before setup. `zoltar` identifies the protocol root.',
		readDeclarations: [
			{ name: 'maximumReportCollateral' },
			{ name: 'maximumReportPriorityFeeAttoEthPerGas' },
			{
				name: 'questionLedgerDeploymentCount',
			},
			{
				name: 'questionLedgerDeploymentsRange',
			},
			{
				name: 'securityPoolCount',
			},
			{
				name: 'securityPoolsRange',
			},
			{
				name: 'getQuestionLedger',
			},
		],
		readStorageDeclarations: [
			{
				name: 'securityPoolOf',
			},
			{
				name: 'isSecurityPool',
			},
			{
				name: 'securityPoolImplementation',
			},
			{
				name: 'sharedPriceFeeds',
			},
			{
				name: 'sharedPriceFeedImplementation',
			},
			{
				name: 'questionLedgerImplementation',
			},
			{
				name: 'zoltar',
			},
		],
		sourcePath: 'solidity/contracts/statoblast/factories/SecurityPoolFactory.sol',
		interactions: [
			{
				call: '`deploySecurityPool(configuration)`',
				caller: 'Anyone',
				effect:
					'Deploys a `SecurityPool` as an EIP-1167 clone of `securityPoolImplementation` that binds `configuration`, records it in `isSecurityPool` and the security pool registry, calls the security pool\u2019s `initialize`, and returns its address. `initialize` validates the configuration and creates the pool\u2019s modules as EIP-1167 clones of the pinned implementations, so the pool is fully set up when this call returns. The deployment uses CREATE2 with a salt derived from the caller and the number of security pools that caller has deployed, so the address depends on its creator and no other deployment can occupy it. `configuration` is the ABI encoding of the origin configuration, admission policy and economics, in that order: the only values the creator chooses.',
				declarations: [
					{
						name: 'deploySecurityPool',
					},
				],
				preconditions: `\`configuration\` is exactly ${SECURITY_POOL_BINDING_WORDS} words (\`Security pool configuration length invalid\`). The security pool’s \`initialize\` checks apply and revert the deployment.`,
				signals: '`SecurityPoolDeployed` with the security pool and the caller, then `SharedPriceFeedRegistered` for the origin universe’s feed, which the pool’s `initialize` creates through `ensurePriceFeed`.',
			},
			{
				call: '`ensurePriceFeed(securityPool, universeId)`',
				caller: 'The security pool itself for any universe; anyone else for a universe the pool\u2019s fork coordinator knows',
				effect:
					'Creates the security pool\u2019s shared feed for the universe as an EIP-1167 clone of `sharedPriceFeedImplementation` bound to the pool, the universe and its REP token, or returns the existing one. The pool calls this for its origin universe during `initialize` and for each fork child when the branch activates; anyone may create a preparing branch\u2019s feed early. The feed address and bindings depend only on the pool and the universe, so the caller changes nothing.',
				declarations: [
					{
						name: 'ensurePriceFeed',
					},
				],
				preconditions: 'The security pool satisfies `isSecurityPool` (`Security pool is not canonical`). A caller other than the pool needs the pool\u2019s fork coordinator to know the universe (`Unknown security pool universe`). The universe\u2019s REP token exists (`REP token missing`).',
				signals: 'Returns the canonical feed address. A newly deployed feed emits `SharedPriceFeedRegistered`.',
			},
			{
				call: '`deploySecurityPoolQuestionLedger(universeId, questionId)`',
				caller: 'A security pool this factory deployed, within its own caller-address namespace',
				effect:
					'Creates a separate origin ledger clone and share token in the caller namespace, referencing the canonical namespace/universe shared REP/collateral feed, initializes the ledger, records it in the registry and `securityPoolOf`, and makes it the share token\u2019s canonical ledger for the universe, all in the same call. Security pool admission calls this from the security pool contract, after its immutable admission policy allows the question; the admission policy owns any question time-window restriction.',
				declarations: [
					{
						name: 'deploySecurityPoolQuestionLedger',
					},
				],
				preconditions:
					'The caller satisfies `isSecurityPool` (`Security pool is not canonical`). The question exists (`Question does not exist`), has not ended, has exactly the outcomes `Yes` and `No`, and the universe escalation threshold exceeds the initial escalation deposit; the caller has no ledger of this question in the universe yet (`Question ledger already deployed`). The factory reads the security multiplier and priority fee from the calling pool, their only home; the canonical pool guarantees an unforked origin universe and that universe\u2019s REP token, so the factory does not recheck them. The namespace is derived from msg.sender and cannot be supplied on behalf of another security pool.',
				signals: '`DeployQuestionLedger`',
			},
			{
				call: '`deployChildQuestionLedger(parent, universeId)`',
				caller: '`QuestionForker` only (`Only question forker`)',
				effect:
					'Creates and initializes a canonical child question ledger clone with the parent\u2019s security pool, question and share token, the pool\u2019s security multiplier and its branch feed, creating that feed if no one has yet, records it in the registry and `securityPoolOf`, and makes it the share token\u2019s canonical ledger for the universe.',
				declarations: [
					{
						name: 'deployChildQuestionLedger',
					},
				],
				preconditions: 'Parent is a canonical question ledger (`Parent pool is not canonical`); the security pool has no ledger of the question in the target universe yet (`Question ledger already deployed`); the ledger initialization succeeds.',
				signals: 'In emitted order: `SharedPriceFeedRegistered` when the branch feed is newly deployed, then `DeployQuestionLedger`.',
			},
		],
	},
]
