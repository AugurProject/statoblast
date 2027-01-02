import Statoblast.Lineage
import Statoblast.JointSecurity
import Statoblast.Forks

namespace Statoblast.RepeatedForks
open Statoblast Lineage

/-- Each activation adds exactly nine weeks less one second to the wall/pool gap,
    plus actual lateness. Existence alone does not bound lateness. -/
theorem delay {a b : Anchor} {n : Nat} (path : Path a n b) :
    ∃ late : Nat, b.wall + a.pool + n = a.wall + b.pool + n * weeks9 + late := by
  induction path with
  | here => exact ⟨0, by omega⟩
  | @next n c f t prior ok choice ih =>
    obtain ⟨late, eq⟩ := ih
    refine ⟨late + (t - (max f c.wall + weeks9)), ?_⟩
    simp only [child, frozen, Nat.succ_mul]
    unfold window at ok
    omega

/-- Exact cutoff test on a still-unforked terminal tip at wall time d. -/
theorem cutoff {a b : Anchor} {n d h late : Nat}
    (eq : b.wall + a.pool + n = a.wall + b.pool + n * weeks9 + late)
    (activated : b.wall ≤ d) :
    (a.pool + h ≤ b.pool + (d - b.wall)) ↔
      a.wall + h + n * weeks9 + late ≤ d + n := by omega

open BookMath
theorem current_runoff :
    let b : Backing := ⟨2, 4 * scale, 0⟩
    let q : Question := ⟨3 * scale, 3⟩
    (release b (burned q 2)).cash = 1 ∧ matured b q 2 = 0 := by decide

open JointSecurity
theorem donor :
    minimum [⟨[40], 0⟩, ⟨[5], 0⟩] = 45 ∧
    ¬ funded 44 [⟨[40], 0⟩, ⟨[5], 0⟩] := by
  rw [funded_iff]
  decide

open Forks
theorem across_generations :
    let p := parentShare 100 8 10
    let q := parentShare p 8 10
    p = 80 ∧ q = 64 ∧ 75 ≤ p ∧ q < 75 := by decide

/-- A fixed scenario. `chosen` and `total` are pledged REP. A branch carries at
    least this share and more only when other owners abstain.
    A step consumes the sealed cash of the prior book.
    Derive the inputs anew if changing the cash changes any other coordinate. -/
structure Edge where
  chosen : Nat
  total : Nat
  net : Nat
  goal : Nat

def childCash (e : Edge) (cash : Nat) := parentShare cash e.chosen e.total + e.net

def succeeds : List Edge → Nat → Prop
  | [], _ => True
  | e :: es, cash =>
    e.goal ≤ childCash e cash ∧ succeeds es (childCash e cash)

def inverse (e : Edge) (goal : Nat) : Option Nat :=
  if goal ≤ e.net then some 0
  else if e.total = 0 ∨ e.chosen = 0 then none
  else some (ceilDiv ((goal - e.net) * e.total) e.chosen)

def required : List Edge → Option Nat
  | [] => some 0
  | e :: es => (required es).bind fun later => inverse e (max e.goal later)

def covers (cash : Nat) : Option Nat → Prop
  | none => False
  | some amount => amount ≤ cash

theorem inverse_iff (e : Edge) (goal cash : Nat) :
    covers cash (inverse e goal) ↔ goal ≤ childCash e cash := by
  unfold inverse childCash
  split
  · simp only [covers]; omega
  · split
    · rename_i h
      rcases h with z | z <;> simp [covers, parentShare, z] <;> omega
    · rename_i h
      rw [covers, ceilDiv_le (by omega), ← parentShare_iff (by omega)]
      omega

theorem required_iff (es : List Edge) (cash : Nat) :
    covers cash (required es) ↔ succeeds es cash := by
  induction es generalizing cash with
  | nil => simp [covers, required, succeeds]
  | cons e es ih =>
    rw [succeeds, ← ih, required]
    cases required es with
    | none => simp [covers]
    | some later =>
      change covers cash (inverse e (max e.goal later)) ↔ _
      rw [inverse_iff, covers]
      omega

theorem two_edges :
    required [⟨8,10,0,75⟩, ⟨8,10,0,75⟩] = some 118 ∧
    required [⟨8,10,0,75⟩, ⟨8,10,11,75⟩] = some 100 ∧
    required [⟨0,10,74,75⟩] = none := by decide

end Statoblast.RepeatedForks
