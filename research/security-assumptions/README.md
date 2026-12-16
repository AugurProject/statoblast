# Statoblast security assumptions

The 67 entries have three roles. Fundamental assumptions support durable accounting. Conditional assumptions depend on the service promised. Modeling choices describe how an analysis predicts decisions or values outcomes.

[Fundamental assumptions (8)](#fundamental-assumptions) · [Conditional assumptions (42)](#conditional-assumptions) · [Modeling choices (17)](#modeling-choices)

This grouping is not a proof of minimality. A narrower claim may need fewer premises, and a verified fact can replace an assumption.

The [Lean register](Statoblast/Register.lean) defines the 67 inputs in the `Statoblast.Register` namespace. Imported models may use earlier names or narrower definitions. From this directory, run `lake build` and then `lake env lean Audit.lean` to check the [signatures and theorem dependencies](Audit.lean).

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
| Supply interpretation | A-GENESIS, A-RETIREMENT |

## What the five guarantees require

- **Accounting** covers all actions, regardless of incentives. A checked transition must preserve the right holder, backing and single use of each entitlement. The [sequential model](Statoblast/Sequential.lean) separates this invariant from voluntary behavior.
- **Liveness** requires a nonempty path for each offered service and completion on every admitted continuation of a triggered job. A policy can depend only on available observations. A fixed strategy suffices for a binding commitment. For discretionary service, every supported revision, tie, delay and omission must be covered.
- **Truth** compares each effective answer to an independent reference. The existence of a truthful equilibrium leaves open whether a second equilibrium permits a lie. A model covering every equilibrium must include the information and alternatives available when each participant acts.
- **Economic security** compares complete feasible changes against a specified honest baseline. With individual vetoes, one test excludes every harmful package that makes all members weakly better off and one strictly better off. The [strategy model](Statoblast/Strategy.lean) includes randomized agreements and distinguishes profitable deviations from predictions of actual behavior.
- **Fork recovery** requires the correct lineage to activate with the promised amount by the deadline. The [repeated fork model](Statoblast/RepeatedForks.lean) calculates the opening cash needed for fixed allocations and proceeds. A new sealed snapshot is needed when fees, purchases, repairs or redemptions intervene. The final receipt must follow the same entitlement, including transfers and protected ancestor claims.

### What changes the result?

A provider earns 1 for accepting work and pays 2 to deliver it. At delivery the initial payment is sunk. With exact best responses and no other costs or benefits, every permissible choice delivers exactly when a collectible delivery bonus exceeds 2. At equality the provider may decline. The theorem `Sequential.deliveryThreshold` uses hypothetical payoffs.

Information can change the decision to investigate. With rewards of 14 for truth and 8 for a wrong answer, perfect evidence costing 2 yields 12. An uninformed guess at equal odds yields 11. A free clue accurate 75% of the time makes guessing worth 12.5. A response bound based on the prior alone misses this change. A shared likelihood model is optional when direct comparisons cover all relevant continuations.

If a branch needs a lot value of 6 to offer a service, has independent value 4 and earns 1 per customer, four customers can sustain it once active. If all prefer truth when both branches operate but will buy from either available branch, the false branch alone can attract all four. This example assumes independently funded customers and that availability depends only on the threshold. Neither a fixed price premium nor exclusive adoption follows from the contracts.

### Contract boundaries

- [Genesis migration](../../solidity/contracts/Zoltar.sol) uses gross supply captured at the fork. Prior counted burns plus all further required burns, including competing conversions, must fit that baseline. A zero remaining balance and a reverting subtraction are different cases.
- [Auction opening](../../solidity/contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol) needs an available feed and a fresh funded observation. Automatic feed creation at activation is too late for earlier bidding. Closing checks the canonical observation timestamp. An equal-time candidate need not change the canonical price or limits.
- [Child activation](../../solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) approves settlement even for zero raised collateral. A nonzero auction surplus must reach the burn address. [Report recovery](../../solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol) excludes collateral with transfer hooks. Sponsor credit remains internal until withdrawn or spent through a supported path.
- [Settlement repair](../../solidity/contracts/statoblast/securityPool/settlement/SecurityPoolSettlement.sol) computes the deficit before freezing unpaid mature claims. Parent cash moves within settlement custody. Only auction cash enters from outside on child creation. Remaining available source cash and the historical sealed balance must not be counted twice.
- [Winning-share redemption](../../solidity/contracts/statoblast/questions/QuestionLedger.sol) burns the caller’s full winning balance and pays the caller. The minimum checks gross token payout. A separate net floor needs evidence of external costs and actual delivery.

## Interpretation

Fix the release, dependencies, chain, market, question terms, eligible users, lineage, assets, valuation dates, clock units, deadlines, acceptable failure probability and promised service **before** observing outcomes. In the strict version an absent, conflicting or late required answer fails. Invalid is an answer if the independent rules say so. A payment must reach the right beneficiary. Completed redemptions use net book value, which can reflect impairment. A promise of full principal or restored backing adds an explicit floor. Exclusive adoption only matters when the job requires it.

Rows describe inputs over every relevant history, including unsuccessful attempts, alternative plans and joint use of resources. Only external uncertainties go in the ranges. Known balances, contract constants, guards, rounding, auction clearing, validity and response thresholds are calculations. An external fact verified at one height can become a checked precondition for that height. Its persistence over a future interval needs separate justification. For a range [l,u], the asserted fact is l(x) ≤ actual(x) ≤ u(x) for each applicable x. Ranges, masks and allowed sets must be specified independently of the result. Unmeasured values remain unknown.

The last column gives a failure case for a route that uses the premise and a way to narrow or replace it. A failure case establishes relevance for that route. It does not prove that the premise is necessary for every possible design.

## Fundamental assumptions

The baseline is durable accounting for a specified deployment. It covers authorized changes to distinct claims, checked collateral movements and backing between calls, even when participants act against their own interests. A transfer may revert without breaking this guarantee.

### Chain, identity and authorization

The chain must execute the identified code. Proving that the code enforces the protocol’s invariants remains a separate obligation.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-BINDINGS | The chain, addresses, runtime code, configuration and external dependency versions at each used height equal those identified by the analysis. | An upstream replacement changes semantics. A verified immutable snapshot removes the future-version condition on that component. |
| A-EXECUTION | For each included transaction the chain gives the specified EVM result on that actual pre-state, including a possible revert. | An invalid state transition changes ownership. Restrict agreement to the projection actually used. Code correctness remains a proof. |
| A-FINALITY | Records relied on as irreversible agree with the eventual canonical projection. | A recorded payment disappears. Only the consumed fields must persist. |
| A-NAMES | Distinct relevant semantic names do not collide in keys that would alias their state. | Two histories share an identifier. Prove injectivity for explicit encodings and reserve this condition for residual hashes. |
| A-AUTHORITY | An externally accepted authorization binds the real principal and complete intended request, including domain, recipient, amount and expiration. | An action has no mandate. Limit the claim to the external verification and key-control boundary. Internal access checks are code. |

### Collateral accounting

An ERC-20 interface alone cannot establish what moved. The baseline uses measured changes and limits on external effects. Successful payment and credits without a balance check require additional conditions.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-DELTA | On checked movements, the observed debit and credit differences equal real changes. | A token reports the requested change without delivering it. Constant balance offsets that cancel are harmless for this comparison. |
| A-BUFFER | At each relevant prefix, outside debt increase is at most proven spare backing plus signed outside asset change. | An intervening rebase makes an otherwise valid claim unpayable. Permit losses within independently proved slack. |
| A-EFFECTS | External calls, including callbacks, wrapping, burning and approvals when used, produce only the declared return data, external state changes and nested actions. | An extra action changes rights between two observations. Admit arbitrary behavior where the code proof covers it. |

## Conditional assumptions

Each group applies when a claim depends on the named operation or outcome. A claim about truthful resolution needs an independent answer. A claim about timely payment also needs a funded transaction, a willing or obligated sender and delivery to the beneficiary.

### Asset supply, permissions and delivery

The required conditions vary with the asset, recipient and call. For example, an exact bounty payment needs no excess refund.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-GENESIS | External gross REP supply used for a threshold agrees with the independent supply definition at that point. | Reported supply overstates the intended voting base. Omit for a claim only about the contract’s own arithmetic. |
| A-RETIREMENT | External units counted as retired stay out of circulation for the stated horizon. | Sink balances return to circulation. Bound the recoverable fraction instead. |
| A-NONCE | Each single-use authorization handled by an external component is accepted at most once in its domain. | The same external permit is consumed twice. Omit for paths with no such component or a proved internal single-use rule. |
| A-DELIVERY | A supported, funded and authorized positive transfer succeeds with the specified real debit and credit. | A frozen recipient blocks redemption. Omit for safety on accepted transfers alone. |
| A-RECEIPTS | For credits booked without a two-sided measurement, actual receipt equals the amount booked. | An external adapter credits ten and delivers nine. A verified transfer check or a separately funded buffer may suffice. |
| A-RECEIVER | The receiving contract accepts the specific ERC-1155 hook and payload on each required mint or transfer. | A buyer accepts a batch but rejects a later single migration. Omit for a recipient without code. |
| A-REFUND | A required excess native-currency refund can be received, given adequate funding of the bounty. | A recipient rejects excess funds. Exact funding eliminates that callback. |
| A-ADMISSION | The external admission policy returns approval at each necessary registration or purchase check. | A permitted registration is followed by a denied purchase. Restrict the offer to admitted requests at the actual check. |

These conditions are asset-specific. No named settlement token is required. An ERC-20 interface alone cannot establish exact delivery, economic purchasing power or availability. All raw units and any cross-asset conversion must be explicit.

### Time and transaction progress

For each transaction, the submission and inclusion windows must refer to the same call. A committed operator can supply A-SUBMISSION directly. For a voluntary sender, a decision to act together with A-DISPATCH can establish it. Inclusion alone allows a revert.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-READS | Required external observations equal the specified canonical records and reach the decision process by its cutoff. | A service consumes a stale view. Restrict to actual fields and decision times or model the error explicitly. |
| A-CLOCK | The canonical clock is nondecreasing and reaches the needed threshold between the stated trace indices. | An opening never arrives. For eventual service only, remove the finite index cutoff. |
| A-SKEW | Chain time is no more than the given early or late allowance from external time at the relevant opportunity. | A block jumps over a close. A direct in-window canonical opportunity can replace the wall-time conversion. |
| A-CONFIRM | The referenced inclusion becomes confirmed after inclusion and within the allotted delay, in a common time unit. | A correct record becomes reliable too late. Omit the bound for an eventual guarantee. |
| A-BLOCKSPACE | The reserved transaction has its required gas, including callbacks, and the base fee fits the relevant ceiling on that attempt. | A transition defers despite inclusion. One compatible attempt in time may suffice. |
| A-SUBMISSION | For a committed operator, the exact funded call is sent within its specified send interval. | All operators wait. A voluntary-choice proof plus dispatch can replace the commitment. |
| A-DISPATCH | If an actor decides to send the named call, the corresponding payload is submitted within its send interval. | A decision is never transmitted. A signed automated submission path can discharge this fact. |
| A-INCLUSION | The same timely transaction reaches the canonical chain after submission and before its last eligible time. | A call is censored until expiry. An independently established timely arrival can replace submission and inclusion together. |
| A-RUN | The external program processes the specified snapshot by its deadline, regardless of which answer it produces. | The service never publishes. Omit for a ledger-only guarantee. |
| A-TRAFFIC | Over each specified interval or prefix the sum of positive weights of the relevant competing external actions stays within its budget. | Repeated new disputes or forks exhaust a deadline. Prove a bound internally or analyze all interleavings if possible. |

These conditions apply to the **same** eligible task and caller. A progressing clock can skip a window. Separate time budgets are needed for observation, choice, evidence processing, queueing, finality and downstream action. The code defines pool time, pauses, carry and equality at cutoffs.

### Evidence and fork selection

The question terms define truth independently of reports. Even when the answer is unique, a challenger needs evidence, access to REP and time to act. A-LINK only applies when a downstream party has committed to a rule for using the answer.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-REFERENCE | For each admitted question and evidence world the independent terms select exactly one acceptable result. | Two interpretations require different payments. A set of acceptable outputs works for a weaker service. |
| A-EVIDENCE | At the last effective decision, worlds with the same available evidence require the same answer for a guaranteed decoder. | Opposite facts appear identical. Allow abstention or a bounded error rate, or obtain another signal. |
| A-COMPUTE | The specified evidence-processing method is actually runnable on the relevant inputs within the budget. | The proof can be assembled only after closing. A precomputed witness can replace expensive processing. The method’s correctness is separate. |
| A-LINK | When relying on an outside commitment, the effective action follows a specified rule of the authenticated public record, including absence and conflict. | A party privately corrects its own payment while a customer sees another answer. Explicitly include those alternatives instead. |

### Does the truthful universe need a majority?

No majority of users, REP or underwriting commitments is assumed. The question terms determine the correct answer (A-REFERENCE). A service that promises a truthful answer must show that the application actually uses that answer by its deadline. A promise of payment also requires proof that the beneficiary receives the amount due. A lying universe can remain active and valuable.

[Zoltar](../../solidity/contracts/Zoltar.sol) lets the same migration credit mint REP in several children. Those balances do not count exclusive votes. The [pool coordinator](../../solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) allocates parent cash in proportion to each branch’s chosen commitment, rounded down. If an application follows a majority rule, that rule belongs in its own decision model.

In the [Lean example `minorityRecovery`](Audit.lean), an application chooses only the truthful answer. That branch has 4 of 10 commitment units and 8 of 40 REP units. It reaches its target of 10 cash units with demand for six auction lots and falls short without bids. This example checks cash at activation. It does not establish that bidders will participate or that a user receives payment.

### Feasible actions and funding

A controller can act through several addresses. A joint plan must be feasible for all members at the same time. Available balances and dated cash flows can sometimes establish A-RESOURCES directly.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-CONTROL | The external control relation for accounts, beneficiary rights, financed positions, delegated decisions and reporting identities matches the modeled one. | Two nominal competitors answer to one controller. Range over all compatible control assignments if identity is uncertain. |
| A-ACCESS | At each decision every guaranteed alternative is implementable and every actual alternative lies in the modeled possible menu. | A challenger cannot submit, or an unmodeled private alternative pays better. Use only the appropriate inclusion for a one-sided argument. |
| A-CONTINUATIONS | After each attempted action, the model includes every possible external response, including silence, delay and failure. | A missed deadline disappears from the analysis because the model only includes successful calls. An exact transition model can establish coverage directly. |
| A-RESOURCES | Spendable resources of each controller in each asset cover all simultaneous obligations of the proposed witness plan at every funding cut. | A later refund is counted against an earlier debit. Prove from starting balances and admissible flows where possible. |
| A-BUNDLES | All parts of a guaranteed plan can execute together. The model includes every combination that can actually occur. | Two orders each require the same indivisible lot. Either can fill alone, but both cannot fill together. A proof that only excludes harmful combinations needs just the upper bound. |
| A-PACT | Joint changes, binding transfers and veto arrangements are bounded above by the possible packages and below by the guaranteed packages. | A side payment assumed available cannot be enforced, or an excluded arrangement is possible. Enumerate weaker and stronger menus separately. |
| A-CONSENT | The model identifies who can accept, reject or withdraw from each agreement at each decision. | Members can veto a payment after a draw that the model treats as binding before the draw. An enforceable commitment can remove later decisions. |

### Prices and correction

A quote describes one trade. A claim about selling an entire portfolio needs evidence that the orders can execute together. A claim about spendable proceeds also needs actual receipts.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-QUOTE | An independent venue actually offers the named executable trade at that time, universe, asset, size and direction. | A mark exists but there is no buyer for the lot. Drop the mark comparison for a guarantee strictly in raw units. |
| A-DRIFT | Independent executable values for the same lot at observation and use differ by at most the specified amount. | An accurate quote becomes obsolete. Observe at use or reprice every relevant scenario. |
| A-SENSOR | The correction policy’s external signal is within its stated noise bound on every candidate continuation in scope. | A common bad source prevents detection. Replace with independent data or a weaker probabilistic claim. |
| A-ALERT | On each specified discrepancy the designated monitor initiates the proposed correction. | An accurate observer does nothing. Derive action from incentives and dispatch if possible. |
| A-SLOT | The same funded observer and proposal have a potential inclusion slot after preparation and before the dispute cutoff. | A quiet round masks the absence of a possible correction. A sufficiently strong scheduling proof can supply the slot. |
| A-TRANSPORT | A launched correction reaches that slot unless a verified earlier replacement preempts it. | A planned slot is missed. Derive from ordinary transport with matching preemption semantics where available. |
| A-ORDERS | The guaranteed and possible joint execution sets enclose actual outside orders, including size, priority, financing, slippage and competing supply. | Several trades rely on the same liquidity. A firm simultaneous bundle can replace a full book model. |
| A-FILL | External committed trades used as receipts settle as agreed by their stated time in the specified histories. | A promised sale fails to supply funds for the next action. Use prefunded inventory or explicitly model failed execution. |

A quote, a possible transaction, a received asset and a profitable trade are four distinct things. The OpenOracle path additionally uses clock, block, asset, resource and behavioral inputs. Internal acceptance and dispute arithmetic remain implementation obligations. For other price mechanisms replace the correction route with its actual external dependencies.

### Economic bounds

These bounds concern actual costs, collectible payments and retained rights. A claim that a deviation loses money can use them without predicting whether anyone will try it.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-COSTS | Costs by plan, including effort, delays, financing, opportunity costs and failure, lie in the assessed ranges. | Skipping investigation saves more than accuracy earns. Use a one-sided incremental bound where sufficient. |
| A-CONTRACTS | External contingent payments actually collectible by each actor, including defaults and indemnities, lie in the documented ranges. | An audit reward is unpaid or a wrong output also qualifies. Exclude unfunded payments from lower bounds. |
| A-RECOVERY | Joint value of retained rights and obligations after each policy, including all siblings, descendants and options, lies in the specified ranges. | A nominal loss is recoverable elsewhere. Bound the complete basket instead of assuming every false child worthless. |
| A-EXPOSURE | External gains or losses from the whole policy across all simultaneous uses, hedges, recourse and loss shifting fit the assessed bounds. | Several benefits share one cost. A certified limit on collectible joint benefits suffices without knowing every private contract. |
| A-HORIZON | Discounted continuation effects beyond the valuation horizon lie in the stated residual interval. | Later revenue or liabilities overturn a present margin. End at final extinguishment if that is provable. |

Use one partition of consequences. For example, a hedge included under exposure cannot be counted again under contracts. A sale replaces the asset being sold. Costs borne by a coalition member can be offset by other members’ receipts. At-par conversion does not establish common beliefs, the ability to transfer or neutrality to arbitrary risk without a compatible model for aggregating states.

## Modeling choices

These entries specify how an analysis represents information, behavior, value or future demand. The choice is whether to use that model. Its behavioral claims and numerical bounds still need independent evidence. None of these choices is needed to check the arithmetic of an executed transfer.

### Information and strategic behavior

A policy defined entirely by observations satisfies A-INFOSET by construction. A-BARGAIN describes the result of settled negotiations. It cannot establish that the parties will reach agreement by a deadline.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-INFOSET | An actor uses the same policy decision at histories indistinguishable to that actor, with any available private random seed and messages included. | A calculation gives the actor future knowledge. Enforce this by constructing policies on observations. |
| A-SIGNALS | The joint distribution or bounded support of timely signals, omissions, errors, audits and common causes lies in the stated class. | Trusted-looking sources fail together. A worst-case proof can include every coupling. |
| A-LIKELIHOODS | For each possible state, every modeled participant assigns the actual conditional probabilities to the signals they could receive. They may disagree about how likely the state is. | A provider expects an audit to detect half of all errors when it detects only a quarter. Direct bounds on each participant’s comparisons can replace a shared signal model. |
| A-BELIEFS | At each decision, beliefs about what follows each alternative assign weight only to compatible histories and lie in the declared class. | A provider expects an unlikely error to be impossible. Pointwise dominance can remove dependence on particular probabilities. |
| A-FAULTS | The controllers free to ignore the specified behavioral restrictions fit one allowed pattern across all jobs and times. | All potential correctors can ignore incentives together. A proof robust to arbitrary choices needs no restriction for those actors. |
| A-REVISION | Each relevant controller updates within the specified gap and reads a snapshot no older than the lag bound. | A favorable equilibrium is reached after irreversible payment. Use a known exact schedule or a finite application window. |
| A-RESPONSE | The chosen action is feasible and within the named tolerance of the best perceived feasible action at that decision. | A participant passes on a strictly better opportunity. Fixed enforced behavior or an explicit error-probability guarantee are alternatives. |
| A-BARGAIN | Only for a settled bargaining prediction, no offered package at the decision horizon clears all members’ perceived hurdles weakly and at least one strictly. | A mutually beneficial correction is never agreed. Prove a bargaining path with deadlines or report only whether the deal is possible. |

A unique answer does not imply anybody observes it. Signal frequencies do not determine subjective beliefs. The integer-ticket definitions encode finite rational measures. A general stochastic model needs a justified approximation bound or a measure-theoretic extension. Evidence for a later audit can arrive after the customer’s decision.

Imperfect behavior is attached to controllers, not addresses. Exit, no action, borrowing, correlated randomization, waiting, several simultaneous positions, offers before entry, changes after a signal, private communications and future reactions belong in the menu when feasible. Individual response and bargaining are different behavioral models. Neither implies the other.

### Preferences and valuation

Each comparison uses the same information, time horizon and unit of value for all alternatives. Each consequence counts once.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-NEEDS | The external consequences of each underlying decision, including error, non-delivery and outside options, lie in the stated ranges. | A correct message never changes the customer’s decision. A binding pre-existing order can replace a demand forecast. |
| A-PEERS | The value of integration, switching, incompatible or dual use lies in the stated ranges for every relevant peer profile. | Cooperative peers are overvalued when everyone else stays on the rival. A dominant action may require only the worst comparison. |
| A-VALUES | Differences between independently priced consequences and the participant’s true utility differences are bounded on the menu. | Risk, ideology or unrelated positions reverse the ordering. Use ordinal comparisons where adequate. |
| A-PERCEPTION | Errors in perceived utility differences relative to true differences are bounded at the decision. | An actor systematically misjudges the better option. A one-sided ranking bridge suffices where only large gaps matter. |
| A-MONEY | Holding all else fixed, the actor strictly prefers more spendable wealth on the supported range. | A monetary gain does not induce a strict preference. Omit if using independently justified utility comparisons. |
| A-PAR | Monetary increments translate one for one into the chosen utility ticks across supported wealth and states. | With diminishing marginal utility, adding expected cash at par misprices a lottery. Use state-dependent utilities or bounds. |
| A-EXPECTATION | When using probability-weighted comparisons, the differences in the actor’s plan scores agree with the weighted differences in state utilities within a specified error. | A participant ranks a sure payment above a higher-mean gamble by using the worst outcome. Use direct plan valuations or robust statewise comparisons instead. |

### How to compare uncertain payments

A-MONEY concerns preference between certain amounts. A-PAR specifies a common scale for changes in money with other consequences held fixed. Neither dictates how a participant evaluates a plan **before** learning the outcome. A-EXPECTATION supplies this additional link when a calculation uses a weighted average. It permits nonlinear state utility. It is an alternative way of establishing A-VALUES for that benchmark. Do not charge both error allowances for the same discrepancy.

For example, compare a guaranteed five with an equal chance of zero or twelve. Someone who values every realized dollar at par can rank the latter first by its mean of six or last by its worst outcome of zero. With two equally weighted tickets the expected score difference is +2 and the worst-case score difference is −10. The smallest error allowance covering this discrepancy is twelve in summed units, or six per ticket. See `Register.reversal`. The bound in `aggregateChoice` adds any distinct perception and response errors. With an allowance that large, the mean advantage alone cannot predict a choice.

The assumption applies to the actual information set. The weights come from A-BELIEFS, and the outcome of each action must be recomputed in each common external scenario. Use separate weights for different controllers unless agreement is established. For bargaining, converting two people's expected utilities to money also needs evidence of feasible transfers and compatible units. If the analysis already bounds whole-plan scores directly, no averaging assumption is needed.

### Demand and retention forecasts

A forecast of future use may depend on recruitment and retention. A payment to an already identified customer does not require that forecast.

| ID | Input | Failure case and narrower alternative |
|---|---|---|
| A-POPULATION | The number of distinct potential customers of a specified type who can consider the offer in each period lies in the declared interval. | A profitable use has no customers. Omit a volume forecast for an already identified customer. |
| A-CONTINUITY | For a forecast from history, the conditional transitions for operator quality, retention, recruitment and new evidence lie within the declared class. | The same team runs both children or replacements erase the premium. A direct current-use valuation avoids this forecast. |
