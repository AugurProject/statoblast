import Statoblast.ReleaseInputs
import Statoblast.Variable
import Statoblast.GlobalPayoffs

/-! Environmental inputs. Quantify each schema over the applicable
invocations, information sets, external worlds and complete counterfactual
policies. A missing measurement is not a bound of zero. See ../README.md.
A reference to a party includes its ultimate controller and decision time. -/
namespace Statoblast.Register
variable {X Y I A W O P : Type}

structure Range (X : Type) where
  lower : X → Int
  upper : X → Int

def within (bounds : Range X) (real : X → Int) :=
  ∀ x, bounds.lower x ≤ real x ∧ real x ≤ bounds.upper x

/-- Throughout the period analyzed, including changes to external dependencies.
The expected side is an independently specified release configuration. -/
def «A-BINDINGS» (actual expected : X → Y) := ∀ x, actual x = expected x

abbrev «A-EXECUTION» {R : Type} := @Progress.AExecution R
abbrev «A-FINALITY» {R : Type} := @External.AFinal R
abbrev «A-NAMES» {Name Id : Type} := @External.ANames Name Id
abbrev «A-AUTHORITY» {Actor Request : Type} := @External.AAuthority Actor Request
abbrev «A-NONCE» {Nonce : Type} := @External.ASingleUse Nonce

/-- Beyond preserving finalized data, the external reader must have the
right projection by the last effective decision. X includes chain and block. -/
def «A-READS» (requested : X → Prop) (actual : X → Option Y)
    (canonical : X → Y) (seen due : X → Nat) :=
  ∀ x, requested x → actual x = some (canonical x) ∧ seen x ≤ due x

-- The genesis REP calculation is derived in Statoblast.GenesisSupply.
abbrev «A-RETIREMENT» := External.ARetired
abbrev «A-DELTA» := Settlement.ADelta
abbrev «A-DELIVERY» := Settlement.ADelivery
abbrev «A-RECEIPTS» := External.AReceipts

/-- A prefix, never merely a terminal balance. spare is a proved
allowance beyond required backing before the external changes. -/
def «A-BUFFER» (spare : X → Nat) (outsideAssets outsideDebt : X → Int) :=
  ∀ x, outsideDebt x ≤ ↑(spare x) + outsideAssets x

/-- X identifies the complete external call. Y is the return data and
the ordered externally induced actions, including nested calls and reverts. -/
def «A-EFFECTS» (observed : X → Y) (allowed : X → Y → Prop) :=
  ∀ x, allowed x (observed x)

abbrev «A-RECEIVER» := ReleaseInputs.receives
abbrev «A-REFUND» := ReleaseInputs.refund
abbrev «A-ADMISSION» {Check : Type} := @ReleaseInputs.admission Check

/-- Time assumptions for an actual service window, inclusive here. -/
def «A-CLOCK» (stamp : Nat → Nat) (start cutoff target : Nat) :=
  (∀ i, stamp i ≤ stamp (i+1)) ∧ ∃ i, start ≤ i ∧ i ≤ cutoff ∧ target ≤ stamp i

/-- The attempts and reservations are indexed before observing success.
Gas available is for this transaction including required callbacks.
The price is that of the relevant block, not a block at another time. -/
def «A-BLOCKSPACE» (gasAvailable gasRequired baseFee maxBaseFee : Nat) :=
  gasRequired ≤ gasAvailable ∧ baseFee ≤ maxBaseFee

abbrev «A-SUBMISSION» := Progress.ASubmit
abbrev «A-DISPATCH» := Progress.ADispatch
abbrev «A-INCLUSION» := Progress.AInclude
abbrev «A-RUN» := Assumptions.«A-RUN»

/-- All competing EXTERNAL actions in the interval, including repeated
reports and forks. Derive which take effect by running the state machine. -/
def «A-TRAFFIC» (events : List X) (load : X → Nat) (cap : Nat) :=
  (∀ a ∈ events, 0 < load a) ∧ (events.map load).sum ≤ cap

abbrev «A-REFERENCE» {World Answer : Type} := @Information.AAnswer World Answer
abbrev «A-EVIDENCE» {World Observation Answer : Type} :=
  @Information.ASeparate World Observation Answer

/-- One complete external scenario per ticket. Repetitions encode
probability weights. Same observations force the same posterior. -/
def «A-BELIEFS» (observe : W → O) (posterior : O → List W)
    (allowed : O → List W → Prop) :=
  ∀ w, let os := observe w
       posterior os ≠ [] ∧ (∀ v ∈ posterior os, observe v = os) ∧ allowed os (posterior os)

/-- Includes omissions, independent audits and shared failures. Can be
used for noisy evidence. Do not select worlds by the model's output. -/
def «A-SIGNALS» (worlds : List W) (joint : W → O)
    (permitted : List O → Prop) := worlds ≠ [] ∧ permitted (worlds.map joint)

def «A-CONTROL» (real model : X → I → Prop) := ∀ x i, real x i ↔ model x i

/-- Includes policies with no action. The overapproximation is used
for adverse possibilities and the underapproximation for witnesses. -/
def «A-ACCESS» (guaranteed actual possible : X → A → Prop) :=
  ∀ x a, (guaranteed x a → actual x a) ∧ (actual x a → possible x a)

/-- X includes concurrent worlds and decision times, not the union of
mutually exclusive scenarios. Assess the timeline per controller and asset. -/
abbrev «A-RESOURCES» {Slot Controller Asset : Type} :=
  @Assumptions.«A-RESOURCES» Slot Controller Asset

/-- External agreements only. X includes the outcome, evidence, payers,
deadlines, default and history. Actual collections can be zero or negative. -/
def «A-CONTRACTS» (bounds : Range X) (netPaid : X → Int) := within bounds netPaid

/-- External consequences of the customer's underlying decision, including
an unavailable answer, a wrong recipient and the independent outside options. -/
def «A-NEEDS» (bounds : Range X) (consequence : X → Int) := within bounds consequence

def «A-COSTS» (bounds : Range X) (expense : X → Int) := within bounds expense

/-- X indexes every peer profile and action combination used. -/
def «A-PEERS» (bounds : Range X) (networkBenefit : X → Int) := within bounds networkBenefit

/-- Primitive values and score errors concern the same alternatives.
Use the utility differences actually affected by wealth, risk and timing. -/
def «A-VALUES» (benchmark utility : A → Int) (slack : Nat) :=
  Variable.close benchmark utility slack

def «A-PERCEPTION» (utility perceived : A → Int) (slack : Nat) :=
  Variable.close utility perceived slack

abbrev «A-RESPONSE» {Action : Type} := @Assumptions.«A-RESPONSE» Action

/-- Controllers exempt from individual response restrictions, including
coordinated or indifferent participants. Preserve identities across jobs. -/
def «A-FAULTS» (unrestricted : X → I → Prop) (admissible : List (X → I → Prop)) :=
  ∃ mask ∈ admissible, ∀ x i, unrestricted x i → mask x i

def «A-REVISION» (move : Nat → I → Prop) (readAt : Nat → I → Nat) (gap lag : Nat) :=
  (∀ t i, ∃ u, t ≤ u ∧ u < t+gap ∧ move u i) ∧
  (∀ u i, move u i → readAt u i ≤ u ∧ u ≤ readAt u i + lag)

/-- External feasibility of already specified joint policies and transfers.
Enforceability concerns all members of one package at the same time. -/
def «A-PACT» (guaranteed actual possible : P → P → X → Prop) :=
  ∀ p q c, (guaranteed p q c → actual p q c) ∧ (actual p q c → possible p q c)

/-- X keys one controller, complete joint continuation and comparison.
Retained rights are valued once, after any sales. -/
def «A-RECOVERY» (bounds : Range X) (retained : X → Int) := within bounds retained
def «A-EXPOSURE» (bounds : Range X) (outside : X → Int) := within bounds outside
def «A-HORIZON» (bounds : Range X) (tail : X → Int) := within bounds tail

abbrev «A-QUOTE» := Prices.AVenue
abbrev «A-DRIFT» := Prices.Drift
abbrev «A-SENSOR» {World Observation : Type} := @Monitoring.ASensor World Observation
abbrev «A-ALERT» {World Observation : Type} := @Monitoring.AReact World Observation

/-- Orders are for specified assets, lots, timestamps and counterparties.
A fill vector represents one simultaneously executable book. -/
def «A-ORDERS» (guaranteed executable possible : X → List A → Prop) :=
  ∀ x v, (guaranteed x v → executable x v) ∧ (executable x v → possible x v)

/-- History-dependent outside quality, retention and recruitment kernels,
with integer masses and common normalizations on each row. -/
def «A-CONTINUITY» (next : X → List Y) (allowed : X → List Y → Prop) :=
  ∀ x, next x ≠ [] ∧ allowed x (next x)

/-- A stream of potential clients eligible to consider the offer, before
the decision to buy. Classify by controller and service period. -/
def «A-POPULATION» (clients : X → List I) (lo hi : X → Nat) :=
  ∀ x, (clients x).Nodup ∧ lo x ≤ (clients x).length ∧ (clients x).length ≤ hi x

/-- Only when using stability as a prediction. A completed policy at the
selection horizon has no mutually acceptable, feasible replacement.
Use separately measured perceived scores and signed adjustments. -/
def «A-BARGAIN» (offers : P → X → Prop) (member : X → I → Prop)
    (gain : P → X → I → Int) :=
  ∀ q c, offers q c → (∀ i, member c i → 0 ≤ gain q c i) →
    ∀ i, member c i → gain q c i ≤ 0

/-- Conditional settlement of an external order. X identifies the whole
order bundle and world, including default contingencies. -/
def «A-FILL» (committed : X → Prop) (agreed received : X → Y) (due paid : X → Nat) :=
  ∀ x, committed x → received x = agreed x ∧ paid x ≤ due x

/-- Include economic waiting time separately from chain timestamps. -/
def «A-CONFIRM» (included confirmed delay : Nat) :=
  included ≤ confirmed ∧ confirmed ≤ included + delay

def «A-SKEW» (wall stamp early late : Nat) :=
  stamp ≤ wall + early ∧ wall ≤ stamp + late

abbrev «A-SLOT» {World Observation : Type} := @Monitoring.ASlot World Observation
abbrev «A-TRANSPORT» {World Observation : Type} := @Monitoring.ATransport World Observation

/-- Only for comparisons made in money without a direct utility model.
Hold every other consequence fixed. The supported wealth range matters. -/
def «A-MONEY» (supported : X → Int → Prop) (utility : X → Int → Int) :=
  ∀ x a b, supported x a → supported x b → a < b → utility x a < utility x b

/-- Specific stronger model when adding money at par to a decision
score. The scale of ticks is chosen once per controller. -/
def «A-PAR» (supported : X → Int → Prop) (utility : X → Int → Int) :=
  ∀ x a b, supported x a → supported x b → utility x b - utility x a = b - a

theorem monotone {supported : X → Int → Prop} {u : X → Int → Int}
    (h : «A-PAR» supported u) : «A-MONEY» supported u := by
  intro x a b ha hb lt
  have := h x a b ha hb
  omega

theorem unequal :
    let u := fun (_ : Unit) (x : Int) => if x ≤ 0 then x else 2*x
    «A-MONEY» (fun _ _ => True) u ∧ ¬ «A-PAR» (fun _ _ => True) u := by
  constructor
  · intro x a b _ _ lt
    simp only
    split <;> split <;> omega
  · intro h
    have := h () 0 1 trivial trivial
    contradiction

/-- Only for outside commitments. A fixed response to the authenticated
public record, including absence and conflict. The response may be wrong.
X covers every history including privately correlated messages. -/
def «A-LINK» (publicRecord : X → O) (rule : O → Y) (effective : X → Y) :=
  ∀ x, effective x = rule (publicRecord x)

theorem sameAction {record : X → O} {rule : O → Y} {effective : X → Y}
    (h : «A-LINK» record rule effective) {x y : X} (eq : record x = record y) :
    effective x = effective y := by rw [h x, h y, eq]

/-- A named observation-processing method can be run on the relevant
inputs within a bound. Its interpretation is checked separately. -/
def «A-COMPUTE» (input : W → O) (run : O → Option (Y × Nat))
    (method : O → Y) (budget : Nat) :=
  ∀ w, ∃ t, run (input w) = some (method (input w), t) ∧ t ≤ budget

/-- One complete decision rule, including private randomness in the
observation. Exclude choices that use later information. -/
def «A-INFOSET» (obs : W → O) (act : W → A) :=
  ∀ x y, obs x = obs y → act x = act y

theorem window {wall stamp early late lo close : Nat}
    (skew : «A-SKEW» wall stamp early late)
    (start : lo + late ≤ wall) (finish : wall + early < close) :
    lo ≤ stamp ∧ stamp < close := by
  unfold «A-SKEW» at skew
  omega

theorem skipped :
    «A-CLOCK» (fun i => 20*i) 0 1 5 ∧ ¬ ∃ i : Nat, 5 ≤ 20*i ∧ 20*i < 10 := by
  exact ⟨⟨fun i => by simp; omega,1,by decide,by decide,by decide⟩,by rintro ⟨i,h⟩; omega⟩

theorem decoder {input : W → O} {run : O → Option (Y × Nat)} {method : O → Y}
    {budget : Nat} {truth : W → Y} (ok : «A-COMPUTE» input run method budget)
    (proof : ∀ w, method (input w) = truth w) (w : W) :
    ∃ t, run (input w) = some (truth w,t) ∧ t ≤ budget := by
  rw [← proof w]
  exact ok w

theorem buffer {s : X → Nat} {a d : X → Int} (h : «A-BUFFER» s a d) (x : X) :
    Assumptions.«A-BUFFER» (s x) (a x - d x) := by
  specialize h x
  unfold Assumptions.«A-BUFFER»
  omega

theorem clock {stamp : Nat → Nat} {lo hi target : Nat} (h : «A-CLOCK» stamp lo hi target) :
    Progress.AClock stamp lo target := by
  obtain ⟨i,lo',_,reached⟩ := h.2
  exact ⟨i,lo',reached⟩

theorem choice {a b : A} {menu : A → Prop} {base actual perceived : A → Int}
    {taste noise regret : Nat} (u : «A-VALUES» base actual taste)
    (p : «A-PERCEPTION» actual perceived noise)
    (r : «A-RESPONSE» menu perceived regret a) (access : menu b) :
    base b ≤ base a + taste + noise + regret := by
  have := u a b
  have := p a b
  have := r.2 b access
  omega

end Statoblast.Register

namespace Statoblast.Register
variable {W A : Type}

/-- Ticket multiplicity represents probability. All actions use the same
exogenous tickets. Their consequences can differ in every state. -/
def weighted (tickets : List W) (pay : W → A → Int) (a : A) :=
  (tickets.map fun w => pay w a).sum

/-- Only where a proof computes expected utility. The plan score and
slack are in numerator units, after scaling by the total ticket mass.
Conditional state utility may already incorporate aversion to risk. -/
def «A-EXPECTATION» (tickets : List W) (pay : W → A → Int)
    (score : A → Int) (slack : Nat) :=
  tickets ≠ [] ∧ ∀ a b, weighted tickets pay b - weighted tickets pay a ≤
    score b - score a + slack

theorem aggregateValues {tickets : List W} {pay : W → A → Int}
    {score : A → Int} {slack : Nat} (h : «A-EXPECTATION» tickets pay score slack) :
    «A-VALUES» (weighted tickets pay) score slack := by
  intro a b
  have := h.2 a b
  omega

theorem aggregateChoice {tickets : List W} {pay : W → A → Int}
    {score perceived : A → Int} {menu : A → Prop} {a b : A} {slack noise regret : Nat}
    (h : «A-EXPECTATION» tickets pay score slack)
    (p : «A-PERCEPTION» score perceived noise)
    (r : «A-RESPONSE» menu perceived regret a) (access : menu b) :
    weighted tickets pay b ≤ weighted tickets pay a + slack + noise + regret :=
  choice (aggregateValues h) p r access

/-- True selects the lottery. False selects the sure amount. -/
def receipts (state lottery : Bool) : Int :=
  if lottery then (if state then 12 else 0) else 5

def worstScore (a : Bool) := 2 * min (receipts true a) (receipts false a)

theorem reversal :
    «A-PAR» (fun (_ : Bool) _ => True) (fun _ x => x) ∧
    weighted [true,false] receipts false < weighted [true,false] receipts true ∧
    worstScore true < worstScore false ∧
    (∀ e, «A-EXPECTATION» [true,false] receipts worstScore e ↔ 12 ≤ e) := by
  refine ⟨fun _ _ _ _ _ => rfl,by decide,by decide,?_⟩
  intro e
  constructor
  · intro h
    have := h.2 false true
    change (12:Int) - 10 ≤ 0 - 10 + ↑e at this
    omega
  · intro h
    refine ⟨by decide,?_⟩
    intro a b
    cases a <;> cases b <;> simp [weighted,receipts,worstScore] <;> omega

end Statoblast.Register

namespace Statoblast.Register
/- Data about the environment. Index by a complete observable prefix,
   including counterfactual moves, retained rights and available messages.
   Use subtypes to restrict the domain to possible inputs. -/
variable {X Y S A O I : Type}

/-- Joint successor correspondence after any legal attempted move. A
    transition includes silence or failed delivery when possible. -/
def «A-CONTINUATIONS» (real allowed : X → A → Y → Prop) :=
  ∀ x a y, real x a y → allowed x a y

/-- Independently observed masses, including omissions, conditional on
    the same state. The positive denominator is supplied for each row.
    The use of rational masses is an explicit modeling restriction. -/
def «A-LIKELIHOODS» (actual : S → O → Nat) (belief : I → S → O → Nat)
    (denom : S → Nat) (signals : List O) :=
  signals.Nodup ∧ (∀ o, o ∈ signals) ∧
  (∀ s, 0 < denom s ∧ (signals.map (actual s)).sum = denom s) ∧
  ∀ i s o, belief i s o = actual s o

/-- Scope of every opportunity for consent, exit and revision. A response
    can be required only at real decisions. An unmodeled release is unsafe. -/
def «A-CONSENT» (real modeled : X → I → A → Prop) :=
  ∀ x i a, real x i a ↔ modeled x i a

/-- A lower bound must be jointly executable at the prefix, not merely a
    collection of independent balance or price bounds. A bundle records
    all legs together, including callbacks, fees and mutually exclusive uses. -/
def «A-BUNDLES» (lower real upper : X → Y → Prop) :=
  ∀ x y, (lower x y → real x y) ∧ (real x y → upper x y)

end Statoblast.Register
