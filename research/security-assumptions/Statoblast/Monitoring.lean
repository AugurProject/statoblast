import Statoblast.Prices

/-! A prospective alternative to checking only realized attempts. W includes
    every declared candidate-round continuation, before filtering by eventual
    use or replacement. The policy sees only O. Any private randomness used
    to select an action belongs in O. Clocks are offsets from the report. -/
namespace Statoblast.Monitoring
open Prices

structure Policy (O : Type) where
  report : O → Report
  order : O → Order
  signal : O → Nat
  observer : O → Nat
  offer : O → Nat
  prepare : O → Nat

structure Round (O : Type) where
  view : O
  benchmark : Nat
  wallet : Nat → Assets
  gas : Nat → Nat
  gasCost : Nat → Nat
  /-- Inclusion opportunity for a proposed transaction if sent on schedule
      while the same report stays live, including counterfactual sends. -/
  slot : Nat → Nat → Option Nat
  launched : Bool
  mined : Option Nat
  preempted : Bool
  replaced : Bool

variable {W O : Type}

def attempt (p : Policy O) (r : Round O) : Attempt :=
  let v := r.view
  let i := p.observer v
  ⟨p.offer v, r.wallet i, r.gas i, r.gasCost i, p.signal v, p.prepare v,
   0, r.launched, r.mined⟩

def estimate (p : Policy O) (o : O) := value (p.report o) (p.order o)

def ASensor (p : Policy O) (env : W → Round O) (noise : Nat) : Prop :=
  ∀ w, Within (p.signal (env w).view) (env w).benchmark noise

def ABalances (p : Policy O) (env : W → Round O) : Prop :=
  ∀ w, Resources (p.report (env w).view) (attempt p (env w))

def ASlot (p : Policy O) (env : W → Round O) : Prop :=
  ∀ w, let v := (env w).view
       ∃ t, (env w).slot (p.observer v) (p.offer v) = some t ∧ p.prepare v ≤ t ∧ t < period

def AReact (p : Policy O) (env : W → Round O) (alert : Nat) : Prop :=
  ∀ w, Responds (estimate p (env w).view) alert (attempt p (env w))

/-- If another order arrives first, there is no obligation to include this one.
    Preemption means a verified earlier replacement, not simply a canceled slot. -/
def ATransport (p : Policy O) (env : W → Round O) : Prop :=
  ∀ w, let r := env w
       r.launched = true → r.preempted = true ∨
         r.mined = r.slot (p.observer r.view) (p.offer r.view)

/-- The implementation owes both implications for supported transactions. -/
def Law (p : Policy O) (r : Round O) : Prop :=
  (r.preempted = true → r.replaced = true) ∧
  (Executable (p.report r.view) (attempt p r) → r.replaced = true)

theorem prospective {p : Policy O} {env : W → Round O} {noise alert : Nat}
    (signal : ASensor p env noise) (assets : ABalances p env) (reserve : ASlot p env)
    (action : AReact p env alert) (transport : ATransport p env)
    (law : ∀ w, Law p (env w)) (w : W) (last : (env w).replaced = false) :
    Within (estimate p (env w).view) (env w).benchmark (alert + noise) := by
  apply Classical.byContradiction
  intro bad
  have sent : (env w).launched = true :=
    action w (fun quiet => bad (within_add quiet (signal w)))
  have changed : (env w).replaced = true := by
    rcases transport w sent with lost | scheduled
    · exact (law w).1 lost
    obtain ⟨t, atSlot, prepared, within⟩ := reserve w
    exact (law w).2 ⟨assets w, sent, t, scheduled.trans atSlot, prepared, within⟩
  rw [last] at changed
  contradiction

/-- A conservative reservation from independent upper bounds before the
    direction of the correction is known. Does not require a fixed depth. -/
def peak (x : Nat) := max (x * 115 / 100) (x + 1)

theorem uniform_budget {r : Report} {a : Attempt} {x y z : Nat}
    (cx : r.collateral ≤ x) (cy : r.rep ≤ y) (cz : a.proposalRep ≤ z)
    (fits : x < maxAmount) (halt : r.halt ≤ maxAmount)
    (positive : 0 < a.proposalRep) (bounded : z ≤ maxAmount)
    (cash : peak x + x + fees x ≤ a.available.collateral)
    (rep : z + y + fees y ≤ a.available.rep) (gas : a.gasBillCap ≤ a.gasFunds) :
    Resources r a := by
  have nextBound : Prices.next r.collateral r.halt ≤ peak x ∧
      Prices.next r.collateral r.halt ≤ maxAmount := by
    unfold Prices.next peak
    split <;> omega
  refine ⟨nextBound.2, positive, by omega, ?_, ?_, gas⟩
  all_goals
    unfold required
    unfold fees at cash rep
    split <;> simp only [fees] <;> omega

/-- A mixed strategy with small average regret can still omit the call.
    Every miss incurs regret at least gap. All probabilities use mass total. -/
theorem miss_budget {gap misses total regret ε : Nat}
    (loss : misses * gap ≤ regret) (average : regret ≤ total * ε) :
    misses * gap ≤ total * ε := Nat.le_trans loss average

theorem occasional_misses :
    ∃ misses : Nat, misses = 1 ∧ misses * 10 ≤ 10 * 1 ∧ 0 < misses := by
  exact ⟨1, rfl, by decide, by decide⟩

/-- A quiet accurate trace may lack even a single potential inclusion slot. -/
def plan : Policy Unit :=
  ⟨fun _ => ⟨10000, 12000, 100000, 1, 2⟩, fun _ => ⟨1, 2, .sellRep, 12000⟩,
   fun _ => 10000, fun _ => 0, fun _ => 11500, fun _ => 20⟩

def quiet (_ : Unit) : Round Unit :=
  ⟨(), 10000, fun _ => ⟨30000, 30000⟩, fun _ => 2, fun _ => 2, fun _ _ => none,
   false, none, false, false⟩

theorem vacuity :
    OnDuty (plan.report ()) [attempt plan (quiet ())] (estimate plan ()) 10000 500 0 ∧
    ¬ ASlot plan quiet := by
  constructor
  · refine ⟨_, List.mem_singleton_self _, ?_, ?_, ?_, ?_, ?_⟩
    · unfold Within
      decide
    · unfold Resources
      decide
    · unfold Slack
      decide
    · intro bad
      exact False.elim (bad (by unfold Within; decide))
    · intro sent
      contradiction
  · intro reserve
    obtain ⟨_, impossible, _⟩ := reserve ()
    contradiction

/-- Under a common linear mark, an independent subsequent displacement
    exchanges the new stake for double one leg plus a nonnegative fee.
    x and y are the two legs already marked in the same units. -/
theorem replacement_loss {x y mismatch : Nat} (close : Within x y mismatch)
    (fee : Nat) (side : Bool) :
    x + y ≤ (if side then 2 * x + fee else 2 * y + fee) + mismatch := by
  unfold Within at close
  split <;> omega

/-- At x ≥ 7 the next collateral is at most 115% of x. A 1% marking
    mismatch on that new collateral costs at most 1.15% of the original. -/
theorem retained_edge {x h mismatch outflow inflow : Nat}
    (size : 7 ≤ x) (close : 100 * mismatch ≤ Prices.next x h)
    (edge : 1000 * outflow + 39 * x ≤ 1000 * inflow) :
    10000 * (outflow + mismatch) + 275 * x ≤ 10000 * inflow := by
  unfold Prices.next at close
  split at close <;> omega

/-- Identical gross return, different accuracy. Both proposals are for
    lower ratios, with enough independent funds for either. -/
theorem equal_profit :
    let r : Report := ⟨10000, 12000, 100000, 1, 2⟩
    let o : Order := ⟨1, 2, .sellRep, 12000⟩
    let profit := fun y => ((released r y).collateral : Int) + (released r y).rep -
      (required r y).collateral - (required r y).rep
    profit 11500 = 1890 ∧ profit 13000 = 1890 ∧
    Within (value { r with collateral := 11500, rep := 11500 } o) 12000 500 ∧
    ¬ Within (value { r with collateral := 11500, rep := 13000 } o) 12000 500 := by
  dsimp only
  unfold Within
  decide

end Statoblast.Monitoring
