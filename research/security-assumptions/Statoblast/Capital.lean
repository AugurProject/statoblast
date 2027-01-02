import Std

/-! Entry on a ready, unforked, cash-funded book with a valid price.
    Positive ordinary commitments only. Use representable amounts, positive
    prices and multipliers, and a required health of at least 10,000 bps.
    Only a takeover can ask for more than 10,000. -/
namespace Statoblast.Capital

def scale : Nat := 10 ^ 18
def bps : Nat := 10000
def ceilDiv (n d : Nat) := (n + d - 1) / d

theorem ceil_bound {n d k : Nat} (hd : 0 < d) :
    ceilDiv n d ≤ k ↔ n ≤ k * d := by
  unfold ceilDiv
  rw [Nat.div_le_iff_le_mul hd]
  omega

/-- Snapshot after checkpointing. Use ordinary finite spending authority
    with no intervening balance or approval changes other than the two pulls. -/
def Funded (balance allowance cash fee : Nat) : Prop :=
  cash + fee ≤ balance ∧ cash + fee ≤ allowance

theorem two_pulls (balance allowance cash fee : Nat) :
    Funded balance allowance cash fee ↔
      cash ≤ balance ∧ cash ≤ allowance ∧
      fee ≤ balance - cash ∧ fee ≤ allowance - cash := by
  unfold Funded
  omega

/-- Response to the actual batch hook, including normal return and decoding.
    No hook is required if the target has no code at delivery. -/
def AReceiver (hasCode returnsBatchSelector : Bool) : Prop :=
  hasCode = true → returnsBatchSelector = true

theorem receiver_boundary :
    AReceiver false false ∧ ¬ AReceiver true false ∧ AReceiver true true := by
  simp [AReceiver]

/-- SecurityPoolCapitalMath.requiredRepOf, in attoREP. -/
def required (c price multiplier target : Nat) :=
  ceilDiv (ceilDiv (ceilDiv (c * price) scale * multiplier) bps * target) bps

/-- SecurityPoolCapitalMath.maximumHealthyPriceOf for nonempty positions. -/
def limit (rep c multiplier : Nat) := rep * bps / multiplier * scale / c

/-- At the protocol floor the three ceilings and two floors are exact duals. -/
theorem floor_iff {c price multiplier rep : Nat} (hc : 0 < c) (hm : 0 < multiplier) :
    required c price multiplier bps ≤ rep ↔ price ≤ limit rep c multiplier := by
  have hb : 0 < bps := by decide
  unfold required limit
  rw [ceil_bound hb, Nat.mul_le_mul_right_iff hb, ceil_bound hb,
      ← Nat.le_div_iff_mul_le hm, ceil_bound (by decide : 0 < scale),
      Nat.mul_comm c, Nat.le_div_iff_mul_le hc]

theorem authorization_healthy {c ownerPrice price multiplier target rep : Nat}
    (hc : 0 < c) (hm : 0 < multiplier) (ht : bps ≤ target)
    (floorPrice : price ≤ ownerPrice) (pledged : required c ownerPrice multiplier target ≤ rep) :
    price ≤ limit rep c multiplier := by
  apply Nat.le_trans floorPrice
  apply (floor_iff hc hm).mp
  unfold required at *
  rw [ceil_bound (by decide : 0 < bps)] at pledged ⊢
  exact Nat.le_trans (Nat.mul_le_mul_left _ ht) pledged

structure Position where
  rep : Nat
  commitment : Nat
  retained : Nat

/-- Queued reductions keep their full health denominator. Evaluate purchases at
    the price buffered for a 20% fall in REP. The contract also subtracts the
    queued reductions of unhealthy positions, so with any of those this
    overstates the remaining capacity. -/
def active (price multiplier : Nat) : List Position → Nat
  | [] => 0
  | p :: ps =>
    (if price ≤ limit p.rep p.commitment multiplier then p.retained else 0)
      + active price multiplier ps

def capacity (price multiplier demand : Nat) (ps : List Position) :=
  active price multiplier ps - demand

theorem reservation_iff {price multiplier demand cash : Nat} {ps : List Position}
    (buy : 0 < cash) :
    cash ≤ capacity price multiplier demand ps ↔
      demand + cash ≤ active price multiplier ps := by
  unfold capacity
  omega

theorem needs_position {price multiplier demand cash : Nat} {ps : List Position}
    (buy : 0 < cash) (fits : cash ≤ capacity price multiplier demand ps) :
    ∃ p ∈ ps, 0 < p.retained ∧ price ≤ limit p.rep p.commitment multiplier := by
  have enough := (reservation_iff buy).mp fits
  clear fits
  induction ps with
  | nil => simp [active] at enough; omega
  | cons p ps ih =>
    rw [active] at enough
    by_cases usable : 0 < p.retained ∧ price ≤ limit p.rep p.commitment multiplier
    · exact ⟨p, by simp, usable⟩
    · have zero : (if price ≤ limit p.rep p.commitment multiplier then p.retained else 0) = 0 := by
        split <;> omega
      rw [zero, Nat.zero_add] at enough
      obtain ⟨q, member, valid⟩ := ih enough
      exact ⟨q, List.mem_cons_of_mem _ member, valid⟩

/-- Total spendable branch REP before reserving other simultaneous uses.
    Excludes balances already counted in the standing positions. -/
def ARepBudget (total other pledge : Nat) : Prop := other + pledge ≤ total

/-- One new owner, fixed commitment and terms. Other authorization guards and
    submission are separate. At purchase the position is unchanged, unqueued
    and the conservative price is no higher than its authorization price. -/
theorem new_owner_iff {c ownerPrice price multiplier target cash : Nat}
    (hc : 0 < c) (hm : 0 < multiplier) (ht : bps ≤ target)
    (floorPrice : price ≤ ownerPrice) (buy : 0 < cash)
    (ps : List Position) (total other demand : Nat) :
    (∃ pledge, ARepBudget total other pledge ∧ required c ownerPrice multiplier target ≤ pledge ∧
      cash ≤ capacity price multiplier demand (⟨pledge, c, c⟩ :: ps)) ↔
    ARepBudget total other (required c ownerPrice multiplier target) ∧
      demand + cash ≤ c + active price multiplier ps := by
  constructor
  · rintro ⟨pledge, funds, backed, fits⟩
    have healthy := authorization_healthy hc hm ht floorPrice backed
    rw [reservation_iff buy, active, if_pos healthy] at fits
    exact ⟨Nat.le_trans (Nat.add_le_add_left backed _) funds, fits⟩
  · rintro ⟨funds, fits⟩
    refine ⟨_, funds, Nat.le_refl _, ?_⟩
    rw [reservation_iff buy, active, if_pos (authorization_healthy hc hm ht floorPrice (Nat.le_refl _))]
    exact fits

/-- At U the position cannot earn or supply. L does not trigger distress.
    U and L are the configured 5% bounds at a report of scale. -/
theorem between_prices :
    20 * scale / 21 ≤ limit 21 20 10500 ∧
    limit 21 20 10500 < ceilDiv (20 * scale) 19 ∧
    active (ceilDiv (20 * scale) 19) 10500 [⟨21, 20, 20⟩] = 0 := by decide

theorem reserved_exit :
    active scale 10500 [⟨21, 20, 20⟩] = 20 ∧
    capacity scale 10500 12 [⟨21, 20, 12⟩] = 0 := by decide

theorem competing_uses :
    required 20 scale 10500 bps = 21 ∧
    ARepBudget 30 0 21 ∧ ARepBudget 30 0 10 ∧ ¬ ARepBudget 30 10 21 := by
  unfold ARepBudget
  decide

/-- Even if the source's entire principal is paid as a reward, the new
    receiver still needs at least four of its own attoREP for a full transfer.
    Only the receiver backing inequality is modeled here. -/
theorem takeover_shortfall :
    limit 20 20 10500 < 20 * scale / 21 ∧
    required 20 (ceilDiv (20 * scale) 19) 10500 bps = 24 ∧
    ∀ reward own : Nat, reward ≤ 20 → own + reward ≥ 24 → 4 ≤ own := by
  exact ⟨by decide, by decide, by omega⟩

/-- An income credit uses full healthy weight, including queued exits.
    Unassigned cash is quarantined for burning. -/
def assigned (income healthy total : Nat) := income * healthy / total

theorem fee_rounding : assigned 1 20 40 = 0 ∧ assigned 2 20 40 = 1 := by decide

/-- Two feasible actions per side, simultaneous commitments to act or abstain.
    Expected utility differences against abstention, conditional on the other
    side's action. Acting costs can differ on a failed and a successful path. -/
structure Payoff where
  alone : Int
  together : Int

def gain (v : Payoff) (other : Bool) := if other then v.together else v.alone

def AResponse (v : Payoff) (ε : Nat) (act other : Bool) : Prop :=
  if act then 0 ≤ gain v other + ε else gain v other ≤ ε

/-- An independent outside benefit can make provision worthwhile even if
    nobody buys. This sufficient condition requires no trader response model. -/
def AMargin (v : Payoff) (ε : Nat) : Prop := ε < v.alone ∧ ε < v.together

theorem supplies_iff (v : Payoff) (ε : Nat) :
    (∀ act other, AResponse v ε act other → act = true) ↔ AMargin v ε := by
  constructor
  · intro always
    have a := always false false
    have b := always false true
    simp [AResponse, gain] at a b
    exact ⟨a, b⟩
  · intro margin act other response
    cases act <;> cases other <;> simp [AResponse, gain, AMargin] at * <;> omega

def Nash (owner buyer : Payoff) (offer order : Bool) :=
  AResponse owner 0 offer order ∧ AResponse buyer 0 order offer

/-- Both active is Pareto superior, yet neither party wants to go first
    unilaterally in the empty profile. -/
theorem coordination :
    Nash ⟨-2, 3⟩ ⟨-1, 4⟩ true true ∧ Nash ⟨-2, 3⟩ ⟨-1, 4⟩ false false := by
  simp [Nash, AResponse, gain]

end Statoblast.Capital
