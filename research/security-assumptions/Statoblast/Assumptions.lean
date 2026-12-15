import Statoblast.External
import Statoblast.Information
import Statoblast.Routes
import Statoblast.Forks
import Statoblast.Coalitions
import Statoblast.Lineage

/-! Earlier names for conditional premises used by the supporting models.
    The abbreviations expose checked module definitions without copying them.
    This is a vocabulary, never one conjunction of all items. -/
namespace Statoblast.Assumptions

abbrev «A-EXECUTION» {R : Type} := @Progress.AExecution R
abbrev «A-FINALITY» {R : Type} := @External.AFinal R
abbrev «A-NAMES» {Name Id : Type} := @External.ANames Name Id
abbrev «A-AUTHORITY» {Actor Request : Type} := @External.AAuthority Actor Request
abbrev «A-NONCE» {Nonce : Type} := @External.ASingleUse Nonce

abbrev «A-DELTA» := Settlement.ADelta
abbrev «A-DELIVERY» := Settlement.ADelivery
abbrev «A-RECEIPTS» := External.AReceipts
abbrev «A-OTHER-BACKING» := External.AOtherEffects
abbrev «A-RECEIVER» := Capital.AReceiver
abbrev «A-GENESIS» := External.AGenesis
abbrev «A-RETIREMENT» := External.ARetired

def «A-BUFFER» (spare : Nat) (externalChange : Int) : Prop :=
  0 ≤ (spare : Int) + externalChange

theorem exercise_buffer (w : Minimality.Exercise.World) :
    «A-BUFFER» w.spare w.externalChange ↔ Minimality.Exercise.ABuffer w := Iff.rfl

abbrev «A-CLOCK» := Progress.AClock
abbrev «A-SUBMISSION» := Progress.ASubmit
abbrev «A-INCLUSION» := Progress.AInclude
abbrev «A-DISPATCH» := Progress.ADispatch
abbrev «A-ACTIVATION» := Lineage.ACall

/-- An external consumer processes the specified snapshot by its deadline.
This event says nothing about the output of the selection rule. -/
def «A-RUN» (processed : Nat → Prop) (due : Nat) :=
  ∃ t, t ≤ due ∧ processed t

abbrev «A-EVIDENCE» {World Observation Answer : Type} :=
  @Information.ASeparate World Observation Answer

/-- One fixed policy, evaluated on information available before the decision.
The truth is specified independently of the policy and the branch selected. -/
def «A-DECODE» {W O Y : Type} (see : W → O) (truth : W → Y) (decode : O → Y) :=
  ∀ w, decode (see w) = truth w

theorem decoder_separates {W O Y : Type} {see : W → O} {truth : W → Y} {decode : O → Y}
    (correct : «A-DECODE» see truth decode) : «A-EVIDENCE» see truth := by
  intro u v same
  rw [← correct u, ← correct v, same]

theorem decoder_at_fork {W O Y : Type} {see : W → O} {truth : W → Y} {decode : O → Y}
    (correct : «A-DECODE» see truth decode) (w : W) :
    Forks.AInterpretation (decode (see w)) (truth w) := correct w

/-- Each slot includes all simultaneous assignments for that controller and
    asset, net only of funds actually released in time. A slot may be a
    counterfactual at a reachable history. Quantity units are asset-specific. -/
def «A-RESOURCES» {Slot Controller Asset : Type}
    (free : Slot → Controller → Asset → Nat)
    (needs : Slot → Controller → Asset → List Nat) : Prop :=
  ∀ t i asset, (needs t i asset).sum ≤ free t i asset

theorem overlap :
    6 ≤ 10 ∧ 5 ≤ 10 ∧ ¬ «A-RESOURCES» (fun (_ _ _ : Unit) => 10)
      (fun _ _ _ => [6, 5]) := by
  refine ⟨by decide, by decide, ?_⟩
  intro all
  have contradictionAtSlot := all () () ()
  simp at contradictionAtSlot

/-- At the given information set, every external action used as a witness
can in fact be initiated by that controller. This does not assert inclusion,
a favorable outcome or control of another party's response. -/
def «A-ACCESS» {Action : Type} (used available : Action → Prop) : Prop :=
  ∀ a, used a → available a

/-- A declared empirical envelope, in integer expected-utility ticks at
    one information set. Utilities include continuation policies and risks. -/
def «A-VALUES» {Action : Type} (feasible : Action → Prop)
    (utility lower upper : Action → Int) : Prop :=
  ∀ a, feasible a → lower a ≤ utility a ∧ utility a ≤ upper a

/-- Use for each action in the support when demanding pathwise protection.
    This does not follow from an average regret bound. -/
def «A-RESPONSE» {Action : Type} (feasible : Action → Prop)
    (utility : Action → Int) (ε : Nat) (chosen : Action) : Prop :=
  feasible chosen ∧ ∀ a, feasible a → utility a ≤ utility chosen + ε

theorem choice_from_bounds {Action : Type} {feasible : Action → Prop}
    {utility lower upper : Action → Int} {ε : Nat} {chosen : Action}
    (values : «A-VALUES» feasible utility lower upper)
    (response : «A-RESPONSE» feasible utility ε chosen)
    (good : Action → Prop)
    (gap : ∀ a, feasible a → ¬ good a → ∃ b, feasible b ∧ upper a + ε < lower b) :
    good chosen := by
  apply Classical.byContradiction
  intro bad
  obtain ⟨b, fb, margin⟩ := gap chosen response.1 bad
  have ub := (values chosen response.1).2
  have lb := (values b fb).1
  have best := response.2 b fb
  omega

theorem menu_response {Action Branch : Type} (m : Forks.Menu Action Branch)
    (ε : Nat) (a : Action) :
    «A-RESPONSE» m.feasible (fun b => (m.payoff b).total) ε a ↔ Forks.AResponse m ε a :=
  Iff.rfl

abbrev «A-QUOTE» := Prices.AVenue
abbrev «A-DRIFT» := Prices.Drift
abbrev «A-PRICE-SIGNAL» {W O : Type} := @Monitoring.ASensor W O
abbrev «A-PRICE-SLOT» {W O : Type} := @Monitoring.ASlot W O
abbrev «A-PRICE-RESPONSE» {W O : Type} := @Monitoring.AReact W O
abbrev «A-PRICE-INCLUSION» {W O : Type} := @Monitoring.ATransport W O
abbrev «A-EXPOSURE» {Plan : Type} := @Coalitions.AJoint Plan
abbrev «A-SIDE-PAYMENTS» := Coalitions.ATransfers

/-! Connect the catalog to the classifications. These routes cover the
    remaining external service after the separate economic calculations. -/

def twoActions (d : Progress.Decision) (send : Bool) :=
  if send then d.send else d.waitOrOther

theorem call_response (d : Progress.Decision) (ε : Nat) :
    «A-RESPONSE» (fun _ => True) (twoActions d) ε d.choseSend ↔ Progress.AResponse d ε := by
  cases d with
  | mk send wait chosen =>
    cases chosen <;> simp [«A-RESPONSE», twoActions, Progress.AResponse, Bool.forall_bool] <;> omega

def Transfers (m : Lifecycle.Market) : Prop :=
  «A-DELTA» m.principalPull ∧ «A-DELIVERY» m.principalPull m.cash ∧
  (m.fee ≠ 0 → «A-DELTA» m.feePull ∧ «A-DELIVERY» m.feePull m.fee) ∧
  «A-RECEIVER» m.receiverCode m.acceptsBatch ∧
  «A-BUFFER» m.payment.spare m.payment.externalChange ∧
  «A-DELIVERY» m.payment.token m.payment.amount ∧ «A-DELTA» m.payment.token ∧
  «A-INCLUSION» m.payment.ticket ∧ «A-EXECUTION» (Minimality.Exercise.call m.payment)

def Direct (m : Lifecycle.Market) : Prop := Transfers m ∧ «A-SUBMISSION» m.payment.ticket

def Voluntary (m : Lifecycle.Market) : Prop :=
  let w := m.payment
  Transfers m ∧ «A-RESPONSE» (fun _ => True) (twoActions w.decision) w.tolerance w.decision.choseSend ∧
  w.decision.waitOrOther + w.tolerance < w.decision.send ∧ «A-DISPATCH» w.decision w.ticket

open Minimality.Exercise in
private theorem transfers_iff (m : Lifecycle.Market) :
    Transfers m ↔ ∀ a, Routes.route Core a → Routes.holds m a := by
  constructor
  · rintro ⟨cash, paid, fee, hook, slack, movement, obs, inclusion, execution⟩ (a | a) selected
    · exact (Routes.pulls_iff m).mpr ⟨cash, paid, fee, hook⟩ a
    · cases a with
      | buffer => exact slack
      | transfer => exact movement
      | observation => exact obs
      | inclusion => exact inclusion
      | execution => exact execution
      | _ => contradiction
  · intro facts
    obtain ⟨cash, paid, fee, hook⟩ := (Routes.pulls_iff m).mp (fun a => facts (.inl a) trivial)
    exact ⟨cash, paid, fee, hook, facts (.inr .buffer) trivial, facts (.inr .transfer) trivial,
      facts (.inr .observation) trivial, facts (.inr .inclusion) trivial,
      facts (.inr .execution) trivial⟩

theorem direct_iff (m : Lifecycle.Market) :
    Direct m ↔ ∀ a, Routes.route Minimality.Exercise.Direct a → Routes.holds m a := by
  rw [Direct, transfers_iff]
  constructor
  · rintro ⟨rest, sent⟩ (a | a) selected
    · exact rest _ trivial
    · rcases selected with core | rfl
      · exact rest _ core
      · exact sent
  · intro all
    refine ⟨?_, all (.inr .submission) (.inr rfl)⟩
    rintro (a | a) h
    · exact all _ trivial
    · exact all _ (.inl h)

theorem voluntary_iff (m : Lifecycle.Market) :
    Voluntary m ↔ ∀ a, Routes.route Minimality.Exercise.Voluntary a → Routes.holds m a := by
  simp only [Voluntary, transfers_iff, call_response]
  constructor
  · rintro ⟨rest, response, margin, dispatch⟩ (a | a) selected
    · exact rest _ trivial
    · rcases selected with core | rfl | rfl | rfl
      · exact rest _ core
      · exact response
      · exact margin
      · exact dispatch
  · intro all
    refine ⟨?_, all (.inr .response) (.inr (.inl rfl)),
      all (.inr .margin) (.inr (.inr (.inl rfl))), all (.inr .dispatch) (.inr (.inr (.inr rfl)))⟩
    rintro (a | a) h
    · exact all _ trivial
    · exact all _ (.inl h)

theorem ordinary_market {m : Lifecycle.Market} (service : Direct m ∨ Voluntary m) :
    Routes.Agreement m ∧ Routes.MixedAgreement m := by
  have facts : ∀ a, Routes.route Minimality.Exercise.Direct a → Routes.holds m a := by
    rcases service with direct | voluntary
    · exact (direct_iff m).mp direct
    · exact Routes.weakest Routes.both_minimal.2.1 m ((voluntary_iff m).mp voluntary)
  exact ⟨Routes.both_minimal.1.1 m facts, (Routes.mixed_classification _).mpr
    (.inl (fun _ h => h)) m facts⟩

end Statoblast.Assumptions
