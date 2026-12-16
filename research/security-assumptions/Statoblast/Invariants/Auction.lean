import Statoblast.Forks

/-! Specifications for successful calls, expressed in unbounded natural numbers.
Use raw units, nonzero divisors and representable results unless a predicate
explicitly models rejection. Quantify each local predicate over all relevant
observations of the same deployment, account and time. Theorems about these
projections do not establish that deployed bytecode refines them. -/
namespace Statoblast.Invariants.Auction
open Statoblast.Forks

/-! A choice changes the cumulative branch allocation, never the source snapshot. -/
def «I-BRANCH-CASH» (cash total chosen allocated : Nat) : Prop :=
  0 < total ∧ chosen ≤ total ∧ allocated = parentShare cash chosen total

theorem allocation_unique {cash total k a b : Nat}
    (x : «I-BRANCH-CASH» cash total k a) (y : «I-BRANCH-CASH» cash total k b) :
    a = b := x.2.2.trans y.2.2.symm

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

theorem rounding_from_allocations {cash total : Nat} {ks : List Nat}
    (ht : 0 < total) (allChosen : ks.sum = total) :
    «I-BRANCH-ROUNDING» cash (ks.map (fun k => parentShare cash k total)).sum ks.length := by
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

theorem unchosen_is_not_dust : ¬ «I-BRANCH-ROUNDING» 100 (parentShare 100 1 2) 1 := by
  unfold «I-BRANCH-ROUNDING» parentShare
  decide

structure Recovery where
  units : Nat
  supply : Nat
  recovered : Nat

def «I-PARTIAL-RECOVERY» (cash total paid : Nat) (rows : List Recovery) : Prop :=
  0 < total ∧ (∀ r ∈ rows, 0 < r.supply ∧ r.recovered ≤ r.supply) ∧
  (rows.map Recovery.units).sum ≤ total ∧
  paid = cash * (rows.map fun r => r.units * r.recovered / r.supply).sum / total

structure Right where
  shares : Nat
  spent : Nat
  credits : Nat
  childShares : Nat

def Right.amount (r : Right) := r.shares - r.spent + r.credits

/-- Per outcome. A complete-set claim uses the same n for all three outcomes. -/
def «I-RECOVERY-RIGHTS» (prev next : Right) (n : Nat) : Prop :=
  prev.spent ≤ prev.shares ∧ n ≤ prev.amount ∧ next.shares = prev.shares ∧
  next.credits = prev.credits - n ∧ next.spent = prev.spent + (n - prev.credits) ∧
  next.childShares = prev.childShares

theorem exact_spend {a b : Right} {n : Nat} (h : «I-RECOVERY-RIGHTS» a b n) :
    b.amount + n = a.amount ∧ b.spent ≤ b.shares := by
  unfold «I-RECOVERY-RIGHTS» Right.amount at *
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
  | claim (filled : Nat)
  | repeatClaim
  | exportChoice (current : Nat)

def «I-CLAIM-BEFORE-FORK» (action : BidAction) (pending remaining credited exported : Nat) : Prop :=
  match action with
  | .submit => remaining = pending + 1 ∧ credited = 0 ∧ exported = 0
  | .claim filled => remaining + 1 = pending ∧ credited = filled ∧ exported = 0
  | .repeatClaim => remaining = pending ∧ credited = 0 ∧ exported = 0
  | .exportChoice current => pending = 0 ∧ remaining = 0 ∧ credited = 0 ∧ exported = current

/-! Auction projections. Prices are attoREP per lot except for the feed quote. -/
def «I-FUNDED-PREFIX» (s : Sale) (filled : Nat) : Prop :=
  Ranked s ∧ ∀ j, j ≤ filled ↔ s.fits j

theorem longest_prefix {s : Sale} (sorted : Ranked s) : «I-FUNDED-PREFIX» s s.filled :=
  ⟨sorted, fits_iff sorted⟩

theorem higher_floor {s : Sale} {floor : Nat} (sorted : Ranked s) (h : s.floor ≤ floor) :
    ({s with floor := floor} : Sale).filled ≤ s.filled := by
  let raised := {s with floor := floor}
  obtain ⟨cap, demand, budget⟩ := filledFits raised
  apply (fits_iff sorted _).mpr
  refine ⟨cap, demand, Nat.le_trans (Nat.mul_le_mul_left raised.filled ?_) budget⟩
  simp only [Sale.price, raised]
  omega

def «I-NET-PROCEEDS» (filled lot deficit gross net burned : Nat) : Prop :=
  gross = filled * lot ∧ net = min gross deficit ∧ net + burned = gross

theorem reconciles (filled lot deficit : Nat) :
    let gross := filled * lot
    «I-NET-PROCEEDS» filled lot deficit gross (min gross deficit) (gross - deficit) := by
  refine ⟨rfl, rfl, ?_⟩
  omega

def «I-AUCTION-ROUNDING» (deficit price multiplier lot : Nat) : Prop :=
  ceilDiv deficit lot ≤ 1 ∨
    lotFloor lot price multiplier * (10^18 * 10000 * 100) < lot * multiplier * 101 * price

/-- Strictly below the ceiling of a rational is strictly below that rational. -/
theorem opening_rounding {deficit minimum price multiplier : Nat} (hm : 0 < minimum) :
    «I-AUCTION-ROUNDING» deficit price multiplier (finalLot deficit minimum price multiplier) := by
  rcases (finalLotSized (deficit := deficit) (price := price) (multiplier := multiplier) hm).2 with one | many
  · exact Or.inl one
  · right
    unfold roundingLimit at many
    exact Nat.lt_of_not_ge (fun h => (Nat.not_le.mpr many) ((ceilDiv_le (by decide)).mpr h))

/-- The two 19,001-unit lots meet the grid after rounding, but exceed the
tolerance against exact backing. Resizing must leave one 38,002-unit lot. -/
theorem dust_boundary :
    ¬ «I-AUCTION-ROUNDING» 38002 (10^15) 10500 19001 ∧
    finalLot 38002 19001 (10^15) 10500 = 38002 := by
  unfold «I-AUCTION-ROUNDING»
  decide

def «I-CLOSING-QUOTE» (q : Quote) (deadline exposure inventory : Nat) (eligible : Bool) : Prop :=
  eligible = q.closing deadline exposure inventory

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
  claimed : Nat
  keys : List (Nat × Nat)

def priority (a b : Nat × Nat) := a.1 < b.1 ∨ (a.1 = b.1 ∧ a.2 < b.2)

def «I-BID-TREE» (left right node : TreeSummary) (key : Nat × Nat)
    (ownLots claimedWinning : Nat) : Prop :=
  node.height = max left.height right.height + 1 ∧ left.height ≤ right.height + 1 ∧
  right.height ≤ left.height + 1 ∧ node.lots = left.lots + ownLots + right.lots ∧
  node.claimed = left.claimed + claimedWinning + right.claimed ∧
  node.keys = left.keys ++ key :: right.keys ∧ node.keys.Pairwise priority ∧
  node.keys.length < 2^96 ∧ node.height ≤ 137

def «I-EARLY-REFUND» (prior cap inventory minimum lots lot refund : Nat) : Prop :=
  refund = if min cap (inventory / minimum) ≤ prior then lots * lot else 0

theorem excluded_stays_excluded {prior cap inventory minimum prior' cap' floor : Nat}
    (price : 0 < minimum) (excluded : min cap (inventory / minimum) ≤ prior)
    (more : prior ≤ prior') (less : cap' ≤ cap) :
    min cap' (inventory / max minimum floor) ≤ prior' := by
  have : inventory / max minimum floor ≤ inventory / minimum :=
    Nat.div_le_div_left (Nat.le_max_left minimum floor) price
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
def median (i y n : Nat) := max (min i y) (min (max i y) n)

def leader (i y n : Nat) : Option Nat :=
  if i > y ∧ i > n then some 0
  else if y > i ∧ y > n then some 1
  else if n > i ∧ n > y then some 2
  else none

def «I-MEDIAN-OUTCOME» (i y n cost threshold : Nat) (nonDecision : Bool) (outcome : Option Nat) : Prop :=
  nonDecision = decide (threshold ≤ median i y n) ∧
  outcome = (if cost ≤ median i y n then none
             else if i + y + n = 0 then some 0 else leader i y n)

def «I-CURVE-CLOSE» (cost : Nat → Nat) (middle lastOpen : Nat) : Prop :=
  cost lastOpen ≤ middle ∧ middle < cost (lastOpen + 1)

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
  repLimit : Nat

def «I-PRICE-UPDATES» (prev next : Canonical) (stamp price collateral base rep : Nat) : Prop :=
  base ≤ collateral ∧ prev.stamp ≤ stamp ∧
  next = (if prev.stamp < stamp
    then ⟨price, prev.epoch + 1, stamp, (collateral - base) * 100, rep * 100⟩ else prev)

theorem equal_stamp {a b : Canonical} {p c base rep : Nat}
    (h : «I-PRICE-UPDATES» a b a.stamp p c base rep) : b = a := by
  simpa using h.2.2

/-- At each completed recovery, the stored observation is the final report
timestamp plus the challenge period. A later canonical fallback is separate. -/
def «I-REPORT-RECOVERY» (reported period observation now window : Nat)
    (accepted terminalBefore terminalAfter : Bool) (attempts : Nat) : Prop :=
  observation = reported + period ∧ (accepted = true → now < observation + window) ∧
  terminalBefore = false ∧ terminalAfter = true ∧ attempts ≤ 1

def «I-GROWTH-FLOOR» (canonical epoch floor proofEpoch effective : Nat) : Prop :=
  effective = if epoch = proofEpoch then max canonical floor else canonical

/-- Index and owner for each attempted operation. A normal failed subcall
is still an attempt. A reverted outer call produces no committed batch. -/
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
