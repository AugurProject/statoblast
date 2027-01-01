import Statoblast.Forks

/-! Specifications for successful calls, expressed in unbounded natural numbers.
Use raw units, nonzero divisors and representable results unless a predicate
explicitly models rejection. Quantify each local predicate over all relevant
observations of the same deployment, account and time. Theorems about these
projections do not establish that deployed bytecode refines them. -/
namespace Statoblast.Invariants.Auction
open Statoblast.Forks

/-! Each amount uses one frozen source. `pledged` is all its REP, `chosen` the
REP that chose any branch and `own` the REP that chose this one. -/
def «I-BRANCH-CASH» (cash pledged chosen own limit allocated : Nat) : Prop :=
  0 < pledged ∧ own ≤ chosen ∧ chosen ≤ pledged ∧ allocated = carried cash pledged chosen own limit

theorem allocation_unique {cash r s own l a b : Nat}
    (x : «I-BRANCH-CASH» cash r s own l a) (y : «I-BRANCH-CASH» cash r s own l b) :
    a = b := x.2.2.2.trans y.2.2.2.symm

def «I-BRANCH-ROUNDING» (cash assigned branches : Nat) : Prop :=
  assigned ≤ cash ∧ cash - assigned < branches

private theorem floor_sum (cash total : Nat) (ks : List Nat) (ht : 0 < total) :
    cash * ks.sum ≤ (ks.map (fun k => parentShare cash k total)).sum * total +
      ks.length * (total - 1) := by
  induction ks with
  | nil => simp
  | cons k ks ih =>
    have rem := Nat.mod_lt (cash * k) ht
    have div := Nat.mod_add_div (cash * k) total
    rw [Nat.mul_comm total] at div
    simp only [List.sum_cons, List.map_cons, List.length_cons, Nat.add_mul, Nat.mul_add,
      Nat.one_mul, parentShare] at *
    omega

/-- Once all REP has chosen, both shares agree and the limit never binds. -/
theorem carried_when_all_chose (cash total own limit : Nat) :
    carried cash total total own limit = parentShare cash own total := by
  unfold carried
  split
  · simp [parentShare, *]
  · exact Nat.max_eq_left (Nat.min_le_left _ _)

theorem rounding_from_allocations {cash total : Nat} {limit : Nat → Nat} {ks : List Nat}
    (ht : 0 < total) (allChosen : ks.sum = total) :
    «I-BRANCH-ROUNDING» cash (ks.map fun k => carried cash total total k (limit k)).sum ks.length := by
  simp only [carried_when_all_chose]
  have lower := floor_sum cash total ks ht
  rw [allChosen] at lower
  have pos : 0 < ks.length := by
    cases ks <;> simp_all
  have strict := Nat.mul_lt_mul_of_pos_left (show total - 1 < total by omega) pos
  have lt : cash < (ks.map (fun k => parentShare cash k total)).sum + ks.length := by
    apply Nat.lt_of_mul_lt_mul_right (a := total)
    rw [Nat.add_mul]
    omega
  exact ⟨parentBudget ks ht (Nat.le_of_eq allChosen), by omega⟩

/-- Half the REP chose one branch. Its limit of 60 leaves 40 of 100 behind. -/
theorem unchosen_is_not_dust : ¬ «I-BRANCH-ROUNDING» 100 (carried 100 2 1 1 60) 1 := by
  unfold «I-BRANCH-ROUNDING»
  decide

/-- `branches` lists what each branch carries, whether or not it has activated.
`held` is the source cash that custody has not yet assigned to a branch. -/
def «I-LOCKED-FORK-CASH» (source locked held : Nat) (branches : List Nat) : Prop :=
  locked + branches.sum = source ∧ locked ≤ held

theorem locked_through_activation {source locked : Nat} (active pending : List Nat)
    (split : locked + (active ++ pending).sum = source) :
    «I-LOCKED-FORK-CASH» source locked (source - active.sum) (active ++ pending) := by
  refine ⟨split, ?_⟩
  have both : (active ++ pending).sum = active.sum + pending.sum := by
    clear split
    induction active with
    | nil => simp
    | cons n ns ih => simp only [List.cons_append, List.sum_cons, ih, Nat.add_assoc]
  omega

/-- One owner who chose the branch. `levels` counts commitment tree levels. -/
structure LeftoverShare where
  commitment : Nat
  share : Nat
  levels : Nat

def «I-LEFTOVER-REP» (leftover step total : Nat) (rows : List LeftoverShare) : Prop :=
  0 < step ∧ (rows.map LeftoverShare.commitment).sum = total ∧
  (rows.map LeftoverShare.share).sum = step * (leftover / step) ∧
  ∀ r ∈ rows, r.share % step = 0 ∧
    r.share * total < leftover * r.commitment + r.levels * step * total ∧
    leftover * r.commitment < r.share * total + r.levels * step * total

theorem leftover_residue {leftover step total : Nat} {rows : List LeftoverShare}
    (h : «I-LEFTOVER-REP» leftover step total rows) :
    (rows.map LeftoverShare.share).sum ≤ leftover ∧
      leftover - (rows.map LeftoverShare.share).sum < step := by
  have div := Nat.mod_add_div leftover step
  have rem := Nat.mod_lt leftover h.1
  rw [h.2.2.1]
  omega

/-- Display conversion for an activated child. Its active second one is
inherited + 1. The live settlement clock additionally stops at the fork. -/
def «I-BRANCH-CLOCK» (activation inherited wall logical : Nat) : Prop :=
  0 < activation ∧ wall < 2^48 ∧ logical < 2^48 ∧
  logical = inherited + (wall - (activation - 1))

theorem running_inverse {activation inherited wall logical : Nat}
    (h : «I-BRANCH-CLOCK» activation inherited wall logical) (running : activation ≤ wall) :
    wall = activation - 1 + (logical - inherited) := by
  unfold «I-BRANCH-CLOCK» at h
  omega

/-- The stored pair is the outcome and the fixing ancestor's deadline. -/
def «I-FIRST-FIXING» (prior inherited : Option (Nat × Nat)) (outcome deadline : Nat) : Prop :=
  inherited = prior.orElse (fun _ => some (outcome, deadline))

theorem invalid_is_fixed {d o t : Nat} {next : Option (Nat × Nat)}
    (h : «I-FIRST-FIXING» (some (0, d)) next o t) : next = some (0, d) := h

structure FeeCharge where
  charged : Bool
  units : Nat
  cash : Nat
  carry : Nat

/-- One fee debit in isolation at the checkpoint. Principal and budget
are scaled claim units. The fee carry pools sub-unit amounts. -/
def «I-RESOLUTION-FEE» (prev next : FeeCharge) (principal annualBps seconds budget escrow : Nat)
    (funded : Bool) : Prop :=
  let request := ceilDiv (principal * annualBps * seconds) (10000 * 365 * 86400)
  let first := funded && !prev.charged && decide (0 < request)
  let debit := if first then min request budget else 0
  let value := debit * (prev.cash * 10^9 - prev.carry) / prev.units + prev.carry
  prev.carry < 10^9 ∧ prev.carry ≤ prev.cash * 10^9 ∧
  next.charged = (prev.charged || first) ∧ next.units + debit = prev.units ∧
  escrow = value / 10^9 ∧ next.carry = value % 10^9 ∧ next.cash + escrow = prev.cash

def «I-FORK-SHORTFALL» (escrow threshold divisor pulled remaining newClaim otherDebit : Nat) : Prop :=
  0 < escrow ∧ 0 < threshold ∧ 5 ≤ divisor ∧ pulled = threshold - escrow ∧
  remaining + threshold / divisor = max escrow threshold ∧ newClaim = 0 ∧ otherDebit = 0

theorem fork_balance {e t d p r n o : Nat} (h : «I-FORK-SHORTFALL» e t d p r n o) :
    e + p = r + t / d := by
  unfold «I-FORK-SHORTFALL» at h
  omega

inductive BidAction
  | submit
  | settle (filled : Nat)
  | hold
  | repeatClaim
  | exportChoice (current : Nat)

/-- `hold` keeps lots in a separate position. `settle` covers a losing bid with
zero lots and every claim that credits lots to the bidder's own position. -/
def «I-CLAIM-BEFORE-FORK» (action : BidAction) (pending remaining credited exported : Nat) : Prop :=
  match action with
  | .submit => remaining = pending + 1 ∧ credited = 0 ∧ exported = 0
  | .settle filled => remaining + 1 = pending ∧ credited = filled ∧ exported = 0
  | .hold => remaining = pending ∧ credited = 0 ∧ exported = 0
  | .repeatClaim => remaining = pending ∧ credited = 0 ∧ exported = 0
  | .exportChoice current => pending = 0 ∧ remaining = 0 ∧ credited = 0 ∧ exported = current

/-! Auction projections. Prices are attoREP per lot. -/
def «I-WINNING-LOTS» (s : Sale) (filled price : Nat) : Prop :=
  Ranked s ∧ (∀ j, 0 < j → j ≤ s.demand → s.limit j ≤ s.inventory / s.cap) ∧
  filled = min s.cap s.demand ∧ (0 < filled → price = s.limit filled)

/-- The cap on each bid means the REP for sale always covers the winners. -/
theorem winners_funded {s : Sale} {filled price : Nat} (h : «I-WINNING-LOTS» s filled price) :
    filled * price ≤ s.inventory := by
  obtain ⟨_, capped, rfl, same⟩ := h
  by_cases zero : min s.cap s.demand = 0
  · simp [zero]
  have le := capped (min s.cap s.demand) (by omega) (Nat.min_le_right _ _)
  rw [same (by omega)]
  exact Nat.le_trans (Nat.mul_le_mul (Nat.min_le_left _ _) le) (Nat.mul_div_le _ _)

/-- The general affordable prefix gives the same result without a price floor. -/
theorem winning_lots_of_sale {s : Sale} (sorted : Ranked s) (free : s.floor = 0)
    (capped : ∀ j, 0 < j → j ≤ s.demand → s.limit j ≤ s.inventory / s.cap) :
    «I-WINNING-LOTS» s s.filled (s.price s.filled) :=
  ⟨sorted, capped, filled_of_capped free capped, fun _ => by simp [Sale.price, free]⟩

/-- `kept` stays in the auction only if the token refuses the burn address. -/
def «I-NET-PROCEEDS» (filled lot deficit gross net burned kept : Nat) (sinkAccepts : Bool) : Prop :=
  gross = filled * lot ∧ net = min gross deficit ∧
  burned = (if sinkAccepts then gross - net else 0) ∧ net + burned + kept = gross

theorem reconciles (filled lot deficit : Nat) (accepts : Bool) :
    let gross := filled * lot
    let surplus := gross - deficit
    «I-NET-PROCEEDS» filled lot deficit gross (min gross deficit)
      (if accepts then surplus else 0) (if accepts then 0 else surplus) accepts := by
  cases accepts <;> refine ⟨rfl, rfl, ?_, ?_⟩ <;> simp <;> omega

/-- REP lost when a lot's equal share is rounded down to the bid grid. -/
def «I-AUCTION-ROUNDING» (inventory lots step maximum : Nat) : Prop :=
  maximum = inventory / lots / step * step ∧
  (lots ≤ 1 ∨ 100 * (inventory / lots - maximum) < inventory / lots)

theorem opening_rounding {shortfall minimum inventory step : Nat}
    (hm : 0 < minimum) (hs : 0 < step) :
    «I-AUCTION-ROUNDING» inventory (targetLots shortfall minimum inventory step) step
      (maximumBid shortfall minimum inventory step) := by
  refine ⟨rfl, ?_⟩
  by_cases many : 1 < targetLots shortfall minimum inventory step
  · right
    have wide := wideLots hm hs many
    have div := Nat.mod_add_div (inventory / targetLots shortfall minimum inventory step) step
    have rem := Nat.mod_lt (inventory / targetLots shortfall minimum inventory step) hs
    rw [Nat.mul_comm step] at div
    unfold maximumBid
    omega
  · left
    omega

/-- Three lots of 100 attoREP would each lose 16 to a grid of 21. The auction
offers one lot instead. -/
theorem dust_boundary :
    ¬ «I-AUCTION-ROUNDING» 300 3 21 84 ∧ targetLots 3 1 300 21 = 1 ∧
    maximumBid 3 1 300 21 = 294 := by
  unfold «I-AUCTION-ROUNDING»
  decide

/-- `records` holds branch choices, pledged REP, commitments, collateral and bids. -/
def «I-AUCTION-PRICE-INDEPENDENCE» {Records Price Result : Type}
    (result : Records → Price → Result) : Prop :=
  ∀ records p q, result records p = result records q

/-- Filling only lots that a reported price fully backs would break the rule. -/
theorem backing_floor_reads_price :
    ¬ «I-AUCTION-PRICE-INDEPENDENCE» (fun inventory price : Nat => inventory / price) := by
  intro h
  exact absurd (h 10 1 2) (by decide)

/-- Cursor is a rank in the frozen price/time order, not a bid ID. -/
structure Winner where
  id : Nat
  rank : Nat
  filled : Nat
  claimed : Bool

def «I-WINNER-CURSOR» (order : List Winner) (cutoff returned : Nat) : Prop :=
  returned = ((order.find? fun w => decide (cutoff < w.rank ∧ 0 < w.filled) &&
    !w.claimed).map Winner.id).getD 0

structure Accumulator where
  rate : Nat
  carry : Nat
  unallocated : Nat
  remaining : Nat

def «I-FEES-PER-LOT» (prev next : Accumulator) (award lots paid : Nat) : Prop :=
  let scaled := award * 10^18 + prev.carry
  0 < lots ∧ lots ≤ prev.remaining ∧ next.remaining + lots = prev.remaining ∧
  next.rate = prev.rate + (if award = 0 then 0 else scaled / prev.remaining) ∧
  next.carry = (if award = 0 then prev.carry else scaled % prev.remaining) ∧
  paid = lots * next.rate / 10^18 ∧ next.unallocated + paid = prev.unallocated + award

/-- One node, quantified over all nodes. Subtrees carry their ordered keys to
make the ordering check global, including the submission ID tie-break. -/
structure TreeSummary where
  height : Nat
  lots : Nat
  keys : List (Nat × Nat)

def priority (a b : Nat × Nat) := a.1 < b.1 ∨ (a.1 = b.1 ∧ a.2 < b.2)

def «I-BID-TREE» (left right node : TreeSummary) (key : Nat × Nat)
    (ownLots : Nat) : Prop :=
  node.height = max left.height right.height + 1 ∧ left.height ≤ right.height + 1 ∧
  right.height ≤ left.height + 1 ∧ node.lots = left.lots + ownLots + right.lots ∧
  node.keys = left.keys ++ key :: right.keys ∧ node.keys.Pairwise priority ∧
  node.keys.length < 2^96 ∧ node.height ≤ 137

/-- `prior` counts lots ranked ahead of the bid. -/
def «I-EARLY-REFUND» (prior target lots lot refund : Nat) : Prop :=
  refund = if target ≤ prior then lots * lot else 0

/-- Lots ranked ahead never decrease, so an excluded bid never fills. -/
theorem excluded_stays_excluded {prior target prior' : Nat}
    (excluded : target ≤ prior) (more : prior ≤ prior') (lots : Nat) :
    min (prior' + lots) target - min prior' target = 0 := by
  omega

def «I-CLAIM-ORDER» (rate lots preview first second : Nat) : Prop :=
  preview = lots * rate / 10^18 ∧ first = preview ∧ second = preview

theorem fixed_award {a b a' b' : Accumulator} {n x y : Nat}
    (left : «I-FEES-PER-LOT» a a' 0 n x) (right : «I-FEES-PER-LOT» b b' 0 n y)
    (same : a.rate = b.rate) : «I-CLAIM-ORDER» a.rate n (n * a.rate / 10^18) x y := by
  simp [«I-FEES-PER-LOT»] at left right
  simp [«I-CLAIM-ORDER», left.2.2.2.2.2.1, right.2.2.2.2.2.1,
    left.2.2.2.1, right.2.2.2.1, same]

/-! Escalation results. A missing leader is distinct from outcome zero. -/
/-- The second-largest stake. -/
def bindingCapital (i y n : Nat) := max (min i y) (min (max i y) n)

def leader (i y n : Nat) : Option Nat :=
  if i > y ∧ i > n then some 0
  else if y > i ∧ y > n then some 1
  else if n > i ∧ n > y then some 2
  else none

def «I-BINDING-CAPITAL» (i y n cost threshold : Nat) (nonDecision : Bool) (outcome : Option Nat) : Prop :=
  nonDecision = decide (threshold ≤ bindingCapital i y n) ∧
  outcome = (if cost ≤ bindingCapital i y n then none
             else if i + y + n = 0 then some 0 else leader i y n)

def «I-CURVE-CLOSE» (cost : Nat → Nat) (binding lastOpen : Nat) : Prop :=
  cost lastOpen ≤ binding ∧ binding < cost (lastOpen + 1)

theorem close_unique {cost : Nat → Nat} {m a b : Nat}
    (ordered : ∀ i j, i ≤ j → cost i ≤ cost j)
    (x : «I-CURVE-CLOSE» cost m a) (y : «I-CURVE-CLOSE» cost m b) :
    a = b := by
  unfold «I-CURVE-CLOSE» at *
  rcases Nat.lt_trichotomy a b with lt | eq | gt
  · have := ordered (a + 1) b lt
    omega
  · exact eq
  · have := ordered (b + 1) a gt
    omega

def partitions (curve : Nat → Nat) (a b c : Nat) :=
  curve c - curve a = (curve b - curve a) + (curve c - curve b)

def «I-PAYOUT-SPLIT» (pay burn : Nat → Nat) (a b c : Nat) : Prop :=
  partitions pay a b c ∧ partitions burn a b c

theorem payout_split {pay burn : Nat → Nat} {a b c : Nat}
    (p : ∀ i j, i ≤ j → pay i ≤ pay j) (q : ∀ i j, i ≤ j → burn i ≤ burn j)
    (ab : a ≤ b) (bc : b ≤ c) : «I-PAYOUT-SPLIT» pay burn a b c := by
  have := p a b ab
  have := p b c bc
  have := q a b ab
  have := q b c bc
  unfold «I-PAYOUT-SPLIT» partitions
  omega

/-! Feed arithmetic and accepted observations. The two helpers revert independently. -/
def liquidation (p e : Nat) := p * 10^7 / (10^7 + e)

def «I-PRICE-BOUNDS» (p e : Nat) (lower upper : Option Nat) : Prop :=
  let limit := 2^256 - 1
  p ≤ limit ∧
  lower = (if e < 10^7 then some (liquidation p e) else none) ∧
  upper = (if e < 10^7 ∧ p ≤ limit * (10^7 - e) / 10^7
    then some (ceilDiv (p * 10^7) (10^7 - e)) else none)

structure Canonical where
  price : Nat
  epoch : Nat
  stamp : Nat
  cashLimit : Nat

/-- Only one report can be pending, so each accepted one is strictly newer. -/
def «I-PRICE-UPDATES» (prev next : Canonical) (stamp price collateral base : Nat) : Prop :=
  base ≤ collateral ∧ prev.stamp < stamp ∧
  next = ⟨price, prev.epoch + 1, stamp, (collateral - base) * 100⟩

theorem acceptance_advances {a b : Canonical} {t p c base : Nat}
    (h : «I-PRICE-UPDATES» a b t p c base) : b.epoch = a.epoch + 1 ∧ a.stamp < b.stamp := by
  obtain ⟨_, newer, rfl⟩ := h
  exact ⟨rfl, newer⟩

/-- At each completed recovery, the stored observation is the final report
timestamp plus the challenge period. Only acceptance runs the sponsor's batch. -/
def «I-REPORT-RECOVERY» (reported period observation now window : Nat)
    (accepted terminalBefore terminalAfter : Bool) (attempts : Nat) : Prop :=
  observation = reported + period ∧ (accepted = true → now < observation + window) ∧
  terminalBefore = false ∧ terminalAfter = true ∧ attempts ≤ 1 ∧ (accepted = false → attempts = 0)

/-- Index and owner for each attempted operation. A normal failed subcall
is still an attempt. So is an operation skipped because the batch is past its
deadline or outside its price bounds. A reverted outer call commits no batch. -/
def «I-SPONSOR-ORDER» (sponsor count : Nat) (attempts : List (Nat × Nat)) : Prop :=
  attempts = (List.range count).map (fun i => (i, sponsor))

/-- The minimum quote precedes the narrower uint128 submission checks. -/
def «I-REPORT-FUNDING» (cashMin repMin price e : Nat) (quoted : Option Nat) : Prop :=
  let needed := ceilDiv (repMin * 10^18) price
  quoted = if 0 < price ∧ e < 10^7 ∧ 0 < liquidation price e ∧ needed < 2^256
           then some (max cashMin needed) else none

theorem funding_minimal {cashMin repMin price e quoted : Nat}
    (h : «I-REPORT-FUNDING» cashMin repMin price e (some quoted)) (x : Nat) :
    quoted ≤ x ↔ cashMin ≤ x ∧ repMin * 10^18 ≤ x * price := by
  simp only [«I-REPORT-FUNDING»] at h
  split at h
  · rename_i ok
    simp only [Option.some.injEq] at h
    rw [h, Nat.max_le, ceilDiv_le ok.1]
  · contradiction

/-- OpenOracle withdraw/withdrawTo only. A key is (credit owner, token).
A stored balance of one is the empty initialized slot. Model the debit
separately from any additional operations initiated by the recipient. -/
abbrev Credits := Nat × Nat → Nat

def «I-ESCROW-DELIVERY» (prev next : Credits) (caller token recipient request sent : Nat) : Prop :=
  recipient ≠ 0 ∧ sent = min request (prev (caller, token) - 1) ∧
  next (caller, token) + sent = prev (caller, token) ∧
  ∀ key, key ≠ (caller, token) → next key = prev key

def withdraw (prev : Credits) (caller token request : Nat) : Credits :=
  fun key => if key = (caller, token) then prev key - min request (prev key - 1) else prev key

theorem withdrawal_debit (prev : Credits) (caller token recipient request : Nat)
    (nonzero : recipient ≠ 0) :
    «I-ESCROW-DELIVERY» prev (withdraw prev caller token request) caller token recipient request
      (min request (prev (caller, token) - 1)) := by
  refine ⟨nonzero, rfl, ?_, ?_⟩
  · simp [withdraw]
    omega
  · intro key other
    simp [withdraw, other]

theorem withdrawal_isolated {prev next : Credits} {caller token recipient request sent user asset : Nat}
    (step : «I-ESCROW-DELIVERY» prev next caller token recipient request sent)
    (other : user ≠ caller ∨ asset ≠ token) : next (user, asset) = prev (user, asset) :=
  step.2.2.2 _ (by simp; omega)

theorem outsider_cannot_release :
    let balances : Credits := fun key => if key = (5, 1) then 21 else 0
    withdraw balances 3 1 20 (5, 1) = 21 ∧ withdraw balances 5 1 20 (5, 1) = 1 := by
  decide

end Statoblast.Invariants.Auction
