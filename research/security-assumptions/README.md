# Statoblast security assumptions

The [security model](../../docs/reference/security-model.html) lists 12 assumptions, A1 to A12. This directory states them in Lean and proves what follows from them.

- [`Core.lean`](Statoblast/Core.lean) defines each assumption. `A4-WETH` covers the router’s wrapped ETH. A12 has two forms, `A12-OWN` for a fork on the holder’s own question and `A12-OTHER` for any other fork.
- [`Invariants/`](Statoblast/Invariants) states what the contracts themselves keep true.
- [`Register.lean`](Statoblast/Register.lean) holds the inputs of the older, more detailed research models.

From this directory, run `lake build` and then `lake env lean Audit.lean` to check the [signatures and theorem dependencies](Audit.lean).

## What is proved from the 12 assumptions

| Theorem | Result |
|---|---|
| `own_fork_paid` | A12-OWN means the true child holds enough to pay its holders in full. Where bidders fill the gap, A12 states this directly. |
| `other_fork_paid` | A12-OTHER means the children together hold enough, less at most one raw unit per child. |
| `accepted_price_near` | A3 and A9 mean an accepted price was within 5% of the market at the moment of the check, at most 4 minutes into its 8-minute window. In the theorem, `market r` is the price at that moment. |
| `lie_cannot_win` | With the stake that A8 asks for, the true answer leads, or both sides reach the limit and the question forks. |
| `question_ends` | A11 gives a last end time, counted from the first report: 52 days plus 63 days for each fork. |

`false_choice`, `absent_owners`, `spread_matters`, `full_pool_share` and `split_truth` are checked number examples of what happens without an assumption.

These are proofs about small models. They do not prove that the Solidity code matches the models, and they do not show that A6 to A12 hold on a real market.

## Invariants

The [protocol catalog](../../docs/reference/invariants.html) and the [trading catalog](../../docs/reference/trading/invariants.html) link each invariant to its Lean predicate and to the tests that check it.

| Model | What follows | What still needs evidence |
|---|---|---|
| [Zoltar](Statoblast/Invariants/Zoltar.lean) | Child issuance, outstanding balances and burns determine unused mint capacity. The initial state and each modeled mint, transfer and burn preserve the supply equations. | Headroom alone permits inconsistent holder balances. The global mint cap must also follow from migration accounting. Distinct child IDs rest on the hash function. |
| [Collateral custody](Statoblast/Invariants/Accounting.lean) | An arbitrary sequence of the listed custody movements preserves an opening surplus. Successive purchases using the same capacity cannot spend it twice. | The balances must cover all distinct claims exactly once. Solvency and correct demand are independent. In the model, 10 held against 7 active and 3 frozen is solvent even if demand is incorrectly 10. Correct demand of 7 alone permits custody of only 9. |
| [Capital](Statoblast/Invariants/Capital.lean) | A new consumption preserves uniqueness exactly when the key was absent. Updates to one branch preserve other branches when their records are disjoint. | The implementation must assign the correct keys, including the original units behind partial claims, and separate sibling assets from shared state. |
| [Auctions and reports](Statoblast/Invariants/Auction.lean) | If all pledged REP chooses, only rounding dust stays behind. Capped bids mean the REP for sale always covers the winning lots. The fixed award and per-lot rate determine claim payouts. Rounding a lot’s REP to the bid grid loses less than 1% when more than one lot is offered. | REP that never chose can leave more cash locked. A new fee award changes the claim-order comparison. A single lot can lose more than 1%. |
| [Records](Statoblast/Invariants/Records.lean) | Maturity deltas commute and cancel modulo 2²⁵⁶. | The implementation must add and remove the same amount at the same time. |
| [Trading](Statoblast/Invariants/Trading.lean) | Quote bounds imply reserve-product preservation. Liquidity rounding bounds imply backing per LP token. | Router custody also depends on the token’s transfer and approval behavior. A quote alone cannot prove delivery. |

The audit checks every named predicate and prints the axioms used by the theorems. A definition can state a requirement without a proof that the contracts keep it.

## Genesis REP supply

This proof covers the parent Augur REPv2 token. Both planned deployments start from child tokens that count their supply differently, so it does not cover them. A5 states what they need.

The [Lean model](Statoblast/GenesisSupply.lean) uses the genesis branch of REPv2. Its reference supply is REPv2 outstanding plus legacy balances outside addresses 0 and 1. This is a token accounting definition. It makes no claim that every holder can vote, migrate or sell.

- `ledger_valid` proves that legacy issuance equals the sum of the three balance groups after any modeled sequence of mints, burns and transfers from an empty ledger. The model groups ordinary holders together and allows more transitions than a particular caller can make.
- `gross_exact` proves that the getter’s checked addition and two subtractions produce the reference supply when the intermediate sum fits in 256 bits. `migration` proves that moving an ordinary holder’s legacy balance to address 1 and minting the same amount of REPv2 preserves this total. Other burns and transfers to excluded addresses can change it.
- `recorded` uses a successful read within Zoltar’s cap and sufficient supply for the counted burns. In `supply_exact`, the register input `A-RETIREMENT` (part of A5) connects those burns to actual retirement for an economic comparison. Computing the threshold on the recorded numbers alone needs no claim about recirculation.

At Ethereum block **26,641,723**, REPv2 reported a zero parent universe and the legacy proxy below. The proxy’s controller resolved the key `ReputationToken` to the implementation below. Each runtime matched the on-chain bytes in its Sourcify record. The compiler matches exclude metadata differences.

| Mainnet contract and source record | Runtime Keccak-256 at that block |
|---|---|
| [REPv2 `0x221657776846890989a759ba2973e427dff5c9bb`](https://sourcify.dev/server/v2/contract/1/0x221657776846890989a759ba2973e427dff5c9bb?fields=all) | `0xa75cc1804fa75f619fa67eee93ddf254251f9690bd78af4a2f59e6bf6a195331` |
| [Legacy proxy `0x1985365e9f78359a9b6ad760e32412f4a445e862`](https://sourcify.dev/server/v2/contract/1/0x1985365e9f78359a9b6ad760e32412f4a445e862?fields=all) | `0xbd6265efae3b0b6cf14f65dc57a477eda80d8641dd31a7964f3d54f72c7ce4cf` |
| [Legacy implementation `0x6c114b96b7a0e679c2594e3884f11526797e43d1`](https://sourcify.dev/server/v2/contract/1/0x6c114b96b7a0e679c2594e3884f11526797e43d1?fields=all) | `0x8f52fbc2dec7a2ac071715c208466485cdda3aae190aadb9f9292c53ff8b39ed` |
| [Controller `0xb3337164e91b9f05c87c7662c7ac684e8e0ff3e7`](https://sourcify.dev/server/v2/contract/1/0xb3337164e91b9f05c87c7662c7ac684e8e0ff3e7?fields=all) | `0xdafc87e48ae61022b05ea88e3ed6dd271cd96b2f9d6089e670ddff8f12c40329` |

The [block](https://etherscan.io/block/26641723) check used raw storage independently of the getter. REPv2 slot 0 held its supply. Legacy proxy slot 3 held issuance. For each excluded address, the balance slot was the Keccak-256 hash of the ABI-encoded address and mapping slot 4. In attoREP, `2,699,915,805,936,058,714,696,546 + 11,000,000,000,000,000,000,000,000 − 9,099,347,416,536,160,753,909,262 − 6,062,264,508,956,429,190,113 = 4,594,506,124,890,941,531,597,171`. This matched `getTotalTheoreticalSupply()` and is checked in `mainnet_sample`.

This snapshot checks one deployment at one block. The Lean proof covers the ledger model. Applying it over time requires the same token, dependency addresses and proxy resolution (A1), unchanged chain rules (A2), and evidence that each deployed state transition implements the modeled accounting. A machine-checked proof from EVM bytecode to these transitions remains open. A different token or a different definition of eligible supply needs its own justification.

## Contract boundaries

- [Genesis migration](../../solidity/contracts/Zoltar.sol) uses gross supply captured at the fork. Prior counted burns plus all further required burns, including competing conversions, must fit that baseline. A zero remaining balance and a reverting subtraction are different cases.
- The [repair auction](../../solidity/contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol) reads no price. Its lots, bid cap and clearing depend only on the recorded choices, REP, commitments, collateral and bids. It sells REP only when the branch is short of collateral and at least one grid step of REP is for sale.
- [Child activation](../../solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) finalizes any open repair auction, which approves [collateral custody](../../solidity/contracts/statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol) even for zero raised collateral. If the token refuses the burn address, an auction surplus stays in the auction and the branch still activates. [Report recovery](../../solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol) excludes collateral with transfer hooks. A feed has at most one pending report. Sponsor credit remains internal until withdrawn or spent through a supported path.
- [Collateral custody](../../solidity/contracts/statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol) moves parent cash without an external transfer. Only auction cash enters from outside on child creation. Remaining source cash and the historical sealed balance must not be counted twice. No call adds cash for existing claims or pays out cash that no branch carried.
- [Winning-share redemption](../../solidity/contracts/statoblast/questions/QuestionLedger.sol) burns the caller’s full winning balance and pays the caller. The minimum checks gross token payout. A separate net floor needs evidence of external costs and actual delivery.

## The older register

`Register.lean` has 66 inputs. Models such as [`Strategy.lean`](Statoblast/Strategy.lean) and [`RepeatedForks.lean`](Statoblast/RepeatedForks.lean) use some of them or their own narrower versions. They are not the security assumptions of the system. All names below start with `A-`.

| Assumption | Register inputs it covers |
|---|---|
| A1 | BINDINGS, AUTHORITY, NONCE |
| A2 | EXECUTION, FINALITY, CLOCK, SKEW, BLOCKSPACE |
| A3 | BLOCKSPACE, INCLUSION |
| A4 | DELTA, BUFFER, EFFECTS, DELIVERY, RECEIPTS |
| A5 | RECEIPTS, RETIREMENT |
| A6 | REFERENCE, EVIDENCE |
| A7 | SUBMISSION, RESOURCES |
| A8 | READS, SUBMISSION, RESOURCES |
| A9 | READS, SUBMISSION, RESOURCES, QUOTE, SENSOR, ALERT |
| A10, A11 | TRAFFIC |

An input that appears in several rows is split between them. The other 42 are not assumptions of the system:

- **Properties of the code:** NAMES, RECEIVER, REFUND, ADMISSION.
- **No longer needed:** CONFIRM, DISPATCH, RUN.
- **Used only to study incentives and demand:** BELIEFS, SIGNALS, CONTROL, ACCESS, CONTRACTS, NEEDS, COSTS, PEERS, VALUES, PERCEPTION, RESPONSE, FAULTS, REVISION, PACT, RECOVERY, EXPOSURE, HORIZON, DRIFT, ORDERS, CONTINUITY, POPULATION, BARGAIN, FILL, SLOT, TRANSPORT, MONEY, PAR, LINK, COMPUTE, INFOSET, EXPECTATION, CONTINUATIONS, LIKELIHOODS, CONSENT, BUNDLES.
