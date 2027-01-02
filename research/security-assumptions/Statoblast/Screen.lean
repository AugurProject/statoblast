import Statoblast.Lifecycle
import Statoblast.Selection

/-! A finite precondition for one ordinary market. The screen takes input
quantities and valuations. It does not take a selected equilibrium, a correct
report, an accurate price or a successful exercise as a premise. -/
namespace Statoblast.Screen

open Lifecycle Outcomes Outcomes.Duel Outcome Settlement Progress
open Minimality.Exercise

def actions : List Move := [none, some invalid, some yes, some no]

theorem complete (q : Move) : q ∈ actions := by
  cases q with
  | none => decide
  | some i => cases i <;> decide

def best (g : Economy) (q p : Move) :=
  actions.all fun a => decide (secondPay g q a ≤ secondPay g q p)

theorem best_iff (g : Economy) (q p : Move) : best g q p = true ↔ Best g q p := by
  simp only [best, List.all_eq_true, decide_eq_true_eq]
  exact ⟨fun h a => h a (complete a), fun h a _ => h a⟩

/-- Look for a continuation for every alternative first move which
makes that move no better. Ties remain eligible. -/
def possible (g : Economy) (q p : Move) : Bool :=
  best g q p && actions.all fun a => actions.any fun b =>
    best g a b && decide (firstPay g a b ≤ firstPay g q p)

theorem possible_iff (g : Economy) (q p : Move) :
    possible g q p = true ↔ ∃ reply, SubgamePerfect g q reply ∧ reply q = p := by
  let node : Selection.Node Move Move := ⟨Best g, firstPay g⟩
  have bridge : Selection.Supported node 0 q p ↔
      ∃ reply, SubgamePerfect g q reply ∧ reply q = p := by
    simp [Selection.Supported, Selection.Rational, node, SubgamePerfect]
  rw [← bridge, Selection.supported_iff]
  simp only [possible, Bool.and_eq_true, List.all_eq_true, List.any_eq_true,
    decide_eq_true_eq, best_iff, node, Int.natCast_zero, Int.add_zero]
  constructor
  · intro h
    refine ⟨h.1, ?_⟩
    intro a
    obtain ⟨b, _, rest⟩ := h.2 a (complete a)
    exact ⟨b, rest⟩
  · intro h
    refine ⟨h.1, ?_⟩
    intro a _
    obtain ⟨b, rest⟩ := h.2 a
    exact ⟨b, complete b, rest⟩

theorem maximize (g : Economy) (reply : Move → Move) :
    ∃ z, ∀ q, firstPay g q (reply q) ≤ firstPay g z (reply z) := by
  let v := fun q => firstPay g q (reply q)
  have pick : ∀ a b, ∃ z, v a ≤ v z ∧ v b ≤ v z := by
    intro a b
    rcases Int.le_total (v a) (v b) with h | h
    · exact ⟨b, h, Int.le_refl _⟩
    · exact ⟨a, Int.le_refl _, h⟩
  obtain ⟨x, a, b⟩ := pick none (some invalid)
  obtain ⟨y, c, d⟩ := pick (some yes) (some no)
  obtain ⟨z, e, f⟩ := pick x y
  refine ⟨z, ?_⟩
  exact (moves (fun q => v q ≤ v z)).mpr
    ⟨Int.le_trans a e, Int.le_trans b e, Int.le_trans c f, Int.le_trans d f⟩

/-- The equilibrium set is never empty here. Construct a best response
at each of the four observed moves, then maximize over the opener's moves. -/
theorem equilibrium (g : Economy) : ∃ q reply, SubgamePerfect g q reply := by
  let reply := fun q => Classical.choose (best_exists g q)
  obtain ⟨z, best⟩ := maximize g reply
  exact ⟨z, reply, fun q => Classical.choose_spec (best_exists g q), best⟩

def reports (m : Market) : Bool :=
  actions.all fun q => actions.all fun p =>
    !possible m.economy q p ||
      decide (read m.rules (Boundary.rounded m.rules m.logScaled) m.elapsed (book m.rules m.economy.x q p) = .won m.reference)

theorem reports_iff (m : Market) : reports m = true ↔ Solved m := by
  simp only [reports, List.all_eq_true, Bool.or_eq_true, Bool.not_eq_true', decide_eq_true_eq]
  constructor
  · intro test
    obtain ⟨q, reply, rational⟩ := equilibrium m.economy
    refine ⟨⟨⟨q, reply⟩, rational⟩, ?_⟩
    rintro ⟨a, policy⟩ admitted
    have reachable := (possible_iff m.economy a (policy a)).mpr ⟨policy, admitted, rfl⟩
    exact (test a (complete a) _ (complete (policy a))).resolve_left (by simp [reachable])
  · rintro ⟨_, correct⟩ q _ p _
    cases h : possible m.economy q p with
    | false => exact .inl rfl
    | true =>
      obtain ⟨strategy, play, rfl⟩ := (possible_iff _ _ _).mp h
      exact .inr (correct ⟨q, strategy⟩ play)

def usable (m : Movement) (n : Nat) : Bool :=
  m.ok && decide (m.realDebit = (n : Int)) && decide (m.realCredit = (n : Int)) &&
    decide (m.seenDebit = m.realDebit) && decide (m.seenCredit = m.realCredit)

theorem usable_iff (m : Movement) (n : Nat) :
    usable m n = true ↔ ADelta m ∧ ADelivery m n := by
  simp only [usable, ADelta, ADelivery, Exact, Bool.and_eq_true, decide_eq_true_eq]
  exact ⟨fun ⟨⟨⟨⟨ok, debit⟩, credit⟩, seen⟩, other⟩ =>
      ⟨⟨seen.symm, other.symm⟩, ok, debit, credit⟩,
    fun ⟨⟨seen, other⟩, ok, debit, credit⟩ => ⟨⟨⟨⟨ok, debit⟩, credit⟩, seen.symm⟩, other.symm⟩⟩

def arrival (t : Ticket) : Bool :=
  match t.included with
  | none => false
  | some u => decide (t.w.start ≤ u ∧ u ≤ t.w.last)

theorem arrival_iff (t : Ticket) : arrival t = true ↔ Arrives t := by
  cases t with
  | mk w sent inc => cases inc <;> simp [Arrives, Window.inTime, arrival]

def exercise (w : World) : Bool :=
  arrival w.ticket && decide (0 ≤ (w.spare : Int) + w.externalChange) && usable w.token w.amount

theorem exercise_iff {w : World} (exec : AExecution (call w)) :
    exercise w = true ↔ Paid w := by
  simp only [exercise, Bool.and_eq_true, arrival_iff, decide_eq_true_eq, usable_iff]
  constructor
  · rintro ⟨⟨⟨u, blockTime, early⟩, enough⟩, obs, pay⟩
    refine ⟨u, blockTime, early, ?_, pay.2⟩
    rw [exec u blockTime]
    change model w = true
    simp only [model, (checked_iff obs).mpr pay, Bool.and_true, decide_eq_true_eq]
    omega
  · rintro ⟨u, blockTime, early, receipt, actual⟩
    rw [exec u blockTime] at receipt
    change model w = true at receipt
    simp only [model, passes, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at receipt
    obtain ⟨funds, ⟨ok, debit⟩, credit⟩ := receipt
    exact ⟨⟨⟨u, blockTime, early⟩, by omega⟩,
      ⟨actual.1.trans debit.symm, actual.2.trans credit.symm⟩, ok, actual⟩

def purchase (m : Market) : Bool :=
  decide (0 < m.cash ∧ m.minShares ≤ m.cash ∧ m.fee ≤ m.maxFee ∧
    m.cash + m.fee ≤ m.balance ∧ m.cash + m.fee ≤ m.allowance ∧
    m.demand + m.cash ≤ Capital.active (Prices.upper (Prices.price m.report)) m.multiplier m.positions)

def assets (m : Market) : Bool :=
  usable m.principalPull m.cash && ((m.fee == 0) || usable m.feePull m.fee) &&
    (!m.receiverCode || m.acceptsBatch)

theorem assets_iff (m : Market) : assets m = true ↔ Collectible m := by
  simp only [assets, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq, usable_iff,
    Bool.not_eq_true', Collectible, Capital.AReceiver]
  by_cases free : m.fee = 0 <;> cases c : m.receiverCode <;> simp [free, and_assoc]

def quote (m : Market) : Bool :=
  match m.venue m.lot m.used with
  | none => false
  | some b => decide (mark m ≤ b + m.tolerance ∧ b ≤ mark m + m.tolerance)

theorem quote_iff (m : Market) : quote m = true ↔ Quoted m := by
  cases h : m.venue m.lot m.used <;> simp [quote, Quoted, h, Prices.Within]

def screen (m : Market) : Bool :=
  purchase m && (assets m && (decide (m.payment.amount ≤ m.cash) &&
    (exercise m.payment && (reports m && quote m))))

theorem exact_screen {m : Market} (exec : AExecution (call m.payment)) :
    screen m = true ↔ Works m := by
  rw [works_iff]
  simp only [screen, Diagnostic, Bool.and_eq_true, purchase, decide_eq_true_eq, assets_iff,
    exercise_iff exec, reports_iff, quote_iff, Qualified, Capital.Funded, Room, and_assoc]

namespace Example
open Lifecycle.Example

/-- Each action costs the responder seven, while a takeover pays six.
The opener values only Yes and can obtain it at a cost of one. -/
def openerOnly : Market :=
  { market with economy := { market.economy with
      opener := fun i => if i = yes then 10 * 10^18 else 0
      responder := fun _ => 0
      fee := 7 * 10^18 } }

theorem original : screen market = true := by decide

theorem opener_enough : Works openerOnly ∧ ¬ EntryValue openerOnly.economy yes ∧
    ¬ ExposureGap openerOnly.economy yes ∧ best openerOnly.economy (some no) none = true := by
  refine ⟨(exact_screen (m := openerOnly) ?_).mp (by decide), ?_, ?_, by decide⟩
  · exact nonempty.2 .execution
  · unfold EntryValue
    decide
  · intro gap
    have result := (gap no (by decide)).2
    exact (by decide : ¬ (openerOnly.economy.responder no <
      openerOnly.economy.responder yes + bonus openerOnly.economy - openerOnly.economy.fee)) result

/-- Hold all physical inputs fixed. Replace one opener preference. -/
def prefersNo : Market :=
  { openerOnly with economy := { openerOnly.economy with
      opener := fun i => if i = no then 10 * 10^18 else 0 } }

theorem preference_matters : ¬ Works prefersNo := by
  rw [← exact_screen (m := prefersNo) (nonempty.2 .execution)]
  decide

end Example
end Statoblast.Screen
