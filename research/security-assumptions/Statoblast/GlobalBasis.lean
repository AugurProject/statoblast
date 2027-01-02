import Statoblast.System

/-! Classify conjunctions of a fixed vocabulary over whole worlds. A world
can include all feasible traces, payoff tables and counterfactuals. No
independence between premises or between stages is assumed. -/
namespace Statoblast.GlobalBasis
open Minimality

variable {W A R : Type} {holds : W → A → Prop} {goal : W → Prop}
  {route : R → A → Prop}

def Sub (s t : A → Prop) := ∀ a, s a → t a

/-- At a proposed live world, even the conjunction of all facts true
there fails if some failing world retains those facts. This tests whether
the vocabulary can express any useful certificate before routes are known. -/
theorem viable_iff (holds : W → A → Prop) (goal : W → Prop) (w : W) :
    (∃ s, Suffices holds goal s ∧ Sub s (holds w)) ↔
      ∀ bad, ¬ goal bad → ∃ a, holds w a ∧ ¬ holds bad a := by
  constructor
  · rintro ⟨s, enough, live⟩ bad failure
    apply Classical.byContradiction
    intro none
    apply failure
    exact enough bad fun a ha =>
      Classical.byContradiction fun no => none ⟨a, live a ha, no⟩
  · intro separated
    refine ⟨holds w, ?_, fun _ h => h⟩
    intro bad kept
    apply Classical.byContradiction
    intro failure
    obtain ⟨a, fact, missing⟩ := separated bad failure
    exact missing (kept a fact)

def Exact (holds : W → A → Prop) (goal : W → Prop) (route : R → A → Prop) :=
  ∀ s, Suffices holds goal s ↔ ∃ r, Sub (route r) s

/-- To certify exhaustiveness, simultaneously break one or more atoms
of every route. The bad world must retain every atom outside the cut.
It need not break every atom inside. -/
theorem cut_test :
    Exact holds goal route ↔
      (∀ r, Suffices holds goal (route r)) ∧
      ∀ cut : A → Prop, (∀ r, ∃ a, route r a ∧ cut a) →
        ∃ w, ¬ goal w ∧ ∀ a, ¬ cut a → holds w a := by
  constructor
  · intro complete
    refine ⟨fun r => (complete _).mpr ⟨r, fun _ h => h⟩, ?_⟩
    intro cut hit
    apply Classical.byContradiction
    intro none
    have enough : Suffices holds goal (fun a => ¬ cut a) := by
      intro w kept
      exact Classical.byContradiction fun bad => none ⟨w, bad, kept⟩
    obtain ⟨r, sub⟩ := (complete _).mp enough
    obtain ⟨a, selected, lost⟩ := hit r
    exact sub a selected lost
  · rintro ⟨sound, cuts⟩ s
    constructor
    · intro enough
      apply Classical.byContradiction
      intro missing
      have hit : ∀ r, ∃ a, route r a ∧ ¬ s a := by
        intro r
        apply Classical.byContradiction
        intro none
        exact missing ⟨r, fun a ha => Classical.byContradiction fun no => none ⟨a, ha, no⟩⟩
      obtain ⟨w, bad, kept⟩ := cuts (fun a => ¬ s a) hit
      exact bad (enough w fun a ha => kept a (fun no => no ha))
    · rintro ⟨r, sub⟩ w h
      exact sound r w fun a ha => h a (sub a ha)

theorem minimal_iff (complete : Exact holds goal route) (s : A → Prop) :
    Minimal holds goal s ↔ (∃ r, Sub (route r) s) ∧
      ∀ r, Sub (route r) s → Sub s (route r) := by
  constructor
  · rintro ⟨enough, least⟩
    exact ⟨(complete _).mp enough, fun r sub =>
      least _ sub ((complete _).mpr ⟨r, fun _ h => h⟩)⟩
  · rintro ⟨contains, least⟩
    refine ⟨(complete _).mpr contains, ?_⟩
    intro t sub enough
    obtain ⟨r, included⟩ := (complete _).mp enough
    exact fun a ha => included a (least r (fun b hb => sub b (included b hb)) a ha)

/-- For a monotone cost, including cardinality on a finite vocabulary,
compare only with the certified routes. -/
theorem minimum_iff (complete : Exact holds goal route) (s : A → Prop)
    (cost : (A → Prop) → Nat) (mono : ∀ x y, Sub x y → cost x ≤ cost y) :
    (Suffices holds goal s ∧ ∀ t, Suffices holds goal t → cost s ≤ cost t) ↔
      (∃ r, Sub (route r) s) ∧ ∀ r, cost s ≤ cost (route r) := by
  constructor
  · rintro ⟨ok, least⟩
    exact ⟨(complete _).mp ok, fun r => least _ ((complete _).mpr ⟨r, fun _ h => h⟩)⟩
  · rintro ⟨contains, least⟩
    refine ⟨(complete _).mpr contains, ?_⟩
    intro t enough
    obtain ⟨r, sub⟩ := (complete _).mp enough
    exact Nat.le_trans (least r) (mono _ _ sub)

def Weakest (holds : W → A → Prop) (goal : W → Prop) (s : A → Prop) :=
  Suffices holds goal s ∧ ∀ t, Suffices holds goal t →
    ∀ w, Sub t (holds w) → Sub s (holds w)

/-- Logical consequences, not the syntactic intersection of the routes. -/
def Common (holds : W → A → Prop) (route : R → A → Prop) (a : A) :=
  ∀ r w, Sub (route r) (holds w) → holds w a

theorem weakest_exists_iff (complete : Exact holds goal route) :
    (∃ s, Weakest holds goal s) ↔ ∃ r, Sub (route r) (Common holds route) := by
  constructor
  · rintro ⟨s, enough, weakest⟩
    obtain ⟨r, sub⟩ := (complete _).mp enough
    exact ⟨r, fun a ha i w h => weakest _ ((complete _).mpr ⟨i, fun _ x => x⟩)
      w h a (sub a ha)⟩
  · rintro ⟨r, sub⟩
    refine ⟨route r, (complete _).mpr ⟨r, fun _ x => x⟩, ?_⟩
    intro t enough w h a ha
    obtain ⟨i, included⟩ := (complete _).mp enough
    exact sub a ha i w fun b hb => h b (included b hb)

/-- Allowing disjunction gives a weakest sufficient formula in the language
of arbitrary unions of candidate conjunctions, even for infinite families. -/
theorem union_weakest (complete : Exact holds goal route) (w : W) :
    (∃ r, Sub (route r) (holds w)) ↔ ∃ s, Suffices holds goal s ∧ Sub s (holds w) := by
  constructor
  · rintro ⟨r, h⟩
    exact ⟨route r, (complete _).mpr ⟨r, fun _ x => x⟩, h⟩
  · rintro ⟨s, enough, h⟩
    obtain ⟨r, sub⟩ := (complete _).mp enough
    exact ⟨r, fun a ha => h a (sub a ha)⟩

namespace Quotes
open System.Example

/-- The fast profile has a quote by construction. The slower one can use
either a primary venue or a funded backup with a live feed. All three
inputs vary freely. The rest of the offer and game stay fixed. -/
inductive Input
  | primary | funded | feed
  deriving DecidableEq

open Input
abbrev World := Input → Bool
def present (w : World) (i : Input) := w i = true
def works (w : World) :=
  Statoblast.System.Works (offer (w primary || (w funded && w feed))) game

def path (backup : Bool) (i : Input) :=
  if backup then i = funded ∨ i = feed else i = primary

theorem live : works (fun _ => true) ∧ ∀ i, present (fun _ => true) i :=
  ⟨covered, fun _ => rfl⟩

theorem classification : Exact present works path := by
  apply cut_test.mpr
  constructor
  · intro r w h
    change Sub (path r) (present w) at h
    unfold works
    cases r
    · have hp : w primary = true := h primary rfl
      simpa [hp] using covered
    · have hf : w funded = true := h funded (Or.inl rfl)
      have hd : w feed = true := h feed (Or.inr rfl)
      simpa [hf, hd] using covered
  · intro cut hit
    classical
    let w : World := fun i => decide (¬ cut i)
    refine ⟨w, ?_, fun a kept => by simp [present, w, kept]⟩
    obtain ⟨a, ha, hp⟩ := hit false
    change a = primary at ha
    subst a
    obtain ⟨b, hb, lost⟩ := hit true
    change b = funded ∨ b = feed at hb
    rcases hb with rfl | rfl <;> simpa [works, w, hp, lost] using missing_quote

theorem minimal (r : Bool) : Minimal present works (path r) := by
  refine (minimal_iff classification _).mpr ⟨⟨r, fun _ h => h⟩, ?_⟩
  intro i sub
  cases i <;> cases r <;> simp [Sub, path] at sub ⊢

open scoped Classical in
noncomputable def size (s : Input → Prop) : Nat :=
  [primary, funded, feed].countP (fun i => decide (s i))

theorem shortest :
    (∀ s, Suffices present works s → size (path false) ≤ size s) ∧
      size (path false) < size (path true) := by
  classical
  have mono : ∀ s t, Sub s t → size s ≤ size t := by
    intro s t sub
    apply List.countP_mono_left
    intro i _ h
    exact decide_eq_true (sub i (of_decide_eq_true h))
  have shorter : size (path false) < size (path true) := by
    simp [size, path, List.countP_cons]
  refine ⟨?_, shorter⟩
  have least : ∀ r, size (path false) ≤ size (path r) := by
    intro r
    cases r
    · exact Nat.le_refl _
    · exact Nat.le_of_lt shorter
  exact ((minimum_iff classification _ size mono).mpr
    ⟨⟨false, fun _ h => h⟩, least⟩).2

theorem no_weakest : ¬ ∃ s, Weakest present works s := by
  intro existsWeakest
  obtain ⟨r, common⟩ := (weakest_exists_iff classification).mp existsWeakest
  cases r
  · have h := common primary rfl true (fun i => decide (i ≠ primary))
      (by simp [Sub, path, present])
    contradiction
  · have h := common funded (Or.inl rfl) false (fun i => decide (i = primary))
      (by simp [Sub, path, present])
    contradiction

end Quotes
end Statoblast.GlobalBasis
