import Statoblast.Robust

/-! System-level reduction for a fixed strategic form and deterministic trace
per complete policy profile. Outside state is fixed for this comparison.
All payoffs may vary independently inside the declared intervals. -/
namespace Statoblast.System
open Service Robust

variable {I P J Y : Type}

/-- Fix customer jobs, the kinds of service offered and the economic uses
of prices before varying utilities. A profile identifies a complete play. -/
structure Offer (Profile Job Answer : Type) where
  scope : Scope Profile Job Answer
  advertised : (Ask → Prop) → Prop
  jobs : Job → Ask → Prop
  priced : Job → Prop

def actual (s : Offer P J Y) (g : Game I P) (u : Utility I P) :=
  { s.scope with admitted := Stable g u }

def Works (s : Offer P J Y) (g : Game I P) :=
  ∀ u, InBox g u → Baseline (actual s g u) s.advertised s.jobs s.priced

/-- All obligations are evaluated on a single trace, without assuming
that the players would choose this trace. -/
def Good (s : Offer P J Y) (p : P) :=
  s.scope.arbitrary p ∧
  (∀ j req, s.scope.due p j req → Delivered s.scope p j req) ∧
  (∀ j t y, (s.scope.uses p j t y ∨ s.scope.event p j t (.delivered y)) →
      y = s.scope.truth p j) ∧
  (∀ j t v, s.scope.valuation p j t v →
    ∃ b, s.scope.benchmark p j t = some b ∧ v ≤ b + s.scope.tolerance j ∧
      b ≤ v + s.scope.tolerance j)

/-- Each constructor asks for one nonvacuity witness. These witnesses can
occur in different plays, but one journey must contain all three triggers. -/
inductive Need (s : Offer P J Y)
  | opening
  | journey
  | kind (k : Ask → Prop) (included : s.advertised k)
  | job (j : J) (a : Ask) (included : s.jobs j a)
  | price (j : J) (included : s.priced j)

def Witness (s : Offer P J Y) (p : P) : Need s → Prop
  | .opening =>
    ∃ j req lo hi t amount fee, s.scope.due p j req ∧ req.ask = .entry lo hi ∧
      inWindow req t ∧ s.scope.event p j t (.issued amount fee) ∧
      0 < amount ∧ lo ≤ amount ∧ fee ≤ hi ∧ s.scope.positiveClaim p j t
  | .journey =>
    ∃ buy resolve redeem q a x lo hi floor,
      s.scope.due p buy q ∧ q.ask = .entry lo hi ∧
      s.scope.due p resolve a ∧ a.ask = .answer ∧
      s.scope.due p redeem x ∧ x.ask = .redeem floor ∧
      q.start ≤ a.start ∧ a.start ≤ x.start
  | .kind k _ => ∃ j req, s.scope.due p j req ∧ k req.ask
  | .job j a _ => ∃ req, s.scope.due p j req ∧ req.ask = a
  | .price j _ => ∃ t v, s.scope.valuation p j t v

/-- One utility table must remove *every* candidate for the missing witness.
The coalition and alternative can differ from one candidate to the next. -/
def Blocks (s : Offer P J Y) (g : Game I P) (n : Need s) :=
  ∃ u, InBox g u ∧ ∀ p, g.feasible p → Witness s p n →
    ∃ c q, g.change c p q ∧ sum u c p + g.tolerance c < sum u c q

theorem opportunity_iff (s : Offer P J Y) (g : Game I P) (n : Need s) :
    ¬ Blocks s g n ↔ ∀ u, InBox g u → ∃ p, Stable g u p ∧ Witness s p n := by
  constructor
  · intro none u valid
    apply Classical.byContradiction
    intro missing
    apply none
    refine ⟨u, valid, ?_⟩
    intro p feasible hit
    apply Classical.byContradiction
    intro no
    apply missing
    refine ⟨p, ⟨feasible, ?_⟩, hit⟩
    intro c q change
    exact Int.le_of_not_gt (fun gt => no ⟨c, q, change, gt⟩)
  · rintro live ⟨u, valid, block⟩
    obtain ⟨p, stable, hit⟩ := live u valid
    obtain ⟨c, q, change, gt⟩ := block p stable.1 hit
    exact Int.not_lt.mpr (stable.2 c q change) gt

private theorem populated {s : Offer P J Y} {g : Game I P} {u : Utility I P}
    (service : Baseline (actual s g u) s.advertised s.jobs s.priced) (n : Need s) :
    ∃ p, Stable g u p ∧ Witness s p n := by
  cases n with
  | opening =>
    obtain ⟨p, j, req, lo, hi, t, amount, fee, stable, rest⟩ := service.1.2.2.1
    exact ⟨p, stable, j, req, lo, hi, t, amount, fee, rest⟩
  | journey =>
    obtain ⟨p, b, d, r, q, a, x, lo, hi, floor, stable, rest⟩ := service.2.1
    exact ⟨p, stable, b, d, r, q, a, x, lo, hi, floor, rest⟩
  | kind k covered =>
    obtain ⟨p, j, req, stable, rest⟩ := service.1.2.2.2.1 k covered
    exact ⟨p, stable, j, req, rest⟩
  | job j a covered =>
    obtain ⟨p, req, stable, rest⟩ := service.2.2.1 j a covered
    exact ⟨p, stable, req, rest⟩
  | price j covered =>
    obtain ⟨p, t, v, stable, used⟩ := service.2.2.2 j covered
    exact ⟨p, stable, t, v, used⟩

/-- The witness obligations and universal checks for a single utility table. -/
theorem baseline_iff (s : Offer P J Y) (g : Game I P) (u : Utility I P) :
    Baseline (actual s g u) s.advertised s.jobs s.priced ↔
      FixedTriggers s.scope ∧ Accounting s.scope ∧
      (∀ p, Stable g u p → Good s p) ∧
      (∀ n, ∃ p, Stable g u p ∧ Witness s p n) := by
  constructor
  · intro base
    refine ⟨base.1.1, base.1.2.2.2.2.1, ?_, populated base⟩
    obtain ⟨_, arbitrary, _, _, _, promises, truth, accurate⟩ := base.1
    exact fun p h => ⟨arbitrary p h, promises p h, truth p h, accurate p h⟩
  · rintro ⟨fixed, books, good, hit⟩
    refine ⟨⟨fixed, fun p h => (good p h).1, ?_, ?_, books,
      fun p h => (good p h).2.1, fun p h => (good p h).2.2.1,
      fun p h => (good p h).2.2.2⟩, ?_, ?_, ?_⟩
    · obtain ⟨p, stable, j, req, lo, hi, t, amount, fee, rest⟩ := hit .opening
      exact ⟨p, j, req, lo, hi, t, amount, fee, stable, rest⟩
    · intro k covered
      obtain ⟨p, stable, j, req, rest⟩ := hit (.kind k covered)
      exact ⟨p, j, req, stable, rest⟩
    · obtain ⟨p, stable, b, d, r, q, a, x, lo, hi, floor, rest⟩ := hit .journey
      exact ⟨p, b, d, r, q, a, x, lo, hi, floor, stable, rest⟩
    · intro j a covered
      obtain ⟨p, stable, req, rest⟩ := hit (.job j a covered)
      exact ⟨p, req, stable, rest⟩
    · intro j covered
      obtain ⟨p, stable, t, v, used⟩ := hit (.price j covered)
      exact ⟨p, t, v, stable, used⟩

/-- Four independent tests. Trigger definitions and accounting are checked
on the implementation model. Bad outcomes require a profitable exit even
at the most favorable incumbent table. A missing witness requires a common
valuation defeating every candidate, not different tables for each one. -/
theorem system_iff (s : Offer P J Y) (g : Game I P) :
    Works s g ↔ FixedTriggers s.scope ∧ Accounting s.scope ∧
      (∀ p, g.feasible p → ¬ Good s p → Escape g p) ∧
      ∀ n, ¬ Blocks s g n := by
  rw [← protected_iff]
  constructor
  · intro all
    have low : InBox g g.lower :=
      fun i p feasible => ⟨Int.le_refl _, g.consistent i p feasible⟩
    have base := (all _ low).1
    refine ⟨base.1, base.2.2.2.2.1, ?_, ?_⟩
    · intro u box p stable
      obtain ⟨_, arbitrary, _, _, _, promises, truth, accurate⟩ := (all u box).1
      exact ⟨arbitrary p stable, promises p stable, truth p stable, accurate p stable⟩
    · intro n
      exact (opportunity_iff s g n).mpr fun u box => populated (all u box) n
  · rintro ⟨fixed, books, safe, present⟩ u box
    have hit := fun n => (opportunity_iff s g n).mp (present n) u box
    have good := safe u box
    exact (baseline_iff s g u).mpr ⟨fixed, books, good, hit⟩

namespace Example
open Lifecycle (Job)

/-- One controller can submit through either route. Both are feasible.
Which is privately cheaper can vary across utility tables. -/
def game : Game Unit Bool where
  feasible := fun _ => True
  change := fun c p q => c = [()] ∧ p ≠ q
  distinct := by rintro c p q ⟨rfl, _⟩; simp
  nonempty := by rintro c p q ⟨rfl, _⟩; simp
  proper := fun _ _ _ h => h.2
  alternatives := fun _ _ _ _ => trivial
  tolerance := fun _ => 0
  lower := fun _ _ => 0
  upper := fun _ _ => 1
  consistent := fun _ _ _ => by decide

theorem always_some (u : Utility Unit Bool) : ∃ p, Stable game u p := by
  have choose : ∃ p, ∀ q, u () q ≤ u () p := by
    rcases Int.le_total (u () false) (u () true) with le | le
    · exact ⟨true, fun q => by cases q <;> first | exact le | exact Int.le_refl _⟩
    · exact ⟨false, fun q => by cases q <;> first | exact le | exact Int.le_refl _⟩
  obtain ⟨p, best⟩ := choose
  refine ⟨p, trivial, ?_⟩
  rintro c q ⟨rfl, _⟩
  simpa [sum, game] using best q

theorem no_common : ¬ ∃ p, ∀ u, InBox game u → Stable game u p := by
  rintro ⟨p, common⟩
  have h := (stable_for_all_iff game p trivial).mp common [()] (!p)
    ⟨rfl, by cases p <;> decide⟩
  simp [sum, game] at h

def request : Job → Request
  | .buy => ⟨0, some 0, .entry 1 0⟩
  | .decision => ⟨1, some 1, .answer⟩
  | .exercise => ⟨2, some 3, .redeem 1⟩

/-- An abstract service trace. The slower route pays at stage three instead
of two. The switch determines whether the slower route also has a quote.
This illustration is about solution coverage, not a contract model. -/
def offer (bothQuoted : Bool) : Offer Bool Job Bool where
  scope := {
    arbitrary := fun _ => True
    admitted := fun _ => False
    prefixEq := fun _ _ _ => True
    due := fun _ j r => r = request j
    event := fun slow j t e => match j with
      | .buy => t = 0 ∧ e = .issued 1 0
      | .decision => t = 1 ∧ e = .delivered true
      | .exercise => t = (if slow then 3 else 2) ∧ e = .paid 1
    uses := fun _ j t y => j = .decision ∧ t = 1 ∧ y = true
    truth := fun _ _ => true
    book := fun _ _ _ => 1
    valuation := fun _ j t v => j = .buy ∧ t = 0 ∧ v = 7
    benchmark := fun slow _ _ => if bothQuoted || !slow then some 7 else none
    tolerance := fun _ => 0
    accounting := fun slow t =>
      let paid := if (if slow then 3 else 2) ≤ t then 1 else 0
      let remaining := if t < (if slow then 3 else 2) then 1 else 0
      paid + remaining = 1
    positiveClaim := fun _ j t => j = .buy ∧ t = 0 }
  advertised := fun k => ∃ j, k (request j).ask
  jobs := fun j a => a = (request j).ask
  priced := fun j => j = .buy

private theorem covers (p : Bool) (n : Need (offer true)) : Witness (offer true) p n := by
  cases n with
  | opening =>
    exact ⟨.buy, request .buy, 1, 0, 0, 1, 0, rfl, rfl, by simp [inWindow, request],
      ⟨rfl, rfl⟩, by decide, by decide, by decide, rfl, rfl⟩
  | journey =>
    exact ⟨.buy, .decision, .exercise, request .buy, request .decision, request .exercise,
      1, 0, 1, rfl, rfl, rfl, rfl, rfl, rfl, by decide, by decide⟩
  | kind k covered =>
    obtain ⟨j, matchK⟩ := covered
    exact ⟨j, request j, rfl, matchK⟩
  | job j a included => exact ⟨request j, rfl, Eq.symm included⟩
  | price j included => exact ⟨0, 7, included, rfl, rfl⟩

private theorem healthy (p : Bool) : Good (offer true) p := by
  refine ⟨trivial, ?_, ?_, ?_⟩
  · intro j req due
    change req = request j at due
    subst req
    cases j with
    | buy =>
      exact ⟨0, .issued 1 0, by simp [inWindow, request], ⟨rfl, rfl⟩,
        by decide, by decide, by decide⟩
    | decision => exact ⟨1, .delivered true, by simp [inWindow, request], ⟨rfl, rfl⟩, trivial⟩
    | exercise =>
      exact ⟨if p then 3 else 2, .paid 1, by cases p <;> simp [inWindow, request],
        ⟨rfl, rfl⟩, by decide, rfl⟩
  · intro j t y use
    cases j <;> simp [offer] at use ⊢
    exact use.2
  · rintro j t v ⟨_, _, rfl⟩
    exact ⟨7, rfl, by simp [offer], by simp [offer]⟩

theorem covered : Works (offer true) game := by
  apply (system_iff _ _).mpr
  refine ⟨fun _ _ _ _ _ due => due, ?_, fun p _ bad => False.elim (bad (healthy p)), ?_⟩
  · intro slow _ t
    cases slow <;> simp [offer] <;> split <;> split <;> omega
  · intro n
    apply (opportunity_iff _ _ _).mpr
    intro u _
    obtain ⟨p, stable⟩ := always_some u
    exact ⟨p, stable, covers p n⟩

theorem missing_quote : ¬ Works (offer false) game := by
  intro works
  have valid : InBox game game.lower := fun _ _ _ => ⟨Int.le_refl _, by simp [game]⟩
  have tie : Stable game game.lower true := by
    refine ⟨trivial, ?_⟩
    rintro c q ⟨rfl, _⟩
    simp [game, sum]
  obtain ⟨_, impossible, _⟩ := (works _ valid).1.2.2.2.2.2.2.2 true tie .buy 0 7 ⟨rfl, rfl, rfl⟩
  contradiction

end Example
end Statoblast.System
