import Statoblast.Register

namespace Statoblast.Sequential
open Statoblast.Register
variable {X O A : Type}

/-- X is a full history, including immutable jobs, outstanding balances,
    candidate continuation profile and fault pattern. O is the current
    decision maker's available information including its own identity.
    One move may be a joint package if actually under joint control. -/
structure Process (X O A : Type) where
  obs : X → O
  allowed : X → A → X → Prop
  real : X → A → X → Prop
  possible : O → A → Prop
  available : O → A → Prop
  guaranteed : O → A → Prop
  constrained : X → Prop
  base : O → A → Int
  utility : O → A → Int
  perceived : O → A → Int
  taste : O → Nat
  noise : O → Nat
  regret : O → Nat

variable (p : Process X O A)

def plays (x : X) (a : A) :=
  p.available (p.obs x) a ∧
  (p.constrained x → «A-RESPONSE» (p.available (p.obs x)) (p.perceived (p.obs x))
    (p.regret (p.obs x)) a)

/-- The benchmark is an independent continuation comparison under the
    decision maker's information. A different estimate after learning the
    hidden state is inadmissible. -/
def kept (x : X) (a : A) :=
  let o := p.obs x
  p.possible o a ∧ (p.constrained x → ∀ b, p.guaranteed o b →
    p.base o b ≤ p.base o a + p.taste o + p.noise o + p.regret o)

structure Evidence : Prop where
  menus : «A-ACCESS» p.guaranteed p.available p.possible
  outcomes : Statoblast.Register.«A-CONTINUATIONS» p.real p.allowed
  values : ∀ o, «A-VALUES» (p.base o) (p.utility o) (p.taste o)
  errors : ∀ o, «A-PERCEPTION» (p.utility o) (p.perceived o) (p.noise o)

theorem survives (h : Evidence p) {x : X} {a : A} (ok : plays p x a) : kept p x a := by
  refine ⟨(h.menus _ a).2 ok.1,?_⟩
  intro act b hb
  exact choice (h.values _) (h.errors _) (ok.2 act) ((h.menus _ b).1 hb)

/-- Evaluate every still-possible response and every subsequent outcome.
    A terminal history must already contain the complete linked journey. -/
def verifies (terminal : X → Prop) : Nat → X → Prop
  | 0, x => terminal x
  | n+1, x => terminal x ∨
    ∀ a, kept p x a → ∀ y, p.allowed x a y → verifies terminal n y

def delivered (terminal : X → Prop) : Nat → X → Prop
  | 0, x => terminal x
  | n+1, x => terminal x ∨
    (∃ a, plays p x a) ∧ ∀ a, plays p x a →
      (∃ y, p.real x a y) ∧ ∀ y, p.real x a y → delivered terminal n y

/-- Availability of choices and outcomes has to be proved independently.
    Model no action and failed calls as explicit time-consuming moves. -/
def enabled (terminal : X → Prop) := ∀ x, ¬ terminal x →
  (∃ a, plays p x a) ∧ ∀ a, plays p x a → ∃ y, p.real x a y

theorem service (h : Evidence p) (terminal : X → Prop) (live : enabled p terminal)
    (n : Nat) (x : X) (check : verifies p terminal n x) : delivered p terminal n x := by
  induction n generalizing x with
  | zero => exact check
  | succ n ih =>
    by_cases ok : terminal x
    · exact Or.inl ok
    have go := (live x ok)
    refine Or.inr ⟨go.1,?_⟩
    intro a ha
    refine ⟨go.2 a ha,?_⟩
    intro y hy
    exact ih y ((Or.resolve_left check ok) a (survives p h ha) y (h.outcomes x a y hy))

/-- Accounting is unconditional on willingness or rationality. -/
inductive Reach (start : X) : X → Prop
  | init : Reach start start
  | move {x y : X} {a : A} : Reach start x → p.real x a y → Reach start y

theorem accounting (coverage : Statoblast.Register.«A-CONTINUATIONS» p.real p.allowed)
    (invariant : X → Prop) (start : X) (initial : invariant start)
    (step : ∀ x a y, invariant x → p.allowed x a y → invariant y)
    (y : X) (run : Reach p start y) : invariant y := by
  induction run with
  | init => exact initial
  | move prior call ih => exact step _ _ _ ih (coverage _ _ _ call)

/-- A collectible delivery bonus can change the later response. Paying only for
    submitting an initial promise cannot create an incentive at delivery. -/
inductive Phase | offer | due | paid | missed deriving DecidableEq
open Phase
def flow : Phase → Bool → Phase
  | offer, true => due
  | due, true => paid
  | paid, _ => paid
  | _, _ => missed

def score (bonus : Nat) : Phase → Bool → Int
  | offer, true => 1 + max ((bonus : Int) - 2) 0
  | due, true => (bonus : Int) - 2
  | _, _ => 0

def demo (bonus : Nat) : Process Phase Phase Bool where
  obs := id
  allowed x a y := flow x a = y
  real x a y := flow x a = y
  possible _ _ := True
  available _ _ := True
  guaranteed _ _ := True
  constrained _ := True
  base := score bonus
  utility := score bonus
  perceived := score bonus
  taste _ := 0
  noise _ := 0
  regret _ := 0

theorem promised (b : Nat) : plays (demo b) offer true := by
  exact ⟨trivial,fun _ => ⟨trivial, by intro a _; cases a <;> simp [demo, score] <;> omega⟩⟩

theorem later (b : Nat) : plays (demo b) due false ↔ b ≤ 2 := by
  constructor
  · intro h
    have z := (h.2 trivial).2 true trivial
    simp [demo, score] at z
    omega
  · intro h
    refine ⟨trivial,fun _ => ⟨trivial,?_⟩⟩
    intro a _
    cases a <;> simp [demo,score] <;> omega

theorem deliveryThreshold (b : Nat) : delivered (demo b) (· = paid) 2 offer ↔ 2 < b := by
  constructor
  · intro ok
    have atDue := ((Or.resolve_left ok (by decide)).2 true (promised b)).2 due rfl
    by_cases small : b ≤ 2
    · have failed := ((Or.resolve_left atDue (by decide)).2 false ((later b).mpr small)).2 missed rfl
      exact False.elim (by cases failed)
    · omega
  · intro large
    have send : plays (demo b) due true := by
      refine ⟨trivial,fun _ => ⟨trivial,?_⟩⟩
      intro a _
      cases a <;> simp [demo,score] <;> omega
    refine Or.inr ⟨⟨true,promised b⟩,?_⟩
    intro a ha
    cases a with
    | false =>
      have bad := (ha.2 trivial).2 true trivial
      simp [demo,score] at bad
      omega
    | true =>
      refine ⟨⟨due,rfl⟩,?_⟩
      intro y eq
      change due = y at eq
      subst y
      refine Or.inr ⟨⟨true,send⟩,?_⟩
      intro a ha
      cases a with
      | false => exact False.elim (Nat.not_le.mpr large ((later b).mp ha))
      | true => exact ⟨⟨paid,rfl⟩,fun _ eq => Eq.symm eq⟩

end Statoblast.Sequential

namespace Statoblast.Sequential
/-- Fixed gross genesis baseline after the fork. Include all preceding
    third-party burns in the schedule. Other token and EVM guards are
    checked separately. Some 0 is a valid exhausted supply. -/
def remaining (gross counted : Nat) : Option Nat :=
  if counted ≤ gross then some (gross - counted) else none

def admits (gross : Nat) : Nat → List Nat → Prop
  | prior, [] => remaining gross prior ≠ none
  | prior, a :: tail => remaining gross (prior+a) ≠ none ∧ admits gross (prior+a) tail

theorem frozenLimit (gross prior : Nat) (xs : List Nat) :
    admits gross prior xs ↔ prior + xs.sum ≤ gross := by
  induction xs generalizing prior with
  | nil => simp [admits,remaining]
  | cons a xs ih =>
    rw [admits,ih,List.sum_cons]
    simp [remaining]
    omega

theorem saturation :
    (100 - 101 : Nat) = 0 ∧ remaining 100 101 = none ∧ remaining 100 100 = some 0 ∧
    admits 100 90 [6] ∧ admits 100 90 [5] ∧ ¬ admits 100 90 [6,5] := by
  simp only [frozenLimit]
  decide

/-- Only timestamp constraints for using one observation twice. -/
theorem oneObservation (observed opened closes : Nat)
    (ready : observed ≤ opened) (room : opened + 86400 ≤ closes)
    (recent : closes ≤ observed + 86400) :
    observed = opened ∧ closes = opened + 86400 := by omega

/-- A positive delay before opening forces a later observation to close. -/
theorem secondObservation (observed opened closes : Nat)
    (delayed : observed < opened) (room : opened + 86400 ≤ closes) :
    observed + 86400 < closes := by omega

/-- Cash and credit belong to different payment domains until a transfer.
    A positive aggregate does not give a feasible first debit. -/
theorem lockedCredit :
    let wallet := 4
    let oracleCredit := 6
    let bid := 7
    bid ≤ wallet + oracleCredit ∧ ¬ bid ≤ wallet := by decide

end Statoblast.Sequential
