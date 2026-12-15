import Std

/-! Arithmetic projection of SecurityPoolSettlementMath and the price branches
    in SecurityPoolSettlementBook._priceRedemption. Use Nat on inputs for which
    the contract's size, backing and source guards are satisfied. -/
namespace Statoblast.BookMath

def scale : Nat := 1000000000

structure Backing where
  cash : Nat
  units : Nat
  remainder : Nat
  deriving Repr, DecidableEq

structure Question where
  units : Nat
  supply : Nat
  deriving Repr, DecidableEq

def net (b : Backing) := b.cash * scale - b.remainder

def Fresh (b : Backing) : Prop :=
  b.remainder ≤ b.cash * scale ∧ b.remainder < scale

/-- Shares to claim weight. Valid requests have 0 < shares ≤ supply. -/
def burned (q : Question) (shares : Nat) : Nat :=
  if shares = q.supply then q.units else q.units * shares / q.supply

structure Release where
  cash : Nat
  dust : Nat
  deriving Repr, DecidableEq

def release (b : Backing) (weight : Nat) : Release :=
  if weight = 0 then ⟨0, 0⟩
  else if weight = b.units then ⟨b.cash, 0⟩
  else
    let value := weight * net b / b.units
    ⟨value / scale, value % scale⟩

/-- For a partial removal the two rounds collapse to a single floor. -/
theorem partial_release {b : Backing} {w : Nat} (positive : 0 < w) (partialWeight : w < b.units) :
    (release b w).cash = w * net b / (b.units * scale) ∧
    (release b w).cash * scale + (release b w).dust = w * net b / b.units ∧
    (release b w).dust < scale := by
  simp only [release, if_neg (Nat.ne_of_gt positive), if_neg (Nat.ne_of_lt partialWeight)]
  refine ⟨Nat.div_div_eq_div_mul _ _ _, ?_, Nat.mod_lt _ (by decide : 0 < scale)⟩
  rw [Nat.mul_comm, Nat.div_add_mod]

theorem burn_bound (q : Question) {shares : Nat} (fits : shares ≤ q.supply) :
    burned q shares ≤ q.units := by
  unfold burned
  split
  · exact Nat.le_refl _
  · apply Nat.div_le_of_le_mul
    rw [Nat.mul_comm q.supply]
    exact Nat.mul_le_mul_left _ fits

theorem payout_bound (b : Backing) {w : Nat} (fits : w ≤ b.units) :
    (release b w).cash ≤ b.cash := by
  by_cases zero : w = 0
  · simp [release, zero]
  by_cases full : w = b.units
  · simp [release, zero, full, show b.units ≠ 0 by omega]
  rw [(partial_release (by omega : 0 < w) (by omega : w < b.units)).1]
  apply Nat.div_le_of_le_mul
  have bound : net b ≤ scale * b.cash := by
    rw [Nat.mul_comm]
    exact Nat.sub_le _ _
  rw [Nat.mul_assoc]
  exact Nat.mul_le_mul fits bound

/-- First reserve the whole matured question using integer cash, then price
    the shares inside that reserve. A local reserve has zero fee remainder. -/
def matured (b : Backing) (q : Question) (shares : Nat) : Nat :=
  let reservation := (release b q.units).cash
  (release ⟨reservation, q.units, 0⟩ (burned q shares)).cash

theorem mature_bound (b : Backing) (q : Question) {shares : Nat}
    (fits : shares ≤ q.supply) (weight : q.units ≤ b.units) :
    matured b q shares ≤ (release b q.units).cash ∧
    (release b q.units).cash ≤ b.cash := by
  exact ⟨payout_bound ⟨(release b q.units).cash, q.units, 0⟩ (burn_bound q fits),
    payout_bound b weight⟩

theorem last_in_reserve (cash : Nat) (q : Question) (weight : 0 < q.units) :
    (release ⟨cash, q.units, 0⟩ (burned q q.supply)).cash = cash := by
  simp [burned, release, Nat.ne_of_gt weight]

theorem mature_last (b : Backing) (q : Question) (weight : 0 < q.units) :
    matured b q q.supply = (release b q.units).cash :=
  last_in_reserve _ _ weight

/-- Existing-question mint, after cash has been converted to added units.
    The ceiling formula is used only with strictly positive old supply. -/
def minted (q : Question) (added : Nat) : Nat := added * q.supply / q.units

def credited (q : Question) (added : Nat) : Nat :=
  (minted q added * q.units + q.supply - 1) / q.supply

theorem credit_bounds {q : Question} (supply : 0 < q.supply) (added : Nat) :
    credited q added ≤ added ∧
    minted q added * q.units ≤ credited q added * q.supply ∧
    credited q added * q.supply < minted q added * q.units + q.supply := by
  have floor := Nat.div_mul_le_self (added * q.supply) q.units
  change minted q added * q.units ≤ added * q.supply at floor
  let value := minted q added * q.units + q.supply - 1
  have rem := Nat.mod_lt value supply
  have div := Nat.div_add_mod value q.supply
  rw [Nat.mul_comm q.supply] at div
  change credited q added * q.supply + value % q.supply = value at div
  have upper : credited q added ≤ added := by
    apply (Nat.div_le_iff_le_mul supply).mpr
    omega
  unfold value at *
  exact ⟨upper, by omega, by omega⟩

/-- A positive share can round down to zero cash. -/
theorem small_lot : (release ⟨1, 3, 0⟩ (burned ⟨3, 3⟩ 1)).cash = 0 := by decide

/-- The order of the two integer operations matters. These are arithmetic
    input examples, not claims about reachability of a particular pool. -/
theorem reserve_first :
    matured ⟨2, 4, 0⟩ ⟨3, 3⟩ 2 = 0 ∧
    (release ⟨2, 4, 0⟩ (burned ⟨3, 3⟩ 2)).cash = 1 := by decide

end Statoblast.BookMath
