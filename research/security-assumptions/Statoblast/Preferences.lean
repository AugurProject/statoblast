import Statoblast.Alternatives
import Statoblast.Lotteries

/-! Preference sensitivity of the ordinary, selection and repair results. -/
namespace Statoblast.Preferences
open Outcomes Outcomes.Duel

def Increasing (u : Int → Int) := ∀ x y, x < y → u x < u y

theorem order_iff {u : Int → Int} (inc : Increasing u) (x y : Int) :
    u x ≤ u y ↔ x ≤ y := by
  constructor
  · intro h
    exact Int.le_of_not_gt fun bad => Int.not_le_of_gt (inc y x bad) h
  · intro h
    rcases (show x < y ∨ x = y by omega) with lt | eq
    · exact Int.le_of_lt (inc x y lt)
    · simp [eq]

/-- At each decision only the ranking of attainable terminal payoffs matters. -/
def purePlay (g : Economy) (u v : Int → Int) (q : Move) (reply : Move → Move) :=
  (∀ h a, v (secondPay g h a) ≤ v (secondPay g h (reply h))) ∧
  ∀ a, u (firstPay g a (reply a)) ≤ u (firstPay g q (reply q))

theorem pure_iff (g : Economy) {u v : Int → Int} (hu : Increasing u)
    (hv : Increasing v) (q : Move) (reply : Move → Move) :
    purePlay g u v q reply ↔ SubgamePerfect g q reply := by
  simp only [purePlay, SubgamePerfect, Best, order_iff hu, order_iff hv]

/-- The change in utility of the premium, holding other benefits fixed. -/
def increment (u : Int → Int) (wealth cash : Int) := u (wealth + cash) - u wealth

theorem cash_test (u : Int → Int) (wealth cash bound : Int) (ε : Nat) :
    (∀ c : Minimum.Choice, c.premium = increment u wealth cash →
      c.bound = bound → c.regret = ε → (∀ a, Minimum.choiceFact c a) →
      Minimum.selected c) ↔ bound + ε < increment u wealth cash :=
  Alternatives.sharp _ _ _

theorem positive_increment {u : Int → Int} (inc : Increasing u) (w d : Int)
    (positive : 0 < d) : 0 < increment u w d := by
  have h := inc w (w+d) (by omega)
  unfold increment
  omega

/-- Same strict money ranking, different cardinal response at fixed tolerance. -/
theorem scale :
    Increasing id ∧ Increasing (fun x => 2*x) ∧
    ¬ (1 < increment id 0 1) ∧ 1 < increment (fun x => 2*x) 0 1 := by
  exact ⟨fun _ _ h => h, fun x y h => by change 2*x < 2*y; omega, by decide, by decide⟩

/-- A strictly increasing concave schedule. Compare two equally likely states. -/
def bent (x : Int) := if x ≤ 2 then 4*x else x+6

theorem risk :
    Increasing bent ∧ (2+2 : Int) < 0+6 ∧ bent 0 + bent 6 < bent 2 + bent 2 := by
  refine ⟨?_, by decide, by decide⟩
  intro x y h
  unfold bent
  split <;> split <;> omega

namespace Sales
open TwinSales Forks.Examples Order

def stableWith (b : Nat) (u v : Int → Int) (x y : Plan) :=
  fits b x ∧ fits b y ∧
  (∀ a, fits b a → u (left a y) ≤ u (left x y)) ∧
  (∀ a, fits b a → v (right x a) ≤ v (right x y))

theorem stable_iff (b : Nat) {u v : Int → Int} (hu : Increasing u)
    (hv : Increasing v) (x y : Plan) :
    stableWith b u v x y ↔ stable b x y := by
  simp only [stableWith, stable, order_iff hu, order_iff hv]

/-- One additional unit of opportunity cost for every attempted order.
It is a payoff cost, not a second cash lock. -/
def cost (a : Plan) : Int := (lock a.1 + lock a.2 : Nat)

def costly (b : Nat) (x y : Plan) :=
  fits b x ∧ fits b y ∧
  (∀ a, fits b a → left a y - cost a ≤ left x y - cost x) ∧
  (∀ a, fits b a → right x a - cost a ≤ right x y - cost y)

theorem funded_but_short :
    costly 2 (high,high) (pass,pass) ∧ ¬ restored (high,high) (pass,pass) := by
  refine ⟨⟨by unfold fits; decide, by unfold fits; decide, ?_, ?_⟩, by unfold restored; decide⟩ <;>
    rintro ⟨a,b⟩ _ <;> cases a <;> cases b <;> decide

end Sales

open Minimum Lifecycle
/-- Require correctness for every supported rational lottery, replacing the
pure reporting check. All non-reporting obligations stay unchanged. -/
def mixChecks (m : Market) :=
  Screen.purchase m = true ∧ m.payment.amount ≤ m.cash ∧
  Lotteries.reportsMix m = true ∧ Prices.Within (mark m) m.marketValue m.tolerance

def robustGoal : Case → Prop
  | .ordinary m => mixChecks m → Works m ∧ Lotteries.Reliable m
  | x => goal x

theorem upgrade (x : Case) (ok : goal x) : robustGoal x := by
  cases x with
  | ordinary m =>
    rintro ⟨p, n, r, a⟩
    have h := (Lotteries.reports_mix_iff m).mp r
    exact ⟨ok ⟨p, n, (Screen.reports_iff m).mpr (Lotteries.stronger h), a⟩, h⟩
  | fork _ | repair _ => exact ok

theorem stillFails (a : Fact) : ¬ robustGoal (broken a) := by
  intro h
  apply fails a
  have check : Lotteries.reportsMix Lifecycle.Example.market = true := by decide
  cases a <;> first | exact h | exact fun k => (h ⟨k.1,k.2.1,check,k.2.2.2⟩).1

theorem mixedMinimum (offer : Path → Prop) (s : Fact → Prop) :
    (∀ x, offer (kind x) → (∀ a, s a → fact x a) → robustGoal x) ↔
      ∀ a, offer (need a) → s a := by
  constructor
  · intro ok a active
    apply Classical.byContradiction
    intro omitted
    exact stillFails a (ok (broken a) (by rwa [own_path]) fun b hb =>
      preserves a b (fun e => omitted (e ▸ hb)))
  · intro needIt x active h
    exact upgrade x ((Minimum.classification offer s).mpr needIt x active h)

end Statoblast.Preferences

namespace Statoblast.Preferences
open Assumptions

/-- Neither a monetary premium nor a separable utility model is necessary
when total utility comparisons are available. Both choices are feasible. -/
theorem binary (u : Bool → Int) (ε : Nat) :
    (∀ b, «A-RESPONSE» (fun _ => True) u ε b → b = true) ↔
      u false + ε < u true := by
  constructor
  · intro h
    apply Int.lt_of_not_ge
    intro bad
    exact Bool.false_ne_true (h false ⟨trivial, fun a _ => by cases a <;> omega⟩)
  · intro gap b hb
    have best := hb.2 true trivial
    cases b with
    | true => rfl
    | false => omega

/-- A direct lower bound on utility gain suffices even when the value of
the payment depends on wealth or other positions. -/
theorem local_gain (u : Bool → Int) (ε : Nat) (before after outside floor cap : Int)
    (account : u true - u false = after - before - outside)
    (gain : floor ≤ after - before) (cost : outside ≤ cap) (gap : cap + ε < floor) :
    ∀ b, «A-RESPONSE» (fun _ => True) u ε b → b = true := by
  apply (binary u ε).mpr
  omega

end Statoblast.Preferences

namespace Statoblast.Preferences.Sales
open TwinSales Forks.Examples Order

/-- Rationalizability check on supports. A used plan cannot be strictly
dominated across the entire remaining support of the other bidder.
Only profitable one-coordinate switches to low are tested. -/
def survives (b : Nat) (pay : Plan → Plan → Int) (own other : Plan → Prop) :=
  ∀ x, own x → ∀ z, fits b z → ∃ y, other y ∧ pay z y ≤ pay x y

/-- Allow arbitrary attitudes to the joint result, provided that improving
either coordinate alone is desirable. No additive valuation is needed. -/
def prefers (v : Int → Int → Int) :=
  (∀ a b c, a < b → v a c < v b c) ∧ (∀ a b c, a < b → v c a < v c b)

def bidder1 (v : Int → Int → Int) (x y : Plan) :=
  v (payments x.1 y.1).1 (payments x.2 y.2).1
def bidder2 (v : Int → Int → Int) (y x : Plan) :=
  v (payments x.1 y.1).2 (payments x.2 y.2).2

theorem eliminate {b : Nat} (cash : 2 ≤ b) {u v : Int → Int → Int}
    (hu : prefers u) (hv : prefers v) {X Y : Plan → Prop}
    (l : survives b (bidder1 u) X Y) (r : survives b (bidder2 v) Y X) :
    ∀ x y, X x → Y y → x = (low,low) ∧ y = (low,low) := by
  have enter (j : Order) : (payments pass j).1 < (payments low j).1 := by cases j <;> decide
  have first : ∀ x, X x → x.1 ≠ pass ∧ x.2 ≠ pass := by
    rintro ⟨i,j⟩ h
    constructor
    · intro e
      change i = pass at e
      subst i
      obtain ⟨y, _, bad⟩ := l _ h (low,j) (enough _ cash _)
      exact Int.not_le_of_gt (hu.1 _ _ _ (enter y.1)) bad
    · intro e
      change j = pass at e
      subst j
      obtain ⟨y, _, bad⟩ := l _ h (i,low) (enough _ cash _)
      exact Int.not_le_of_gt (hu.2 _ _ _ (enter y.2)) bad
  have improve (i j : Order) (a : i ≠ pass) (d : j ≠ low) :
      (payments i j).2 < (payments i low).2 := by
    cases i <;> cases j <;> first | contradiction | decide
  have second : ∀ y, Y y → y = (low,low) := by
    rintro ⟨i,j⟩ h
    apply Prod.ext
    · apply Classical.byContradiction
      intro e
      obtain ⟨x, hx, bad⟩ := r _ h (low,j) (enough _ cash _)
      exact Int.not_le_of_gt (hv.1 _ _ _ (improve x.1 i (first _ hx).1 e)) bad
    · apply Classical.byContradiction
      intro e
      obtain ⟨x, hx, bad⟩ := r _ h (i,low) (enough _ cash _)
      exact Int.not_le_of_gt (hv.2 _ _ _ (improve x.2 j (first _ hx).2 e)) bad
  have last (i : Order) (e : i ≠ low) : (payments i low).1 < (payments low low).1 := by
    cases i <;> first | contradiction | decide
  rintro ⟨i,j⟩ y hx hy
  refine ⟨Prod.ext ?_ ?_, second y hy⟩
  · apply Classical.byContradiction
    intro e
    obtain ⟨z, hz, bad⟩ := l _ hx (low,j) (enough _ cash _)
    rw [second z hz] at bad
    exact Int.not_le_of_gt (hu.1 _ _ _ (last i e)) bad
  · apply Classical.byContradiction
    intro e
    obtain ⟨z, hz, bad⟩ := l _ hx (i,low) (enough _ cash _)
    rw [second z hz] at bad
    exact Int.not_le_of_gt (hu.2 _ _ _ (last j e)) bad

end Statoblast.Preferences.Sales

namespace Statoblast.Preferences
open Minimum Minimum.Fact Alternatives Alternatives.Input Lifecycle Minimality Progress

/-- The two prospective timing alternatives remain the only substitution
among all fifteen candidates after strengthening the reporting test. -/
theorem mixedAlternatives (offer : Path → Prop) (s : Input → Prop) :
    (∀ x, offer (kind x) → (∀ a, s a → holds x a) → robustGoal x) ↔ needAll offer s := by
  constructor
  · intro ok
    constructor
    · intro a active ne
      apply Classical.byContradiction
      intro omitted
      have t : holds (broken a) send ∧ holds (broken a) includeCall := by
        cases a <;> first | contradiction | exact onTime | exact ⟨trivial, trivial⟩
      apply stillFails a
      apply ok (broken a) (by rwa [own_path])
      rintro (b | _ | _) hb
      · exact preserves a b (fun e => omitted (e ▸ hb))
      · exact t.1
      · exact t.2
    · intro active
      by_cases directArrival : s (direct arrival)
      · exact .inl directArrival
      right
      constructor
      · apply Classical.byContradiction
        intro no
        let m := { Lifecycle.Example.market with payment := Exercise.missingWorld .submission }
        have success : robustGoal (.ordinary m) := by
          apply ok (.ordinary m) active
          rintro (a | _ | _) ha
          · have h := (live .ordinary).2 a
            cases a with
            | arrival => contradiction
            | execution => exact fun _ h => by contradiction
            | _ => exact h
          · contradiction
          · exact nobody.1
        have checks : mixChecks m :=
          ⟨by decide, by decide, by decide, by unfold Prices.Within; decide⟩
        exact Exercise.fails .submission (necessary (success checks).1).2.2.2.1
      · apply Classical.byContradiction
        intro no
        apply stillFails arrival
        apply ok (broken arrival) active
        rintro (a | _ | _) ha
        · exact preserves arrival a (fun eq => directArrival (eq ▸ ha))
        · exact ⟨11, rfl, by decide, by decide⟩
        · contradiction
  · intro h x active facts
    exact upgrade x ((Alternatives.classification offer s).mpr h x active facts)

end Statoblast.Preferences
