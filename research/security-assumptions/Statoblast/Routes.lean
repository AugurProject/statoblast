import Statoblast.Lotteries

/-! Classify the external transfer and transaction service needed to turn
the calculated entry, game and price checks into the lifecycle guarantee.
The conditions are uniform across all markets in this restricted model. -/
namespace Statoblast.Routes
open Lifecycle Lifecycle.Example Settlement Minimality

inductive Pull where
  | cashObservation | cashMovement | feeObservation | feeMovement | receiver
  deriving DecidableEq, Repr

open Pull
abbrev Input := Sum Pull Exercise.Atom

def pull (m : Market) : Pull → Prop
  | cashObservation => ADelta m.principalPull
  | cashMovement => ADelivery m.principalPull m.cash
  | feeObservation => m.fee ≠ 0 → ADelta m.feePull
  | feeMovement => m.fee ≠ 0 → ADelivery m.feePull m.fee
  | receiver => Capital.AReceiver m.receiverCode m.acceptsBatch

def holds (m : Market) : Input → Prop
  | .inl a => pull m a
  | .inr a => Exercise.holds m.payment a

/-- These comparisons are recomputed from each market's raw configuration,
payoffs and executable quote. They are never among the selectable inputs. -/
def calculated (m : Market) : Bool :=
  Screen.purchase m && (decide (m.payment.amount ≤ m.cash) &&
    (Screen.reports m && Screen.quote m))

def Agreement (m : Market) := calculated m = true ↔ Works m

theorem computed (m : Market) : calculated m = true ↔
    Qualified m ∧ m.payment.amount ≤ m.cash ∧ Solved m ∧ Quoted m := by
  simp only [calculated, Bool.and_eq_true, Screen.purchase, decide_eq_true_eq,
    Screen.reports_iff, Screen.quote_iff, Qualified, Capital.Funded, Room, and_assoc]

theorem always_needed {m : Market} (works : Works m) : calculated m = true := by
  obtain ⟨q, _, net, _, solved, quoted⟩ := necessary works
  exact (computed m).mpr ⟨q, net, solved, quoted⟩

theorem pulls_iff (m : Market) : (∀ a, pull m a) ↔ Collectible m := by
  constructor
  · intro h
    exact ⟨h cashObservation, h cashMovement, fun fee =>
      ⟨h feeObservation fee, h feeMovement fee⟩, h receiver⟩
  · rintro ⟨cash, movement, fee, recipient⟩ a
    cases a with
    | cashObservation => exact cash
    | cashMovement => exact movement
    | feeObservation => exact fun nonzero => (fee nonzero).1
    | feeMovement => exact fun nonzero => (fee nonzero).2
    | receiver => exact recipient

def route (leg : Exercise.Atom → Prop) : Input → Prop
  | .inl _ => True
  | .inr a => leg a

theorem lifts {leg : Exercise.Atom → Prop}
    (exercise : Suffices Exercise.holds Exercise.Paid leg) :
    Suffices holds Agreement (route leg) := by
  intro m facts
  refine ⟨?_, always_needed⟩
  intro check
  obtain ⟨eligible, net, solved, priced⟩ := (computed m).mp check
  exact sufficient ⟨eligible, (pulls_iff m).mp (fun a => facts (.inl a) trivial), net,
    exercise m.payment (fun a h => facts (.inr a) h), solved, priced⟩

private def blocked : Movement := ⟨false, 0, 0, 0, 0⟩

private def missed (n : Int) : Movement := ⟨true, n, n - 1, n, n⟩

def withoutPull : Pull → Market
  | cashObservation => { market with principalPull := missed 11 }
  | cashMovement => { market with principalPull := blocked }
  | feeObservation => { market with feePull := missed 1 }
  | feeMovement => { market with feePull := blocked }
  | receiver => { market with receiverCode := true, acceptsBatch := false }

theorem single (a b : Pull) : pull (withoutPull a) b ↔ b ≠ a := by
  cases a <;> cases b <;>
    simp [withoutPull, pull, market, missed, blocked, ADelivery, Exact, ADelta, honest, Capital.AReceiver]

theorem live : calculated market = true ∧ ∀ a, holds market a := by
  refine ⟨always_needed functions, ?_⟩
  rintro (a | a)
  · exact (pulls_iff market).mpr (necessary functions).2.1 a
  · exact Exercise.nonempty.2 a

/-- The extra experiment varies only the reporting support, so the same
failure witnesses can force the same service requirements. -/
def OnReliable (s : Input → Prop) : Prop :=
  ∀ m, (∀ a, s a → holds m a) → Lotteries.Reliable m → Agreement m

theorem reliable_example : Lotteries.Reliable market :=
  (Lotteries.reports_mix_iff market).mp (by decide)

theorem indispensable {s : Input → Prop} (enough : OnReliable s) (a : Pull) :
    s (.inl a) := by
  apply Classical.byContradiction
  intro missing
  have check : calculated (withoutPull a) = true := by cases a <;> exact live.1
  have facts : ∀ i, s i → holds (withoutPull a) i := by
    rintro (b | b) selected
    · exact (single a b).mpr (fun eq => missing (eq ▸ selected))
    · cases a <;> exact Exercise.nonempty.2 b
  have reliable : Lotteries.Reliable (withoutPull a) := by cases a <;> exact reliable_example
  have works := (enough _ facts reliable).mp check
  exact (single a a).mp ((pulls_iff _).mpr (necessary works).2.1 a) rfl

def Includes (s t : Input → Prop) := ∀ i, s i → t i

theorem forced {s : Input → Prop} (enough : OnReliable s) :
    Includes (route Exercise.Direct) s ∨ Includes (route Exercise.Voluntary) s := by
  let selected := fun a => s (.inr a)
  have force : Exercise.Includes Exercise.Direct selected ∨
      Exercise.Includes Exercise.Voluntary selected := by
    apply Exercise.forced
    intro a facts
    let m := { market with payment := Exercise.missingWorld a }
    have check : calculated m = true := by cases a <;> exact live.1
    have all : ∀ i, s i → holds m i := by
      rintro (b | b) chosen
      · exact live.2 (.inl b)
      · exact facts b chosen
    exact (necessary ((enough m all (by cases a <;> exact reliable_example)).mp check)).2.2.2.1
  have extend : ∀ leg, Exercise.Includes leg selected → Includes (route leg) s := by
    rintro leg included (a | a) h
    · exact indispensable enough a
    · exact included a h
  exact force.imp (extend _) (extend _)

theorem classification (s : Input → Prop) :
    Suffices holds Agreement s ↔
      Includes (route Exercise.Direct) s ∨ Includes (route Exercise.Voluntary) s := by
  constructor
  · intro enough
    exact forced (fun m h _ => enough m h)
  · rintro (direct | voluntary)
    · exact fun m h => lifts Exercise.direct_sufficient m (fun a ha => h a (direct a ha))
    · exact fun m h => lifts Exercise.voluntary_sufficient m (fun a ha => h a (voluntary a ha))

def MixedAgreement (m : Market) :=
  (calculated m && Lotteries.reportsMix m) = true ↔ Works m ∧ Lotteries.Reliable m

theorem mixed_classification (s : Input → Prop) :
    Suffices holds MixedAgreement s ↔
      Includes (route Exercise.Direct) s ∨ Includes (route Exercise.Voluntary) s := by
  constructor
  · intro enough
    apply forced
    intro m facts reliable
    have result := enough m facts
    simpa only [MixedAgreement, Bool.and_eq_true, Lotteries.reports_mix_iff,
      reliable, and_true, Agreement] using result
  · intro choices m facts
    have service := (classification s).mpr choices m facts
    unfold MixedAgreement
    unfold Agreement at service
    rw [Bool.and_eq_true, Lotteries.reports_mix_iff, service]

theorem lift_minimal {leg : Exercise.Atom → Prop}
    (least : Minimal Exercise.holds Exercise.Paid leg) : Minimal holds Agreement (route leg) := by
  refine ⟨lifts least.1, ?_⟩
  intro smaller sub valid
  have sufficientLeg : Suffices Exercise.holds Exercise.Paid (fun a => smaller (.inr a)) := by
    apply (Exercise.classification _).mpr
    exact ((classification smaller).mp valid).imp (fun h a ha => h (.inr a) ha)
      (fun h a ha => h (.inr a) ha)
  rintro (a | a) selected
  · exact indispensable (fun m h _ => valid m h) a
  · exact least.2 _ (fun b h => sub (.inr b) h) sufficientLeg a selected

theorem both_minimal :
    Minimal holds Agreement (route Exercise.Direct) ∧
    Minimal holds Agreement (route Exercise.Voluntary) :=
  ⟨lift_minimal Exercise.direct_minimal, lift_minimal Exercise.voluntary_minimal⟩

theorem weakest {s : Input → Prop} (enough : Suffices holds Agreement s)
    (m : Market) (facts : ∀ a, s a → holds m a) :
    ∀ a, route Exercise.Direct a → holds m a := by
  rcases (classification s).mp enough with direct | voluntary
  · exact fun a h => facts a (direct a h)
  rintro (a | a) selected
  · exact facts (.inl a) (voluntary _ trivial)
  · exact Exercise.voluntary_implies_direct m.payment
      (fun b h => facts (.inr b) (voluntary _ h)) a selected

/-- A usable inclusion need not respect a conservative send-by margin.
This is a success outside both uniform sufficient conjunctions. -/
def lateSend : Market :=
  { market with payment := { market.payment with
      ticket := { market.payment.ticket with sent := some 13 } } }

theorem late_but_paid :
    Works lateSend ∧ ¬ (∀ a, route Exercise.Direct a → holds lateSend a) ∧
    ¬ (∀ a, route Exercise.Voluntary a → holds lateSend a) := by
  have success := (Screen.exact_screen (m := lateSend) (by
    intro u _; rfl)).mp (by decide)
  have missed : ¬ Exercise.holds lateSend.payment .submission := by
    simp [Exercise.holds, Progress.ASubmit, lateSend, market, Exercise.good, Progress.ready,
      Progress.window]
  refine ⟨success, ?_, ?_⟩
  · intro facts
    exact missed (facts (.inr .submission) (.inr rfl))
  · intro facts
    exact missed (Exercise.voluntary_implies_direct lateSend.payment
      (fun a h => facts (.inr a) h) .submission (.inr rfl))

end Statoblast.Routes
