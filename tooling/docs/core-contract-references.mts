import { SECURITY_POOL_BINDING_WORDS } from '@zoltar/statoblast-shared/statoblast/securityPool'

import type { ContractReference } from './contract-reference-metadata.mts'
export const coreContractReferences: ContractReference[] = [
	{
		compiledAbiFingerprint: '1f8e41114a47b0f809afe414811e78974f531b1f0d879b64caa2a26f5b86c6d4',
		name: 'ZoltarQuestionData',
		purpose: 'Registers immutable, content-addressed questions and maps constant-sum outcome weights to uint256 answers.',
		readAbiFingerprint: '57f5170cb9b54a79f5c0e2e42e6a8909ec1199fe1f0cacf6554eb50f13b089dc',
		readSurface:
			'Use `getQuestionId` before submission. Use `getQuestionCount` and `getQuestions` to page through IDs. Read one record with `questions` or pass an array to `getQuestionsByIds` for one result per ID, in input order, including duplicates. Each result contains `exists`, the creation timestamp `createdAt`, the ordinary `outcomeCount` and the `QuestionData` record in `question`. An unknown ID returns `exists = false` with zero or empty fields at that index. Other results are unaffected. Use `questionCreatedTimestamp` for the creation time or `getQuestionEndDate` to read just the end time. The `QuestionData` tuple uses uint48 for both times and uint256 for numTicks. Read `getQuestionShape` for the ordinary outcome count N, tick count T, inclusive maximum answer and display-range flag. For an unknown question, `maxAnswer` returns zero and the shape, end date, label, answer and encoding functions revert. For a registered question, `isMalformedAnswerOption` rejects answers above C(T + N − 1, N − 1) by returning true. Each integer from 1 through that bound identifies one split. Zero assigns all ticks to Invalid. `encodeAnswer` accepts weights summing to T, with Invalid first (zero or T), followed by ordinary outcomes in stored order. `getOutcomeLabel` and `getOutcomeWeight` use index zero for Invalid and indices 1 through N for ordinary outcomes. For multiple labels, batch indexed reads or use the ordered labels emitted in `QuestionCreated`. With one tick, the answer is the winning index. Weight lookups use direct arithmetic for up to three labels or up to two ticks. Other splits can require several steps, so decode full distributions off-chain. For a scalar, the answer is the Upper weight plus one. `getScalarValue` returns a signed 18-decimal value rounded down and reverts for Invalid, malformed answers and questions without a display range. Clients format units and can show the tick index when rounding would give distinct answers the same label.',
		readDeclarations: [
			{ name: 'getQuestionsByIds' },
			{ name: 'getQuestionShape' },
			{ name: 'encodeAnswer' },
			{ name: 'getOutcomeLabel' },
			{ name: 'getOutcomeWeight' },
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
				name: 'isMalformedAnswerOption',
			},
			{
				name: 'getScalarValue',
			},
		],
		readStorageDeclarations: [
			{ name: 'maxAnswer' },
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
				effect: 'Stores the question at its deterministic content hash, records the creation timestamp, appends it to discovery order, and stores all ordinary outcome labels.',
				declarations: [
					{
						name: 'createQuestion',
					},
				],
				preconditions:
					'Question ID not already created; end time is on or after start time. Set `numTicks` above zero. The maximum answer must fit uint256. Supply at least two labels. A scalar uses exactly `Lower`, `Upper` in that order and requires the display maximum to exceed the minimum. Its tick limit is 2²⁵⁶ − 2 because both endpoints and Invalid need distinct answers. For other questions, set `displayValueMin` and `displayValueMax` to zero and leave `answerUnit` empty. Labels use 1–64 printable ASCII characters with single interior spaces, must be unique ignoring ASCII case, and cannot use the reserved protocol names Invalid or Malformed (`Reserved protocol outcome label`). Outside the scalar template, sort labels by strictly descending `keccak256` of the lowercase ASCII bytes, including interior spaces and without ABI padding. Preserve the original spelling when computing the question ID.',
				signals: '`QuestionCreated`',
			},
		],
	},
	{
		compiledAbiFingerprint: '4dd3516ee66e7255bc78b7f96fca94ade6f7930f71a1a1c8fae7cfe91254196b',
		name: 'Zoltar',
		purpose: 'Registers universe forks, charges the [fork haircut](./glossary.html#fork-haircut), and mints branch-specific [child REP](./glossary.html#child-rep).',
		readAbiFingerprint: 'd490afe7c8d31bade7f1cd0074e5e389d1d9145aa806f65063de620e89850d59',
		readSurface:
			'For an unforked universe with positive supply, `previewFork` quotes the threshold, permanent haircut, initiator credit and fixed supply cap for each child. Check question timing and wallet funding separately. For a valid answer after a fork, `previewMigration(migrator, universeId, answer)` returns the child ID, REP address (zero until deployment), cumulative amount minted and remaining credit before preparation. `getSupplyAccounting` reports raw ERC-20 supply, theoretical supply, aggregate migration credit, permanent burns including the fork haircut, the haircut itself and the child supply cap. Genesis transfers to the burn address leave raw token supply unchanged. Credit counts each conversion once regardless of how many children receive REP. The cap and haircut are zero before the fork. Use `universes`, `forkThresholdDivisor`, `forkBurnDivisor`, `zoltarQuestionData`, `genesisReputationToken`, `childReputationTokenCount`, `getForkTime`, `getRepToken`, `getForkThresholdAttoRep`, `getUniverseTheoreticalSupplyAttoRep`, `getChildUniverseId`, `getDeployedChildUniverses`, `getMigrationRepBalanceAttoRep`, and `getChildMigrationRepAmountsAttoRep` to reconstruct universe and migration state. `getDeployedChildUniverses` returns the child IDs and their universe records in deployment order. Read the parent answer from each record’s `forkingOutcomeIndex`. A universe’s `forkQuestionId` is the question it forked on and stays zero until it forks; the question that created a child universe is its parent’s `forkQuestionId`. A child universe can fork as soon as it exists. For an undeployed universe, `getRepToken` returns the zero address. For that same ID, `getForkTime`, `getForkThresholdAttoRep`, `getUniverseTheoreticalSupplyAttoRep`, `getDeployedChildUniverses` and `forkUniverse` revert with `Unknown universe`. Statoblast owner-choice and recapitalization deadlines are not Zoltar state. The child migration getter accepts an array of child universe IDs and returns cumulative amounts in the same order, with zero for unused IDs. Before the first genesis fork, theoretical supply follows the external REP token minus Zoltar burns. The external token’s gross theoretical supply must remain at least the cumulative Zoltar genesis burns and at most 11,000,000 REP (18 decimals). Outside that range, the supply getter and dependent genesis fork and burn calls revert, even if the net supply would fit. At the first genesis fork the net value is frozen; that fork freezes the child admission caps. Later external supply changes do not enlarge them. The fork threshold is the live universe theoretical supply divided by `forkThresholdDivisor`, rounded up, so every nonzero-supply universe has a positive fork cost. `UniverseInitialized` contains the genesis supply snapshot. Read the current supply from `getUniverseTheoreticalSupplyAttoRep` and discover children and their REP tokens through `DeployChild`. The [constructor](solidity/contracts/Zoltar.sol) enforces the genesis REP supply and divisor bounds. Genesis REP uses ordinary ERC-20 approvals because the configured mainnet genesis tokens, Augur V2’s REP Yes and REP No fork child tokens, do not implement ERC-2612 or ERC-3009. [Mainnet genesis tokens](../explanation/zoltar.html#mainnet-genesis-tokens) explains their supply growth and the low REP No fork threshold.',
		securityBoundary: 'Fork eligibility follows the onchain question and time checks. Interpreting an outcome requires [A-UNIQUE-ANSWER](./security-model.html#a-unique-answer). Assess threshold reachability with the [configuration check](./security-model.html#configuration-check).',
		readDeclarations: [
			{ name: 'previewFork' },
			{ name: 'previewMigration' },
			{ name: 'getSupplyAccounting' },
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
				effect: 'Returns the child universe ID. On first use, deploys the deterministic REP token and initializes the child universe.',
				declarations: [
					{
						name: 'ensureChild',
					},
				],
				preconditions: 'Creating a child requires a forked parent and a well-formed outcome. Zoltar reuses an existing child by its derived ID.',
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
				call: '`migrateRep(universeId, preparationAttoRep, targets)`',
				caller: 'Migration-balance or parent REP holder',
				effect: 'Converts the optional preparation amount to reusable credit once, then mints each target’s own amount into its child. Missing children deploy on demand. A failure rolls back the entire batch, including preparation.',
				declarations: [{ name: 'migrateRep' }],
				preconditions: 'Forked universe. Supply a nonempty array of `(answer, amountAttoRep)` pairs with strictly increasing valid answers and positive amounts. Each amount must fit that child’s remaining credit plus preparation. Fund preparation with parent REP and approve Zoltar for genesis REP.',
				signals: 'Optional `MigrationRepAdded`, then `ReputationTokenInitialized` and `DeployChild` for new children and a child REP `Transfer` and `MigrationRepSplit` for each target',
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
				preconditions:
					"Universe forked; positive split amount; nonempty list of well-formed outcomes in strictly increasing order; sufficient parent REP for the exact `preparationAttoRep` supplied (genesis REP requires allowance; child REP needs none); the cumulative amount per child must not exceed the caller's migration balance.",
				signals: 'The `addRepToMigrationBalance` signals when `preparationAttoRep` is positive; `ReputationTokenInitialized` and `DeployChild` when children are deployed; child REP `Transfer`, then `MigrationRepSplit`, per selected branch',
			},
		],
	},
	{
		compiledAbiFingerprint: '812b85224ee097a62e08bc4f8d05e567b5c9812ff6e19fc266319e0e45e0a440',
		name: 'ReputationToken',
		purpose: 'Implements universe-specific ERC-20 REP, ERC-2612 permits, and ERC-3009 transfers while enforcing the supply ceiling maintained by Zoltar.',
		readAbiFingerprint: '61b89df4fb81c7faff5bc51f04593d33d577925e23cfdf22c44b3cd9b3e1cf5d',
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
		compiledAbiFingerprint: '6d0305d7ef2bbc660bff0871c4af48ac71d0436c88501971b761252a20a5876d',
		name: 'SecurityPoolFactory',
		moduleSections: [
			{
				title: 'Pool configuration and admission',
				paragraphs: [
					'Only the factory initializes a pool. It binds the ERC-20 collateral token, report stake floor, admission policy and economic settings, creates the settlement, reporter and fork modules, and activates the origin with its underwriter ledger and shared feed in the deployment transaction.',
					'The collateral token must report 6 to 18 decimals. `OriginConfig.securityMultiplierBps` sets the protocol backing requirement and must be at least [13,000 (1.3×)](../explanation/collateral-repair-auctions.html#false-choice-pays). `EconomicsConfig` fixes `annualFeeBps` (up to 10,000), `minimumPurchaseFeeRawCollateral`, positive `minimumCommitmentRawCollateral`, and `minimumOutcomeRate` (10¹⁵ to 10¹⁸). The purchase and resolution fee periods are in seconds, respectively 1–30 and 3–30 days. With a positive annual fee, `1e18 − minimumOutcomeRate` must exceed the fee on 1e18 over the resolution fee period plus one day; otherwise creation reverts.',
					'Anyone may register an eligible open question before the origin forks. `isQuestionAllowed` gates both registration and purchases, including purchases on registered questions. Policy denial or failure cannot block exits, claims or fork migration. A horizon policy admits questions within its closing window and retains registered questions. A fixed policy stores a nonempty, duplicate-free list with at most 64 entries per read. Other policies can implement the same interface.',
				],
			},
			{
				title: 'Module authority',
				paragraphs: [
					'The pool creates bound clones with independent storage. [SecurityPoolBoundClones](solidity/contracts/statoblast/libraries/SecurityPoolBoundClones.sol) reads each clone’s bindings from its runtime code. The implementation alone cannot act as the clone. The canonical question ledger is the one registered by the factory for the pool, universe and question. A matching implementation address alone does not establish that relationship.',
					'The [underwriter ledger](#provider-capital) holds provider REP and delegates lifecycle changes to `SecurityPoolUnderwriterOperationsDelegate` in the ledger’s storage. Direct mutation calls to the delegate revert. Auction installation runs in the ledger itself. Bid claims run through the delegate. Only the bound pool or fork coordinator can export or import positions.',
					'[Settlement](./contracts/questionledger.html#settlement-accounting) holds question collateral. Only canonical games can debit their own balances in `SecurityPoolReporterLedger`. A fork can charge admission only to its triggering question. Finalized reporter escrow stays in the source universe while live balances migrate once per branch.',
					'Both `SecurityPoolForkCoordinator.fixedQuestionFinalAfter` and `SecurityPoolReporterLedger.question` require a question registered in the pool’s origin universe. Both are available there immediately. For a child universe, the deadline lookup becomes available when the pool prepares the branch and the reporter lookup when it starts the branch. Neither requires a deployed child question ledger. A registered question can have an empty reporter record or a zero deadline when no outcome is fixed.',
				],
			},
			{
				title: 'Provider capital',
				paragraphs: [
					'The [underwriter ledger](solidity/contracts/statoblast/securityPool/capital/SecurityPoolUnderwriterLedger.sol) records one primary position per participating owner, pool and universe. Check [isolated bids](./contracts/questionforker.html#auction-claims) separately for additional exposure. `deposit(amount)` adds REP to that position or to idle principal. `setCommitment(commitment)` specifies the entire commitment in raw collateral units. The call compares this total with the commitment at execution, so [a winning bid claimed first](../explanation/collateral-repair-auctions.html#claims-and-commitment-changes) can turn an intended raise into a queued reduction. A raise requires a fresh price, backing at the owner’s target and funded report coverage.',
					'`setHealthTarget` and `depositAndSetHealthTarget` require a fresh price and sufficient backing to raise a live target. The target governs voluntary changes and takeover receipt. The protocol multiplier still determines liquidation eligibility.',
					'The read-only lens at `ledger.lens()` exposes pool totals and mint capacity through `poolState(ledger)`, and the position, credited income and reduction preview through `ownerState(ledger, owner)`. The ledger’s `totals()` and the lens’s `healthyCommitmentRawCollateral` measure backed commitment at the last accepted conservative price. They report zero healthy commitment before the first accepted price. Check `priceValid` separately for [operations requiring a fresh price](../explanation/statoblast.html#rep-price-validity). These reads do not checkpoint income. `ownerCollateral` excludes earnings and unclaimed auction lots.',
					'When a fork branch activates, its [leftover REP](./glossary.html#leftover-rep) joins the positions of the owners who chose it, and the ledger emits `LeftoverRepShared(amountAttoRep, chosenCommitment)` if there is any. A position with commitment k of the chosen commitment K receives `L × k / K` of the leftover L, in whole steps of the [REP grid](./contracts/questionforker.html#repair-auctions). Rounding moves less than one step per level of the commitment tree between positions, and never adds REP. Less than one step of L stays in the ledger and backs nobody. There is nothing to collect and no event per owner: `ownerState`, `ownerCollateral` and the commitment index’s `accountOf` include each share at once, and so do `totals()`, healthy commitment, takeovers and later forks. Winning auction lots get no share.',
					'After such sharing, the index sums healthy commitment with price limits that can lie slightly below the exact limit of a position. The gap comes from rounding only, and a larger minimum commitment makes it smaller. Takeovers, reductions and voluntary changes use the exact limit. A conservative price inside that gap can count that position’s commitment as slightly more or less backed than it is.',
				],
			},
			{
				title: 'Purchase capacity',
				paragraphs: [
					'`healthyCommitmentForNewDemand` limits total demand after a purchase. The ledger reads it at the buffered price, which is the last accepted conservative price divided by 0.8 and rounded up, including after expiry. This keeps the [safety buffer](../explanation/liquidations.html#safety-buffer). The result is [pool backing](#liquidation-bounds) at that price minus the full reductions requested in the queue, with a floor of zero.',
				],
			},
			{
				title: 'Withdrawals and commitment reduction',
				paragraphs: [
					'`withdrawPrincipal(amount, recipient)` releases idle principal without a price check. Pledged withdrawals require an unforked position, a fresh price, healthy commitment covering demand and enough remaining REP at `conservativePrice()` to meet the owner’s target. The remaining REP must also cover the owner’s whole commitment at the [buffered price](#purchase-capacity). Otherwise the call reverts with `Withdrawal uses safety buffer`.',
					'A reduction through `setCommitment` first removes unbacked commitment, even after price expiry, under the [free cut rules](#liquidation-bounds). It never cuts below the requested commitment. When measured backing falls short of demand there is no free cut. Any rest joins the queue and executes at once if it is ready. Zero requests a full exit. A nonzero remaining commitment must meet `minimumCommitmentRawCollateral`. A pending request cannot be changed or cancelled through this call.',
					'`tryExecuteReduction` first moves [matured claims](./contracts/questionledger.html#mature-claims) out of demand, as a withdrawal before a fork does. Execution still requires a fresh price. The commitment index’s `previewReduction` gives earlier requests priority for their full amounts. After the exit, backing at the buffered price must still cover demand and earlier requests. `previewReduction` takes the conservative price and applies the buffer itself. Its `healthyCommitment` and `spareCommitment` are measured at the buffered price, unlike `totals()`. Liquidation does not block a reduction that passes those checks. A partial exit that leaves the position short does not end its liquidation. Anyone may call `tryExecuteReduction(positionId)` for a position. A successful call can leave the request pending if the price is stale or the request is not ready. Withdrawal also attempts the owner’s ready request. A partial exit keeps all principal behind the remaining commitment. A full exit releases it to the owner. Backing top-ups and fork imports preserve queue order.',
				],
			},
			{
				title: 'Liquidation bounds',
				paragraphs: [
					'At the latest conservative price, `healthyCommitment` counts fully backed commitments in full. For each other position it takes `⌊pledged attoREP × 10,000 / multiplier in basis points⌋`. For `n` such positions it sums those values, multiplies by 10¹⁸, divides by the price rounding down, then subtracts `n − 1` raw collateral units, with a floor of zero. This last deduction covers rounding each position separately. Each unclaimed auction lot counts separately for the deduction.',
					'For total commitment `T`, measured backing `B` and demand `D`, the cut allowance during a shortage is `⌊unsupported commitment × max(T − D, 0) / (T − B)⌋`. When backing covers demand, the allowance equals the full unsupported amount. The index recalculates the allowance from live balances at the latest repair price, rounding down separately for each position or unclaimed lot. No allowance reserves capacity.',
					'Only the position’s owner may call `settleFreeCut(id)`, on an open ledger and even after price expiry. Other callers get `Only the owner can cut commitment`. The call changes a position only if its REP falls short at the repair price and backing covers demand. It then cuts the commitment to the supported amount, but never below the pool minimum, and emits `UnbackedCommitmentRemoved`. A position whose REP backs at least the minimum leaves liquidation. A position that backs less stays short at the minimum commitment. A single cut may be smaller than the minimum. Unclaimed auction lots must be claimed first. Purchases, checkpoints and unrelated reductions do not settle cuts.',
					'The commitment index’s `liquidationTerms(id)` returns nine values in order. They are the triggering liquidation price, the latest conservative repair price, the current cut allowance in raw collateral units, elapsed seconds including time after price expiry, REP paid out since the report that started the clock in attoREP, the sponsor of the report that started the clock, the most this position can still pay that reporter in attoREP, the number of the report to pass as `liquidationEpoch` and the time from which the clock counts. All nine are zero outside liquidation.',
					'The ledger’s `liquidationStarted(id)` returns the same time as the last of these values, or zero without an open auction. The index keeps the last 32 accepted reports. The feed’s constructor requires 30 settlement times to cover the two hours in which the reward grows. When a start still applies after its own report is gone, `liquidationTerms` gives the liquidation price of the oldest kept report. The clock then counts from the later of that report and the start of the shortage’s clock.',
					'The liquidation price divides the accepted price by one plus the dispute error and rounds down. The repair price divides it by one minus the error and rounds up. A shortfall at the repair price alone cannot start an auction. The position must fall below the liquidation threshold. A report that fully backs the position at the repair price ends the auction. Direct and sponsored deposits can restore the remainder even after partial transfers. During liquidation, a deposit ends the auction only if it gives full protocol backing at the repair price. A smaller deposit keeps the clock and earlier payouts. It lowers the shortfall and counts towards the pledge limit on the maximum payout and the reporter fee. Both cases use the last accepted price even after it expires. Earlier transfers and rewards remain final.',
					'`takeOverRepairAuctionBid` applies the [bid claim rules](./contracts/questionforker.html#auction-claims) first. Both it and `takeOverWithBounds` quote a transfer at the latest repair price as if the eligible cut had already occurred. The cut may be smaller than the minimum commitment. The ledger trims it to leave at least the minimum before transfer. When backing covers demand, both calls revert with `Backing already covers demand`.',
					'The bounds’ `liquidationEpoch` names the report that started the liquidation. The position must be short at that report’s liquidation price. It must not be short at the report just before it, unless that was the latest report when the position was created or last left fully backed by a change, or the last report that fully backed it at the repair price. Otherwise the call reverts with `Adverse observation missing`. This keeps a taker from naming a later report of the same shortage to collect its own reporter fee. A deposit or reduction that leaves a liquidating position short does not change which reports qualify. A report that fully backs the position rules out every earlier start. The first paid transfer fixes the start. Until a change or a report leaves the position fully backed, later takeovers use it whatever `liquidationEpoch` they name. Zero names the latest report, for a takeover attached to the report that starts the liquidation. A start fixed by a paid transfer applies while every report since the position’s last change is kept, because a report that is gone could have backed the position fully. Any other start applies while its own report is kept. After that, the same naming rule applies to the kept reports, and a named report that is no longer kept stands for the first of them that qualifies. Unless a later report created a new pool shortage, the sponsor of the start earns any reporter fee. If no kept report qualifies, the liquidation lapses until a new report starts one.',
					'Owners cannot take over their own commitment. A transfer checks the price epoch, receiver target, resulting position limits and minimum reward. A receiver with a [queued reduction](./glossary.html#commitment-reduction) gets `Receiver reduction pending`. A receiver in liquidation can take over only if its resulting position is fully backed at its health target. The receiver pledges its free REP up to `maximumOwnAttoRep`, and any excess stays free. Only a [sponsored takeover](./open-oracle.html#sponsor-takeover) can omit the epoch.',
					'`takeOverBatch(legs)` accepts one to eight requests for existing position IDs. The caller is the receiver for every transfer. The ledger checkpoints fees once, then processes the requests in order. Each request carries its own commitment, minimum reward, maximum own REP and bounds. Exposure limits apply to the caller’s resulting position after that transfer, including earlier fills. A failed request reverts the whole transaction.',
					'The SDK’s `buildSecurityPoolCapitalTakeOverBatchRequest` encodes the calls. Simulate the complete batch before signing because earlier fills can change later allowances and rewards. For WETH pools the liquidator can combine two to eight direct takeovers using REP already in the ledger. It checks the pledged reward floors against one transaction gas budget and the configured minimum net reward. No projected fee income counts toward this batch threshold.',
					'Report funding limits [commitment growth](./open-oracle.html#shared-report-coverage). The ledger applies no report-based REP cap to an individual takeover or to the sum of rewards paid at one price.',
					'The live REP shortfall `S` is the additional REP needed at the latest repair price to back the remaining commitment minus the full allowance, before trimming the cut for the minimum. The shortfall counts the whole remaining pledge. Let `R` be that pledge. Let `P` be the rewards and reporter fees paid since the report that started the clock, `e = min(elapsed seconds, 7,200) / 7,200`, and `f = 0.02` while the position can still pay the reporter or zero otherwise. Then `t = min(1, e + f)`.',
					'The clock counts from the later of the report that started the liquidation and the start of the shortage’s clock. A report that finds demand above backing starts the shortage’s clock if it is the pool’s first report or if backing at the previous repair price covers current demand. Moving the shortage’s clock does not change the report that started it, so payout totals and the reporter stay the same.',
					'Later reports in the same shortage update `shortageAge`, counted up to 7,200 seconds, and `pausedAge`, the age of shortage that a lower price removed. Demand and positions are those at acceptance. `G₁` is demand minus backing at the new repair price, and `G₀` the same at the previous one. `Gₘ` is the same at the highest repair price accepted since the shortage started and before this report, and at least `G₀`. While the previous repair price is the highest since the shortage started, `Gₘ` equals `G₀` and `pausedAge` has no effect.',
					'If the new repair price is higher than the previous one, `shortageAge` becomes `⌊(G₀ × shortageAge + (min(G₁, Gₘ) − G₀) × pausedAge) / G₁⌋`.',
					'If it is lower, `shortageAge` stays unchanged. If `Gₘ` also exceeds `G₁`, `pausedAge` becomes `⌊((G₀ − G₁) × shortageAge + (Gₘ − G₀) × pausedAge) / (Gₘ − G₁)⌋`.',
					'The available payout `A` is the smaller of `max(0, ⌊(R + P) × t⌋ − P)` and `⌊2 × S × t⌋`. Let `B` be the report’s remaining budget and `Q` the reporter fees this position has paid. The position can still pay `M = min(B, max(0, ⌊(R + P) × 0.02⌋ − Q))`, so the reporter fee is `F = min(M, ⌊A × f / t⌋)`. The total payout is `min(A, ⌊A × e / t⌋ + F)`. The receiver gets the payout minus the fee. When `t` is zero, nothing is paid. Prior payouts count against the pledge limit only. The live shortfall already reflects earlier repairs.',
					'A report earns a fee budget only if the pool’s backing at the report’s conservative repair price does not cover demand. The budget is one tenth of the feed’s `minimumToken1ReportRawCollateral()` at acceptance, converted to REP at the accepted price. It covers every position whose clock that report started. The report’s sponsor is the reporter, even after a dispute. The fee becomes the reporter’s free REP and emits `ReporterFeePaid(sourceId, reporter, amountAttoRep)`. If the reporter is the receiver, the fee is part of `takeoverRewardAttoRep` and stays pledged. If the reporter owns the source position, no fee applies.',
					'For a funded transfer of `x` units of a full payout-inclusive repair of `N` units, the ledger multiplies the payout, the reporter fee and the trimmed cut by `x / N`, rounding each down separately. If the cut and transfer together leave the source at or below its queued target, its request is complete. On full replacement the source keeps unused principal and all old earnings. A source with a queued reduction can be taken over like any other. Its request does not pass to the receiver. See [liquidations](../explanation/liquidations.html) for the transfer sequence.',
				],
			},
		],
		purpose: 'Deploys every security pool as a clone of one implementation with pinned shared module implementations, and deploys and registers their question ledgers and shared price feeds. No standalone deployment entry point exists.',
		readAbiFingerprint: 'dea6bfd96e48838511ff849309df4afceb9d302b6663b1042cc115b7c8289e12',
		readSurface:
			'Each question ledger derives its configured start bond as max(1 REP, universe [theoretical REP supply](./glossary.html#theoretical-rep-supply) / 10,000,000). The Escalation Game uses that amount [capped below the non-decision threshold](./contracts/escalationgame.html#required-support-threshold). `questionLedgerDeploymentCount` and strict `questionLedgerDeploymentsRange` enumerate canonical question ledgers. `isSecurityPool` is true only for a security pool this factory deployed, and every such pool is an EIP-1167 clone of `securityPoolImplementation`, which this factory\u2019s constructor deploys with the nine pinned module implementations. `securityPoolCount` and strict `securityPoolsRange` enumerate, in deployment order, the security pools this factory deployed; `deploySecurityPool` records each one. The factory holds the only registry of question ledgers: `getQuestionLedger(securityPool, questionId, universeId)` returns a security pool\u2019s canonical ledger of a question in a universe, or zero, and `securityPoolOf` returns the security pool of a canonical ledger and zero for any other address. `sharedPriceFeeds` is indexed by security pool and universe; each feed is a clone of `sharedPriceFeedImplementation`. Every question ledger is a CREATE2 clone of `questionLedgerImplementation`, which this factory\u2019s constructor deploys, salted with `keccak256(abi.encode(securityPool, questionId, universeId))`; a question\u2019s share token is salted with `keccak256(abi.encode(securityPool, questionId))`. `maximumReportCollateral` exposes the largest collateral report floor whose escalation halt fits the oracle amount domain. `maximumReportPriorityFeeAttoEthPerGas` returns the shared price feed implementation\u2019s `maximumReportPriorityFeeAttoEthPerGas`, the ceiling a security pool\u2019s `initialize` uses to reject an over-cap priority fee before setup. `zoltar` identifies the protocol root.',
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
				preconditions: `\`configuration\` is exactly ${SECURITY_POOL_BINDING_WORDS} words (\`Security pool configuration length invalid\`). The origin universe must have at least 100 REP of [theoretical supply](./glossary.html#theoretical-rep-supply). The security pool’s \`initialize\` checks apply and revert the deployment.`,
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
					'The origin universe must still have at least 100 REP of theoretical supply. The caller satisfies `isSecurityPool` (`Security pool is not canonical`). The question exists (`Question does not exist`), has not ended, has exactly one tick and the outcomes `Yes` and `No`, and the universe escalation threshold exceeds the initial escalation deposit; the caller has no ledger of this question in the universe yet (`Question ledger already deployed`). The factory reads the security multiplier and priority fee from the calling pool, their only home; the canonical pool guarantees an unforked origin universe and that universe\u2019s REP token, so the factory does not recheck them. The namespace is derived from msg.sender and cannot be supplied on behalf of another security pool.',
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
