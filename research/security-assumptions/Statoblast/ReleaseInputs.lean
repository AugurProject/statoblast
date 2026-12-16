import Statoblast.Assumptions

/-! Instantiations for external calls and block contexts. Each hook is one
specific invocation, including the payload and observed pre-state. -/
namespace Statoblast.ReleaseInputs
open Assumptions

inductive Hook | batch | single
  deriving DecidableEq, Repr

structure Receiver where
  code : Bool
  accepts : Hook → Bool

def receives (r : Receiver) (h : Hook) := «A-RECEIVER» r.code (r.accepts h)

theorem batch_only :
    let r : Receiver := ⟨true, fun h => decide (h = .batch)⟩
    receives r .batch ∧ ¬ receives r .single := by
  simp [receives, «A-RECEIVER», Capital.AReceiver]

/-- Every positive migration delta invokes its own single mint. The list
contains the receiver state for that invocation. Empty lists are excluded by
the separate migratedAnyShares guard, not by transfer acceptance. -/
def hooks : List Receiver → Bool
  | [] => true
  | r :: rs => (!r.code || r.accepts .single) && hooks rs

theorem migration (rs : List Receiver) :
    hooks rs = true ↔ ∀ r ∈ rs, receives r .single := by
  induction rs with
  | nil => simp [hooks]
  | cons r rs ih =>
    simp only [hooks, Bool.and_eq_true, ih, List.mem_cons, forall_eq_or_imp]
    cases r with
    | mk code accepts => cases code <;> simp [receives, «A-RECEIVER», Capital.AReceiver]

/-- The caller has supplied at least the bounty. The refund is a different
external call from either ERC-1155 hook. -/
def refund (value bounty : Nat) (acceptsEth : Bool) :=
  value = bounty ∨ acceptsEth = true

theorem exact_funding (n : Nat) : refund n n false ∧ ¬ refund (n+1) n false := by
  simp [refund]

/-- Only for offers promising admission, at the relevant registration or
purchase observations. Reversion is represented by none. -/
def admission {Check : Type} (required : Check → Prop) (policy : Check → Option Bool) :=
  ∀ c, required c → policy c = some true

theorem changed_policy :
    let policy := fun purchase : Bool => some (!purchase)
    admission (fun c => c = false) policy ∧ ¬ admission (fun _ => True) policy := by
  simp [admission]

inductive Action | reject | canonical | equalTime | advance
  deriving DecidableEq, Repr

inductive Step | defer | retire | proceed
  deriving DecidableEq, Repr

/-- Only the gate in _completeReport. 'proceed' grants entry into the
operations path. It neither implies a new canonical mark nor operation success. -/
def gate (action : Action) (fee ceiling : Nat) : Step :=
  if action = .reject then .retire else if fee > ceiling then .defer else .proceed

structure Attempt where
  action : Action
  fee : Nat

def run (ceiling : Nat) : List Attempt → Step
  | [] => .defer
  | a :: rest => match gate a.action a.fee ceiling with
    | .defer => run ceiling rest
    | terminal => terminal

/-- The external fee condition is needed at one included attempt before
terminal rejection. The action is separately computed from contract state. -/
def window (ceiling : Nat) (xs : List Attempt) : Prop :=
  ∃ earlier a later, xs = earlier ++ a :: later ∧
    (∀ x ∈ earlier, x.action ≠ .reject) ∧ a.action ≠ .reject ∧ a.fee ≤ ceiling

theorem window_iff (c : Nat) (xs : List Attempt) :
    run c xs = .proceed ↔ window c xs := by
  induction xs with
  | nil =>
    constructor
    · simp [run]
    · rintro ⟨early, a, late, eq, _⟩
      cases early <;> contradiction
  | cons x xs ih =>
    have step : window c (x :: xs) ↔ x.action ≠ .reject ∧ (x.fee ≤ c ∨ window c xs) := by
      constructor
      · rintro ⟨_ | ⟨y, ys⟩, a, late, eq, ok, live, fee⟩
        · cases eq
          exact ⟨live, .inl fee⟩
        · simp only [List.cons_append, List.cons.injEq] at eq
          obtain ⟨rfl, rfl⟩ := eq
          exact ⟨ok _ (by simp), .inr ⟨ys, a, late, rfl, fun v h => ok v (by simp [h]), live, fee⟩⟩
      · rintro ⟨live, fee | ⟨ys, a, late, rfl, ok, use, bound⟩⟩
        · exact ⟨[], x, xs, rfl, by simp, live, fee⟩
        · exact ⟨x :: ys, a, late, rfl, by simp only [List.mem_cons, forall_eq_or_imp]; exact ⟨live, ok⟩, use, bound⟩
    rw [step, ← ih, run, gate]
    by_cases h : x.action = .reject
    · simp [h]
    · by_cases expensive : x.fee > c
      · simp [h, expensive, Nat.not_le.mpr expensive]
      · simp [h, expensive, Nat.le_of_not_gt expensive]

theorem aligned :
    run 33 [⟨.advance, 34⟩, ⟨.canonical, 33⟩] = .proceed ∧
    run 33 [⟨.advance, 34⟩, ⟨.reject, 33⟩] = .retire ∧
    run 33 [⟨.canonical, 34⟩] = .defer := by decide

/-- All premises below refer to the same invocation and booked amount. -/
theorem receipt_of_delivery {m : Settlement.Movement} {n : Nat}
    (paid : Settlement.ADelivery m n) (debt cash : Int) :
    External.AReceipts ⟨n, m.realCredit, debt, cash⟩ := paid.2.2

theorem receipt_of_check {m : Settlement.Movement} {n : Nat}
    (accurate : Settlement.ADelta m) (passed : Settlement.passes m n = true)
    (debt cash : Int) : External.AReceipts ⟨n, m.realCredit, debt, cash⟩ :=
  receipt_of_delivery ((Settlement.checked_iff accurate).mp passed) debt cash

theorem no_hook (r : Receiver) (h : Hook) (empty : r.code = false) : receives r h := by
  simp [receives, Assumptions.«A-RECEIVER», Capital.AReceiver, empty]

theorem no_refund (n : Nat) (acceptsEth : Bool) : refund n n acceptsEth := Or.inl rfl

end Statoblast.ReleaseInputs
