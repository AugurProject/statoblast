import Statoblast.Forks

/-! Two concurrent child sales with two shared controllers. See the one-sale
model in Forks.Examples for ranking, exclusion and clearing. -/
namespace Statoblast.TwinSales
open Forks.Examples Order

abbrev Plan := Order × Order

def lock (x : Order) : Nat := if x = pass then 0 else 1

/-- Cash must cover all attempts even if one is ultimately rejected. -/
def fits (b : Nat) (x : Plan) := lock x.1 + lock x.2 ≤ b

def left (x y : Plan) := (payments x.1 y.1).1 + (payments x.2 y.2).1
def right (x y : Plan) := (payments x.1 y.1).2 + (payments x.2 y.2).2

def stable (b : Nat) (x y : Plan) :=
  fits b x ∧ fits b y ∧
  (∀ a, fits b a → left a y ≤ left x y) ∧ (∀ a, fits b a → right x a ≤ right x y)

def restored (x y : Plan) :=
  (orders x.1 y.1).filled = 2 ∧ (orders x.2 y.2).filled = 2

theorem enough (b : Nat) (h : 2 ≤ b) (x : Plan) : fits b x := by
  unfold fits lock
  split <;> split <;> omega

/-- With independent payoffs and both wallets sufficient, every unilateral
change to a single order is possible and gains decompose additively. -/
theorem product (b : Nat) (h : 2 ≤ b) (x y : Plan) :
    stable b x y ↔ equilibrium x.1 y.1 ∧ equilibrium x.2 y.2 := by
  constructor
  · rintro ⟨_, _, l, r⟩
    refine ⟨⟨?_, ?_⟩, ⟨?_, ?_⟩⟩ <;> intro a
    · have z := l (a, x.2) (enough _ h _)
      simp only [left] at z
      omega
    · have z := r (a, y.2) (enough _ h _)
      simp only [right] at z
      omega
    · have z := l (x.1, a) (enough _ h _)
      simp only [left] at z
      omega
    · have z := r (y.1, a) (enough _ h _)
      simp only [right] at z
      omega
  · rintro ⟨⟨l, r⟩, ⟨l', r'⟩⟩
    exact ⟨enough _ h _, enough _ h _, fun a _ => Int.add_le_add (l a.1) (l' a.2),
      fun a _ => Int.add_le_add (r a.1) (r' a.2)⟩

theorem full (b : Nat) (h : 2 ≤ b) (x y : Plan) :
    stable b x y ↔ x = (low, low) ∧ y = (low, low) := by
  rw [product b h, twoBuyers, twoBuyers]
  simp only [Prod.ext_iff]
  exact and_and_and_comm

def splitHigh : Plan := (high, pass)
def splitOther : Plan := (pass, high)

theorem split_stable :
    stable 1 splitHigh splitOther ∧ left splitHigh splitOther = 3 ∧
    right splitHigh splitOther = 3 ∧
    (orders high pass).filled = 1 ∧ (orders pass high).filled = 1 := by
  refine ⟨⟨by unfold fits; decide, by unfold fits; decide, ?_, ?_⟩, by decide⟩ <;>
    rintro ⟨a, b⟩ <;> cases a <;> cases b <;> unfold fits <;> decide

theorem limit (x y : Order) : (orders x y).filled ≤ lock x + lock y := by
  cases x <;> cases y <;> decide

theorem capacity {b : Nat} {x y : Plan} (hx : fits b x) (hy : fits b y)
    (both : restored x y) : 2 ≤ b := by
  have one := limit x.1 y.1
  have two := limit x.2 y.2
  unfold fits at *
  unfold restored at both
  omega

theorem threshold (b : Nat) :
    ((∃ x y, stable b x y) ∧ ∀ x y, stable b x y → restored x y) ↔ 2 ≤ b := by
  constructor
  · rintro ⟨⟨x, y, h⟩, ok⟩
    exact capacity h.1 h.2.1 (ok x y h)
  · intro h
    refine ⟨⟨_, _, (full b h _ _).mpr ⟨rfl, rfl⟩⟩, ?_⟩
    intro x y st
    obtain ⟨rfl, rfl⟩ := (full b h x y).mp st
    exact ⟨twoBuyersRepair.1, twoBuyersRepair.1⟩

end Statoblast.TwinSales
