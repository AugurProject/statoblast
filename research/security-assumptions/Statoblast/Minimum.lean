import Statoblast.GlobalBasis
import Statoblast.TwinSales
import Statoblast.ReleaseInputs
import Statoblast.JointSecurity

/-! A conditional minimum for a specified family of service obligations.
The inputs describe separate instances, not one synthetic contract history.
One conjunction must support every enabled obligation. No independence is
needed for sufficiency. Necessity uses explicit single-failure environments. -/
namespace Statoblast.Minimum
open Assumptions Minimality Lifecycle

inductive Fact
  | execution | arrival | delta | delivery | buffer | receiver | quote
  | decode | access | values | response | run | resources
  deriving DecidableEq, Repr
open Fact

/-- An independent binary branch signal. The payoff for matching it is a
specified service premium. Side values include all other positions, including
the other markets. The application processes one finalized snapshot. -/
structure Choice where
  truth : Bool
  signal : Bool
  canFollow : Bool
  side : Bool → Int
  premium : Int
  bound : Int
  regret : Nat
  chosen : Bool
  processed : Option Nat
  deadline : Nat

def feasible (c : Choice) (b : Bool) := b = c.signal → c.canFollow = true
def utility (c : Choice) (b : Bool) := c.side b + if b = c.signal then c.premium else 0
def read (c : Choice) := ∃ t, c.processed = some t ∧ t ≤ c.deadline
def selected (c : Choice) := read c ∧ c.chosen = c.truth

def choiceFact (c : Choice) : Fact → Prop
  | decode => «A-DECODE» (fun _ : Unit => c.signal) (fun _ => c.truth) id
  | access => «A-ACCESS» (fun b => b = c.signal) (feasible c)
  | values => c.side (!c.signal) - c.side c.signal ≤ c.bound
  | response => «A-RESPONSE» (feasible c) (utility c) c.regret c.chosen
  | run => «A-RUN» (fun t => c.processed = some t) c.deadline
  | _ => True

theorem selects (c : Choice) (gap : c.bound + c.regret < c.premium)
    (facts : ∀ a, choiceFact c a) : selected c := by
  obtain ⟨t, h, p⟩ := facts run
  have signal : c.signal = c.truth := facts decode ()
  have best := (show «A-RESPONSE» (feasible c) (utility c) c.regret c.chosen from
    facts response).2 c.signal (facts access _ rfl)
  have limit : c.side (!c.signal) - c.side c.signal ≤ c.bound := facts values
  refine ⟨⟨t, p, h⟩, ?_⟩
  rw [← signal]
  apply Classical.byContradiction
  intro ne
  have other : c.chosen = !c.signal := by cases h : c.chosen <;> cases k : c.signal <;> simp_all
  simp only [utility, if_neg ne, other, ↓reduceIte, Bool.not_eq_self] at best
  omega

/-- Price comparison uses an independently supplied amount. Correctness
of the amount for this order, direction and time is a separate premise. -/
def calculated (m : Market) :=
  Screen.purchase m = true ∧ m.payment.amount ≤ m.cash ∧
  Screen.reports m = true ∧ Prices.Within (mark m) m.marketValue m.tolerance

def money (m : Market) : Fact → Prop
  | execution => «A-EXECUTION» (Exercise.call m.payment)
  | arrival => Progress.Arrives m.payment.ticket
  | delta => «A-DELTA» m.principalPull ∧ (m.fee ≠ 0 → «A-DELTA» m.feePull) ∧
      «A-DELTA» m.payment.token
  | delivery => «A-DELIVERY» m.principalPull m.cash ∧
      (m.fee ≠ 0 → «A-DELIVERY» m.feePull m.fee) ∧ «A-DELIVERY» m.payment.token m.payment.amount
  | buffer => «A-BUFFER» m.payment.spare m.payment.externalChange
  | receiver => «A-RECEIVER» m.receiverCode m.acceptsBatch
  | quote => «A-QUOTE» m.venue m.lot m.used m.marketValue
  | _ => True

theorem ordinary (m : Market) (checks : calculated m) (facts : ∀ a, money m a) : Works m := by
  obtain ⟨q, net, solved, price⟩ := checks
  obtain ⟨d, f, o⟩ := facts delta
  obtain ⟨p, g, t⟩ := facts delivery
  refine sufficient ⟨?_, ⟨d, p, fun fee => ⟨f fee, g fee⟩, facts receiver⟩, net,
    (Screen.exercise_iff (facts execution)).mp ?_, (Screen.reports_iff m).mp solved,
    m.marketValue, facts quote, price⟩
  · simpa only [Screen.purchase, decide_eq_true_eq, Qualified, Capital.Funded, Room, and_assoc] using q
  · simp only [Screen.exercise, Bool.and_eq_true, Screen.arrival_iff, decide_eq_true_eq, Screen.usable_iff]
    exact ⟨⟨facts arrival, facts buffer⟩, o, t⟩

/-- The extra funding case uses two simultaneously closing sales in
TwinSales, plus a separate ordered set of calls for one account. -/
structure Funding where
  budget : Nat
  free : Nat
  flows : List JointSecurity.Flow

def capacity (f : Funding) :=
  «A-RESOURCES» (fun (_ _ _ : Unit) => f.budget) (fun _ _ _ => [1,1]) ∧
  «A-RESOURCES» (fun (_ _ _ : Unit) => f.free) (fun _ _ _ => [JointSecurity.minimum f.flows])

def funded (f : Funding) :=
  ((∃ x y, TwinSales.stable f.budget x y) ∧
    ∀ x y, TwinSales.stable f.budget x y → TwinSales.restored x y) ∧
  JointSecurity.funded f.free f.flows

theorem funding (f : Funding) : funded f ↔ capacity f := by
  rw [funded, TwinSales.threshold, JointSecurity.funded_iff]
  simp [capacity, «A-RESOURCES»]

/-- A family can include any of the three promises. -/
inductive Case
  | ordinary (m : Market)
  | fork (c : Choice)
  | repair (f : Funding)

def fact : Case → Fact → Prop
  | .ordinary m => money m
  | .fork c => choiceFact c
  | .repair f => fun a => a = resources → capacity f

def goal : Case → Prop
  | .ordinary m => calculated m → Works m
  | .fork c => c.bound + c.regret < c.premium → selected c
  | .repair f => funded f

theorem enough (x : Case) (facts : ∀ a, fact x a) : goal x := by
  cases x with
  | ordinary m => exact fun h => ordinary m h facts
  | fork c => exact fun h => selects c h facts
  | repair f => exact (funding f).mpr (facts resources rfl)

inductive Path | ordinary | fork | repair
  deriving DecidableEq, Repr

def kind : Case → Path
  | .ordinary _ => .ordinary
  | .fork _ => .fork
  | .repair _ => .repair

def need : Fact → Path
  | decode | access | values | response | run => .fork
  | resources => .repair
  | _ => .ordinary

open Lifecycle.Example

def normal : Choice := ⟨true, true, true, fun _ => 0, 1, 0, 0, true, some 1, 1⟩

def broken (a : Fact) : Case :=
  match a with
  | execution => .ordinary { market with payment := Exercise.missingWorld .execution }
  | arrival => .ordinary { market with payment := Exercise.missingWorld .inclusion }
  | delta => .ordinary (Routes.withoutPull .cashObservation)
  | delivery => .ordinary (Routes.withoutPull .cashMovement)
  | buffer => .ordinary { market with payment := Exercise.missingWorld .buffer }
  | receiver => .ordinary (Routes.withoutPull .receiver)
  | quote => .ordinary { market with venue := fun _ _ => none }
  | decode => .fork { normal with signal := false, chosen := false }
  | access => .fork { normal with canFollow := false, chosen := false }
  | values => .fork { normal with side := fun b => if b then 0 else 2, chosen := false }
  | response => .fork { normal with chosen := false }
  | run => .fork { normal with processed := none }
  | resources => .repair ⟨1, 11, [⟨[6,5], 0⟩]⟩

theorem own_path (a : Fact) : kind (broken a) = need a := by cases a <;> rfl

theorem preserves (a b : Fact) (ne : b ≠ a) : fact (broken a) b := by
  cases a <;> cases b <;> try contradiction
  all_goals first | exact True.intro | skip
  all_goals simp [fact, broken, money, choiceFact, normal, utility, feasible, Bool.forall_bool,
    «A-RUN», «A-DECODE», «A-ACCESS», «A-RESPONSE», «A-RECEIVER», «A-EXECUTION»,
    «A-DELIVERY», «A-DELTA», «A-BUFFER», «A-QUOTE», Progress.Arrives, Progress.Window.inTime,
    Capital.AReceiver, Prices.AVenue, Routes.withoutPull, market, Exercise.missingWorld,
    Exercise.good, Exercise.call, Exercise.model, Progress.AExecution, Progress.dropped,
    Progress.ready, Progress.window, Settlement.ADelivery, Settlement.ADelta, Settlement.Exact,
    Settlement.honest, Settlement.passes, Monitoring.plan]
  all_goals decide

theorem fails (a : Fact) : ¬ goal (broken a) := by
  have check : calculated market := by
    exact ⟨by decide, by decide, by decide, by unfold Prices.Within; decide⟩
  cases a with
  | execution => exact fun g => Exercise.fails .execution (necessary (g check)).2.2.2.1
  | arrival => exact fun g => Exercise.fails .inclusion (necessary (g check)).2.2.2.1
  | buffer => exact fun g => Exercise.fails .buffer (necessary (g check)).2.2.2.1
  | delta => exact fun g => (Routes.single .cashObservation .cashObservation).mp ((Routes.pulls_iff _).mpr (necessary (g check)).2.1 _) rfl
  | delivery => exact fun g => (Routes.single .cashMovement .cashMovement).mp ((Routes.pulls_iff _).mpr (necessary (g check)).2.1 _) rfl
  | receiver => exact fun g => (Routes.single .receiver .receiver).mp ((Routes.pulls_iff _).mpr (necessary (g check)).2.1 _) rfl
  | quote =>
    intro g
    obtain ⟨b, eq, _⟩ := (necessary (g check)).2.2.2.2.2
    contradiction
  | resources => simp [broken, goal, funding, capacity, «A-RESOURCES»]
  | _ => simp [goal, broken, normal, selected, read]

/-- Every promise has a concrete positive example alongside the deletions. -/
def exampleCase : Path → Case
  | .ordinary => .ordinary market
  | .fork => .fork normal
  | .repair => .repair ⟨2, 11, [⟨[6,5], 0⟩]⟩

theorem live (p : Path) : kind (exampleCase p) = p ∧ (∀ a, fact (exampleCase p) a) := by
  constructor
  · cases p <;> rfl
  · intro a
    cases p <;> cases a <;> first | exact True.intro | skip
    all_goals simp [fact, exampleCase, money, choiceFact, normal, utility, feasible, Bool.forall_bool,
      «A-RUN», «A-DECODE», «A-ACCESS», «A-RESPONSE», «A-RECEIVER», «A-EXECUTION»,
      «A-DELIVERY», «A-DELTA», «A-BUFFER», «A-QUOTE», Progress.Arrives, Progress.Window.inTime,
      Capital.AReceiver, Prices.AVenue, market, Exercise.good, Exercise.call, Exercise.model,
      Progress.AExecution, Progress.ready, Progress.window, Settlement.ADelivery, Settlement.ADelta,
      Settlement.Exact, Settlement.honest, Settlement.passes, Monitoring.plan, capacity,
      «A-RESOURCES», JointSecurity.minimum]

def supports (offer : Path → Prop) (s : Fact → Prop) :=
  ∀ x, offer (kind x) → (∀ a, s a → fact x a) → goal x

theorem classification (offer : Path → Prop) (s : Fact → Prop) :
    supports offer s ↔ ∀ a, offer (need a) → s a := by
  constructor
  · intro ok a active
    apply Classical.byContradiction
    intro omitted
    exact fails a (ok (broken a) (by rwa [own_path]) fun b hb =>
      preserves a b (fun e => omitted (e ▸ hb)))
  · intro includes x active facts
    apply enough
    intro a
    by_cases same : need a = kind x
    · exact facts a (includes a (same.symm ▸ active))
    cases x <;> cases a <;> simp [kind, need] at same <;> simp [fact, money, choiceFact]

theorem minimum (offer : Path → Prop) :
    supports offer (fun a => offer (need a)) ∧
    ∀ s, supports offer s → ∀ a, offer (need a) → s a :=
  ⟨(classification _ _).mpr (fun _ h => h), fun s => (classification _ s).mp⟩

theorem nonvacuous :
    calculated market ∧ Works market ∧
    normal.bound + normal.regret < normal.premium ∧ selected normal ∧
    funded ⟨2, 11, [⟨[6,5], 0⟩]⟩ := by
  exact ⟨⟨by decide, by decide, by decide, by unfold Prices.Within; decide⟩,
    Example.functions, by decide, ⟨⟨1, rfl, by decide⟩, rfl⟩,
    enough (exampleCase .repair) (live .repair).2⟩

end Statoblast.Minimum
