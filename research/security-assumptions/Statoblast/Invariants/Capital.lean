import Std

/-! Projections of the security pool contracts at the operation boundaries in the
catalog. Amounts are mathematical naturals in token base units unless scaled.
The relations specify successful calls and abstract updates, not EVM semantics.
Quantify over every applicable owner, question, branch, claim and checkpoint. -/
namespace Statoblast.Invariants.Capital

private def scale : Nat := 10^9
private def bps : Nat := 10000
private def precision : Nat := 10^18
private def ceilDiv (a b : Nat) := (a + b - 1) / b

/-- Raw collateral across all universes of one settlement clone. Aggregate
distinct frozen reserve IDs once. Sealed source cash is represented only by
the unassigned balance. Purchase fees paid directly to capital never enter. -/
structure Custody where
  balance : Nat
  active : Nat
  frozen : Nat
  escrow : Nat
  owed : Nat
  unassigned : Nat

def liabilities (c : Custody) := c.active + c.frozen + c.escrow + c.owed + c.unassigned

def «I-SOLVENCY» (c : Custody) : Prop := liabilities c ≤ c.balance

theorem empty_solvent : «I-SOLVENCY» ⟨0, 0, 0, 0, 0, 0⟩ := by simp [«I-SOLVENCY», liabilities]

/-- Reclassifying active cash as a frozen reserve consumes no additional assets. -/
theorem freeze_preserves {c : Custody} (h : «I-SOLVENCY» c) {n : Nat} (fits : n ≤ c.active) :
    «I-SOLVENCY» { c with active := c.active - n, frozen := c.frozen + n } := by
  simp [«I-SOLVENCY», liabilities] at *
  omega

/-- Only auction cash enters from outside. Parent cash already backs the source. -/
theorem activate_preserves {c : Custody} (h : «I-SOLVENCY» c) {parent : Nat}
    (funded : parent ≤ c.unassigned) (auction : Nat) :
    «I-SOLVENCY» { c with balance := c.balance + auction, active := c.active + parent + auction, unassigned := c.unassigned - parent } := by
  simp [«I-SOLVENCY», liabilities] at *
  omega

theorem duplicate_source : ¬ «I-SOLVENCY» ⟨10, 7, 0, 0, 0, 10⟩ := by simp [«I-SOLVENCY», liabilities]

/-- Positive purchase reservation BEFORE minting, at the conservative price.
Repair and falling prices do not satisfy the preconditions of a purchase. -/
def «I-CAPACITY» (active demand cash reserved : Nat) : Prop :=
  0 < cash ∧ reserved = demand + cash ∧ reserved ≤ active

theorem two_purchases {cap demand a b d₁ d₂ : Nat}
    (first : «I-CAPACITY» cap demand a d₁) (second : «I-CAPACITY» cap d₁ b d₂) :
    demand + a + b ≤ cap := by
  rw [← first.2.1, ← second.2.1]
  exact second.2.2

theorem stale_capacity : «I-CAPACITY» 10 9 1 10 ∧ ¬ «I-CAPACITY» 10 10 1 11 := by simp [«I-CAPACITY»]

def «I-DEMAND-SYNC» (active demand : Nat) : Prop := demand = active

theorem sync_after_release {active demand n : Nat} (h : «I-DEMAND-SYNC» active demand)
    (fits : n ≤ active) :
    «I-DEMAND-SYNC» (active - n) (demand - n) ∧ demand - n + n = active := by
  unfold «I-DEMAND-SYNC» at *
  omega

/-- One key identifies a beneficiary's entire entitlement in its settlement
domain, or a separately redeemable slice. A sibling branch can have another key. -/
structure ClaimKey where
  pool : Nat
  universeId : Nat
  kind : Nat
  origin : Nat
  id : Nat
  deriving DecidableEq

def «I-CLAIM-UNIQUENESS» (consumed : List ClaimKey) : Prop := consumed.Nodup

theorem consume_iff (key : ClaimKey) (prior : List ClaimKey) :
    «I-CLAIM-UNIQUENESS» (key :: prior) ↔ key ∉ prior ∧ «I-CLAIM-UNIQUENESS» prior :=
  List.nodup_cons

theorem replay_fails (key : ClaimKey) (prior : List ClaimKey) :
    ¬ «I-CLAIM-UNIQUENESS» (key :: key :: prior) := by simp [«I-CLAIM-UNIQUENESS»]

/-- Independently allocated amounts and liabilities, excluding common clocks,
inherited snapshots and the parent's still-unassigned cash. -/
structure Branch where
  cash : Nat
  claims : Nat
  backing : Nat
  commitment : Nat

def «I-BRANCH-ISOLATION» (touched : Nat) (before after : Nat → Branch) : Prop :=
  ∀ sibling, sibling ≠ touched → after sibling = before sibling

theorem local_update (state : Nat → Branch) (child : Nat) (next : Branch) :
    «I-BRANCH-ISOLATION» child state (fun i => if i = child then next else state i) := by
  intro i other
  simp [other]

theorem isolation_composes {a b c : Nat → Branch} {i : Nat}
    (first : «I-BRANCH-ISOLATION» i a b) (second : «I-BRANCH-ISOLATION» i b c) :
    «I-BRANCH-ISOLATION» i a c := fun j ne => (second j ne).trans (first j ne)

/-- For each successful origin registration, compare the actual root, ledger
namespace, immutable module addresses and admission response to factory data. -/
def «I-POOL-AUTHORITY» (root ledgerRoot : Nat) (deployed : Nat → Bool)
    (implementation expected policy configured : Nat) (modules pinned : List Nat)
    (admitted : Bool) : Prop :=
  deployed root = true ∧ ledgerRoot = root ∧ implementation = expected ∧
  modules = pinned ∧ policy = configured ∧ admitted = true

/-- Deltas attributable solely to the deposit or purchase, excluding lazy
checkpointing of existing positions. -/
inductive Funding
  | report (rep : Nat)
  | purchase (cash fee : Nat)

def «I-POOL-CUSTODY» (op : Funding) (reporterCredit settlementReceipt feeReceipt newProviderRep
    newCommitment : Nat) : Prop :=
  newProviderRep = 0 ∧ newCommitment = 0 ∧
  match op with
  | .report n => reporterCredit = n ∧ settlementReceipt = 0 ∧ feeReceipt = 0
  | .purchase n fee => reporterCredit = 0 ∧ settlementReceipt = n ∧ feeReceipt = fee

/-- Post-lot position before the possible pledge of free REP. Neither trading
collateral nor fee income enters the REP amount for a health check. -/
def «I-CAPITAL-HEALTH» (forked distressed canRepair : Bool)
    (pledged free pledgedAfter freeAfter : Nat) : Prop :=
  if forked || (distressed && !canRepair) then pledgedAfter = pledged ∧ freeAfter = free
  else pledgedAfter = pledged + free ∧ freeAfter = 0

def requiredRep (commitment price multiplier health : Nat) :=
  ceilDiv (ceilDiv (ceilDiv (commitment * price) precision * multiplier) bps * health) bps

def «I-CAPITAL-EXIT» (amount free pledged commitment price multiplier health eligible demand : Nat)
    (fresh openUniverse : Bool) : Prop :=
  0 < amount ∧ amount ≤ free + pledged ∧
  (amount > free → fresh = true ∧ openUniverse = true ∧ demand ≤ eligible ∧
    requiredRep commitment price multiplier health ≤ pledged - (amount - free))

/-- Pre-mint exchange rate on an existing question in a funded basket.
The unit price uses the basket's net cash with the fee carry removed. -/
def «I-SHARE-BACKING» (supply minimumRate questionUnits totalUnits net : Nat) : Prop :=
  0 < supply ∧ 0 < totalUnits ∧ questionUnits ≤ totalUnits ∧
  minimumRate ≤ (questionUnits * net / totalUnits) * (precision / scale) / supply

structure Deposit where
  game : Nat
  outcome : Nat
  index : Nat
  depositor : Nat
  principal : Nat
  rewardStart : Nat
  rewardEnd : Nat

def «I-REPORTER-CLAIMS» (sources : List Nat) (consumed : List (Nat × Nat × Nat))
    (original credited : Deposit) (paid burned due burnDue : Nat) : Prop :=
  original.game ≠ 0 ∧ original.game ∈ sources ∧ (original.game, original.outcome, original.index) ∉ consumed ∧
  credited = original ∧ paid ≤ due ∧ burned ≤ burnDue

/-- Recorded choices for one owner in one source universe. Abstention is valid. -/
def «I-FORK-CHOICE» (forkTime activatedAt choicePeriod recapPeriod cutoff activation : Nat)
    (choices : List (Nat × Nat)) : Prop :=
  cutoff = max forkTime activatedAt + choicePeriod ∧ activation = cutoff + recapPeriod ∧
  choices.length ≤ 1 ∧ ∀ c ∈ choices, c.1 < cutoff

def «I-BRANCH-AUCTION» (inventory unchosen sold burned lots repPerLot grid closingFloor
    capitalCredit cohortCommitment lotSize : Nat) : Prop :=
  inventory = unchosen ∧ sold + burned = inventory ∧ sold = lots * repPerLot ∧
  capitalCredit = sold ∧ cohortCommitment = lots * lotSize ∧
  (0 < lots → 0 < grid ∧ repPerLot % grid = 0 ∧ closingFloor ≤ repPerLot)

def «I-BID-REFUNDS» (bidder caller recipient lots filled lotSize amount : Nat)
    (finalized excluded settledBefore settledAfter : Bool) : Prop :=
  bidder = caller ∧ recipient ≠ 0 ∧ settledBefore = false ∧ settledAfter = true ∧ filled ≤ lots ∧
  (finalized = false → excluded = true ∧ filled = 0) ∧
  amount = (lots - filled) * lotSize ∧ amount > 0

def «I-PRICE-ACCEPTANCE» (accepted reportingOpen fresh funded : Bool)
    (observation oldTime oldExpiry expiry validity liquidation oldPrice checkpointPrice : Nat) : Prop :=
  (accepted = true → reportingOpen = true ∧ fresh = true ∧ funded = true ∧
    oldTime ≤ observation ∧ 0 < liquidation) ∧
  (if accepted && decide (oldTime < observation)
   then expiry = observation + validity ∧ checkpointPrice = oldPrice
   else expiry = oldExpiry)

def «I-BOUNDED-WORK» (commitmentAncestors maturityBranches : Nat) : Prop :=
  commitmentAncestors ≤ 192 ∧ maturityBranches ≤ 24

inductive CapitalCall | updatePrice | setDemand | exportChoice

def «I-MODULE-AUTHORITY» (op : CapitalCall) (caller feed settlement root controller
    host ledger target pinned : Nat) : Prop :=
  host = ledger ∧ (match op with
    | .updatePrice => caller = feed ∧ target = pinned
    | .setDemand => caller = settlement
    | .exportChoice => caller = root ∨ caller = controller)

def maximumPrice (rep commitment multiplier : Nat) :=
  (rep * bps / multiplier) * precision / commitment

def «I-HEALTHY-PRICE» (rep commitment price multiplier health : Nat) : Prop :=
  0 < commitment ∧ 0 < price ∧ 0 < multiplier ∧ bps ≤ health ∧
  (requiredRep commitment price multiplier health ≤ rep ↔
    price ≤ maximumPrice (rep * bps / health) commitment multiplier)

def «I-REP-PER-LOT» (rep commitment multiplier lots : Nat) : Prop :=
  0 < commitment ∧ 0 < multiplier ∧ 0 < lots ∧ (rep * bps) % multiplier = 0 ∧
  maximumPrice (lots * rep) (lots * commitment) multiplier = maximumPrice rep commitment multiplier

def «I-KEPT-COMMITMENT» (healthy : Bool) (commitment reduction eligible : Nat) : Prop :=
  reduction ≤ commitment ∧ eligible = (if healthy then commitment - reduction else 0)

structure Distress where
  since : Nat
  penalty : Nat
  deriving DecidableEq

/-- Clock projection before a subsequent free-REP pledge. -/
def «I-DISTRESS-AGE» (existing wasDistressed nowDistressed fresh : Bool)
    (cohort receiver result : Distress) (now : Nat) : Prop :=
  if !existing then result.since = cohort.since
  else if fresh && !nowDistressed then result.since = 0
  else if wasDistressed && nowDistressed then result = receiver
  else if nowDistressed then result.since = now ∧ result.penalty = 0
  else result.since = 0

def «I-RETIREMENT-MERGE» (commitment kept added nextCommitment nextKept : Nat) : Prop :=
  kept ≤ commitment ∧ nextCommitment = commitment + added ∧ nextKept = kept + added

theorem reduction_fixed {c k n c' k' : Nat} (h : «I-RETIREMENT-MERGE» c k n c' k') :
    c' - k' = c - k := by
  unfold «I-RETIREMENT-MERGE» at h
  omega

def «I-SELF-RESCUE» (prior amount required resulting clockBefore clockAfter : Nat)
    (success : Bool) : Prop :=
  0 < amount ∧ (success = true ↔ required ≤ prior + amount) ∧
  (if success then resulting = prior + amount ∧ clockAfter = 0
   else resulting = prior ∧ clockAfter = clockBefore)

def «I-FEE-UNIT-LIMIT» (units total net floor budget : Nat) : Prop :=
  let value := fun q => q * net / (total * scale)
  if net = 0 ∨ total = 0 ∨ value units < floor then budget = 0
  else budget ≤ units ∧ floor ≤ value (units - budget) ∧
    (budget < units → value (units - budget - 1) < floor)

def «I-MIN-CASH» (units numerator denominator remainder cash : Nat) : Prop :=
  let fits := fun c => units * numerator + remainder * denominator ≤ c * scale * denominator
  0 < denominator ∧ ceilDiv (units * numerator) denominator + remainder < 2^256 ∧
  fits cash ∧ (0 < cash → ¬ fits (cash - 1))

def «I-INCUMBENT-VALUE» (deposit openingUnits net purchased : Nat) : Prop :=
  if openingUnits = 0 then purchased = deposit * scale
  else 0 < net ∧ purchased * net ≤ deposit * scale * openingUnits ∧
    deposit * scale * openingUnits < (purchased + 1) * net

theorem incumbent_floor {d u n p : Nat} (h : «I-INCUMBENT-VALUE» d u n p) (live : u ≠ 0) :
    n * (u + p) ≤ (n + d * scale) * u := by
  simp [«I-INCUMBENT-VALUE», live] at h
  rw [Nat.mul_add, Nat.add_mul, Nat.mul_comm n p]
  exact Nat.add_le_add_left h.2.1 _

def «I-UNIT-REDEMPTION» (deposit returned : Nat) : Prop :=
  returned ≤ deposit ∧ deposit ≤ returned + 1

def «I-BACKING-FLOOR» (cash units remainder burned paid : Nat) : Prop :=
  let net := cash * scale - remainder
  0 < burned ∧ burned ≤ units ∧ remainder ≤ cash * scale ∧
  if burned = units then paid = cash
  else paid * units * scale ≤ burned * net ∧ burned * net < (paid + 1) * units * scale

inductive Change | mint | redeem

def «I-SHARE-ROUNDING» (op : Change) (units supply shares purchased weight : Nat) : Prop :=
  0 < shares ∧ match op with
  | .mint => weight ≤ purchased ∧ weight = (if supply = 0 then purchased else ceilDiv (shares * units) supply)
  | .redeem => shares ≤ supply ∧ weight = shares * units / supply

structure AccountStep where
  deposited : Nat
  withdrawn : Nat
  redeemable : Nat

def «I-SET-ROUND-TRIP» (checkpoints : List AccountStep) : Prop :=
  ∀ s ∈ checkpoints, s.withdrawn + s.redeemable ≤ s.deposited

def «I-VESTING-SPLIT» (single funded : Nat) (segments : List Nat) (expired : Bool) : Prop :=
  single = segments.sum ∧ single ≤ funded ∧ (expired = true → single = funded)

/-- Targets are rational numbers in scaled cash per unit. -/
structure Target where
  numerator : Nat
  denominator : Nat

def sameTarget (x y : Target) : Prop :=
  0 < x.denominator ∧ 0 < y.denominator ∧
  x.numerator * y.denominator = y.numerator * x.denominator

def «I-RUNOFF-TARGET» (parent child : Target)
    (activeNeed activeCash reserveNeed reserveCash deficit : Nat) : Prop :=
  sameTarget parent child ∧ deficit = (activeNeed - activeCash) + (reserveNeed - reserveCash)

def «I-PURCHASE-FEE» (cash principal annualBps seconds minimum fee : Nat) : Prop :=
  fee = max minimum (ceilDiv (min cash principal * annualBps * seconds) (bps * 365 * 86400))

def «I-DEFERRED-FEES» (caller canonical owed paid remaining otherBefore otherAfter : Nat)
    (payout : Nat) : Prop :=
  otherBefore = otherAfter ∧
  if 0 < payout ∧ 0 < owed then caller = canonical ∧ paid = owed ∧ remaining = 0
  else paid = 0 ∧ remaining = owed

/-- Fee collection decrements only the calling universe's part of the aggregate debt. -/
theorem fee_payment_preserves {c : Custody} (h : «I-SOLVENCY» c) {n : Nat}
    (funded : n ≤ c.owed) :
    «I-SOLVENCY» { c with balance := c.balance - n, owed := c.owed - n } := by
  simp [«I-SOLVENCY», liabilities] at *
  omega

/-- A synchronized pool at its capacity cannot reserve even one more raw unit. -/
theorem no_capacity {active demand reserved : Nat}
    (full : active ≤ demand) (cash : Nat) : ¬ «I-CAPACITY» active demand cash reserved := by
  unfold «I-CAPACITY»
  omega

theorem frozen_not_active : ¬ «I-DEMAND-SYNC» 7 (7 + 3) := by simp [«I-DEMAND-SYNC»]

theorem sibling_debit (a b : Nat → Branch) {i j : Nat} (other : j ≠ i)
    (less : (b j).cash < (a j).cash) : ¬ «I-BRANCH-ISOLATION» i a b := by
  intro h
  rw [h j other] at less
  exact Nat.lt_irrefl _ less

/-- Ceilings on the forward path invert to floors in reverse order. -/
private theorem ceiling_iff (a q : Nat) {d : Nat} (hd : 0 < d) :
    ceilDiv a d ≤ q ↔ a ≤ q * d := by
  unfold ceilDiv
  rw [← Nat.lt_succ_iff, Nat.div_lt_iff_lt_mul hd, Nat.succ_mul]
  omega

theorem healthy_price {r k p m h : Nat} (hk : 0 < k) (hp : 0 < p) (hm : 0 < m)
    (hh : bps ≤ h) : «I-HEALTHY-PRICE» r k p m h := by
  refine ⟨hk, hp, hm, hh, ?_⟩
  have pos : 0 < h := Nat.lt_of_lt_of_le (by decide : 0 < bps) hh
  unfold requiredRep maximumPrice
  rw [ceiling_iff _ _ (by decide : 0 < bps),
    ← Nat.le_div_iff_mul_le pos, ceiling_iff _ _ (by decide : 0 < bps),
    ← Nat.le_div_iff_mul_le hm, ceiling_iff _ _ (by decide : 0 < precision),
    Nat.mul_comm k p, Nat.le_div_iff_mul_le hk]

theorem grid_preserves_price {rep k m lots : Nat} (hk : 0 < k) (hm : 0 < m) (hl : 0 < lots)
    (grid : (rep * bps) % m = 0) : «I-REP-PER-LOT» rep k m lots := by
  refine ⟨hk, hm, hl, grid, ?_⟩
  unfold maximumPrice
  rw [Nat.mul_assoc lots rep, Nat.mul_div_assoc lots (Nat.dvd_of_mod_eq_zero grid),
    Nat.mul_assoc lots, Nat.mul_div_mul_left _ _ hl]

/-- An arithmetic proof of minimum cash that also handles zero claim weight
and nonzero carried fees, without truncating a negative cash difference. -/
theorem minimum_cash {u n d r : Nat} (hd : 0 < d)
    (fits : ceilDiv (u * n) d + r < 2^256) :
    «I-MIN-CASH» u n d r (ceilDiv (ceilDiv (u * n) d + r) scale) := by
  let c := ceilDiv (ceilDiv (u * n) d + r) scale
  have bound (z : Nat) : c ≤ z ↔ u * n + r * d ≤ z * scale * d := by
    unfold c
    rw [ceiling_iff _ _ (by decide : 0 < scale)]
    constructor
    · intro h
      have step := (ceiling_iff (u * n) (ceilDiv (u * n) d) hd).mp (Nat.le_refl _)
      have mul := Nat.mul_le_mul_right d h
      rw [Nat.add_mul] at mul
      omega
    · intro h
      have le : r ≤ z * scale :=
        Nat.le_of_mul_le_mul_right (by omega : r * d ≤ z * scale * d) hd
      have step := (ceiling_iff (u * n) (z * scale - r) hd).mpr (by
        rw [Nat.sub_mul]
        omega)
      omega
  refine ⟨hd, fits, (bound c).mp (Nat.le_refl c), ?_⟩
  change 0 < c → ¬ (u * n + r * d ≤ (c - 1) * scale * d)
  rw [← bound]
  omega

theorem minted_floor {deposit u n : Nat} (hu : 0 < u) (hn : 0 < n) :
    «I-INCUMBENT-VALUE» deposit u n (deposit * scale * u / n) := by
  rw [«I-INCUMBENT-VALUE», if_neg (Nat.ne_of_gt hu)]
  exact ⟨hn, Nat.div_mul_le_self _ _, (Nat.div_lt_iff_lt_mul hn).mp (Nat.lt_succ_self _)⟩

end Statoblast.Invariants.Capital
