import Std

/-!
SharedPoolPriceFeed and OpenOracle arithmetic model.
Natural arithmetic represents the successful, representable subset of calls.
The correspondence of event histories and executable quotes to these data is external.
-/
namespace Statoblast.Prices

def scale : Nat := 10 ^ 18
def maxAmount : Nat := 2 ^ 128 - 1
def maxCounter : Nat := 2 ^ 24 - 1
def period : Nat := 480

structure Report where
  collateral : Nat
  rep : Nat
  halt : Nat
  universeId : Nat
  collateralToken : Nat

def price (r : Report) : Nat := r.rep * scale / r.collateral
def upper (q : Nat) : Nat := (q * 20 + 18) / 19
def lower (q : Nat) : Nat := q * 20 / 21

/-- At the configured error, the scalar reference is in the interval before rounding. -/
def InBand (q reference : Nat) : Prop :=
  19 * reference ≤ 20 * q ∧ 20 * q ≤ 21 * reference

theorem outward_rounding {q reference : Nat} (h : InBand q reference) :
    lower q ≤ reference ∧ reference ≤ upper q := by
  unfold InBand at h
  unfold lower upper
  omega

def collateralFloor (minimum exposure : Nat) := minimum + (exposure + 99) / 100
def repFloor (inventory : Nat) := (inventory + 99) / 100

def Funded (r : Report) (minimum exposure inventory : Nat) : Prop :=
  collateralFloor minimum exposure ≤ r.collateral ∧ repFloor inventory ≤ r.rep

theorem funding_iff_capacity (r : Report) (minimum exposure inventory : Nat) :
    Funded r minimum exposure inventory ↔
      minimum ≤ r.collateral ∧ exposure ≤ (r.collateral - minimum) * 100 ∧
        inventory ≤ r.rep * 100 := by
  unfold Funded collateralFloor repFloor
  omega

/-- Mandatory amount for the next dispute, with multiplier 115 and flags 7. -/
def next (x halt : Nat) : Nat :=
  if x < halt then min (x * 115 / 100) halt else x + 1

def fees (n : Nat) : Nat := n / 1000 + n / 100

def higher (r : Report) (y : Nat) : Bool :=
  decide (y * r.collateral > r.rep * next r.collateral r.halt)

structure Assets where
  collateral : Nat
  rep : Nat
  deriving DecidableEq

/-- Initial request for a plain feed report, without attached operations.
The priority fee and minimum belong to an already configured pool. -/
structure Request where
  proposal : Nat
  minimum : Nat
  exposure : Nat
  inventory : Nat
  baseFee : Nat
  priority : Nat
  bounty : Nat

def baseFeeCap (req : Request) : Nat := 3 * (req.baseFee + req.priority)
def minBounty (req : Request) : Nat := 5268191 * baseFeeCap req + 101

/-- The REP-side collateral floor is expressed by cross multiplication. -/
def RequestTerms (req : Request) (r : Report) : Prop :=
  0 < req.minimum ∧ 0 < lower req.proposal ∧
  collateralFloor req.minimum req.exposure ≤ r.collateral ∧
  repFloor req.inventory * scale ≤ r.collateral * req.proposal ∧
  r.rep = (r.collateral * req.proposal + (scale - 1)) / scale ∧
  r.halt = 10 * r.collateral ∧ r.halt ≤ maxAmount ∧ r.rep ≤ maxAmount ∧
  minBounty req ≤ req.bounty ∧ req.bounty < 2 ^ 96

def SponsorReady (req : Request) (r : Report) (available : Assets) (ethAfterGas : Nat) : Prop :=
  r.collateral ≤ available.collateral ∧ r.rep ≤ available.rep ∧ req.bounty ≤ ethAfterGas

theorem initial_funding {req : Request} {r : Report} (ok : RequestTerms req r) :
    Funded r req.minimum req.exposure req.inventory := by
  obtain ⟨_, _, enough, rep, amount, _⟩ := ok
  refine ⟨enough, ?_⟩
  rw [amount]
  exact (Nat.le_div_iff_mul_le (by decide : 0 < scale)).2 (Nat.le_trans rep (Nat.le_add_right _ _))

/-- The non-self disputer's upfront requirement before counting gas or hedges. -/
def required (r : Report) (y : Nat) : Assets :=
  let x := next r.collateral r.halt
  if higher r y then ⟨x - r.collateral, y + r.rep + fees r.rep⟩
  else ⟨x + r.collateral + fees r.collateral, y - r.rep⟩

/-- Immediate credits plus release if nobody subsequently replaces this disputer. -/
def released (r : Report) (y : Nat) : Assets :=
  ⟨next r.collateral r.halt, y + (if higher r y then 0 else r.rep - y)⟩

theorem higher_cashflow (r : Report) (y : Nat) (h : higher r y = true) :
    (released r y).collateral = (required r y).collateral + r.collateral ∧
    (required r y).rep = (released r y).rep + r.rep + fees r.rep := by
  simp [released, required, h]
  unfold next
  split <;> omega

theorem lower_cashflow (r : Report) (y : Nat) (h : higher r y = false) :
    (required r y).collateral = (released r y).collateral + r.collateral + fees r.collateral ∧
    (released r y).rep = (required r y).rep + r.rep := by
  simp [released, required, h]
  omega

/-- At flat conversion v / u raw collateral per raw REP, the unrounded
report ratio is at least 5% low. The gross edge is ≥ 791 / 20000 of x. -/
theorem ideal_higher_edge {x y u v : Nat} (cheap : 20 * (y * v) ≤ 19 * (x * u)) :
    20000 * ((y + fees y) * v) + 791 * (x * u) ≤ 20000 * (x * u) := by
  have fee : 1000 * fees y ≤ 11 * y := by unfold fees; omega
  have scaled := Nat.mul_le_mul_right v fee
  rw [Nat.mul_assoc, Nat.mul_assoc] at scaled
  rw [Nat.add_mul]
  omega

/-- At the same ideal conversion, the report ratio is at least 5% high. -/
theorem ideal_lower_edge {x y u v : Nat} (dear : 21 * (x * u) ≤ 20 * (y * v)) :
    1000 * ((x + fees x) * u) + 39 * (x * u) ≤ 1000 * (y * v) := by
  have fee : 1000 * fees x ≤ 11 * x := by unfold fees; omega
  have scaled := Nat.mul_le_mul_right u fee
  rw [Nat.mul_assoc, Nat.mul_assoc] at scaled
  rw [Nat.add_mul]
  omega

/-! A one-round decision. A proposed correction need only displace the current
report. Every replacement must face the same analysis before it can be used. -/

inductive Side where
  | buyRep
  | sellRep

structure Order where
  universeId : Nat
  collateralToken : Nat
  side : Side
  lotRep : Nat

abbrev Market := Order → Nat → Option Nat

/-- Local scope checks, independent of any outside venue's response. -/
def ValidUse (order : Order) (r : Report) (reported used : Nat) : Prop :=
  order.universeId = r.universeId ∧ order.collateralToken = r.collateralToken ∧
  0 < order.lotRep ∧ 0 < price r ∧ reported ≤ used

/-- External availability for one specified trade, direction and time. -/
def AVenue (market : Market) (order : Order) (whenUsed amount : Nat) : Prop :=
  market order whenUsed = some amount

/-- Both quotes are for the same nonzero lot. A missing venue has value none. -/
def Quotes (market : Market) (order : Order) (r : Report) (reported used start finish : Nat) : Prop :=
  order.universeId = r.universeId ∧ order.collateralToken = r.collateralToken ∧
  0 < order.lotRep ∧ 0 < price r ∧ reported ≤ used ∧
  market order reported = some start ∧ market order used = some finish

theorem quotes_iff {market : Market} {order : Order} {r : Report} {reported used start finish : Nat} :
    Quotes market order r reported used start finish ↔
      ValidUse order r reported used ∧ AVenue market order reported start ∧ AVenue market order used finish := by
  simp only [Quotes, ValidUse, AVenue, and_assoc]

/-- The economic comparison converts one lot back to raw collateral, flooring once. -/
def value (r : Report) (order : Order) := order.lotRep * scale / price r

def Within (a b tolerance : Nat) : Prop := a ≤ b + tolerance ∧ b ≤ a + tolerance

theorem within_add {a b c x y : Nat} (h : Within a b x) (g : Within b c y) :
    Within a c (x + y) := by
  unfold Within at *
  omega

structure Attempt where
  proposalRep : Nat
  available : Assets
  gasFunds : Nat
  gasBillCap : Nat
  signal : Nat
  readyAfter : Nat
  inclusionCap : Nat
  sent : Bool
  includedAfter : Option Nat

/-- Funds and approvals counted here must be usable together at the execution slot. -/
def Sized (r : Report) (a : Attempt) : Prop :=
  next r.collateral r.halt ≤ maxAmount ∧ 0 < a.proposalRep ∧ a.proposalRep ≤ maxAmount

/-- Available quantities are spendable in this call, after allowance and
other reservations. No inference from a wallet balance to an allowance. -/
def Affordable (r : Report) (a : Attempt) : Prop :=
  (required r a.proposalRep).collateral ≤ a.available.collateral ∧
  (required r a.proposalRep).rep ≤ a.available.rep ∧ a.gasBillCap ≤ a.gasFunds

def Resources (r : Report) (a : Attempt) : Prop :=
  next r.collateral r.halt ≤ maxAmount ∧ 0 < a.proposalRep ∧ a.proposalRep ≤ maxAmount ∧
  (required r a.proposalRep).collateral ≤ a.available.collateral ∧
  (required r a.proposalRep).rep ≤ a.available.rep ∧ a.gasBillCap ≤ a.gasFunds

theorem resources_iff (r : Report) (a : Attempt) :
    Resources r a ↔ Sized r a ∧ Affordable r a := by
  simp only [Resources, Sized, Affordable, and_assoc]

def Slack (a : Attempt) : Prop := a.readyAfter + a.inclusionCap < period

def Responds (estimate alert : Nat) (a : Attempt) : Prop :=
  ¬ Within estimate a.signal alert → a.sent = true

/-- Inclusion on a trace where the report remains current up to the attempt. Times are offsets from its timestamp. -/
def Delivery (a : Attempt) : Prop :=
  a.sent = true → ∃ t, a.includedAfter = some t ∧ a.readyAfter ≤ t ∧ t ≤ a.readyAfter + a.inclusionCap

/-- Transition abstraction for a well-formed direct call against an unchanged live report.
The configured minimum dispute delay is zero. -/
def Executable (r : Report) (a : Attempt) : Prop :=
  Resources r a ∧ a.sent = true ∧ ∃ t, a.includedAfter = some t ∧ a.readyAfter ≤ t ∧ t < period

/-- Realized per-round readiness. On a quiet round both conditional clauses
can hold vacuously. Monitoring.lean adds an independent potential slot. -/
def OnDuty (r : Report) (attempts : List Attempt) (estimate start alert noise : Nat) : Prop :=
  ∃ a ∈ attempts, Within a.signal start noise ∧ Resources r a ∧ Slack a ∧
    Responds estimate alert a ∧ Delivery a

def Covered (r : Report) (attempts : List Attempt) (estimate start alert noise : Nat) : Prop :=
  ¬ Within estimate start (alert + noise) → OnDuty r attempts estimate start alert noise

theorem off_band_triggers {r : Report} {attempts : List Attempt} {estimate start alert noise : Nat}
    (cover : Covered r attempts estimate start alert noise)
    (bad : ¬ Within estimate start (alert + noise)) :
    ∃ a ∈ attempts, Executable r a := by
  obtain ⟨a, ha, measured, funds, slack, responds, delivery⟩ := cover bad
  have sent := responds (fun h => bad (within_add h measured))
  obtain ⟨t, ht, ready, soon⟩ := delivery sent
  exact ⟨a, ha, funds, sent, t, ht, ready, Nat.lt_of_le_of_lt soon slack⟩

/-- A trace refinement obligation. Even if another transaction goes first and
invalidates a prepared call, a replacement must then already have occurred. -/
def RoundLaw (r : Report) (attempts : List Attempt) (replaced : Prop) : Prop :=
  ∀ a ∈ attempts, Executable r a → replaced

/-- Ex post testing coverage only on the last round would restate the desired
initial accuracy. Check the observer policy before filtering for finality. -/
theorem retrospective_coverage {r : Report} {attempts : List Attempt} {estimate start alert noise : Nat}
    {replaced : Prop} (law : RoundLaw r attempts replaced) (last : ¬ replaced) :
    Covered r attempts estimate start alert noise ↔ Within estimate start (alert + noise) := by
  constructor
  · intro cover
    apply Classical.byContradiction
    intro bad
    obtain ⟨a, ha, exec⟩ := off_band_triggers cover bad
    exact last (law a ha exec)
  · exact fun ok bad => False.elim (bad ok)

def Drift (start finish move : Nat) : Prop := Within start finish move

/-- Worst-case lot error when the three independent constraints are the only
available information. The lower bound is attained with aligned errors. -/
def RobustBudget (alert noise move budget : Nat) : Prop :=
  ∀ estimate signal start finish : Nat,
    Within estimate signal alert → Within signal start noise → Drift start finish move →
    Within estimate finish budget

theorem least_budget (alert noise move budget : Nat) :
    RobustBudget alert noise move budget ↔ alert + noise + move ≤ budget := by
  constructor
  · intro robust
    have tight := robust 1 (1 + alert) (1 + alert + noise) (1 + alert + noise + move)
      (by unfold Within; omega) (by unfold Within; omega) (by unfold Drift Within; omega)
    unfold Within at tight
    omega
  · intro room estimate signal start finish h g d
    have total := within_add (within_add h g) d
    unfold Within at total ⊢
    omega

def Accurate (market : Market) (order : Order) (used estimate budget : Nat) : Prop :=
  ∃ actual, market order used = some actual ∧ Within estimate actual budget

theorem accuracy_at_use {market : Market} {order : Order} {r : Report} {attempts : List Attempt}
    {reported used start finish alert noise move : Nat} {replaced : Prop}
    (quotes : Quotes market order r reported used start finish)
    (cover : Covered r attempts (value r order) start alert noise)
    (law : RoundLaw r attempts replaced) (last : ¬ replaced) (drift : Drift start finish move) :
    Accurate market order used (value r order) (alert + noise + move) := by
  obtain ⟨_, _, _, _, _, _, finalQuote⟩ := quotes
  exact ⟨finish, finalQuote, within_add ((retrospective_coverage law last).mp cover) drift⟩

/-! Submission can follow a service commitment or an incentive calculation.
All entries of a decision refer to the same information set and payoff scale. -/

structure Decision (Action : Type) where
  chosen : Action
  utility : Action → Int
  sends : Action → Bool

def RegretBound {Action : Type} (d : Decision Action) (ε : Nat) : Prop :=
  ∀ alternative, d.utility alternative ≤ d.utility d.chosen + ε

structure Economics where
  proceedsFloor : Int
  costsCap : Nat
  waitingCap : Int

def PayoffBounds {Action : Type} (d : Decision Action) (proposal : Action) (e : Economics) : Prop :=
  d.sends proposal = true ∧ e.proceedsFloor - e.costsCap ≤ d.utility proposal ∧
  ∀ other, d.sends other = false → d.utility other ≤ e.waitingCap

def Margin (e : Economics) (ε : Nat) : Prop :=
  e.waitingCap + ε < e.proceedsFloor - e.costsCap

theorem voluntary_response {Action : Type} (d : Decision Action) (proposal : Action)
    (e : Economics) (ε estimate alert : Nat) (a : Attempt) (realized : a.sent = d.sends d.chosen)
    (regret : RegretBound d ε)
    (incentive : ¬ Within estimate a.signal alert → PayoffBounds d proposal e ∧ Margin e ε) :
    Responds estimate alert a := by
  intro trigger
  obtain ⟨⟨_, lowerBound, alternatives⟩, margin⟩ := incentive trigger
  rw [realized]
  cases sent : d.sends d.chosen with
  | true => rfl
  | false =>
    have := regret proposal
    have := alternatives d.chosen sent
    unfold Margin at margin
    omega

/-! Each two-player game uses a payoff table from the player's own perspective.
Probabilities are rational. Dispensing with division keeps expected payoff comparisons exact. -/

structure Payoffs where
  both : Int
  alone : Int
  other : Int
  neither : Int

structure Mix where
  yes : Nat
  total : Nat

def Proper (p : Mix) : Prop := 0 < p.total ∧ p.yes ≤ p.total

def BestMix (g : Payoffs) (own rival : Mix) : Prop :=
  let enter := rival.yes * g.both + (rival.total - rival.yes : Nat) * g.alone
  let abstain := rival.yes * g.other + (rival.total - rival.yes : Nat) * g.neither
  (0 < own.yes → abstain ≤ enter) ∧ (own.yes < own.total → enter ≤ abstain)

def Nash (g h : Payoffs) (p q : Mix) : Prop :=
  Proper p ∧ Proper q ∧ BestMix g p q ∧ BestMix h q p

def volunteer : Payoffs := ⟨7, 7, 10, 0⟩
def misreport : Payoffs := ⟨-2, 2, 0, 0⟩
def inspect : Payoffs := ⟨3, -1, 0, 0⟩

theorem volunteering_equilibria :
    ¬ Nash volunteer volunteer ⟨0, 1⟩ ⟨0, 1⟩ ∧
    Nash volunteer volunteer ⟨1, 1⟩ ⟨0, 1⟩ ∧
    Nash volunteer volunteer ⟨7, 10⟩ ⟨7, 10⟩ := by
  unfold Nash BestMix Proper
  decide

theorem inspection_equilibrium : Nash misreport inspect ⟨1, 4⟩ ⟨1, 2⟩ := by
  unfold Nash BestMix Proper
  decide

theorem no_pure_inspection (p q : Bool) :
    ¬ Nash misreport inspect ⟨p.toNat, 1⟩ ⟨q.toNat, 1⟩ := by
  unfold Nash BestMix Proper
  cases p <;> cases q <;> decide

/-! Successful replacement prefixes. Index 0 denotes the initial report.
No finiteness of the set of occupied indices is implicit in this type. -/

structure History where
  seen : Nat → Prop
  elapsed : Nat → Nat
  initial : seen 0
  start : elapsed 0 = 0
  predecessor : ∀ n, seen (n + 1) → seen n
  monotone : ∀ n, seen (n + 1) → elapsed n ≤ elapsed (n + 1)
  window : ∀ n, seen (n + 1) → elapsed (n + 1) < elapsed n + period

def Bounded (h : History) (cap : Nat) : Prop := ∀ n, h.seen n → n ≤ cap

def Last (h : History) (n : Nat) : Prop := h.seen n ∧ ∀ m, h.seen m → m ≤ n

theorem finite_last {h : History} {cap : Nat} (bound : Bounded h cap) : ∃ n, Last h n := by
  induction cap with
  | zero => exact ⟨0, h.initial, bound⟩
  | succ n ih =>
    by_cases hn : h.seen (n + 1)
    · exact ⟨n + 1, hn, bound⟩
    · apply ih
      intro m hm
      have := bound m hm
      have : m ≠ n + 1 := fun e => hn (e ▸ hm)
      omega

theorem elapsed_bound (h : History) {n : Nat} (seen : h.seen n) :
    h.elapsed n ≤ n * (period - 1) := by
  induction n with
  | zero => simp [h.start]
  | succ n ih =>
    have prev := ih (h.predecessor n seen)
    have gap := h.window n seen
    rw [Nat.succ_mul]
    omega

theorem eligibility_deadline {h : History} {cap : Nat} (bound : Bounded h cap) :
    ∃ n, Last h n ∧ h.elapsed n + period ≤ cap * (period - 1) + period := by
  obtain ⟨n, last⟩ := finite_last bound
  exact ⟨n, last, Nat.add_le_add_right
    (Nat.le_trans (elapsed_bound h last.1) (Nat.mul_le_mul_right _ (bound n last.1))) period⟩

def stake (x halt : Nat) : Nat → Nat
  | 0 => x
  | n + 1 => next (stake x halt n) halt

theorem growing {x : Nat} (halt n : Nat) (hx : 7 ≤ x) : x + n ≤ stake x halt n := by
  induction n with
  | zero => simp [stake]
  | succ n ih =>
    rw [stake]
    unfold next
    split <;> omega

/-- A bound on concurrent lockable collateral, including any external financing. -/
def Stock (h : History) (x halt ceiling : Nat) : Prop :=
  ∀ n, h.seen n → stake x halt n ≤ ceiling

theorem stock_bound {h : History} {x halt ceiling : Nat} (hx : 7 ≤ x)
    (stock : Stock h x halt ceiling) : Bounded h (ceiling - x) := by
  intro n hn
  have locked := stock n hn
  have growth := growing halt n hx
  omega

theorem small_stall (n : Nat) : stake 6 60 n = 6 := by
  induction n with
  | zero => rfl
  | succ n ih =>
    rw [stake, ih]
    rfl

/-- Irreversible cost in one common accounting unit across all sources of disputes. -/
def Friction (h : History) (spent : Nat → Nat) (floor : Nat) : Prop :=
  0 < floor ∧ ∀ n, h.seen (n + 1) → spent n + floor ≤ spent (n + 1)

def Budget (h : History) (spent : Nat → Nat) (limit : Nat) : Prop :=
  ∀ n, h.seen n → spent n ≤ limit

theorem cost_bound {h : History} {spent : Nat → Nat} {floor limit : Nat}
    (cost : Friction h spent floor) (budget : Budget h spent limit) :
    Bounded h (limit / floor) := by
  intro n hn
  apply (Nat.le_div_iff_mul_le cost.1).2
  suffices n * floor ≤ spent n from Nat.le_trans this (budget n hn)
  induction n with
  | zero => simp
  | succ n ih =>
    rw [Nat.succ_mul]
    exact Nat.le_trans (Nat.add_le_add_right (ih (h.predecessor n hn)) _) (cost.2 n hn)

def counter (n : Nat) : Nat := min (n + 1) maxCounter

theorem usable_count (n : Nat) : counter n < maxCounter ↔ n ≤ 16777213 := by
  unfold counter maxCounter
  omega

/-- Only a model of the timing and amount recurrences, with no EVM horizon or gas budget. -/
def rolling : History where
  seen := fun _ => True
  elapsed := fun n => 479 * n
  initial := trivial
  start := rfl
  predecessor := fun _ _ => trivial
  monotone := by
    intro n _
    omega
  window := by
    intro n _
    unfold period
    omega

/-- Tightness over the integer gap projection, without a chain-specific slot grid. -/
def longest (k : Nat) : History where
  seen := fun n => n ≤ k
  elapsed := rolling.elapsed
  initial := Nat.zero_le _
  start := rolling.start
  predecessor := fun _ h => Nat.le_of_succ_le h
  monotone := fun n _ => rolling.monotone n trivial
  window := fun n _ => rolling.window n trivial

theorem tight_deadline (k : Nat) :
    Bounded (longest k) k ∧ Last (longest k) k ∧
      (longest k).elapsed k + period = k * (period - 1) + period := by
  refine ⟨fun _ h => h, ⟨Nat.le_refl k, fun _ h => h⟩, ?_⟩
  simp [longest, rolling, period, Nat.mul_comm]

theorem no_clock_cap : Stock rolling 6 60 6 ∧ ∀ k, ¬ Bounded rolling k := by
  refine ⟨fun n _ => Nat.le_of_eq (small_stall n), ?_⟩
  intro k bound
  exact Nat.not_succ_le_self k (bound (k + 1) trivial)

/-! Feed-side completion. A snapshot is a callback or recovery opportunity after
OpenOracle settlement. A rollback is treated as no feed transition. -/

structure Candidate where
  report : Report
  replacements : Nat
  eligible : Nat
  lifetime : Nat
  minimum : Nat
  baseFeeCap : Nat
  batch : Bool

structure Snapshot where
  time : Nat
  baseFee : Nat
  exposure : Nat
  inventory : Nat
  lastEligible : Nat
  canonicalFresh : Bool
  reportingOpen : Bool
  resources : Bool

inductive Outcome where
  | pending
  | accepted
  | rejected
  deriving DecidableEq

def fits (c : Candidate) (s : Snapshot) : Bool :=
  collateralFloor c.minimum s.exposure ≤ c.report.collateral &&
  repFloor s.inventory ≤ c.report.rep

def allowed (c : Candidate) (s : Snapshot) : Bool :=
  s.reportingOpen && counter c.replacements < maxCounter

def valid (c : Candidate) (s : Snapshot) : Bool :=
  allowed c s && fits c s && s.lastEligible ≤ c.eligible &&
    s.time < c.eligible + c.lifetime && 0 < lower (price c.report)

def fallback (c : Candidate) (s : Snapshot) : Bool :=
  allowed c s && c.batch && s.canonicalFresh && (!fits c s || c.eligible < s.lastEligible)

def process (c : Candidate) (s : Snapshot) : Outcome :=
  if !s.resources then .pending
  else if (valid c s || fallback c s) && c.baseFeeCap < s.baseFee then .pending
  else if valid c s then .accepted
  else .rejected

/-- Only one accepted report per timestamp can replace the cached price. -/
def canonicalAfter (c : Candidate) (s : Snapshot) (previous : Nat) : Nat :=
  if process c s = .accepted ∧ s.lastEligible < c.eligible then price c.report else previous

/-- A separate report proof at a later use. The normal ledger checks still apply. -/
def ProofEligible (c : Candidate) (outcome : Outcome) (time baseFee projected : Nat) : Prop :=
  outcome = .accepted ∧ baseFee ≤ c.baseFeeCap ∧ time < c.eligible + c.lifetime ∧
    projected ≤ (c.report.collateral - c.minimum) * 100

theorem equal_time_stays {c : Candidate} {s : Snapshot} (eq : s.lastEligible = c.eligible)
    (previous : Nat) : canonicalAfter c s previous = previous := by
  simp [canonicalAfter, eq]

def run (c : Candidate) : List Snapshot → Outcome
  | [] => .pending
  | s :: more =>
    match process c s with
    | .pending => run c more
    | terminal => terminal

/-- Stable guards needed only on the chosen prefix, including earlier completion attempts. -/
def Stable (c : Candidate) (s : Snapshot) : Prop :=
  s.reportingOpen = true ∧ s.lastEligible ≤ c.eligible ∧
  Funded c.report c.minimum s.exposure s.inventory

def Timed (c : Candidate) (delay : Nat) (s : Snapshot) : Prop :=
  c.eligible ≤ s.time ∧ s.time ≤ c.eligible + delay

def ServiceSlot (c : Candidate) (s : Snapshot) : Prop :=
  s.resources = true ∧ s.baseFee ≤ c.baseFeeCap

theorem service_accepts {c : Candidate} {slots : List Snapshot} {delay : Nat}
    (count : c.replacements ≤ 16777213) (positive : 0 < lower (price c.report))
    (fresh : delay < c.lifetime)
    (guards : ∀ s ∈ slots, Stable c s ∧ Timed c delay s)
    (service : ∃ s ∈ slots, ServiceSlot c s) :
    run c slots = .accepted := by
  induction slots with
  | nil => simp at service
  | cons s more ih =>
    obtain ⟨⟨opened, current, x, y⟩, _, time⟩ := guards s (by simp)
    have early : s.time < c.eligible + c.lifetime := by omega
    have ok : valid c s = true := by
      simp [valid, allowed, fits, opened, (usable_count _).2 count, x, y, current, early, positive]
    by_cases ready : ServiceSlot c s
    · simp [run, process, ok, ready.1, Nat.not_lt_of_le ready.2]
    · have deferred : process c s = .pending := by
        unfold ServiceSlot at ready
        simp [process, ok]
        cases hs : s.resources <;> simp [hs] at ready ⊢
        exact ready
      obtain ⟨a, ha, useful⟩ := service
      have tail : a ∈ more := (List.mem_cons.mp ha).resolve_left (fun e => ready (e ▸ useful))
      rw [run, deferred]
      exact ih (fun t ht => guards t (List.mem_cons_of_mem _ ht)) ⟨a, tail, useful⟩

theorem expired_without_fallback {c : Candidate} {s : Snapshot}
    (works : s.resources = true) (expired : c.eligible + c.lifetime ≤ s.time)
    (unavailable : fallback c s = false) : process c s = .rejected := by
  have bad : valid c s = false := by simp [valid, Nat.not_lt_of_le expired]
  simp [process, works, bad, unavailable]

/-! A keeper is needed first for OpenOracle settlement and, when processing
fails, for recovery. Use the same call model at either stage. -/

structure Call where
  sent : Option Nat
  included : Option Nat
  gasLimit : Nat
  requiredGas : Nat
  availableEth : Nat
  feeLimit : Nat
  feeAtSlot : Nat

def KeeperReady (k : Call) : Prop :=
  k.requiredGas ≤ k.gasLimit ∧ k.gasLimit * k.feeLimit ≤ k.availableEth ∧ k.feeAtSlot ≤ k.feeLimit

def KeeperSends (k : Call) (start response : Nat) : Prop :=
  ∃ t, k.sent = some t ∧ start ≤ t ∧ t ≤ start + response

def KeeperInclusion (k : Call) (latency : Nat) : Prop :=
  ∀ t, k.sent = some t → ∃ u, k.included = some u ∧ t ≤ u ∧ u ≤ t + latency

/-- An eligible, sufficiently funded slot. Valid call arguments, state, transfers
and EVM execution remain refinement obligations. -/
def Arrives (k : Call) (start deadline : Nat) : Prop :=
  KeeperReady k ∧ ∃ t, k.included = some t ∧ start ≤ t ∧ t ≤ deadline

theorem keeper_delay {k : Call} {start response latency : Nat}
    (ready : KeeperReady k) (sends : KeeperSends k start response)
    (included : KeeperInclusion k latency) :
    Arrives k start (start + response + latency) := by
  obtain ⟨t, sent, first, last⟩ := sends
  obtain ⟨u, arrived, lowerBound, upperBound⟩ := included t sent
  exact ⟨ready, u, arrived, by omega, by omega⟩

/-- A second call is conditional on the first leaving a pending feed outcome. -/
theorem recovery_delay {first second : Call} {start time d₁ d₂ : Nat}
    (settlement : Arrives first start (start + d₁)) (link : first.included = some time)
    (recovery : Arrives second time (time + d₂)) :
    Arrives second start (start + d₁ + d₂) := by
  obtain ⟨_, t, ht, lower₁, upper₁⟩ := settlement
  rw [link] at ht
  cases ht
  obtain ⟨ready, u, hu, lower₂, upper₂⟩ := recovery
  exact ⟨ready, u, hu, by omega, by omega⟩

/-- Timeliness at use needs slack after settlement processing too. -/
theorem deadline_at_use {h : History} {n cap born serviceLag useLag used : Nat}
    (bound : Bounded h cap) (last : Last h n)
    (served : used ≤ born + h.elapsed n + period + serviceLag + useLag)
    (slack : serviceLag + useLag < 780) :
    used ≤ born + cap * (period - 1) + period + serviceLag + useLag ∧
      used < born + h.elapsed n + 1260 := by
  have t := Nat.le_trans (elapsed_bound h last.1) (Nat.mul_le_mul_right _ (bound n last.1))
  unfold period at *
  omega

/-! Checked witnesses in raw units. Both external market values and slot availability
are scenario inputs. None of the following constructs a blockchain transaction. -/

private def r : Report := ⟨10000, 12000, 100000, 1, 2⟩
private def c : Candidate := ⟨r, 0, 1000, 780, 10, 30, false⟩
private def good : Snapshot := ⟨1010, 30, 999000, 1200000, 980, true, true, true⟩
private def expensive : Snapshot := { good with time := 1002, baseFee := 31 }
private def sell : Order := ⟨1, 2, .sellRep, 12000⟩
private def observer : Attempt := ⟨11500, ⟨21610, 0⟩, 2, 2, 12000, 459, 20, true, some 479⟩

theorem funded_displacement :
    required r 11500 = ⟨21610, 0⟩ ∧ Executable r observer ∧
    ¬ Executable r { observer with includedAfter := some 480 } ∧
    ¬ Resources r { observer with available := ⟨21609, 1000000⟩ } := by
  refine ⟨rfl, ⟨?_, rfl, 479, rfl, ?_, ?_⟩, ?_, ?_⟩
  · unfold Resources
    decide
  · decide
  · decide
  · rintro ⟨_, _, t, h, _, he⟩
    simp at h
    subst t
    exact (Nat.lt_irrefl 480) he
  · unfold Resources
    decide

theorem acceptance_alone :
    process c good = .accepted ∧ ¬ Within (value r sell) 12000 500 := by
  unfold Within
  decide

theorem same_time_proof :
    let tied := { good with lastEligible := c.eligible }
    let previous := scale
    canonicalAfter c tied previous = previous ∧ price r ≠ previous ∧
    ProofEligible c (process c tied) 1020 30 999000 ∧
    ¬ ProofEligible c (process c tied) 1020 31 999000 := by
  dsimp only
  unfold ProofEligible
  decide

theorem recovery_paths :
    run c [expensive, good] = .accepted ∧
    run c [expensive, { good with time := 1780, canonicalFresh := false }] = .rejected ∧
    process { c with batch := true } { expensive with time := 1780, lastEligible := 1500 } = .pending ∧
    process c { good with inventory := 1200001 } = .rejected ∧
    process c { good with exposure := 999001 } = .rejected := by
  decide

private def exampleRequest : Request :=
  ⟨1200000000000000000, 10, 999000, 1200000, 9, 1, 158045831⟩

theorem initial_example :
    RequestTerms exampleRequest r ∧ SponsorReady exampleRequest r ⟨10000, 12000⟩ 158045831 ∧
    baseFeeCap exampleRequest = c.baseFeeCap := by
  unfold RequestTerms SponsorReady
  decide

private def waitAtTie : Decision Bool := ⟨false, fun _ => 0, id⟩

theorem tie_permits_waiting :
    RegretBound waitAtTie 0 ∧ PayoffBounds waitAtTie true ⟨2, 2, 0⟩ ∧
    ¬ Margin ⟨2, 2, 0⟩ 0 ∧ waitAtTie.sends waitAtTie.chosen = false := by
  simp [RegretBound, PayoffBounds, Margin, waitAtTie]

private def corrected : Report := { r with collateral := 11500, rep := 11500 }
private def afterDispute : Candidate := { c with report := corrected, replacements := 1, eligible := 1479 }
private def processed : Snapshot := { good with inventory := 1150000, time := 1489 }
private def sameLot : Market := fun _ _ => some 12000

/-- A nonempty correction opportunity, with two successive price rounds. -/
theorem corrected_example :
    ¬ Within (value r sell) 12000 500 ∧
    Covered r [observer] (value r sell) 12000 500 0 ∧
    corrected.collateral = next r.collateral r.halt ∧ corrected.rep = observer.proposalRep ∧
    process afterDispute processed = .accepted ∧
    Accurate sameLot sell 1489 (value corrected sell) 500 := by
  refine ⟨acceptance_alone.2, ?_, rfl, rfl, rfl, ?_⟩
  · intro _
    refine ⟨observer, by simp, ?_, funded_displacement.2.1.1, ?_, fun _ => rfl, ?_⟩
    · unfold Within
      decide
    · unfold Slack
      decide
    · exact fun _ => ⟨479, rfl, by decide, by decide⟩
  · exact ⟨12000, rfl, by unfold Within; decide⟩

/-- Realized resources and slack on two rounds. The second round has
no alert, so this alone gives no evidence of a counterfactual slot. -/
theorem ready_both_rounds :
    OnDuty r [observer] (value r sell) 12000 500 0 ∧
    OnDuty corrected [{ observer with available := ⟨30000, 30000⟩, sent := false, includedAfter := none }] (value corrected sell) 12000 500 0 := by
  refine ⟨corrected_example.2.1 corrected_example.1, ?_⟩
  refine ⟨_, List.mem_singleton_self _, ?_, ?_, ?_, ?_, ?_⟩
  · unfold Within
    decide
  · unfold Resources
    decide
  · unfold Slack
    decide
  · intro h
    exact False.elim (h (by unfold Within; decide))
  · intro h
    contradiction

theorem drift_counterexample :
    Within (value corrected sell) 12000 0 ∧ 1489 < afterDispute.eligible + afterDispute.lifetime ∧
    ¬ Within (value corrected sell) 11000 500 := by
  unfold Within
  decide

end Statoblast.Prices
