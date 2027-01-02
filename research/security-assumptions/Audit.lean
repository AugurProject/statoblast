import Statoblast

-- The twelve assumptions and what they give.

#check Statoblast.Core.«A1»
#check Statoblast.Core.«A2»
#check Statoblast.Core.«A3»
#check Statoblast.Core.«A4»
#check Statoblast.Core.«A4-WETH»
#check Statoblast.Core.«A5»
#check Statoblast.Core.«A6»
#check Statoblast.Core.«A7»
#check Statoblast.Core.«A8»
#check Statoblast.Core.«A9»
#check Statoblast.Core.«A10»
#check Statoblast.Core.«A11»
#check Statoblast.Core.«A12-OWN»
#check Statoblast.Core.«A12-OTHER»
#print axioms Statoblast.Core.own_fork_paid
#print axioms Statoblast.Core.other_fork_paid
#print axioms Statoblast.Core.accepted_price_near
#print axioms Statoblast.Core.lie_cannot_win
#print axioms Statoblast.Core.question_ends
#print axioms Statoblast.Core.false_choice
#print axioms Statoblast.Core.absent_owners
#print axioms Statoblast.Core.spread_matters
#print axioms Statoblast.Core.full_pool_share
#print axioms Statoblast.Core.split_truth

-- Inputs of the older research models.

#check Statoblast.Register.«A-BINDINGS»
#check Statoblast.Register.«A-EXECUTION»
#check Statoblast.Register.«A-FINALITY»
#check Statoblast.Register.«A-NAMES»
#check Statoblast.Register.«A-AUTHORITY»
#check Statoblast.Register.«A-NONCE»
#check Statoblast.Register.«A-READS»
#check Statoblast.Register.«A-RETIREMENT»
#check Statoblast.Register.«A-DELTA»
#check Statoblast.Register.«A-DELIVERY»
#check Statoblast.Register.«A-RECEIPTS»
#check Statoblast.Register.«A-BUFFER»
#check Statoblast.Register.«A-EFFECTS»
#check Statoblast.Register.«A-RECEIVER»
#check Statoblast.Register.«A-REFUND»
#check Statoblast.Register.«A-ADMISSION»
#check Statoblast.Register.«A-CLOCK»
#check Statoblast.Register.«A-BLOCKSPACE»
#check Statoblast.Register.«A-SUBMISSION»
#check Statoblast.Register.«A-DISPATCH»
#check Statoblast.Register.«A-INCLUSION»
#check Statoblast.Register.«A-RUN»
#check Statoblast.Register.«A-TRAFFIC»
#check Statoblast.Register.«A-REFERENCE»
#check Statoblast.Register.«A-EVIDENCE»
#check Statoblast.Register.«A-BELIEFS»
#check Statoblast.Register.«A-SIGNALS»
#check Statoblast.Register.«A-CONTROL»
#check Statoblast.Register.«A-ACCESS»
#check Statoblast.Register.«A-RESOURCES»
#check Statoblast.Register.«A-CONTRACTS»
#check Statoblast.Register.«A-NEEDS»
#check Statoblast.Register.«A-COSTS»
#check Statoblast.Register.«A-PEERS»
#check Statoblast.Register.«A-VALUES»
#check Statoblast.Register.«A-PERCEPTION»
#check Statoblast.Register.«A-RESPONSE»
#check Statoblast.Register.«A-FAULTS»
#check Statoblast.Register.«A-REVISION»
#check Statoblast.Register.«A-PACT»
#check Statoblast.Register.«A-RECOVERY»
#check Statoblast.Register.«A-EXPOSURE»
#check Statoblast.Register.«A-HORIZON»
#check Statoblast.Register.«A-QUOTE»
#check Statoblast.Register.«A-DRIFT»
#check Statoblast.Register.«A-SENSOR»
#check Statoblast.Register.«A-ALERT»
#check Statoblast.Register.«A-ORDERS»
#check Statoblast.Register.«A-CONTINUITY»
#check Statoblast.Register.«A-POPULATION»
#check Statoblast.Register.«A-BARGAIN»
#check Statoblast.Register.«A-FILL»
#check Statoblast.Register.«A-CONFIRM»
#check Statoblast.Register.«A-SKEW»
#check Statoblast.Register.«A-SLOT»
#check Statoblast.Register.«A-TRANSPORT»
#check Statoblast.Register.«A-MONEY»
#check Statoblast.Register.«A-PAR»
#print axioms Statoblast.Register.monotone
#print axioms Statoblast.Register.unequal
#check Statoblast.Register.«A-LINK»
#print axioms Statoblast.Register.sameAction
#check Statoblast.Register.«A-COMPUTE»
#check Statoblast.Register.«A-INFOSET»
#print axioms Statoblast.Register.window
#print axioms Statoblast.Register.skipped
#print axioms Statoblast.Register.decoder
#print axioms Statoblast.Register.buffer
#print axioms Statoblast.Register.clock
#print axioms Statoblast.Register.choice
#check Statoblast.Register.«A-EXPECTATION»
#print axioms Statoblast.Register.aggregateValues
#print axioms Statoblast.Register.aggregateChoice
#print axioms Statoblast.Register.reversal

namespace Statoblast.Forks.Examples

/-- A synthetic application choice paired with a branch balance at activation.
    The same minority allocation falls short without auction demand. -/
theorem minorityRecovery :
    AResponse Network.application 0 .correct ∧ Serves Network.application true .correct ∧
    2 * minority.commitment < ten.commitment ∧ 2 * minority.rep < ten.rep ∧
    activationCash ten (terms 1) minority 8 (fun _ => 2) = ten.target ∧
    activationCash ten (terms 1) minority 0 (fun _ => 2) < ten.target := by
  refine ⟨Network.concreteService.2.2.2.1, ?_, by decide, by decide, by decide +kernel,
    by decide +kernel⟩
  simp [Serves, Truthful, Network.application]

#print axioms minorityRecovery
#print axioms moreSupportLessCash
#print axioms demandSetsProceeds
#print axioms abstentionLocksCash
#print axioms oversizedLastLot
end Statoblast.Forks.Examples

#print axioms Statoblast.Forks.ownShare_le_carried
#print axioms Statoblast.Forks.carriedBudget
#print axioms Statoblast.Forks.filled_of_capped
#print axioms Statoblast.Forks.activation_iff

#check Statoblast.Register.«A-BUNDLES»
#check Statoblast.Register.«A-CONTINUATIONS»
#check Statoblast.Register.«A-CONSENT»
#check Statoblast.Register.«A-LIKELIHOODS»

#print axioms Statoblast.Strategy.swap
#print axioms Statoblast.Strategy.nonpos
#print axioms Statoblast.Strategy.strict
#print axioms Statoblast.Strategy.eliminate
#print axioms Statoblast.Strategy.veto
#print axioms Statoblast.Strategy.upper
#print axioms Statoblast.Strategy.common
#print axioms Statoblast.Strategy.clue
#print axioms Statoblast.Strategy.least
#print axioms Statoblast.Strategy.necessaryBid
#print axioms Statoblast.Strategy.distinguish
#print axioms Statoblast.Strategy.jointExclusion
#print axioms Statoblast.Strategy.nonempty
#print axioms Statoblast.Strategy.cancellation
#print axioms Statoblast.Strategy.pooling
#print axioms Statoblast.Strategy.startup
#print axioms Statoblast.Strategy.transport
#print axioms Statoblast.Strategy.envelope
#print axioms Statoblast.Strategy.doubleCount
#print axioms Statoblast.Strategy.finish
#print axioms Statoblast.Strategy.stalled

#print axioms Statoblast.Sequential.survives
#print axioms Statoblast.Sequential.service
#print axioms Statoblast.Sequential.accounting
#print axioms Statoblast.Sequential.promised
#print axioms Statoblast.Sequential.later
#print axioms Statoblast.Sequential.deliveryThreshold
#print axioms Statoblast.Sequential.frozenLimit
#print axioms Statoblast.Sequential.saturation
#print axioms Statoblast.Sequential.oneObservation
#print axioms Statoblast.Sequential.secondObservation
#print axioms Statoblast.Sequential.lockedCredit

#print axioms Statoblast.RepeatedForks.delay
#print axioms Statoblast.RepeatedForks.cutoff
#print axioms Statoblast.RepeatedForks.current_runoff
#print axioms Statoblast.RepeatedForks.donor
#print axioms Statoblast.RepeatedForks.across_generations
#print axioms Statoblast.RepeatedForks.inverse_iff
#print axioms Statoblast.RepeatedForks.required_iff
#print axioms Statoblast.RepeatedForks.two_edges
#print axioms Statoblast.GenesisSupply.ledger_valid
#print axioms Statoblast.GenesisSupply.gross_exact
#print axioms Statoblast.GenesisSupply.migration
#print axioms Statoblast.GenesisSupply.recorded
#print axioms Statoblast.GenesisSupply.supply_exact
#print axioms Statoblast.GenesisSupply.overflow
#print axioms Statoblast.GenesisSupply.mainnet_sample
#print axioms Statoblast.ReleaseInputs.receipt_of_delivery
#print axioms Statoblast.ReleaseInputs.receipt_of_check
#print axioms Statoblast.ReleaseInputs.no_hook
#print axioms Statoblast.ReleaseInputs.no_refund

-- Invariant specifications and supporting results.

#print axioms Statoblast.Invariants.Accounting.conserve
#print axioms Statoblast.Invariants.Accounting.always_solvent
#print axioms Statoblast.Invariants.Accounting.aggregate_capacity
#print axioms Statoblast.Invariants.Accounting.demand_is_independent
#print axioms Statoblast.Invariants.Accounting.custody_is_independent
#check Statoblast.Invariants.Accounting.«I-PENDING-BURN»
#print axioms Statoblast.Invariants.Accounting.flush_conserves

#check Statoblast.Invariants.Auction.«I-BRANCH-CASH»
#print axioms Statoblast.Invariants.Auction.allocation_unique
#check Statoblast.Invariants.Auction.«I-BRANCH-ROUNDING»
#print axioms Statoblast.Invariants.Auction.carried_when_all_chose
#print axioms Statoblast.Invariants.Auction.rounding_from_allocations
#print axioms Statoblast.Invariants.Auction.unchosen_is_not_dust
#check Statoblast.Invariants.Auction.«I-LOCKED-FORK-CASH»
#print axioms Statoblast.Invariants.Auction.locked_through_activation
#check Statoblast.Invariants.Auction.«I-LEFTOVER-REP»
#print axioms Statoblast.Invariants.Auction.leftover_residue
#check Statoblast.Invariants.Auction.«I-BRANCH-CLOCK»
#print axioms Statoblast.Invariants.Auction.running_inverse
#check Statoblast.Invariants.Auction.«I-FIRST-FIXING»
#print axioms Statoblast.Invariants.Auction.invalid_is_fixed
#check Statoblast.Invariants.Auction.«I-RESOLUTION-FEE»
#check Statoblast.Invariants.Auction.«I-FORK-SHORTFALL»
#print axioms Statoblast.Invariants.Auction.fork_balance
#check Statoblast.Invariants.Auction.«I-CLAIM-BEFORE-FORK»
#check Statoblast.Invariants.Auction.«I-WINNING-LOTS»
#print axioms Statoblast.Invariants.Auction.winners_funded
#print axioms Statoblast.Invariants.Auction.winning_lots_of_sale
#check Statoblast.Invariants.Auction.«I-NET-PROCEEDS»
#print axioms Statoblast.Invariants.Auction.reconciles
#check Statoblast.Invariants.Auction.«I-AUCTION-ROUNDING»
#print axioms Statoblast.Invariants.Auction.opening_rounding
#print axioms Statoblast.Invariants.Auction.dust_boundary
#check Statoblast.Invariants.Auction.«I-AUCTION-PRICE-INDEPENDENCE»
#print axioms Statoblast.Invariants.Auction.backing_floor_reads_price
#check Statoblast.Invariants.Auction.«I-WINNER-CURSOR»
#check Statoblast.Invariants.Auction.«I-FEES-PER-LOT»
#check Statoblast.Invariants.Auction.«I-BID-TREE»
#check Statoblast.Invariants.Auction.«I-EARLY-REFUND»
#print axioms Statoblast.Invariants.Auction.excluded_stays_excluded
#check Statoblast.Invariants.Auction.«I-CLAIM-ORDER»
#print axioms Statoblast.Invariants.Auction.fixed_award
#check Statoblast.Invariants.Auction.«I-BINDING-CAPITAL»
#check Statoblast.Invariants.Auction.«I-CURVE-CLOSE»
#print axioms Statoblast.Invariants.Auction.close_unique
#check Statoblast.Invariants.Auction.«I-PAYOUT-SPLIT»
#print axioms Statoblast.Invariants.Auction.payout_split
#check Statoblast.Invariants.Auction.«I-PRICE-BOUNDS»
#check Statoblast.Invariants.Auction.«I-PRICE-UPDATES»
#print axioms Statoblast.Invariants.Auction.acceptance_advances
#check Statoblast.Invariants.Auction.«I-REPORT-RECOVERY»
#check Statoblast.Invariants.Auction.«I-SPONSOR-ORDER»
#check Statoblast.Invariants.Auction.«I-REPORT-FUNDING»
#print axioms Statoblast.Invariants.Auction.funding_minimal
#check Statoblast.Invariants.Auction.«I-ESCROW-DELIVERY»
#print axioms Statoblast.Invariants.Auction.withdrawal_debit
#print axioms Statoblast.Invariants.Auction.withdrawal_isolated
#print axioms Statoblast.Invariants.Auction.outsider_cannot_release

#check Statoblast.Invariants.Capital.«I-SOLVENCY»
#print axioms Statoblast.Invariants.Capital.empty_solvent
#print axioms Statoblast.Invariants.Capital.freeze_preserves
#print axioms Statoblast.Invariants.Capital.activate_preserves
#print axioms Statoblast.Invariants.Capital.duplicate_source
#check Statoblast.Invariants.Capital.«I-CAPACITY»
#print axioms Statoblast.Invariants.Capital.two_purchases
#print axioms Statoblast.Invariants.Capital.stale_capacity
#check Statoblast.Invariants.Capital.«I-DEMAND-SYNC»
#print axioms Statoblast.Invariants.Capital.sync_after_release
#check Statoblast.Invariants.Capital.«I-CLAIM-UNIQUENESS»
#print axioms Statoblast.Invariants.Capital.consume_iff
#print axioms Statoblast.Invariants.Capital.replay_fails
#check Statoblast.Invariants.Capital.«I-BRANCH-ISOLATION»
#print axioms Statoblast.Invariants.Capital.local_update
#print axioms Statoblast.Invariants.Capital.isolation_composes
#check Statoblast.Invariants.Capital.«I-POOL-AUTHORITY»
#check Statoblast.Invariants.Capital.«I-POOL-CUSTODY»
#check Statoblast.Invariants.Capital.«I-CAPITAL-HEALTH»
#check Statoblast.Invariants.Capital.«I-CAPITAL-EXIT»
#check Statoblast.Invariants.Capital.«I-SHARE-BACKING»
#check Statoblast.Invariants.Capital.«I-REPORTER-CLAIMS»
#check Statoblast.Invariants.Capital.«I-FORK-CHOICE»
#check Statoblast.Invariants.Capital.«I-BRANCH-AUCTION»
#check Statoblast.Invariants.Capital.«I-BID-REFUNDS»
#check Statoblast.Invariants.Capital.«I-PRICE-ACCEPTANCE»
#check Statoblast.Invariants.Capital.«I-BOUNDED-WORK»
#check Statoblast.Invariants.Capital.«I-MODULE-AUTHORITY»
#check Statoblast.Invariants.Capital.«I-HEALTHY-PRICE»
#check Statoblast.Invariants.Capital.«I-REP-PER-LOT»
#check Statoblast.Invariants.Capital.«I-KEPT-COMMITMENT»
#print axioms Statoblast.Invariants.Capital.waiting_reduces_room
#check Statoblast.Invariants.Capital.«I-DISTRESS-AGE»
#check Statoblast.Invariants.Capital.«I-REDUCTION-MERGE»
#print axioms Statoblast.Invariants.Capital.reduction_fixed
#check Statoblast.Invariants.Capital.«I-LIQUIDATION-LOCK»
#print axioms Statoblast.Invariants.Capital.small_deposit_keeps_clock
#check Statoblast.Invariants.Capital.«I-FEE-UNIT-LIMIT»
#check Statoblast.Invariants.Capital.«I-MIN-CASH»
#check Statoblast.Invariants.Capital.«I-INCUMBENT-VALUE»
#print axioms Statoblast.Invariants.Capital.incumbent_floor
#check Statoblast.Invariants.Capital.«I-UNIT-REDEMPTION»
#check Statoblast.Invariants.Capital.«I-BACKING-FLOOR»
#check Statoblast.Invariants.Capital.«I-SHARE-ROUNDING»
#check Statoblast.Invariants.Capital.«I-SET-ROUND-TRIP»
#check Statoblast.Invariants.Capital.«I-VESTING-SPLIT»
#check Statoblast.Invariants.Capital.«I-RUNOFF-TARGET»
#check Statoblast.Invariants.Capital.«I-PURCHASE-FEE»
#check Statoblast.Invariants.Capital.«I-DEFERRED-FEES»
#print axioms Statoblast.Invariants.Capital.fee_payment_preserves
#print axioms Statoblast.Invariants.Capital.no_capacity
#print axioms Statoblast.Invariants.Capital.frozen_not_active
#print axioms Statoblast.Invariants.Capital.sibling_debit
#print axioms Statoblast.Invariants.Capital.healthy_price
#print axioms Statoblast.Invariants.Capital.grid_preserves_price
#print axioms Statoblast.Invariants.Capital.minimum_cash
#print axioms Statoblast.Invariants.Capital.minted_floor

#check Statoblast.Invariants.Records.«I-QUESTION-REGISTRY»
#check Statoblast.Invariants.Records.«I-SCALAR-LABELS»
#check Statoblast.Invariants.Records.«I-HISTORY-LOOKUP»
#check Statoblast.Invariants.Records.«I-HISTORY-NODES»
#check Statoblast.Invariants.Records.«I-MATURITY-ORDER»
#print axioms Statoblast.Invariants.Records.exchange
#print axioms Statoblast.Invariants.Records.undo
#check Statoblast.Invariants.Records.«I-DEPLOYMENT-MASK»

#check Statoblast.Invariants.Trading.«I-PAIR-CUSTODY»
#check Statoblast.Invariants.Trading.«I-LP-DEPOSIT»
#check Statoblast.Invariants.Trading.«I-LP-EXIT»
#check Statoblast.Invariants.Trading.«I-ROUTER-CUSTODY»
#check Statoblast.Invariants.Trading.«I-ROUTER-BUDGET»
#check Statoblast.Invariants.Trading.«I-REDEEM-PAYOUT»
#print axioms Statoblast.Invariants.Trading.budget_conservation
#print axioms Statoblast.Invariants.Trading.residue_is_not_payment
#check Statoblast.Invariants.Trading.«I-SWAP-PRODUCT»
#check Statoblast.Invariants.Trading.«I-SWAP-LIMITS»
#check Statoblast.Invariants.Trading.«I-TRADING-WINDOW»
#check Statoblast.Invariants.Trading.«I-EXIT-WINDOW»
#print axioms Statoblast.Invariants.Trading.closure_independent
#print axioms Statoblast.Invariants.Trading.fork_check_would_block_exit
#check Statoblast.Invariants.Trading.«I-MIN-INPUT»
#print axioms Statoblast.Invariants.Trading.least_input
#print axioms Statoblast.Invariants.Trading.product_of_quote
#print axioms Statoblast.Invariants.Trading.swap_preserves_product
#print axioms Statoblast.Invariants.Trading.overshoot
#check Statoblast.Invariants.Trading.«I-TRADE-SPLIT»
#check Statoblast.Invariants.Trading.«I-REVERSE-TRADE»
#print axioms Statoblast.Invariants.Trading.reverse_bound
#print axioms Statoblast.Invariants.Trading.reverse_trade
#print axioms Statoblast.Invariants.Trading.trade_split
#check Statoblast.Invariants.Trading.«I-PRICE-SYMMETRY»
#print axioms Statoblast.Invariants.Trading.price_scaling
#print axioms Statoblast.Invariants.Trading.price_symmetry
#check Statoblast.Invariants.Trading.«I-INITIAL-PRICE»
#check Statoblast.Invariants.Trading.«I-LP-BACKING»
#print axioms Statoblast.Invariants.Trading.backing_of_sides
#print axioms Statoblast.Invariants.Trading.deposit_preserves_backing
#print axioms Statoblast.Invariants.Trading.exit_preserves_backing
#check Statoblast.Invariants.Trading.«I-LOCKED-LIQUIDITY»
#check Statoblast.Invariants.Trading.«I-ENTRY-SHARES»
#check Statoblast.Invariants.Trading.«I-EXIT-SHARES»
#check Statoblast.Invariants.Trading.«I-INITIAL-SUPPLY»
#print axioms Statoblast.Invariants.Trading.initial_lock
#print axioms Statoblast.Invariants.Trading.initial_price

#check Statoblast.Invariants.Zoltar.«I-ONE-FORK»
#check Statoblast.Invariants.Zoltar.«I-FORK-QUESTION»
#check Statoblast.Invariants.Zoltar.«I-FORK-BURN»
#check Statoblast.Invariants.Zoltar.«I-SUPPLY-SNAPSHOT»
#print axioms Statoblast.Invariants.Zoltar.haircut_bound
#print axioms Statoblast.Invariants.Zoltar.snapshot_iff
#check Statoblast.Invariants.Zoltar.«I-GENESIS-SUPPLY»
#print axioms Statoblast.Invariants.Zoltar.capture
#print axioms Statoblast.Invariants.Zoltar.live_from_ledger
#check Statoblast.Invariants.Zoltar.«I-CHILD-ID»
#print axioms Statoblast.Invariants.Zoltar.determinism_allows_collisions
#check Statoblast.Invariants.Zoltar.«I-CHILD-OUTCOME»
#check Statoblast.Invariants.Zoltar.«I-CHILD-READY»
#print axioms Statoblast.Invariants.Zoltar.child_service
#check Statoblast.Invariants.Zoltar.«I-MIGRATION-CAP»
#check Statoblast.Invariants.Zoltar.«I-CHILD-REP»
#print axioms Statoblast.Invariants.Zoltar.sibling_credit
#check Statoblast.Invariants.Zoltar.«I-CHILD-SUPPLY»
#check Statoblast.Invariants.Zoltar.«I-MINT-CAPACITY»
#print axioms Statoblast.Invariants.Zoltar.capacity
#print axioms Statoblast.Invariants.Zoltar.headroom_alone_insufficient
#print axioms Statoblast.Invariants.Zoltar.preserved
#print axioms Statoblast.Invariants.Zoltar.initialized
#check Statoblast.Invariants.Zoltar.«I-THRESHOLD-STEPS»
#print axioms Statoblast.Invariants.Zoltar.steps

#check Statoblast.Invariants.Outcomes.«I-FEE-BACKING»
#print axioms Statoblast.Invariants.Outcomes.stranded_fees
#check Statoblast.Invariants.Outcomes.«I-REP-CUSTODY»
#check Statoblast.Invariants.Outcomes.«I-SHARE-SUPPLY»
#print axioms Statoblast.Invariants.Outcomes.repeated_migration
#check Statoblast.Invariants.Outcomes.«I-HOLDER-VALUE»
#check Statoblast.Invariants.Outcomes.«I-HOLDER-FEES»
#check Statoblast.Invariants.Outcomes.«I-EQUAL-PAYOUT»
#check Statoblast.Invariants.Outcomes.«I-REDEEMABLE»
#check Statoblast.Invariants.Outcomes.«I-TAKEOVER-LIMIT»
#print axioms Statoblast.Invariants.Outcomes.takeover_speed
#check Statoblast.Invariants.Outcomes.«I-PRICE-AGE»
#check Statoblast.Invariants.Outcomes.«I-FORK-FINISHES»
#check Statoblast.Invariants.Outcomes.«I-FIXED-POOL»
#check Statoblast.Invariants.Outcomes.«I-GENUINE-PAIR»
