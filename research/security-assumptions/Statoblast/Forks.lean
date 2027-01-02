import Std

/-! Conditional models of branch use and collateral recovery.
    No theorem here assumes a canonical child or a conserved token price. -/

namespace Statoblast.Forks

/-! ## Phase 6. Which answers get used? -/

/-- All entries are at the same information set, in common expected utility ticks.
    Include risk, delay and portfolio interactions, exactly once. -/
structure Terms where
  service : Int
  taste : Int
  financial : Int
  outside : Int
  cost : Int

def Terms.side (x : Terms) := x.taste + x.financial + x.outside - x.cost

def Terms.total (x : Terms) := x.service + x.side

/-- An action is a whole feasible strategy of one controller. Reliance can
    exclude purely financial positions. It can include several children. -/
structure Menu (Action Branch : Type) where
  feasible : Action → Prop
  relies : Action → Branch → Prop
  payoff : Action → Terms

variable {Action Branch : Type} (m : Menu Action Branch)

def Truthful (reference : Branch) (a : Action) : Prop :=
  ∀ b, m.relies a b → b = reference

def Serves (reference : Branch) (a : Action) : Prop :=
  m.relies a reference ∧ Truthful m reference a

def AResponse (ε : Nat) (a : Action) : Prop :=
  m.feasible a ∧ ∀ b, m.feasible b → (m.payoff b).total ≤ (m.payoff a).total + ε

/-- An exact diagnostic. Checking a specific improving change suffices,
    but a different change for each bad plan is allowed. -/
theorem allResponses_iff (good : Action → Prop) (ε : Nat) :
    (∀ a, AResponse m ε a → good a) ↔
      ∀ a, m.feasible a → ¬ good a → ∃ b, m.feasible b ∧
        (m.payoff a).total + ε < (m.payoff b).total := by
  constructor
  · intro h a ha bad
    apply Classical.byContradiction
    intro no
    apply bad
    apply h a
    refine ⟨ha, ?_⟩
    intro b hb
    exact Int.le_of_not_gt (fun gt => no ⟨b, hb, gt⟩)
  · intro h a ha
    apply Classical.byContradiction
    intro bad
    obtain ⟨b, hb, gt⟩ := h a ha.1 bad
    exact Int.not_lt.mpr (ha.2 b hb) gt

/-- The recommendation is derived from evidence, before observing choices. -/
def AInterpretation (read reference : Branch) : Prop := read = reference

variable (good : Action → Prop) (change : Action → Action)

def AAvailable : Prop :=
  ∀ a, m.feasible a → ¬ good a → m.feasible (change a)

def AService (gain : Int) : Prop :=
  ∀ a, m.feasible a → ¬ good a → m.feasible (change a) →
    gain ≤ (m.payoff (change a)).service - (m.payoff a).service

def ASideGain (cap : Int) : Prop :=
  ∀ a, m.feasible a → ¬ good a → m.feasible (change a) →
    (m.payoff a).side - (m.payoff (change a)).side ≤ cap

/-- Neither the service gain nor a preference for truth need be positive. -/
theorem fromMargins {gain cap : Int} {ε : Nat} {a : Action}
    (can : AAvailable m good change)
    (access : AService m good change gain)
    (other : ASideGain m good change cap)
    (margin : cap + ε < gain) (response : AResponse m ε a) : good a := by
  apply Classical.byContradiction
  intro bad
  have feasible := can a response.1 bad
  have h := access a response.1 bad feasible
  have h' := other a response.1 bad feasible
  have h'' := response.2 _ feasible
  unfold Terms.total at h''
  omega

theorem serviceAgreement {read reference : Branch} {gain cap : Int} {ε : Nat} {a : Action}
    (accuracy : AInterpretation read reference)
    (can : AAvailable m (Serves m read) change)
    (access : AService m (Serves m read) change gain)
    (other : ASideGain m (Serves m read) change cap)
    (margin : cap + ε < gain) (response : AResponse m ε a) : Serves m reference a := by
  rw [← show read = reference from accuracy]
  exact fromMargins m _ change can access other margin response

/-- Gains can be conditional on lower-ranked users already participating.
    Apply to each candidate profile with opponents' actions held fixed. -/
def AConditionalService {User : Type} (menus : User → Menu Action Branch)
    (accept : User → Action → Prop) (move : User → Action → Action)
    (rank : User → Nat) (chosen : User → Action) (gain : User → Int) : Prop :=
  ∀ i, (∀ j, rank j < rank i → accept j (chosen j)) →
    AService (menus i) (accept i) (move i) (gain i)

theorem cascade {User : Type} {menus : User → Menu Action Branch}
    {accept : User → Action → Prop} {move : User → Action → Action}
    {rank : User → Nat} {chosen : User → Action} {gain cap : User → Int} {ε : User → Nat}
    (can : ∀ i, AAvailable (menus i) (accept i) (move i))
    (access : AConditionalService menus accept move rank chosen gain)
    (other : ∀ i, ASideGain (menus i) (accept i) (move i) (cap i))
    (margin : ∀ i, cap i + ε i < gain i)
    (response : ∀ i, AResponse (menus i) (ε i) (chosen i)) :
    ∀ i, accept i (chosen i) := by
  suffices h : ∀ n i, rank i < n → accept i (chosen i) from fun i => h (rank i + 1) i (by omega)
  intro n
  induction n with
  | zero => intro i hi; omega
  | succ n ih =>
    intro i hi
    have lower : ∀ j, rank j < rank i → accept j (chosen j) :=
      fun j hj => ih j (by omega)
    exact fromMargins (menus i) (accept i) (move i) (can i) (access i lower)
      (other i) (margin i) (response i)

/-! A two-user network game. The two labels are enough for a counterexample.
    Agents can also exit and use both. -/
namespace Network

inductive Use | correct | wrong | both | leave
  deriving DecidableEq, Repr

open Use

/-- Each sole integration pays 1, plus 3 with a sole matching counterparty.
    An exclusive service contract is paid only for correct-only use. -/
def payoff (taste contract dualCost : Int) (peer own : Use) : Int :=
  let t := 1 + taste + if peer = correct then 3 else 0
  let f : Int := 1 + if peer = wrong then 3 else 0
  match own with
  | correct => t + contract
  | wrong => f
  | both => t + f - dualCost
  | leave => 0

def Strict (u : Use → Int) (a : Use) := ∀ b, b ≠ a → u b < u a

def Best (u : Use → Int) (a : Use) := ∀ b, u b ≤ u a

theorem twoConventions :
    Strict (payoff 1 0 8 correct) correct ∧ Strict (payoff 1 0 8 wrong) wrong ∧
      payoff 1 0 8 wrong wrong < payoff 1 0 8 correct correct := by
  refine ⟨?_, ?_, by decide⟩ <;> intro b <;> cases b <;> decide

/-- Each counterpart chooses correct with probability 1/3 and wrong with
    probability 2/3. Multiply the expected payoff by three. -/
def mixedPay (a : Use) := payoff 1 0 8 correct a + 2 * payoff 1 0 8 wrong a

theorem mixedConvention : Best mixedPay correct ∧ Best mixedPay wrong := by
  constructor <;> intro b <;> cases b <;> decide

theorem lowDualCost : Strict (payoff 1 0 0 both) both := by
  intro b
  cases b <;> decide

theorem tieNotEnough :
    Best (payoff 0 3 8 wrong) correct ∧ Best (payoff 0 3 8 wrong) wrong := by
  constructor <;> intro b <;> cases b <;> decide

/-- Inactive observers can check branches without relying on either.
    Here `both` means relying on both answers. -/
def application : Menu Use Bool where
  feasible := fun _ => True
  relies := fun a b => a = both ∨ (if b then a = correct else a = wrong)
  payoff := fun a => match a with
    | correct => ⟨7, 0, 0, 0, 2⟩
    | wrong => ⟨1, 0, 1, 1, 0⟩
    | both => ⟨2, 0, 1, 1, 2⟩
    | leave => ⟨0, 0, 0, 0, 0⟩

theorem concreteService :
    AAvailable application (Serves application true) (fun _ => correct) ∧
    AService application (Serves application true) (fun _ => correct) 5 ∧
    ASideGain application (Serves application true) (fun _ => correct) 4 ∧
    AResponse application 0 correct ∧ Truthful application true leave ∧
    ¬ Serves application true leave := by
  have ok : Serves application true correct := by
    simp [Serves, Truthful, application]
  refine ⟨fun _ _ _ => trivial, ?_, ?_, ⟨trivial, ?_⟩, ?_, ?_⟩
  · intro a _ bad _
    cases a <;> first | exact (bad ok).elim | decide
  · intro a _ _ _
    cases a <;> decide
  · intro a _
    cases a <;> decide
  · simp [Truthful, application]
  · simp [Serves, application]

/-- The first user's service contract costs a rival more than one network match.
    Neither user has an intrinsic truth bonus. -/
theorem singleAnchor (x y : Use) :
    (Best (payoff 0 4 8 y) x ∧ Best (payoff 0 0 8 x) y) ↔ x = correct ∧ y = correct := by
  constructor
  · rintro ⟨hx, hy⟩
    have h := hx correct
    have h' := hy correct
    cases x <;> cases y <;> simp [payoff] at *
  · rintro ⟨rfl, rfl⟩
    constructor <;> intro b <;> cases b <;> decide

end Network

/-! Optional value bounds adapted from Colored Coins. Use one valuation
    convention, horizon, numeraire and asset perimeter throughout. -/
def AExpansionCap (before accurate rest expansion : Nat) : Prop :=
  accurate + rest ≤ before + expansion

def ARetention (before accurate loss : Nat) : Prop := before ≤ accurate + loss

theorem residualBound {before accurate rest expansion loss : Nat}
    (growth : AExpansionCap before accurate rest expansion)
    (keep : ARetention before accurate loss) : rest ≤ loss + expansion := by
  unfold AExpansionCap at growth
  unfold ARetention at keep
  omega

theorem fullRetentionWithValuableSibling :
    ARetention 100 100 0 ∧ AExpansionCap 100 100 35 35 := by
  unfold ARetention AExpansionCap
  decide

/-! ## Phase 8. Snapshot amounts and the repair auction.

    Values are mathematical naturals, with no overflow or token failures.
    Monetary quantities are raw collateral or attoREP. Positive denominators
    are required when interpreting the functions as protocol transitions. -/

def ceilDiv (n d : Nat) := (n + d - 1) / d

theorem ceilDiv_le {n d k : Nat} (hd : 0 < d) :
    ceilDiv n d ≤ k ↔ n ≤ k * d := by
  unfold ceilDiv
  rw [← Nat.lt_succ_iff, Nat.div_lt_iff_lt_mul hd, Nat.succ_mul]
  omega

theorem ceilDiv_pos {n d : Nat} (hn : 0 < n) (hd : 0 < d) : 0 < ceilDiv n d := by
  have h := (ceilDiv_le (n := n) (k := 0) hd)
  rw [Nat.zero_mul] at h
  omega

def parentShare (cash chosen total : Nat) := cash * chosen / total

theorem parentShare_iff {cash chosen total goal : Nat} (h : 0 < total) :
    goal ≤ parentShare cash chosen total ↔ goal * total ≤ cash * chosen :=
  Nat.le_div_iff_mul_le h

/-- Shares of disjoint amounts cannot together exceed the source cash. -/
theorem parentBudget {cash total : Nat} (chosen : List Nat)
    (ht : 0 < total) (disjoint : chosen.sum ≤ total) :
    (chosen.map (fun x => parentShare cash x total)).sum ≤ cash := by
  have bound : ∀ xs : List Nat,
      (xs.map (fun x => parentShare cash x total)).sum * total ≤ cash * xs.sum := by
    intro xs
    induction xs with
    | nil => simp
    | cons x xs ih =>
      simp only [List.map_cons, List.sum_cons, Nat.add_mul, Nat.mul_add]
      exact Nat.add_le_add (Nat.div_mul_le_self (cash * x) total) ih
  exact Nat.le_of_mul_le_mul_right (Nat.le_trans (bound chosen) (Nat.mul_le_mul_left cash disjoint)) ht

/-- Source cash a branch carries. `pledged` is all REP pledged at the source,
    `chosen` is the REP that chose any branch and `own` is the REP that chose
    this one. What no branch carries stays locked. -/
def carried (cash pledged chosen own limit : Nat) :=
  if own = 0 then 0
  else max (parentShare cash own pledged) (min (parentShare cash own chosen) limit)

/-- Cash limit from the commitment that came along. 6000 is 60% in basis points. -/
def carryLimit (commitment multiplier : Nat) :=
  commitment * (multiplier * 6000) / (10000 * 10000)

theorem ownShare_le_carried (cash pledged chosen own limit : Nat) :
    parentShare cash own pledged ≤ carried cash pledged chosen own limit := by
  unfold carried
  split
  · simp [parentShare, *]
  · exact Nat.le_max_left _ _

theorem carried_le_chosenShare {cash pledged chosen own limit : Nat}
    (pos : 0 < chosen) (subset : chosen ≤ pledged) :
    carried cash pledged chosen own limit ≤ parentShare cash own chosen := by
  unfold carried
  split
  · exact Nat.zero_le _
  · exact Nat.max_le.mpr ⟨Nat.div_le_div_left subset pos, Nat.min_le_left _ _⟩

/-- Every branch may use its own limit. Together they stay within source cash. -/
theorem carriedBudget {cash pledged chosen : Nat} (branches : List (Nat × Nat))
    (pos : 0 < chosen) (subset : chosen ≤ pledged)
    (disjoint : (branches.map Prod.fst).sum ≤ chosen) :
    (branches.map fun b => carried cash pledged chosen b.1 b.2).sum ≤ cash := by
  refine Nat.le_trans ?_ (parentBudget (cash := cash) _ pos disjoint)
  clear disjoint
  induction branches with
  | nil => simp
  | cons b bs ih =>
    simp only [List.map_cons, List.sum_cons]
    exact Nat.add_le_add (carried_le_chosenShare pos subset) ih

def scaledTarget (units numerator denominator carry : Nat) :=
  ceilDiv (ceilDiv (units * numerator) denominator + carry) (10 ^ 9)

structure Source where
  cash : Nat
  units : Nat
  numerator : Nat
  denominator : Nat
  carry : Nat
  commitment : Nat
  rep : Nat

def Source.target (s : Source) : Nat :=
  if s.units ≠ 0 ∧ scaledTarget s.units s.numerator s.denominator s.carry ≤ s.cash
  then s.cash
  else scaledTarget s.units s.numerator s.denominator 0

/-- Smallest REP step for which a lot's REP converts to a price exactly. -/
def grid (multiplier : Nat) := multiplier / Nat.gcd multiplier 10000

/-- At most twice the unchosen REP that the repair stands for. `departed` is
    the commitment that did not choose this branch. -/
def repToSell (unchosen shortfall required commitment departed minimum : Nat) :=
  min unchosen (max (2 * unchosen * (shortfall * commitment) / (required * departed))
    (2 * unchosen * minimum / departed))

theorem repToSell_le (u s r c d m : Nat) : repToSell u s r c d m ≤ u := Nat.min_le_left _ _

/-! Lot sizing reads only the shortfall, the REP for sale and the grid.
    No price enters the auction. -/

def requestedLots (shortfall minimum inventory step : Nat) :=
  max 1 (min (shortfall / minimum) (inventory / (100 * step)))

def lotSize (shortfall minimum inventory step : Nat) :=
  max minimum (ceilDiv shortfall (requestedLots shortfall minimum inventory step))

def targetLots (shortfall minimum inventory step : Nat) :=
  ceilDiv shortfall (lotSize shortfall minimum inventory step)

/-- Highest REP per lot a bid may ask, an equal share of the REP for sale. -/
def maximumBid (shortfall minimum inventory step : Nat) :=
  inventory / targetLots shortfall minimum inventory step / step * step

theorem lotSize_pos {shortfall minimum inventory step : Nat} (hm : 0 < minimum) :
    0 < lotSize shortfall minimum inventory step :=
  Nat.lt_of_lt_of_le hm (Nat.le_max_left _ _)

theorem targetLots_le {shortfall minimum inventory step : Nat} (hm : 0 < minimum) :
    targetLots shortfall minimum inventory step ≤ requestedLots shortfall minimum inventory step := by
  have pos : 0 < requestedLots shortfall minimum inventory step :=
    Nat.lt_of_lt_of_le Nat.zero_lt_one (Nat.le_max_left _ _)
  rw [targetLots, ceilDiv_le (lotSize_pos hm), Nat.mul_comm]
  exact (ceilDiv_le pos).mp (Nat.le_max_right _ _)

/-- With more than one lot, each lot's share spans at least 100 grid steps. -/
theorem wideLots {shortfall minimum inventory step : Nat} (hm : 0 < minimum) (hs : 0 < step)
    (many : 1 < targetLots shortfall minimum inventory step) :
    100 * step ≤ inventory / targetLots shortfall minimum inventory step := by
  have le := targetLots_le (shortfall := shortfall) (inventory := inventory) (step := step) hm
  have bound : targetLots shortfall minimum inventory step ≤ inventory / (100 * step) := by
    unfold requestedLots at le
    omega
  rw [Nat.le_div_iff_mul_le (by omega), Nat.mul_comm]
  exact (Nat.le_div_iff_mul_le (by omega)).mp bound

/-! The bid book is a ranked sequence of *lots*, including partially accepted
    bids. Ordinals start at one. The general model takes the largest prefix that
    the REP for sale can pay, at a price no lower than `floor`. The deployed
    auction has no floor and caps every bid at an equal share of the REP, so the
    budget never binds. See `filled_of_capped`. This is a specification,
    independent of the on-chain search tree. -/

structure Sale where
  lot : Nat
  cap : Nat
  inventory : Nat
  floor : Nat
  demand : Nat
  limit : Nat → Nat

def Ranked (s : Sale) : Prop :=
  ∀ i j, 0 < i → i ≤ j → j ≤ s.demand → s.limit i ≤ s.limit j

def Sale.price (s : Sale) (k : Nat) := max s.floor (s.limit k)

def Sale.fits (s : Sale) (k : Nat) : Prop :=
  k ≤ s.cap ∧ k ≤ s.demand ∧ k * s.price k ≤ s.inventory

def scan (s : Sale) : Nat → Nat
  | 0 => 0
  | n + 1 => if (n + 1) * s.price (n + 1) ≤ s.inventory then n + 1 else scan s n

def Sale.filled (s : Sale) := scan s (min s.cap s.demand)

theorem scan_sound (s : Sale) (n : Nat) :
    scan s n ≤ n ∧ scan s n * s.price (scan s n) ≤ s.inventory := by
  induction n with
  | zero => simp [scan]
  | succ n ih =>
    rw [scan]
    split <;> omega

theorem scan_maximal {s : Sale} {k n : Nat} (size : k ≤ n)
    (budget : k * s.price k ≤ s.inventory) : k ≤ scan s n := by
  induction n with
  | zero => exact size
  | succ n ih =>
    rw [scan]
    split
    · exact size
    · rename_i h
      have ne : k ≠ n + 1 := fun e => h (e ▸ budget)
      exact ih (by omega)

theorem filledFits (s : Sale) : s.fits s.filled := by
  have h := scan_sound s (min s.cap s.demand)
  exact ⟨(Nat.le_min.mp h.1).1, (Nat.le_min.mp h.1).2, h.2⟩

theorem fits_iff {s : Sale} (sorted : Ranked s) (k : Nat) :
    k ≤ s.filled ↔ s.fits k := by
  constructor
  · intro h
    obtain ⟨cap, demand, budget⟩ := filledFits s
    refine ⟨Nat.le_trans h cap, Nat.le_trans h demand, ?_⟩
    by_cases zero : k = 0
    · simp [zero]
    have limits := sorted k s.filled (by omega) h demand
    have prices : s.price k ≤ s.price s.filled := by unfold Sale.price; omega
    exact Nat.le_trans (Nat.mul_le_mul h prices) budget
  · rintro ⟨cap, demand, budget⟩
    exact scan_maximal (Nat.le_min.mpr ⟨cap, demand⟩) budget

/-- Without a floor, capped bids always fit. Lots and demand alone decide. -/
theorem filled_of_capped {s : Sale} (free : s.floor = 0)
    (capped : ∀ j, 0 < j → j ≤ s.demand → s.limit j ≤ s.inventory / s.cap) :
    s.filled = min s.cap s.demand := by
  apply Nat.le_antisymm (scan_sound s _).1
  by_cases zero : min s.cap s.demand = 0
  · omega
  apply scan_maximal (Nat.le_refl _)
  have le := capped (min s.cap s.demand) (by omega) (Nat.min_le_right _ _)
  rw [Sale.price, free, Nat.zero_max]
  exact Nat.le_trans (Nat.mul_le_mul (Nat.min_le_left _ _) le) (Nat.mul_div_le _ _)

/-- `eligible` records whether the branch opened an auction. -/
def Sale.gross (s : Sale) (eligible : Bool) :=
  if eligible then s.filled * s.lot else 0

def Sale.sold (s : Sale) (eligible : Bool) :=
  if eligible then s.filled * s.price s.filled else 0

def Sale.net (s : Sale) (eligible : Bool) (deficit : Nat) :=
  min (s.gross eligible) deficit

def Recovered (parent target : Nat) (eligible : Bool) (s : Sale) :=
  parent + s.net eligible (target - parent)

theorem recovery_iff {s : Sale} {parent target goal : Nat} {eligible : Bool}
    (bounded : parent ≤ target) (lotPos : 0 < s.lot) (sorted : Ranked s) :
    goal ≤ Recovered parent target eligible s ↔
      goal ≤ target ∧
        (goal ≤ parent ∨ (eligible = true ∧ s.fits (ceilDiv (goal - parent) s.lot))) := by
  rw [← fits_iff sorted, ceilDiv_le lotPos]
  unfold Recovered Sale.net Sale.gross
  cases eligible <;> simp <;> omega

theorem fullRepair_iff {s : Sale} {parent target : Nat} {eligible : Bool}
    (gap : parent < target) (lotPos : 0 < s.lot) (sorted : Ranked s)
    (cap : s.cap = ceilDiv (target - parent) s.lot) :
    target ≤ Recovered parent target eligible s ↔
      eligible = true ∧ s.cap ≤ s.demand ∧ s.cap * s.price s.cap ≤ s.inventory := by
  rw [recovery_iff (Nat.le_of_lt gap) lotPos sorted, ← cap]
  simp [Sale.fits, Nat.not_le.mpr gap]

theorem branchBalance (s : Sale) (deficit : Nat) (eligible : Bool) :
    s.gross eligible = s.net eligible deficit + (s.gross eligible - s.net eligible deficit) ∧
    s.inventory = s.sold eligible + (s.inventory - s.sold eligible) := by
  have h := (filledFits s).2.2
  unfold Sale.net Sale.sold
  split <;> omega

/-- What one branch receives from the source. `chosen` is the REP that chose
    any branch. `rep` and `commitment` chose this one. -/
structure Ballot where
  chosen : Nat
  rep : Nat
  commitment : Nat

structure AuctionTerms where
  minimum : Nat
  multiplier : Nat

def fromParent (s : Source) (w : AuctionTerms) (b : Ballot) : Nat :=
  carried s.cash s.rep b.chosen b.rep (carryLimit b.commitment w.multiplier)

def forSale (s : Source) (w : AuctionTerms) (b : Ballot) : Nat :=
  repToSell (s.rep - b.rep) (s.target - fromParent s w b) s.target s.commitment
    (s.commitment - b.commitment) w.minimum

/-- Without a shortfall or one grid step of REP for sale there is no auction. -/
def opens (s : Source) (w : AuctionTerms) (b : Ballot) : Bool :=
  decide (0 < s.target - fromParent s w b ∧ grid w.multiplier ≤ forSale s w b)

def auction (s : Source) (w : AuctionTerms) (b : Ballot) (demand : Nat) (limit : Nat → Nat) : Sale :=
  let shortfall := s.target - fromParent s w b
  let inventory := forSale s w b
  let step := grid w.multiplier
  ⟨lotSize shortfall w.minimum inventory step, targetLots shortfall w.minimum inventory step,
    inventory, 0, demand, limit⟩

def activationCash (s : Source) (w : AuctionTerms) (b : Ballot) (demand : Nat) (limit : Nat → Nat) : Nat :=
  Recovered (fromParent s w b) s.target (opens s w b) (auction s w b demand limit)

/-! ## A sufficient strategic condition for repair

    At a fixed closing book, consider the deviation of appending one lot at the
    lowest bid, `opening`. In the deployed auction this is one grid step. Existing equal bids have time priority.
    Charge includes the effect of repricing any existing winning lots. -/

namespace Entry

def Leading (s : Sale) (opening prior : Nat) : Prop :=
  prior ≤ s.demand ∧ ∀ j, 0 < j → j ≤ s.demand →
    (j ≤ prior → s.limit j = opening) ∧ (prior < j → opening < s.limit j)

def enters (s : Sale) (opening prior : Nat) : Sale :=
  { s with
    demand := s.demand + 1
    limit := fun j => if j ≤ prior + 1 then opening else s.limit (j - 1) }

def admissible (s : Sale) (opening prior : Nat) : Prop :=
  prior < min s.cap (s.inventory / opening)

def Capacity (s : Sale) (opening k : Nat) : Prop :=
  k ≤ s.cap ∧ k * max s.floor opening ≤ s.inventory

theorem priorShort {s : Sale} {opening prior k : Nat}
    (book : Leading s opening prior) (budget : Capacity s opening k)
    (miss : s.filled < k) : prior < k := by
  apply Nat.lt_of_not_ge
  intro le
  have limit := (book.2 k (by omega) (Nat.le_trans le book.1)).1 le
  apply Nat.not_le.mpr miss
  apply scan_maximal (Nat.le_min.mpr ⟨budget.1, Nat.le_trans le book.1⟩)
  unfold Sale.price
  rw [limit]
  exact budget.2

theorem canAppend {s : Sale} {opening prior k : Nat}
    (pos : 0 < opening) (budget : Capacity s opening k)
    (room : prior < k) : admissible s opening prior := by
  have h := (Nat.le_div_iff_mul_le pos).mpr
    (Nat.le_trans (Nat.mul_le_mul_left k (Nat.le_max_right s.floor opening)) budget.2)
  exact Nat.lt_of_lt_of_le room (Nat.le_min.mpr ⟨budget.1, h⟩)

theorem wins {s : Sale} {opening prior k : Nat}
    (book : Leading s opening prior) (budget : Capacity s opening k)
    (room : prior < k) : prior + 1 ≤ (enters s opening prior).filled := by
  apply scan_maximal
  · exact Nat.le_min.mpr ⟨Nat.le_trans room budget.1, Nat.succ_le_succ book.1⟩
  · simp only [Sale.price, enters, Nat.le_refl, ↓reduceIte]
    exact Nat.le_trans (Nat.mul_le_mul_right _ room) budget.2

theorem clearingRange {s : Sale} {opening prior : Nat}
    (book : Leading s opening prior)
    (won : prior + 1 ≤ (enters s opening prior).filled) :
    let b := enters s opening prior
    opening ≤ b.price b.filled ∧ b.price b.filled ≤ s.inventory := by
  let b := enters s opening prior
  have pos : 1 ≤ b.filled := Nat.le_trans (Nat.succ_pos _) won
  have fits := filledFits b
  constructor
  · apply Nat.le_trans _ (Nat.le_max_right _ _)
    change opening ≤ if b.filled ≤ prior + 1 then opening else s.limit (b.filled - 1)
    split
    · exact Nat.le_refl _
    · have h : b.filled ≤ s.demand + 1 := fits.2.1
      exact Nat.le_of_lt ((book.2 _ (by omega) (by omega)).2 (by omega))
  · have h := Nat.mul_le_mul_right (b.price b.filled) pos
    rw [Nat.one_mul] at h
    exact Nat.le_trans h fits.2.2

/-- The spending limit is the minimum of spendable cash, allowance and the
    user's bid cap. The fixed-book opportunity includes timely execution on
    this book with the assumed continuation and observation. -/
structure Opportunity where
  spendingLimit : Nat
  priorDeposits : Nat
  bidCount : Nat
  inclusionTime : Nat
  userDeadline : Nat
  closesAt : Nat
  fixedBook : Prop

/-- Winners list one controller per filled lot, with repeats allowed.
    Credit and charge are incremental, in common collateral-equivalent ticks.
    Charge excludes the payment for a filled lot. -/
structure Market (User : Type) where
  winners : List User
  opportunity : User → Opportunity
  credit : User → Nat → Int
  charge : User → Int
  regret : User → Nat

variable {User : Type} (e : Market User) (s : Sale) (opening prior : Nat)

def gain (i : User) : Int :=
  let b := enters s opening prior
  let gross := if prior < b.filled then e.credit i (b.price b.filled) - s.lot else 0
  gross - e.charge i

def AAccess (i : User) : Prop :=
  let a := e.opportunity i
  s.lot ≤ a.spendingLimit ∧ a.priorDeposits + s.lot < 2 ^ 128 ∧ a.bidCount + 1 < 2 ^ 96 ∧
    a.inclusionTime ≤ a.userDeadline ∧ a.inclusionTime < a.closesAt ∧ a.fixedBook

def AEntryResponse (i : User) : Prop :=
  AAccess e s i → admissible s opening prior → gain e s opening prior i ≤ e.regret i

def APositionValue (i : User) (value : Int) : Prop :=
  ∀ p, opening ≤ p → p ≤ s.inventory → value ≤ e.credit i p

def AExtraCost (i : User) (cost : Int) : Prop := e.charge i ≤ cost

def AAtAward (i : User) (value : Int) : Prop :=
  let b := enters s opening prior
  value ≤ e.credit i (b.price b.filled)

/-- A single feasible additional bid can suffice if the incumbent impact
    is bounded as part of the controller's incremental costs. -/
theorem fillAtAward {i : User} {k : Nat} {value cost : Int}
    (pos : 0 < opening) (book : Leading s opening prior)
    (budget : Capacity s opening k)
    (ready : AAccess e s i) (assets : s.filled < k → AAtAward e s opening prior i value)
    (charge : AExtraCost e i cost)
    (margin : (s.lot : Int) + cost + e.regret i < value)
    (response : AEntryResponse e s opening prior i) : k ≤ s.filled := by
  apply Nat.le_of_not_gt
  intro miss
  have room := priorShort book budget miss
  have won := wins book budget room
  have no := response ready (canAppend pos budget room)
  unfold gain at no
  simp only [if_pos (show prior < (enters s opening prior).filled from won)] at no
  specialize assets miss
  unfold AAtAward at assets
  unfold AExtraCost at charge
  omega

/-- A single feasible additional bid can suffice if the incumbent impact
    is bounded as part of the controller's incremental costs. -/
theorem individualFill {i : User} {k : Nat} {value cost : Int}
    (pos : 0 < opening) (book : Leading s opening prior)
    (budget : Capacity s opening k)
    (ready : AAccess e s i) (assets : APositionValue e s opening i value)
    (charge : AExtraCost e i cost)
    (margin : (s.lot : Int) + cost + e.regret i < value)
    (response : AEntryResponse e s opening prior i) : k ≤ s.filled := by
  apply fillAtAward e s opening prior pos book budget ready _ charge margin response
  intro miss
  have range := clearingRange book (wins book budget (priorShort book budget miss))
  exact assets _ range.1 range.2

def AIndependentDepth (agents : List User) (k : Nat) : Prop :=
  agents.Nodup ∧ k ≤ agents.length

private theorem countDistinct {agents winners : List User}
    (distinct : agents.Nodup) (all : ∀ i, i ∈ agents → i ∈ winners) :
    agents.length ≤ winners.length := by
  classical
  induction agents generalizing winners with
  | nil => simp
  | cons i agents ih =>
    obtain ⟨fresh, tail⟩ := List.nodup_cons.mp distinct
    have mem := all i (by simp)
    have h : agents.length ≤ (winners.erase i).length := by
      apply ih tail
      intro j hj
      have ne : j ≠ i := fun eq => fresh (eq ▸ hj)
      exact (List.mem_erase_of_ne ne).mpr (all j (List.mem_cons_of_mem _ hj))
    rw [List.length_erase_of_mem mem] at h
    have pos := List.length_pos_of_mem mem
    rw [List.length_cons]
    omega

/-- No prediction about initial turnout is required. If the book falls
    short, some qualified controller wins nothing. Appending one lot then
    passes the price exclusion test, wins and beats that controller's regret. -/
theorem competitiveFill {agents : List User} {k : Nat} {value cost : User → Int}
    (pos : 0 < opening) (book : Leading s opening prior)
    (ledger : e.winners.length = s.filled)
    (budget : Capacity s opening k)
    (depth : AIndependentDepth agents k)
    (qualified : ∀ i, i ∈ agents → i ∉ e.winners →
      AAccess e s i ∧ APositionValue e s opening i (value i) ∧ AExtraCost e i (cost i) ∧
      (s.lot : Int) + cost i + e.regret i < value i ∧ AEntryResponse e s opening prior i) :
    k ≤ s.filled := by
  apply Nat.le_of_not_gt
  intro miss
  have all : ∀ i, i ∈ agents → i ∈ e.winners := by
    intro i hi
    apply Classical.byContradiction
    intro loses
    obtain ⟨ready, assets, charges, margin, response⟩ := qualified i hi loses
    exact Nat.not_le.mpr miss
      (individualFill e s opening prior pos book budget ready assets charges margin response)
  have count := Nat.le_trans depth.2 (countDistinct depth.1 all)
  omega

end Entry

/-! Bridge from a source snapshot to an external cash floor. -/

theorem ceilExact (x : Nat) {d : Nat} (hd : 0 < d) : ceilDiv (x * d) d = x := by
  apply Nat.le_antisymm
  · exact (ceilDiv_le hd).mpr (Nat.le_refl _)
  · exact Nat.le_of_mul_le_mul_right ((ceilDiv_le hd).mp (Nat.le_refl _)) hd

theorem fundedSnapshot {units cash : Nat} (live : 0 < units) :
    scaledTarget units (cash * 10 ^ 9) units 0 = cash := by
  unfold scaledTarget
  rw [Nat.mul_comm units, ceilExact _ live, Nat.add_zero, ceilExact _ (by decide)]

theorem cashBound {s : Source} (live : 0 < s.units) (carry : s.carry < 10 ^ 9) :
    s.cash ≤ s.target := by
  unfold Source.target
  split
  · exact Nat.le_refl _
  · rename_i hf
    apply Nat.le_of_not_gt
    intro low
    apply hf
    refine ⟨Nat.ne_of_gt live, ?_⟩
    unfold scaledTarget at *
    rw [ceilDiv_le (by decide)]
    have upper := Nat.mul_le_mul_right (10 ^ 9) low
    rw [Nat.succ_mul] at upper
    have le := (ceilDiv_le (n := ceilDiv (s.units * s.numerator) s.denominator + 0)
      (d := 10 ^ 9) (by decide)).mp (Nat.le_refl _)
    omega

theorem activation_iff {s : Source} {w : AuctionTerms} {b : Ballot} {demand goal : Nat} {limit : Nat → Nat}
    (live : 0 < s.units) (carry : s.carry < 10 ^ 9)
    (own : b.rep ≤ b.chosen) (subset : b.chosen ≤ s.rep) (minimum : 0 < w.minimum) :
    let sale := auction s w b demand limit
    Ranked sale →
      (goal ≤ activationCash s w b demand limit ↔
        goal ≤ s.target ∧ (goal ≤ fromParent s w b ∨
          (opens s w b = true ∧ sale.fits (ceilDiv (goal - fromParent s w b) sale.lot)))) := by
  intro sale sorted
  have allocated : fromParent s w b ≤ s.cash := by
    by_cases zero : b.chosen = 0
    · have : b.rep = 0 := by omega
      simp [fromParent, carried, this]
    have h := carriedBudget (cash := s.cash) (pledged := s.rep)
      [(b.rep, carryLimit b.commitment w.multiplier)]
      (Nat.pos_of_ne_zero zero) subset (by simpa using own)
    simpa [fromParent] using h
  exact recovery_iff (Nat.le_trans allocated (cashBound live carry)) (lotSize_pos minimum) sorted

/-- A fixed cash floor across a chain of forks. Each step counts only a given
    share of the source, such as the branch's own share of pledged REP. A branch
    never carries less than that. The next source must pass this test again. -/
theorem maintainFloor {floor : Nat} {cash chosen total net : Nat → Nat}
    (initial : floor ≤ cash 0)
    (transition : ∀ t, cash (t + 1) = parentShare (cash t) (chosen t) (total t) + net t)
    (sufficesAtFloor : ∀ t, floor - parentShare floor (chosen t) (total t) ≤ net t) :
    ∀ t, floor ≤ cash t := by
  intro t
  induction t with
  | zero => exact initial
  | succ t ih =>
    rw [transition]
    have le : parentShare floor (chosen t) (total t) ≤
        parentShare (cash t) (chosen t) (total t) := by
      by_cases zero : total t = 0
      · simp [parentShare, zero]
      rw [parentShare_iff (by omega)]
      exact Nat.le_trans (Nat.div_mul_le_self _ _) (Nat.mul_le_mul_right _ ih)
    have h := sufficesAtFloor t
    omega

/-! Activation can use parent cash alone. Evaluate only a specified
    subset of accounts. One address makes one election. -/
namespace Owners

structure Account (Branch : Type) where
  pledged : Nat
  election : Option Branch
  available : Option Branch → Prop
  franchise : Option Branch → Int
  residual : Option Branch → Int
  regret : Nat

def Account.total (a : Account Branch) (choice : Option Branch) :=
  a.franchise choice + a.residual choice

def AExport (a : Account Branch) (b : Branch) : Prop := a.available (some b)

def AFranchise (a : Account Branch) (b : Branch) (low high : Int) : Prop :=
  low ≤ a.franchise (some b) ∧
  ∀ c, a.available c → c ≠ some b → a.franchise c ≤ high

def ASwitchCost (a : Account Branch) (b : Branch) (cost : Int) : Prop :=
  ∀ c, a.available c → c ≠ some b → a.residual c - a.residual (some b) ≤ cost

def AOwnerResponse (a : Account Branch) : Prop :=
  a.available a.election ∧ ∀ c, a.available c → a.total c ≤ a.total a.election + a.regret

def covered (a : Account Branch) (b : Branch) : Prop :=
  AExport a b ∧ AOwnerResponse a ∧ ∃ low high cost,
    AFranchise a b low high ∧ ASwitchCost a b cost ∧ high + cost + a.regret < low

theorem elects {a : Account Branch} {b : Branch} (h : covered a b) :
    a.election = some b := by
  obtain ⟨can, resp, low, high, cost, ⟨lb, other⟩, side, gap⟩ := h
  apply Classical.byContradiction
  intro alt
  have ub := other _ resp.1 alt
  have extra := side _ resp.1 alt
  have result := resp.2 _ can
  unfold Account.total at result
  omega

def electedAmount [DecidableEq Branch] (b : Branch) (a : Account Branch) :=
  if a.election = some b then a.pledged else 0

/-- The accounting link only says chosen totals include the identified
    addresses. Their decisions follow from their outside options. -/
theorem parentFloor [DecidableEq Branch] {b : Branch} {group : List (Account Branch)}
    {cash total chosenAll chosen limit goal target : Nat} {eligible : Bool} {sale : Sale}
    (ht : 0 < total)
    (accounts : ∀ a, a ∈ group → covered a b)
    (book : (group.map (electedAmount b)).sum ≤ chosen)
    (size : goal * total ≤ cash * (group.map Account.pledged).sum) :
    goal ≤ Recovered (carried cash total chosenAll chosen limit) target eligible sale := by
  have eq : group.map (electedAmount b) = group.map Account.pledged := by
    apply List.map_congr_left
    intro a ha
    simp [electedAmount, elects (accounts a ha)]
  rw [eq] at book
  have h := (parentShare_iff ht).mpr (Nat.le_trans size (Nat.mul_le_mul_left cash book))
  exact Nat.le_trans (Nat.le_trans h (ownShare_le_carried _ _ _ _ _)) (Nat.le_add_right _ _)

end Owners

/-! Small economic countermodels with synthetic inputs. EVM reachability
    and deployed parameters require independent checks. -/
namespace Examples

def terms (minimum : Nat) : AuctionTerms := ⟨minimum, 20000⟩

def ten : Source := ⟨10, 10 * 10 ^ 9, 1, 1, 0, 10, 4000⟩

/-- Two fifths of the commitment and a fifth of the REP. Three quarters of
    the REP chose some branch. -/
def minority : Ballot := ⟨3000, 800, 4⟩

/-- The application's reliance and the other controllers' financing are
    separate coordinates in these two examples. -/
theorem truthWithoutCash :
    AResponse Network.application 0 .correct ∧ Serves Network.application true .correct ∧
      activationCash ten (terms 1) ⟨3000, 0, 0⟩ 0 (fun _ => 0) = 0 := by
  refine ⟨Network.concreteService.2.2.2.1, ?_, by decide +kernel⟩
  simp [Serves, Truthful, Network.application]

theorem cashWithoutTruth :
    Network.Strict (Network.payoff 1 0 8 .wrong) .wrong ∧
      activationCash ten (terms 1) ⟨4000, 4000, 10⟩ 0 (fun _ => 0) = 10 :=
  ⟨Network.twoConventions.2.1, by decide +kernel⟩

/-- Almost every owner chose the second branch, which leaves less than one grid
    step of REP to sell. No amount of demand can repair its rounding shortfall. -/
theorem moreSupportLessCash :
    activationCash ten (terms 1) minority 8 (fun _ => 400) = 10 ∧
    opens ten (terms 1) ⟨4000, 3999, 9⟩ = false ∧
    activationCash ten (terms 1) ⟨4000, 3999, 9⟩ 8 (fun _ => 400) = 9 := by decide +kernel

/-- The book alone sets the proceeds. Asking for less REP raises no more cash. -/
theorem demandSetsProceeds :
    activationCash ten (terms 1) minority 0 (fun _ => 2) = 2 ∧
    activationCash ten (terms 1) minority 3 (fun _ => 2) = 5 ∧
    activationCash ten (terms 1) minority 3 (fun _ => 400) = 5 := by decide +kernel

/-- When others abstain the branch carries more than its own share, up to its
    limit. Nothing carries the remaining 6 units. -/
theorem abstentionLocksCash :
    parentShare 10 800 4000 = 2 ∧ parentShare 10 800 800 = 10 ∧
    fromParent ten (terms 1) ⟨800, 800, 4⟩ = 4 := by decide +kernel

theorem oversizedLastLot :
    lotSize 11 3 2400 2 = 4 ∧ targetLots 11 3 2400 2 = 3 ∧ maximumBid 11 3 2400 2 = 800 ∧
    (let s : Sale := ⟨4, 3, 2400, 0, 3, fun _ => 800⟩
     s.gross true = 12 ∧ s.net true 11 = 11 ∧ s.sold true = 2400) := by decide +kernel

theorem impairedAgain :
    let s := { ten with cash := 8 }
    s.target = 10 ∧ activationCash s (terms 1) ⟨4000, 4000, 10⟩ 0 (fun _ => 0) = 8 := by decide +kernel

/-! The remaining examples study bidding in a hypothetical sale of two lots with
    a minimum price of 2 REP. A single bid may ask for the entire inventory of 4.
    The deployed auction has no such minimum and would cap each bid at 2. -/

def offer (lots limit : Nat) : Sale := ⟨1, 2, 4, 2, lots, fun _ => limit⟩

def profit (s : Sale) : Int := (s.sold true : Int) - s.gross true

theorem soleBidder :
    (offer 1 4).filled = 1 ∧ profit (offer 1 4) = 3 ∧
    (offer 2 2).filled = 2 ∧ profit (offer 2 2) = 2 := by decide

/-- In the one-high-bid book, inserting a new low lot wins it but displaces
    the old high order. True controls the incumbent. False is a fresh buyer. -/
def buyers : Entry.Market Bool where
  winners := [true]
  opportunity := fun _ => ⟨1, 1, 1, 99, 99, 100, True⟩
  credit := fun _ p => p
  charge := fun old => if old then profit (offer 1 4) else 0
  regret := fun _ => 0

theorem sameBidDifferentGain :
    Entry.AAccess buyers (offer 1 4) true ∧ Entry.AAccess buyers (offer 1 4) false ∧
    Entry.admissible (offer 1 4) 2 0 ∧
    (Entry.enters (offer 1 4) 2 0).filled = 1 ∧
    Entry.gain buyers (offer 1 4) 2 0 true = -2 ∧
    Entry.gain buyers (offer 1 4) 2 0 false = 1 := by
  simp only [Entry.AAccess, Entry.admissible, buyers]
  decide

/-- The optimality bound applies to arbitrary multi-order strategies. -/
theorem soleOptimum (s : Sale) (lot : s.lot = 1) (rep : s.inventory = 4) :
    profit s ≤ 3 ∧ (2 ≤ s.filled → profit s ≤ 2) := by
  have b := (filledFits s).2.2
  simp only [profit, Sale.sold, Sale.gross, ↓reduceIte, lot, Nat.mul_one]
  by_cases zero : s.filled = 0
  · simp [zero]
  · omega

/-- Same sale. Two controllers have one lot of cash each.
    A later high bid is rejected when there is already any bid. -/
inductive Order | pass | low | high
  deriving DecidableEq, Repr

open Order

def limit : Order → Nat | pass => 0 | low => 2 | high => 4

def acceptSecond (x y : Order) := if x ≠ pass ∧ y = high then pass else y

def orders (x y : Order) : Sale :=
  let v := acceptSecond x y
  let demand := (if x = pass then 0 else 1) + (if v = pass then 0 else 1)
  let first := if x = pass then limit v else if v = pass then limit x else min (limit x) (limit v)
  ⟨1, 2, 4, 2, demand, fun j => if j = 1 then first else max (limit x) (limit v)⟩

def payments (x y : Order) : Int × Int :=
  let s := orders x y
  let v := acceptSecond x y
  let secondEarlier := v ≠ pass ∧ (x = pass ∨ limit v < limit x)
  let surplus := (s.price s.filled : Int) - 1
  let paid (o : Order) (rank : Nat) := if o ≠ pass ∧ rank ≤ s.filled then surplus else 0
  (paid x (if secondEarlier then 2 else 1), paid v (if secondEarlier then 1 else 2))

def equilibrium (x y : Order) :=
  (∀ a, (payments a y).1 ≤ (payments x y).1) ∧ (∀ b, (payments x b).2 ≤ (payments x y).2)

theorem twoBuyers (x y : Order) : equilibrium x y ↔ x = low ∧ y = low := by
  constructor
  · rintro ⟨left, right⟩
    cases x <;> cases y <;> first
      | exact ⟨rfl, rfl⟩
      | exact absurd (left low) (by decide)
      | exact absurd (right low) (by decide)
  · rintro ⟨rfl, rfl⟩
    constructor <;> intro a <;> cases a <;> decide

theorem twoBuyersRepair :
    (orders low low).filled = 2 ∧ payments low low = (1, 1) := by decide

end Examples

end Statoblast.Forks
