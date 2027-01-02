import Statoblast.Preferences

/-! Robustness of realized decisions. All utilities are signed integer scores.
The assessor supplies a reference table independently of the realized choice.
The actual preference, perceived payoff and feasible menu are allowed to vary. -/
namespace Statoblast.Variable

structure Game (I P A : Type) where
  move : P → I → A
  benchmark : P → I → A → Int
  guaranteed : P → I → A → Prop
  taste : I → Nat
  noise : I → Nat
  regret : I → Nat

structure State (I A : Type) where
  real : I → A → Int
  seen : I → A → Int
  menu : I → A → Prop

inductive Premise | access | values | information | perception | ranking | response | run
  deriving DecidableEq
open Premise
variable {I P A : Type}

/-- Bound pairwise differences. Constant shifts of all scores are harmless. -/
def close (f h : A → Int) (d : Nat) :=
  ∀ a b, (f b - f a) - (h b - h a) ≤ d

def margin (g : Game I P A) (i : I) := g.taste i + g.noise i + g.regret i

def facts (g : Game I P A) (p : P) (w : State I A) : Premise → Prop
  | access => ∀ i a, g.guaranteed p i a → w.menu i a
  | values => ∀ i, close (g.benchmark p i) (w.real i) (g.taste i)
  | information => ∀ i, close (w.real i) (w.seen i) (g.noise i)
  | perception => ∀ i, close (g.benchmark p i) (w.seen i) (g.taste i + g.noise i)
  | ranking => ∀ i a b, g.guaranteed p i b →
      g.benchmark p i a + (margin g i : Int) < g.benchmark p i b →
      w.seen i a + (g.regret i : Int) < w.seen i b
  | response => ∀ i, Assumptions.«A-RESPONSE» (w.menu i) (w.seen i) (g.regret i) (g.move p i)
  | run => True


def escape (g : Game I P A) (p : P) :=
  ∃ i a, g.guaranteed p i a ∧
    g.benchmark p i (g.move p i) + (margin g i : Int) < g.benchmark p i a

def test (g : Game I P A) (good : P → Prop) := ∀ p, ¬ good p → escape g p

theorem combine {g : Game I P A} {p : P} {w : State I A}
    (v : facts g p w values) (n : facts g p w information) : facts g p w perception := by
  intro i a b
  have x := v i a b
  have y := n i a b
  omega

theorem rankingOfBound {g : Game I P A} {p : P} {w : State I A}
    (h : facts g p w perception) : facts g p w ranking := by
  intro i a b _ gain
  have bound := h i a b
  unfold margin at gain
  omega

theorem excludes {g : Game I P A} {p : P} {w : State I A}
    (a : facts g p w access) (v : facts g p w ranking) (r : facts g p w response) :
    ¬ escape g p := by
  rintro ⟨i,b,can,better⟩
  have actual := (r i).2 b (a i b can)
  exact Int.not_le_of_gt (v i (g.move p i) b can better) actual

open Classical in
noncomputable def liftAt (f : A → Int) (x : A) (n : Nat) : A → Int :=
  fun a => f a + if a = x then (n : Int) else 0

theorem liftClose (f : A → Int) (x : A) (n : Nat) : close f (liftAt f x n) n := by
  intro a b
  unfold liftAt
  split <;> split <;> omega

/-- All alternatives face the same witness, even if there are many ties. -/
theorem possible (g : Game I P A) (p : P) :
    (∃ w, ∀ k, facts g p w k) ↔ ¬ escape g p := by
  constructor
  · rintro ⟨w,h⟩
    exact excludes (h access) (h ranking) (h response)
  · intro no
    let u := fun i => liftAt (g.benchmark p i) (g.move p i) (g.taste i)
    let w : State I A := ⟨u, fun i => liftAt (u i) (g.move p i) (g.noise i),
      fun i b => g.guaranteed p i b ∨ b = g.move p i⟩
    have v : facts g p w values := fun i => liftClose _ _ _
    have n : facts g p w information := fun i => liftClose _ _ _
    refine ⟨w, ?_⟩
    intro k
    cases k with
    | access => exact fun _ _ h => .inl h
    | values => exact v
    | information => exact n
    | perception => exact combine v n
    | ranking => exact rankingOfBound (combine v n)
    | run => trivial
    | response =>
      intro i
      refine ⟨Or.inr rfl, ?_⟩
      intro b hb
      by_cases same : b = g.move p i
      · subst b
        exact Int.le_add_of_nonneg_right (by omega)
      have can := Or.resolve_right hb same
      have lo := Int.le_of_not_gt (fun h => no ⟨i,b,can,h⟩)
      simp [w,u,liftAt,same,margin] at lo ⊢
      omega

theorem exactTest (g : Game I P A) (good : P → Prop) :
    (∀ p w, (∀ k, facts g p w k) → good p) ↔ test g good := by
  constructor
  · intro ok p bad
    apply Classical.byContradiction
    intro no
    obtain ⟨w,h⟩ := (possible g p).mpr no
    exact bad (ok p w h)
  · intro t p w h
    exact Classical.byContradiction fun bad => (possible g p).mp ⟨w,h⟩ (t p bad)

/-- Genuine observation restriction. One table of scores per observation.
Incompatible worlds can prevent any table meeting the joint bounds. -/
theorem indistinguishable {W O : Type} (observe : W → O) (f : W → A → Int)
    (seen : O → A → Int) (d : W → Nat) (x y : W) (same : observe x = observe y)
    (a b : A) (hx : close (f x) (seen (observe x)) (d x))
    (hy : close (f y) (seen (observe y)) (d y)) :
    f x b - f x a + (f y a - f y b) ≤ (d x : Int) + d y := by
  have h := hx a b
  rw [same] at h
  have k := hy b a
  omega

end Statoblast.Variable
