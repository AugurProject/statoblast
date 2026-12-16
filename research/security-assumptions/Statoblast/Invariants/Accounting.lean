import Statoblast.Invariants.Capital

/-! Composition across questions and universes of one settlement clone.
These are aggregate, completed bookkeeping steps. The storage refinement
must establish that the amounts used here are sums over disjoint records,
that external movements are exact and that debits target the right records.
An intermediate reservation before a mint is not a completed step. -/
namespace Statoblast.Invariants.Accounting
open Capital

inductive Step (c : Custody) : Custody → Prop
  | deposit (cash : Nat) :
      Step c {c with balance := c.balance + cash, active := c.active + cash}
  | redeem (n : Nat) (fits : n ≤ c.active) :
      Step c {c with balance := c.balance - n, active := c.active - n}
  | reserve (n : Nat) (fits : n ≤ c.active) :
      Step c {c with active := c.active - n, frozen := c.frozen + n}
  | payout (n : Nat) (fits : n ≤ c.frozen) :
      Step c {c with balance := c.balance - n, frozen := c.frozen - n}
  | hold (n : Nat) (fits : n ≤ c.active) :
      Step c {c with active := c.active - n, escrow := c.escrow + n}
  | earn (n : Nat) (fits : n ≤ c.escrow) :
      Step c {c with escrow := c.escrow - n, owed := c.owed + n}
  | collect (n : Nat) (fits : n ≤ c.owed) :
      Step c {c with balance := c.balance - n, owed := c.owed - n}
  | seal (n : Nat) (fits : n ≤ c.active) :
      Step c {c with active := c.active - n, unassigned := c.unassigned + n}
  | activate (parent auction : Nat) (fits : parent ≤ c.unassigned) :
      Step c {c with balance := c.balance + auction, active := c.active + parent + auction, unassigned := c.unassigned - parent}
  | recover (n : Nat) (fits : n ≤ c.unassigned) :
      Step c {c with balance := c.balance - n, unassigned := c.unassigned - n}
  | repair (live reserved : Nat) :
      Step c {c with balance := c.balance + live + reserved, active := c.active + live, frozen := c.frozen + reserved}

/-- Unsolicited tokens are neither a liability nor a substitute for accounting.
Every modeled operation preserves even a nonzero opening surplus. -/
theorem conserve {a b : Custody} (step : Step a b) {surplus : Nat}
    (balance : a.balance = liabilities a + surplus) :
    b.balance = liabilities b + surplus := by
  cases step <;> simp [liabilities] at * <;> omega

inductive Trace : Custody → Custody → Prop
  | start (c : Custody) : Trace c c
  | next {a b c} (prior : Trace a b) (step : Step b c) : Trace a c

theorem always_solvent {a b : Custody} (steps : Trace a b) (funded : «I-SOLVENCY» a) :
    «I-SOLVENCY» b ∧ b.balance - liabilities b = a.balance - liabilities a := by
  induction steps with
  | start => exact ⟨funded, rfl⟩
  | @next b c _ step ih =>
    obtain ⟨ok, eq⟩ := ih
    unfold «I-SOLVENCY» at *
    have := conserve step (surplus := b.balance - liabilities b) (by omega)
    omega

/-- Independent corollary for successive purchases using the same underlying
capacity. A repricing, retirement or redemption starts another interval. -/
inductive Purchases (cap : Nat) : Nat → List Nat → Nat → Prop
  | start (d : Nat) : Purchases cap d [] d
  | next {d amounts before n after} (prior : Purchases cap d amounts before)
      (reserve : «I-CAPACITY» cap before n after) : Purchases cap d (n :: amounts) after

theorem aggregate_capacity {cap opening amounts closing}
    (initial : opening ≤ cap) (trace : Purchases cap opening amounts closing) :
    closing = opening + amounts.sum ∧ closing ≤ cap := by
  induction trace with
  | start => exact ⟨by simp, initial⟩
  | next _ reservation ih =>
    simp [«I-CAPACITY»] at *
    omega

theorem demand_is_independent :
    «I-SOLVENCY» ⟨10, 7, 3, 0, 0, 0⟩ ∧ ¬ «I-DEMAND-SYNC» 7 10 := by
  simp [«I-SOLVENCY», liabilities, «I-DEMAND-SYNC»]

theorem custody_is_independent :
    «I-DEMAND-SYNC» 7 7 ∧ ¬ «I-SOLVENCY» ⟨9, 7, 3, 0, 0, 0⟩ := by
  simp [«I-SOLVENCY», liabilities, «I-DEMAND-SYNC»]

/-- This amount is held by capital after allocation. It is not a second
settlement liability. Compare the debit with the intended burn destination. -/
def «I-PENDING-BURN» (pending after sent recipient sink : Nat) (success : Bool) :=
  if success then after = 0 ∧ sent = pending ∧ (0 < pending → recipient = sink)
  else after = pending ∧ sent = 0

theorem flush_conserves {pending after sent recipient sink : Nat} {success : Bool}
    (h : «I-PENDING-BURN» pending after sent recipient sink success) :
    after + sent = pending ∧ (0 < sent → recipient = sink) := by
  unfold «I-PENDING-BURN» at h
  split at h <;> omega

end Statoblast.Invariants.Accounting
