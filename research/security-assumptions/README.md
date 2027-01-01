# Statoblast security assumptions

The 66 entries have three roles. Fundamental assumptions support durable accounting. Conditional assumptions depend on the service promised. Modeling choices describe how an analysis predicts decisions or values outcomes.

[Fundamental assumptions (8)](#fundamental-assumptions) · [Conditional assumptions (41)](#conditional-assumptions) · [Modeling choices (17)](#modeling-choices)

This grouping is not a proof of minimality. A narrower claim may need fewer premises, and a verified fact can replace an assumption.

The [Lean register](Statoblast/Register.lean) defines the 66 inputs in the `Statoblast.Register` namespace. Imported models may use earlier names or narrower definitions. From this directory, run `lake build` and then `lake env lean Audit.lean` to check the [signatures and theorem dependencies](Audit.lean).

## Protocol and trading invariants

The [protocol catalog](../../docs/reference/invariants.html) and [trading catalog](../../docs/reference/trading/invariants.html) give each property a scope, an example of a violation and links to the Lean predicate and executable evidence. The 66 inputs above describe the environment or the decision model. An invariant is a claim to establish under the applicable inputs. A failure example is hypothetical unless the cited test says otherwise.

The following results explain which checks can share a proof and which require independent evidence.

| Model | What follows | What still needs evidence |
|---|---|---|
| [Zoltar](Statoblast/Invariants/Zoltar.lean) | Child issuance, outstanding balances and burns determine unused mint capacity. The initial state and each modeled mint, transfer and burn preserve the supply equations. | Headroom alone permits inconsistent holder balances. The global mint cap must also follow from migration accounting. A deterministic ID alone cannot establish A-NAMES. |
| [Collateral custody](Statoblast/Invariants/Accounting.lean) | An arbitrary sequence of the listed custody movements preserves an opening surplus. Successive purchases using the same capacity cannot spend it twice. | The balances must cover all distinct claims exactly once. Solvency and correct demand are independent. In the model, 10 held against 7 active and 3 frozen is solvent even if demand is incorrectly 10. Correct demand of 7 alone permits custody of only 9. |
| [Capital](Statoblast/Invariants/Capital.lean) | A new consumption preserves uniqueness exactly when the key was absent. Updates to one branch preserve other branches when their records are disjoint. | The implementation must assign the correct keys, including the original units behind partial claims, and separate sibling assets from shared state. |
| [Auctions and reports](Statoblast/Invariants/Auction.lean) | If all pledged REP chooses, only rounding dust stays behind. Capped bids mean the REP for sale always covers the winning lots. The fixed award and per-lot rate determine claim payouts. Rounding a lot’s REP to the bid grid loses less than 1% when more than one lot is offered. | REP that never chose can leave more cash locked. A new fee award changes the claim-order comparison. A single lot can lose more than 1%. |
| [Records](Statoblast/Invariants/Records.lean) | Maturity deltas commute and cancel modulo 2²⁵⁶. Applying a replacement suffix to the common checkpoint agrees with replay from the beginning. | The event decoder, canonical ordering, duplicate removal and completeness of the projected fields need separate checks. |
| [Trading](Statoblast/Invariants/Trading.lean) | Quote bounds imply reserve-product preservation. Liquidity rounding bounds imply backing per LP token. | Router custody also depends on the token’s transfer and approval behavior. A quote alone cannot prove delivery. |

The audit checks every named predicate and prints the axioms used by supporting theorems. A definition can specify a requirement without a preservation proof. Model results quantify over the arguments and hypotheses in their signatures. A complete Solidity verification would also have to relate deployed storage and every relevant call, including callbacks and reverts, to those arguments and transitions.

## Topic index

The 15 families group related evidence across the three roles. Each identifier appears once here. A proof can reuse an input across guarantees. The four refinements below specify the scope of existing claims. They do not impose four new requirements on every market.

| Family | Entries |
|---|---|
| Execution | A-BINDINGS, A-EXECUTION, A-FINALITY |
| Rights | A-NAMES, A-AUTHORITY, A-NONCE |
| Custody | A-EFFECTS, A-DELTA, A-RECEIPTS, A-BUFFER |
| Asset access | A-DELIVERY, A-RECEIVER, A-ADMISSION, A-REFUND |
| Execution windows | A-CLOCK, A-SKEW, A-BLOCKSPACE, A-INCLUSION, A-CONFIRM, A-TRAFFIC |
| Action and reliance | A-READS, A-RUN, A-REVISION, A-SUBMISSION, A-DISPATCH, A-LINK |
| Joint feasibility | A-RESOURCES, A-ACCESS, A-BUNDLES, A-CONTINUATIONS |
| Meaning and evidence | A-REFERENCE, A-EVIDENCE, A-COMPUTE |
| Information and beliefs | A-SIGNALS, A-BELIEFS, A-INFOSET, A-LIKELIHOODS |
| Control and agreement | A-CONTROL, A-FAULTS, A-PACT, A-CONSENT |
| Voluntary conduct | A-VALUES, A-PERCEPTION, A-RESPONSE, A-BARGAIN, A-MONEY, A-PAR, A-EXPECTATION |
| Economic exposure | A-COSTS, A-CONTRACTS, A-EXPOSURE, A-RECOVERY, A-HORIZON |
| Trading and demand | A-ORDERS, A-FILL, A-QUOTE, A-DRIFT, A-NEEDS, A-PEERS, A-POPULATION, A-CONTINUITY |
| Price correction | A-SENSOR, A-ALERT, A-SLOT, A-TRANSPORT |
| Supply interpretation | A-RETIREMENT |

## What the five guarantees require

- **Accounting** covers all actions, regardless of incentives. A checked transition must preserve the right holder, backing and single use of each entitlement. The [sequential model](Statoblast/Sequential.lean) separates this invariant from voluntary behavior.
- **Liveness** requires a nonempty path for each offered service and completion on every admitted continuation of a triggered job. A policy can depend only on available observations. A fixed strategy suffices for a binding commitment. For discretionary service, every supported revision, tie, delay and omission must be covered.
- **Truth** compares each effective answer to an independent reference. The existence of a truthful equilibrium leaves open whether a second equilibrium permits a lie. A model covering every equilibrium must include the information and alternatives available when each participant acts.
- **Economic security** compares complete feasible changes against a specified honest baseline. With individual vetoes, one test excludes every harmful package that makes all members weakly better off and one strictly better off. The [strategy model](Statoblast/Strategy.lean) includes randomized agreements and distinguishes profitable deviations from predictions of actual behavior.
- **Fork recovery** requires the correct lineage to activate with the promised amount by the deadline. The [repeated fork model](Statoblast/RepeatedForks.lean) calculates the opening cash needed for fixed allocations and proceeds. It counts a branch’s own share of pledged REP, which is the least it carries. A new sealed snapshot is needed when fees, purchases, repairs or redemptions intervene. The final receipt must follow the same entitlement, including transfers and protected ancestor claims.

### What changes the result?

A provider earns 1 for accepting work and pays 2 to deliver it. At delivery the initial payment is sunk. With exact best responses and no other costs or benefits, every permissible choice delivers exactly when a collectible delivery bonus exceeds 2. At equality the provider may decline. The theorem `Sequential.deliveryThreshold` uses hypothetical payoffs.

Information can change the decision to investigate. With rewards of 14 for truth and 8 for a wrong answer, perfect evidence costing 2 yields 12. An uninformed guess at equal odds yields 11. A free clue accurate 75% of the time makes guessing worth 12.5. A response bound based on the prior alone misses this change. A shared likelihood model is optional when direct comparisons cover all relevant continuations.

If a branch needs a lot value of 6 to offer a service, has independent value 4 and earns 1 per customer, four customers can sustain it once active. If all prefer truth when both branches operate but will buy from either available branch, the false branch alone can attract all four. This example assumes independently funded customers and that availability depends only on the threshold. Neither a fixed price premium nor exclusive adoption follows from the contracts.

### Genesis REP supply

The [Lean model](Statoblast/GenesisSupply.lean) uses the genesis branch of REPv2. Its reference supply is REPv2 outstanding plus legacy balances outside addresses 0 and 1. This is a token accounting definition. It makes no claim that every holder can vote, migrate or sell.

- `ledger_valid` proves that legacy issuance equals the sum of the three balance groups after any modeled sequence of mints, burns and transfers from an empty ledger. The model groups ordinary holders together and allows more transitions than a particular caller can make.
- `gross_exact` proves that the getter’s checked addition and two subtractions produce the reference supply when the intermediate sum fits in 256 bits. `migration` proves that moving an ordinary holder’s legacy balance to address 1 and minting the same amount of REPv2 preserves this total. Other burns and transfers to excluded addresses can change it.
- `recorded` uses a successful read within Zoltar’s cap and sufficient supply for the counted burns. In `supply_exact`, A-RETIREMENT connects those burns to actual retirement for an economic comparison. Computing the threshold on the recorded numbers alone needs no claim about recirculation.

At Ethereum block **26,641,723**, REPv2 reported a zero parent universe and the legacy proxy below. The proxy’s controller resolved the key `ReputationToken` to the implementation below. Each runtime matched the on-chain bytes in its Sourcify record. The compiler matches exclude metadata differences.

| Mainnet contract and source record | Runtime Keccak-256 at that block |
|---|---|
| [REPv2 `0x221657776846890989a759ba2973e427dff5c9bb`](https://sourcify.dev/server/v2/contract/1/0x221657776846890989a759ba2973e427dff5c9bb?fields=all) | `0xa75cc1804fa75f619fa67eee93ddf254251f9690bd78af4a2f59e6bf6a195331` |
| [Legacy proxy `0x1985365e9f78359a9b6ad760e32412f4a445e862`](https://sourcify.dev/server/v2/contract/1/0x1985365e9f78359a9b6ad760e32412f4a445e862?fields=all) | `0xbd6265efae3b0b6cf14f65dc57a477eda80d8641dd31a7964f3d54f72c7ce4cf` |
| [Legacy implementation `0x6c114b96b7a0e679c2594e3884f11526797e43d1`](https://sourcify.dev/server/v2/contract/1/0x6c114b96b7a0e679c2594e3884f11526797e43d1?fields=all) | `0x8f52fbc2dec7a2ac071715c208466485cdda3aae190aadb9f9292c53ff8b39ed` |
| [Controller `0xb3337164e91b9f05c87c7662c7ac684e8e0ff3e7`](https://sourcify.dev/server/v2/contract/1/0xb3337164e91b9f05c87c7662c7ac684e8e0ff3e7?fields=all) | `0xdafc87e48ae61022b05ea88e3ed6dd271cd96b2f9d6089e670ddff8f12c40329` |

The [block](https://etherscan.io/block/26641723) check used raw storage independently of the getter. REPv2 slot 0 held its supply. Legacy proxy slot 3 held issuance. For each excluded address, the balance slot was the Keccak-256 hash of the ABI-encoded address and mapping slot 4. In attoREP, `2,699,915,805,936,058,714,696,546 + 11,000,000,000,000,000,000,000,000 − 9,099,347,416,536,160,753,909,262 − 6,062,264,508,956,429,190,113 = 4,594,506,124,890,941,531,597,171`. This matched `getTotalTheoreticalSupply()` and is checked in `mainnet_sample`.

This snapshot checks one deployment at one block. The Lean proof covers the ledger model. Applying it over time requires A-BINDINGS for the token, dependency addresses and proxy resolution, A-EXECUTION, and evidence that each deployed state transition implements the modeled accounting. A machine-checked proof from EVM bytecode to these transitions remains open. A different token or a different definition of eligible supply needs its own justification.

### When one input replaces another

[Transfer proofs](Statoblast/ReleaseInputs.lean) derive A-RECEIPTS from A-DELIVERY for the same transfer and booked amount, or from a passed two-sided check with A-DELTA. An unchecked credit without delivery evidence still needs its own justification. A-RECEIVER drops out for an address without code at the call. A-REFUND drops out when the payment exactly funds the bounty. The [preference proof](Statoblast/Register.lean) derives A-MONEY from A-PAR on the same wealth range. Strict preference alone still allows diminishing returns.

### Contract boundaries

- [Genesis migration](../../solidity/contracts/Zoltar.sol) uses gross supply captured at the fork. Prior counted burns plus all further required burns, including competing conversions, must fit that baseline. A zero remaining balance and a reverting subtraction are different cases.
- The [repair auction](../../solidity/contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol) reads no price. Its lots, bid cap and clearing depend only on the recorded choices, REP, commitments, collateral and bids. It sells REP only when the branch is short of collateral and at least one grid step of REP is for sale.
- [Child activation](../../solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) finalizes any open repair auction, which approves [collateral custody](../../solidity/contracts/statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol) even for zero raised collateral. If the token refuses the burn address, an auction surplus stays in the auction and the branch still activates. [Report recovery](../../solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol) excludes collateral with transfer hooks. A feed has at most one pending report. Sponsor credit remains internal until withdrawn or spent through a supported path.
- [Collateral custody](../../solidity/contracts/statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol) moves parent cash without an external transfer. Only auction cash enters from outside on child creation. Remaining source cash and the historical sealed balance must not be counted twice. No call adds cash for existing claims or pays out cash that no branch carried.
- [Winning-share redemption](../../solidity/contracts/statoblast/questions/QuestionLedger.sol) burns the caller’s full winning balance and pays the caller. The minimum checks gross token payout. A separate net floor needs evidence of external costs and actual delivery.

## Interpretation

Fix the release, dependencies, chain, market, question terms, eligible users, lineage, assets, valuation dates, clock units, deadlines, acceptable failure probability and promised service **before** observing outcomes. In the strict version an absent, conflicting or late required answer fails. Invalid is an answer if the independent rules say so. A payment must reach the right beneficiary. Completed redemptions use net book value, which can reflect impairment. A promise of full principal or restored backing adds an explicit floor. Exclusive adoption only matters when the job requires it.

Rows describe inputs over every relevant history, including unsuccessful attempts, alternative plans and joint use of resources. Only external uncertainties go in the ranges. Known balances, contract constants, guards, rounding, auction clearing, validity and response thresholds are calculations. Checking a fact in one block establishes it for that block. Relying on it in later blocks requires separate evidence. For a range [l,u], the asserted fact is l(x) ≤ actual(x) ≤ u(x) for each applicable x. Ranges, masks and allowed sets must be specified independently of the result. Unmeasured values remain unknown.

The last column gives a failure case for a route that uses the premise and a way to narrow or replace it. A failure case establishes relevance for that route. It does not prove that the premise is necessary for every possible design.

## Fundamental assumptions

The baseline is durable accounting for a specified deployment. It covers authorized changes to distinct claims, checked collateral movements and backing between calls, even when participants act against their own interests. A transfer may revert without breaking this guarantee.

### Chain, identity and authorization

The chain must execute the identified code. Proving that the code enforces the protocol’s invariants remains a separate obligation.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-BINDINGS | Throughout the period covered by the security analysis, the blockchain, contract addresses, deployed code, configuration and versions of external dependencies match those specified in the analysis. | An external token changes its behavior during the period. If its code and configuration cannot change, checking them once can suffice. |
| A-EXECUTION | Each transaction included in a block produces the result the Ethereum Virtual Machine specifies for the state just before execution. This includes transactions that revert. | An invalid state transition changes ownership. Agreement is needed only for the parts of the result the guarantee uses. Whether the code is correct is a separate question. |
| A-FINALITY | Every record the analysis treats as irreversible matches the record on the chain the network ultimately accepts. | A recorded payment disappears. Only the fields the application relies on must persist. |
| A-NAMES | Whenever two items need separate records, the system uses different identifiers to store them. | Two child universes share an identifier. If the encoding gives every input a distinct identifier, only the possibility of a hash collision may remain. |
| A-AUTHORITY | An external verifier accepts a request only if the person or account it names authorized that exact request, including where it applies, the recipient, amount and expiry. | A verifier accepts a different recipient from the one authorized. The assumption covers external verification and control of the signing key. Internal access checks are code. |

### Collateral accounting

An ERC-20 interface alone cannot establish what moved. The baseline uses measured changes and limits on external effects. Successful payment and credits without a balance check require additional conditions.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-DELTA | For each transfer the protocol checks, the reported decrease in the sender’s balance and increase in the recipient’s balance match the actual changes. | A token reports the requested change without delivering it. Constant balance offsets that cancel are harmless for this comparison. |
| A-BUFFER | At each step, the proven surplus of assets over obligations plus any external gains or debt reductions covers any external losses or new debt. | A token reduces backing by 3 when only 2 units are spare. Losses up to the proven surplus are harmless for this comparison. |
| A-EFFECTS | External calls return only the data and cause only the changes and further calls that the analysis allows. | An extra action changes rights between two observations. Admit arbitrary behavior where the code proof covers it. |

## Conditional assumptions

Each group applies when a claim depends on the named operation or outcome. A claim about truthful resolution needs an independent answer. A claim about timely payment also needs a funded transaction, a willing or obligated sender and delivery to the beneficiary.

### Asset supply, permissions and delivery

The required conditions vary with the asset, recipient and call. For example, an exact bounty payment needs no excess refund.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-RETIREMENT | Units counted as retired remain out of circulation for the stated period. | Sink balances return to circulation. Bound the recoverable fraction instead. |
| A-NONCE | An external verifier accepts a single-use authorization at most once within the scope for which it was issued. | The same external permit is consumed twice. Omit for paths with no such component or a proved internal single-use rule. |
| A-DELIVERY | For each supported transfer of a positive amount, sufficient funds and valid authorization result in the specified amounts leaving the sender and reaching the recipient. | A frozen recipient blocks redemption. Omit for safety on accepted transfers alone. |
| A-RECEIPTS | When the protocol records a transfer without checking both balances, the recipient receives the amount recorded. | An external adapter credits ten and delivers nine. A verified transfer check or a separately funded buffer may suffice. |
| A-RECEIVER | For each required mint or transfer, the receiving contract accepts the ERC-1155 notification with the data sent to it. | A buyer accepts a batch but rejects a later single migration. Omit for a recipient without code. |
| A-REFUND | When a funded bounty requires a refund, the recipient can accept the excess native currency. | A recipient rejects excess funds. Exact funding eliminates that callback. |
| A-ADMISSION | The external policy approves each required registration or purchase at the time of the check. | A permitted registration is followed by a denied purchase. Restrict the offer to admitted requests at the actual check. |

These conditions are asset-specific. No named settlement token is required. An ERC-20 interface alone cannot establish exact delivery, economic purchasing power or availability. All raw units and any cross-asset conversion must be explicit.

### Time and transaction progress

For each transaction, the submission and inclusion windows must refer to the same call. A committed operator can supply A-SUBMISSION directly. For a voluntary sender, a decision to act together with A-DISPATCH can establish it. Inclusion alone allows a revert.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-READS | By the decision deadline, the decision maker receives the required records exactly as they appear on the chain the network accepts. | A service reads an outdated balance. Restrict to actual fields and decision times or model the error explicitly. |
| A-CLOCK | Block timestamps never move backward. Within the steps specified by the analysis, a timestamp reaches or passes the required time. | The chain stops before the market opens. An eventual opening needs no fixed deadline. |
| A-SKEW | When the transaction can occur, the block timestamp is no further ahead of or behind real time than the analysis allows. | A block timestamp skips past a deadline. An opportunity established directly in chain time needs no conversion to real time. |
| A-CONFIRM | Once a block includes a transaction, the transaction reaches the required level of confirmation within the allowed time. | A correct record becomes reliable too late. Omit the bound for an eventual guarantee. |
| A-BLOCKSPACE | The transaction has enough gas to finish the required work, including callbacks. The block’s base fee does not exceed the limit for that attempt. | A transaction runs out of gas. One compatible attempt in time may suffice. |
| A-SUBMISSION | An operator who has committed to send a funded transaction submits that specific transaction within the agreed time window. | All operators wait. A voluntary-choice proof plus dispatch can replace the commitment. |
| A-DISPATCH | If a participant decides to submit a transaction, that exact transaction is sent within the specified time window. | A decision is never transmitted. A signed automated submission path can discharge this fact. |
| A-INCLUSION | For a transaction sent on time, the chain the network accepts includes it between submission and the last eligible time, inclusive. | A call is censored until expiry. An independently established timely arrival can replace submission and inclusion together. |
| A-RUN | The external program finishes processing the specified data by the deadline, regardless of which answer it produces. | The program does not finish in time. Omit for a ledger-only guarantee. |
| A-TRAFFIC | The analysis assigns each competing external action a positive weight. In each specified interval, the total weight of those actions stays within the stated limit. | Repeated new disputes or forks exhaust a deadline. Prove a bound internally or analyze all interleavings if possible. |

These conditions apply to the **same** eligible task and caller. A progressing clock can skip a window. Separate time budgets are needed for observation, choice, evidence processing, queueing, finality and downstream action. The code defines pool time, pauses, carry and equality at cutoffs.

### Evidence and fork selection

The question terms define truth independently of reports. Even when the answer is unique, a challenger needs evidence, access to REP and time to act. A-LINK only applies when a downstream party has committed to a rule for using the answer.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-REFERENCE | For each question covered, the question’s terms determine exactly one acceptable answer for each possible set of facts, independently of what participants report. | Two interpretations require different payments. A set of acceptable outputs works for a weaker service. |
| A-EVIDENCE | By the last moment a decision can affect the result, the available evidence distinguishes any two situations that require different answers. | Opposite facts appear identical. Allow abstention or a bounded error rate, or obtain another signal. |
| A-COMPUTE | The specified method can process every relevant input within its budget. Its accuracy needs a separate proof. | The proof can be assembled only after closing. A precomputed witness can replace expensive processing. The method’s correctness is separate. |
| A-LINK | When a party commits to act on a verified public record, it follows the agreed rule even when the record is missing or contains conflicting answers. | A party privately corrects its own payment while a customer sees another answer. Explicitly include those alternatives instead. |

### Does the truthful universe need a majority?

No majority of users, REP or underwriting commitments is assumed. The question terms determine the correct answer (A-REFERENCE). A service that promises a truthful answer must show that the application actually uses that answer by its deadline. A promise of payment also requires proof that the beneficiary receives the amount due. A lying universe can remain active and valuable.

[Zoltar](../../solidity/contracts/Zoltar.sol) lets the same migration credit mint REP in several children. Those balances do not count exclusive votes. The [pool coordinator](../../solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) gives each branch at least its share of parent cash by pledged REP, rounded down. When other owners abstain, a branch can carry more, up to a limit set by the commitment that came along. Cash no branch carries stays locked. If an application follows a majority rule, that rule belongs in its own decision model.

In the [Lean example `minorityRecovery`](Audit.lean), an application chooses only the truthful answer. That branch has 4 of 10 commitment units and 800 of 4,000 REP units. It carries 2 cash units and reaches its target of 10 with demand for eight auction lots. Without bids it stays at 2. This example checks cash at activation. It does not establish that bidders will participate or that a user receives payment.

### Feasible actions and funding

A controller can act through several addresses. A joint plan must be feasible for all members at the same time. Available balances and dated cash flows can sometimes establish A-RESOURCES directly.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-CONTROL | The analysis correctly identifies who controls each account, right, financial position and delegated decision. | Two nominal competitors answer to one controller. Range over all compatible control assignments if identity is uncertain. |
| A-ACCESS | At each decision, the participant can take every action the analysis counts on. The analysis also includes every action actually available to that participant. | A challenger cannot submit, or an unmodeled private alternative pays better. A proof that excludes harmful choices only needs to cover all possible actions. |
| A-CONTINUATIONS | After each attempted action, the model includes every possible external response, including silence, delay and failure. | A missed deadline disappears from the analysis because the model only includes successful calls. An exact transition model can establish coverage directly. |
| A-RESOURCES | Whenever payments are due, each participant controlling funds has enough of each asset available to meet all obligations due together under the plan. | A later refund is counted against an earlier debit. Prove from starting balances and admissible flows where possible. |
| A-BUNDLES | All parts of a guaranteed plan can execute together. The model includes every combination that can actually occur. | Two orders each require the same indivisible lot. Either can fill alone, but both cannot fill together. A proof that only excludes harmful combinations needs just the upper bound. |
| A-PACT | The parties can enforce every agreement the analysis relies on. The analysis also covers all agreements they can actually make, including side payments and veto rights. | A side payment assumed available cannot be enforced, or an excluded arrangement is possible. Enumerate weaker and stronger menus separately. |
| A-CONSENT | At each decision, the analysis correctly identifies who can accept, reject or withdraw from each agreement. | Members can veto a payment after a draw that the model treats as binding before the draw. An enforceable commitment can remove later decisions. |

### Prices and correction

A quote describes one trade. A claim about selling an entire portfolio needs evidence that the orders can execute together. A claim about spendable proceeds also needs actual receipts.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-QUOTE | At the time in question, an independent market offers the stated price for the exact asset, universe, quantity and direction of trade. | No buyer will pay the quoted price for the required quantity. A guarantee in token units alone may need no price comparison. |
| A-DRIFT | For the same quantity and direction of trade, the price available when the quote is used differs from the original quote by at most the stated amount. | An accurate quote becomes obsolete. Observe at use or reprice every relevant scenario. |
| A-SENSOR | In every scenario covered, the observer’s price measurement differs from the independent reference price by no more than the stated error. | A common bad source prevents detection. Replace with independent data or a weaker probabilistic claim. |
| A-ALERT | The designated monitor initiates the proposed correction for each discrepancy that meets the specified trigger. | An accurate observer does nothing. Derive action from incentives and dispatch if possible. |
| A-SLOT | Once the observer has prepared the proposed correction, there is an opportunity to include that observer’s transaction in a block before the dispute deadline. | A quiet round masks the absence of a possible correction. A sufficiently strong scheduling proof can supply the slot. |
| A-TRANSPORT | Once submitted, the correction is included at the time identified for that observer and proposal, unless a verified earlier replacement has already taken effect. | The correction arrives too late. A general inclusion guarantee can suffice if it covers the same transaction, timing and replacement rules. |
| A-ORDERS | Orders the analysis relies on can execute together. The model covers all amounts that could trade given order size, priority, funding, price changes during execution and competing offers. | Several trades rely on the same liquidity. A firm simultaneous bundle can replace a full book model. |
| A-FILL | Every committed external trade counted as a source of funds settles on the agreed terms by its deadline in each scenario covered. | A promised sale fails to supply funds for the next action. Use prefunded inventory or explicitly model failed execution. |

A quote, a possible transaction, a received asset and a profitable trade are four distinct things. The OpenOracle path additionally uses clock, block, asset, resource and behavioral inputs. Internal acceptance and dispute arithmetic remain implementation obligations. For other price mechanisms replace the correction route with its actual external dependencies.

### Economic bounds

These bounds concern actual costs, collectible payments and retained rights. A claim that a deviation loses money can use them without predicting whether anyone will try it.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-COSTS | The cost of each plan stays within the stated range, including effort, delays, financing, missed alternatives and failed attempts. | Skipping investigation saves more than accuracy earns. Use a one-sided incremental bound where sufficient. |
| A-CONTRACTS | The net amount each participant can collect under outside agreements stays within the stated range after missed payments and any compensation for losses. | An audit reward is unpaid or a wrong output also qualifies. Exclude unfunded payments from lower bounds. |
| A-RECOVERY | After each plan, the combined value of the rights and obligations that remain across all branches and their descendants, including options to act later, stays within the stated range. | A holder can sell rights on another branch. Include their value even when that branch gives the wrong answer. |
| A-EXPOSURE | The total gain or loss outside the protocol stays within the stated range after combining simultaneous positions, hedges, amounts recoverable from others and losses passed on to them. | Several benefits share one cost. A certified limit on collectible joint benefits suffices without knowing every private contract. |
| A-HORIZON | The present value of all gains and losses after the forecast ends stays within the stated range. | Later revenue or liabilities overturn a present margin. No later estimate is needed if all rights and obligations have ended. |

Use one partition of consequences. For example, a hedge included under exposure cannot be counted again under contracts. A sale replaces the asset being sold. Costs borne by a coalition member can be offset by other members’ receipts. At-par conversion does not establish common beliefs, the ability to transfer or neutrality to arbitrary risk without a compatible model for aggregating states.

## Modeling choices

These entries specify how an analysis represents information, behavior, value or future demand. The choice is whether to use that model. Its behavioral claims and numerical bounds still need independent evidence. None of these choices is needed to check the arithmetic of an executed transfer.

### Information and strategic behavior

A policy defined entirely by observations satisfies A-INFOSET by construction. A-BARGAIN describes the result of settled negotiations. It cannot establish that the parties will reach agreement by a deadline.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-INFOSET | A participant makes the same choice whenever the information available to them is identical, including private messages and the results of any random draws. | A calculation gives the actor future knowledge. Enforce this by constructing policies on observations. |
| A-SIGNALS | The specified probabilities or possible combinations of observations cover missing reports, measurement errors and failures that share a cause. | Trusted-looking sources fail together. A worst-case proof can include every coupling. |
| A-LIKELIHOODS | For each possible situation, participants correctly estimate the chance of each signal they could receive in that situation. They may disagree about how likely the situation itself is. | A provider expects an audit to detect half of all errors when it detects only a quarter. Direct bounds on each participant’s comparisons can replace a shared signal model. |
| A-BELIEFS | At each decision, the probabilities a participant assigns to what follows each choice stay within the stated limits. The participant rules out events that contradict the information already available. | A provider expects an unlikely error to be impossible. Pointwise dominance can remove dependence on particular probabilities. |
| A-FAULTS | One of the patterns allowed by the analysis covers everyone who may ignore the assumed decision rules across all tasks and times. | All potential correctors can ignore incentives together. A proof robust to arbitrary choices needs no restriction for those actors. |
| A-REVISION | Each participant who must reconsider a decision does so within the stated interval, using information no older than the allowed limit. | A favorable equilibrium is reached after irreversible payment. Use a known exact schedule or a finite application window. |
| A-RESPONSE | Each time a participant is free to choose or revise a decision, the chosen action is available and its perceived value is within the allowed margin of the best available choice. Ties are allowed. | A participant passes on a strictly better opportunity. Fixed enforced behavior or an explicit error-probability guarantee are alternatives. |
| A-BARGAIN | At the deadline, no outstanding offer would leave every member at least as well off and at least one member better off, as judged by the members themselves. | A mutually beneficial correction is never agreed. Prove a bargaining path with deadlines or report only whether the deal is possible. |

A unique answer does not imply anybody observes it. Signal frequencies do not determine subjective beliefs. The integer-ticket definitions encode finite rational measures. A general stochastic model needs a justified approximation bound or a measure-theoretic extension. Evidence for a later audit can arrive after the customer’s decision.

Imperfect behavior is attached to controllers, not addresses. Exit, no action, borrowing, correlated randomization, waiting, several simultaneous positions, offers before entry, changes after a signal, private communications and future reactions belong in the menu when feasible. Individual response and bargaining are different behavioral models. Neither implies the other.

### Preferences and valuation

Each comparison uses the same information, time horizon and unit of value for all alternatives. Each consequence counts once.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-NEEDS | The analysis bounds the consequences of a correct, wrong or missing answer for the customer, including the value of alternatives outside the system. | A correct message never changes the customer’s decision. A binding pre-existing order can replace a demand forecast. |
| A-PEERS | For each combination of other users’ choices, the benefits and costs of connecting to a branch, switching branches or using incompatible branches stay within the stated ranges. | Cooperative peers are overvalued when everyone else stays on the rival. A dominant action may require only the worst comparison. |
| A-VALUES | For any two plans, an independent estimate of the change in utility from switching between them is within the allowed error of the participant’s actual change in utility. | Risk, ideology or unrelated positions reverse the ordering. Use ordinal comparisons where adequate. |
| A-PERCEPTION | For any two choices, the participant’s own estimate of the change in utility from switching between them is within the allowed error of the actual change. | An actor systematically misjudges the better option. A bound on overestimation alone can suffice when only gains in one direction matter. |
| A-MONEY | With everything else unchanged, the participant strictly prefers more spendable wealth throughout the range covered. | A monetary gain does not induce a strict preference. Omit if using independently justified utility comparisons. |
| A-PAR | With everything else unchanged, each extra unit of money adds exactly one unit of value to the participant in every situation and wealth range covered. | With diminishing marginal utility, adding expected cash at par misprices a lottery. Use state-dependent utilities or bounds. |
| A-EXPECTATION | For each pair of plans, the difference in the participant’s scores is within the allowed error of the average difference in value across possible outcomes, weighted by their probabilities. | A participant ranks a sure payment above a higher-mean gamble by using the worst outcome. Use direct plan valuations or robust statewise comparisons instead. |

### How to compare uncertain payments

A-MONEY concerns preference between certain amounts. A-PAR specifies a common scale for changes in money with other consequences held fixed. Neither dictates how a participant evaluates a plan **before** learning the outcome. A-EXPECTATION supplies this additional link when a calculation uses a weighted average. It permits nonlinear state utility. It is an alternative way of establishing A-VALUES for that benchmark. Do not charge both error allowances for the same discrepancy.

For example, compare a guaranteed five with an equal chance of zero or twelve. Someone who values every realized dollar at par can rank the latter first by its mean of six or last by its worst outcome of zero. With two equally weighted tickets the expected score difference is +2 and the worst-case score difference is −10. The smallest error allowance covering this discrepancy is twelve in summed units, or six per ticket. See `Register.reversal`. The bound in `aggregateChoice` adds any distinct perception and response errors. With an allowance that large, the mean advantage alone cannot predict a choice.

The assumption applies to the actual information set. The weights come from A-BELIEFS, and the outcome of each action must be recomputed in each common external scenario. Use separate weights for different controllers unless agreement is established. For bargaining, converting two people's expected utilities to money also needs evidence of feasible transfers and compatible units. If the analysis already bounds whole-plan scores directly, no averaging assumption is needed.

### Demand and retention forecasts

A forecast of future use may depend on recruitment and retention. A payment to an already identified customer does not require that forecast.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-POPULATION | In each period, the number of distinct potential customers of each specified type falls within the stated range. | A profitable use has no customers. Omit a volume forecast for an already identified customer. |
| A-CONTINUITY | Given what has happened so far, the probabilities of changes in operator quality, customer retention, recruitment and new evidence fall within the forecast’s stated ranges. | The model expects half the team to stay but everyone leaves. Valuing current use alone avoids this forecast. |
