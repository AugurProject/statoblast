import Statoblast.Progress
import Statoblast.Settlement

/-! Inclusion-minimality in a fixed vocabulary. The worked example has
    arbitrary amounts, utilities, real and measured changes, and receipt times.
    It models one eligible, positively priced and otherwise unblocked exercise.
    A funded wallet and approved caller are fixed in the background. -/
namespace Statoblast.Minimality

section General

variable {W A : Type}

/-- The world type encodes all background conditions, including any protocol
    constraints. Vary only the declared external predicates. -/
def Suffices (holds : W → A → Prop) (goal : W → Prop) (chosen : A → Prop) : Prop :=
  ∀ w, (∀ a, chosen a → holds w a) → goal w

def Minimal (holds : W → A → Prop) (goal : W → Prop) (chosen : A → Prop) : Prop :=
  Suffices holds goal chosen ∧
  ∀ smaller : A → Prop, (∀ a, smaller a → chosen a) →
    Suffices holds goal smaller → ∀ a, chosen a → smaller a

def Independent (holds : W → A → Prop) (goal : W → Prop) (chosen : A → Prop) : Prop :=
  ∀ a, chosen a → ∃ w, (∀ b, chosen b → b ≠ a → holds w b) ∧ ¬ goal w

theorem deletion_test {holds : W → A → Prop} {goal : W → Prop} {s : A → Prop} :
    Minimal holds goal s ↔ Suffices holds goal s ∧ Independent holds goal s := by
  constructor
  · rintro ⟨ok, least⟩
    refine ⟨ok, ?_⟩
    intro a chosen
    apply Classical.byContradiction
    intro none
    let smaller := fun b => s b ∧ b ≠ a
    have sufficient : Suffices holds goal smaller := by
      intro w respects
      apply Classical.byContradiction
      intro failure
      exact none ⟨w, fun b h ne => respects b ⟨h, ne⟩, failure⟩
    exact (least smaller (fun _ h => h.1) sufficient a chosen).2 rfl
  · rintro ⟨ok, test⟩
    refine ⟨ok, ?_⟩
    intro smaller sub enough a chosen
    apply Classical.byContradiction
    intro missing
    obtain ⟨w, kept, bad⟩ := test a chosen
    apply bad
    exact enough w (fun b hb => kept b (sub b hb) (fun eq => missing (eq ▸ hb)))

end General

namespace Exercise
open Progress Settlement

/-- Single request at a fixed net payout. The counterfactual movement is
    the token's response to a funded valid call, even if it is never sent. -/
structure World where
  amount : Nat
  positive : 0 < amount
  spare : Nat
  externalChange : Int
  decision : Decision
  tolerance : Nat
  ticket : Ticket
  token : Movement
  receipt : Bool

def ABuffer (w : World) := 0 ≤ (w.spare : Int) + w.externalChange

/-- Cash starts at amount + spare. The implementation projection refuses
    underfunded payments and rejects either observed delta mismatch. -/
def model (w : World) : Bool :=
  decide ((w.amount : Int) ≤ w.amount + (w.spare : Int) + w.externalChange) &&
    passes w.token w.amount

def call (w : World) : Call Bool :=
  ⟨w.ticket, fun _ => model w, fun _ => w.receipt⟩

def Paid (w : World) : Prop :=
  Effective (call w) (fun _ success => success = true ∧ Exact w.token w.amount)

inductive Atom
  | buffer | transfer | observation | inclusion | execution
  | submission | response | margin | dispatch
  deriving DecidableEq, Repr

open Atom

def holds (w : World) : Atom → Prop
  | buffer => ABuffer w
  | transfer => ADelivery w.token w.amount
  | observation => ADelta w.token
  | inclusion => AInclude w.ticket
  | execution => AExecution (call w)
  | submission => ASubmit w.ticket
  | response => AResponse w.decision w.tolerance
  | margin => w.decision.waitOrOther + w.tolerance < w.decision.send
  | dispatch => ADispatch w.decision w.ticket

def Core : Atom → Prop
  | buffer | transfer | observation | inclusion | execution => True
  | _ => False

def Direct (a : Atom) : Prop := Core a ∨ a = submission

def Voluntary (a : Atom) : Prop := Core a ∨ a = response ∨ a = margin ∨ a = dispatch

theorem direct_sufficient : Suffices holds Paid Direct := by
  intro w h
  have enough : ABuffer w := h buffer (Or.inl trivial)
  have pay : ADelivery w.token w.amount := h transfer (Or.inl trivial)
  have obs : ADelta w.token := h observation (Or.inl trivial)
  have exec : AExecution (call w) := h execution (Or.inl trivial)
  obtain ⟨u, blockTime, early⟩ := arrives (a := w.ticket)
    (h submission (Or.inr rfl)) (h inclusion (Or.inl trivial))
  refine ⟨u, blockTime, early, ?_, pay.2⟩
  rw [exec u blockTime]
  change model w = true
  have delta := (checked_iff obs).mpr pay
  unfold ABuffer at enough
  simp only [model, delta, Bool.and_true, decide_eq_true_eq]
  omega

theorem voluntary_implies_direct (w : World) (h : ∀ a, Voluntary a → holds w a) :
    ∀ a, Direct a → holds w a := by
  intro a ha
  rcases ha with core | rfl
  · exact h a (Or.inl core)
  · exact voluntary (a := w.ticket) (d := w.decision) (ε := w.tolerance)
      (h response (by simp [Voluntary])) (h margin (by simp [Voluntary]))
      (h dispatch (by simp [Voluntary]))

theorem voluntary_sufficient : Suffices holds Paid Voluntary :=
  fun w h => direct_sufficient w (voluntary_implies_direct w h)

/-- Joint witnesses matter. An empty set of worlds satisfying the premises
    would make every implication vacuously true. -/
def good : World :=
  ⟨10, by decide, 0, 0, ⟨3, 1, true⟩, 0, ready, honest 10, true⟩

theorem nonempty : Paid good ∧ ∀ a, holds good a := by
  have all : ∀ a, holds good a := by
    intro a
    cases a <;> simp [holds, good, ABuffer, ADelivery, Exact, ADelta, AInclude,
      AExecution, ASubmit, AResponse, ADispatch, ready, window, call, model, passes, honest]
  exact ⟨direct_sufficient good (fun a _ => all a), all⟩

/-- For a missing service input, break just that input. For a missing
    voluntary input, also leave out the direct dispatch commitment. -/
def missingWorld : Atom → World
  | buffer => { good with externalChange := -1, receipt := false }
  | transfer => { good with token := ⟨false, 0, 0, 0, 0⟩, receipt := false }
  | observation => { good with token := ⟨true, 10, 9, 10, 10⟩, receipt := false }
  | inclusion => { good with ticket := dropped, receipt := false }
  | execution => { good with receipt := false }
  | response => { good with ticket := absent, decision := ⟨3, 1, false⟩, receipt := false }
  | margin => { good with ticket := absent, decision := ⟨1, 1, false⟩, receipt := false }
  | dispatch | submission => { good with ticket := absent, receipt := false }

theorem fails (a : Atom) : ¬ Paid (missingWorld a) := by
  cases a <;> simp [Paid, Effective, missingWorld, call]

theorem preserves (a b : Atom) (missing : a ≠ submission) (other : b ≠ a)
    (shared : Core a ∨ b ≠ submission) : holds (missingWorld a) b := by
  cases a <;> cases b <;> simp [Core] at missing other shared <;> try contradiction
  all_goals dsimp only [holds, missingWorld, good, call, ready, absent, dropped, window, honest]
  all_goals simp [ABuffer, ADelivery, Exact,
    ADelta, AInclude, AExecution, ASubmit, AResponse, ADispatch, ready, absent, dropped,
    window, call, model, passes, honest]

def Includes (s t : Atom → Prop) := ∀ a, s a → t a

/-- The deletion witnesses alone force a choice of route. This lets a larger
model reuse the argument if it can embed each of these small worlds. -/
theorem forced (s : Atom → Prop)
    (enough : ∀ a, (∀ b, s b → holds (missingWorld a) b) → Paid (missingWorld a)) :
    Includes Direct s ∨ Includes Voluntary s := by
  have core : ∀ a, Core a → s a := by
    intro a ha
    apply Classical.byContradiction
    intro missing
    apply fails a
    apply enough a
    intro b hb
    exact preserves a b (by intro eq; subst a; contradiction)
      (fun eq => missing (eq ▸ hb)) (.inl ha)
  by_cases submitted : s submission
  · exact .inl fun a h => h.elim (core a) (fun eq => eq.symm ▸ submitted)
  right
  intro a ha
  by_cases isCore : Core a
  · exact core a isCore
  apply Classical.byContradiction
  intro missing
  apply fails a
  apply enough a
  intro b hb
  exact preserves a b (by intro eq; subst a; simp [Voluntary, Core] at ha)
    (fun eq => missing (eq ▸ hb)) (.inr (fun eq => submitted (eq ▸ hb)))

/-- Exhaustive characterization over all subsets of the nine predicates,
    with no restriction to the displayed example worlds. -/
theorem classification (s : Atom → Prop) :
    Suffices holds Paid s ↔ Includes Direct s ∨ Includes Voluntary s := by
  constructor
  · intro enough
    exact forced s (fun a => enough (missingWorld a))
  · intro paths
    rcases paths with direct | voluntaryRoute
    · exact fun w h => direct_sufficient w (fun a ha => h a (direct a ha))
    · exact fun w h => voluntary_sufficient w (fun a ha => h a (voluntaryRoute a ha))

/-- Logical strength and inclusion are distinct. Every sufficient conjunction
in this vocabulary implies the direct route, even when it omits submission. -/
theorem direct_weakest {s : Atom → Prop} (enough : Suffices holds Paid s)
    (w : World) (haveS : ∀ a, s a → holds w a) : ∀ a, Direct a → holds w a := by
  rcases (classification s).mp enough with direct | voluntaryRoute
  · exact fun a h => haveS a (direct a h)
  · exact voluntary_implies_direct w (fun a h => haveS a (voluntaryRoute a h))

theorem direct_strictly_weaker :
    ∃ w, (∀ a, Direct a → holds w a) ∧ ¬ (∀ a, Voluntary a → holds w a) := by
  refine ⟨{ good with decision := ⟨1, 1, true⟩ }, ?_, ?_⟩
  · intro a selected
    have h := nonempty.2 a
    cases a <;> first | exact h | simp [Direct, Core] at selected
  · intro all
    have impossible := all margin (by simp [Voluntary])
    simp [holds, good] at impossible

theorem direct_minimal : Minimal holds Paid Direct := by
  refine ⟨direct_sufficient, ?_⟩
  intro s sub enough
  rcases (classification s).mp enough with yes | no
  · exact yes
  · have := sub response (no response (by simp [Voluntary]))
    simp [Direct, Core] at this

theorem voluntary_minimal : Minimal holds Paid Voluntary := by
  refine ⟨voluntary_sufficient, ?_⟩
  intro s sub enough
  rcases (classification s).mp enough with no | yes
  · have := sub submission (no submission (by simp [Direct]))
    simp [Voluntary, Core] at this
  · exact yes

end Exercise
end Statoblast.Minimality
