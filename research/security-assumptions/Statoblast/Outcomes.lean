import Std

/-! Local reporting on an ordinary, uninterrupted ledger. Balances are nominal
attoREP. Clock arguments measure seconds of pool time since the opening report.
The propositions about preferences below apply to the stated games only. -/

namespace Statoblast.Outcomes

inductive Outcome where
  | invalid | yes | no
  deriving DecidableEq, Repr

open Outcome

abbrev Book := Outcome → Nat

def empty : Book := fun _ => 0

def rival (b : Book) : Outcome → Nat
  | invalid => max (b yes) (b no)
  | yes => max (b invalid) (b no)
  | no => max (b invalid) (b yes)

def median (b : Book) :=
  max (min (b invalid) (b yes)) (min (max (b invalid) (b yes)) (b no))

def Leads (b : Book) (i : Outcome) : Prop := rival b i < b i

theorem leads_iff {b : Book} {i : Outcome} :
    Leads b i ↔ ∀ j, j ≠ i → b j < b i := by
  cases i <;> simp [Leads, rival, Nat.max_lt] <;> constructor
  all_goals
    first
    | rintro ⟨hl, hr⟩ j h; cases j <;> simp_all
    | intro h; exact ⟨h _ (by decide), h _ (by decide)⟩

theorem median_at_leader {b : Book} {i : Outcome} (hi : Leads b i) :
    median b = rival b i := by
  cases i <;> simp [Leads, rival, median] at * <;> omega

theorem two_at_threshold (b : Book) (t : Nat) :
    t ≤ median b ↔
      (t ≤ b invalid ∧ t ≤ b yes) ∨ (t ≤ b invalid ∧ t ≤ b no) ∨
      (t ≤ b yes ∧ t ≤ b no) := by
  unfold median
  omega

structure Rules where
  bond : Nat
  cap : Nat
  deriving Repr

def WellSized (r : Rules) : Prop := 0 < r.bond ∧ r.bond < r.cap

structure Report where
  side : Outcome
  offer : Nat
  deriving Repr

def clipped (r : Rules) (b : Book) (a : Report) :=
  min a.offer (r.cap - b a.side)

def accepted (r : Rules) (b : Book) (a : Report) :=
  let d := clipped r b a
  if b a.side + d = rival b a.side ∧ rival b a.side < r.cap then d - 1 else d

def post (r : Rules) (b : Book) (a : Report) : Book :=
  fun i => if i = a.side then b i + accepted r b a else b i

/-- This projection omits availability, timing and custody checks. It is an
overapproximation for proving invariants, not a way to infer executability. -/
def Allowed (r : Rules) (b : Book) (a : Report) : Prop :=
  median b < r.cap ∧ r.bond ≤ a.offer ∧ 0 < accepted r b a

inductive Reach (r : Rules) : Book → Prop where
  | first (a) : Allowed r empty a → Reach r (post r empty a)
  | next {b} : Reach r b → ∀ a, Allowed r b a → Reach r (post r b a)

def Bounded (r : Rules) (b : Book) : Prop := ∀ i, b i ≤ r.cap

theorem post_grows (r : Rules) (b : Book) (a : Report) (i : Outcome) :
    b i ≤ post r b a i := by
  simp [post]
  split <;> omega

theorem post_bounded {r : Rules} {b : Book} (hb : Bounded r b) (a : Report) :
    Bounded r (post r b a) := by
  intro i
  specialize hb i
  by_cases h : i = a.side
  · subst i
    simp [post, accepted, clipped]
    split <;> omega
  · simpa [post, h] using hb

theorem rival_post (r : Rules) (b : Book) (a : Report) :
    rival (post r b a) a.side = rival b a.side := by
  cases a with
  | mk side offer => cases side <;> simp [rival, post]

private theorem post_classified {r : Rules} {b : Book} {a : Report}
    (h : Allowed r b a) (prev : b = empty ∨ ∃ i, Leads b i) :
    r.cap ≤ median (post r b a) ∨ ∃ i, Leads (post r b a) i := by
  have rivals := rival_post r b a
  have atSide : post r b a a.side = b a.side + accepted r b a := by simp [post]
  have hp := h.2.2
  by_cases win : rival b a.side < post r b a a.side
  · exact .inr ⟨a.side, by unfold Leads; rw [rivals]; exact win⟩
  by_cases tie : rival b a.side = post r b a a.side
  · have full : r.cap ≤ rival b a.side := by
      unfold accepted at hp atSide
      simp only at hp atSide
      split at hp <;> split at atSide <;> omega
    left
    rw [← rivals] at tie full
    generalize post r b a = c at *
    generalize a.side = s at *
    cases s <;> simp [rival, median] at * <;> omega
  right
  rcases prev with rfl | ⟨i, hi⟩
  · have zero : rival empty a.side = 0 := by cases a.side <;> simp [rival, empty]
    omega
  have remain : post r b a a.side < rival b a.side := by omega
  have top : rival b a.side ≤ b i := by
    have ub (j : Outcome) : b j ≤ b i := by
      by_cases hj : j = i
      · exact Nat.le_of_eq (congrArg b hj)
      exact Nat.le_of_lt (leads_iff.mp hi j hj)
    cases a.side <;> simp [rival, Nat.max_le, ub]
  refine ⟨i, leads_iff.mpr ?_⟩
  intro j hj
  apply Nat.lt_of_lt_of_le _ (post_grows r b a i)
  by_cases changed : j = a.side
  · subst j; omega
  simpa [post, changed] using leads_iff.mp hi j hj

/-- After any nonempty accepted trace, including ones with strategic or
irrational participants, an open book has a unique strict leader. -/
theorem classified {r : Rules} {b : Book} (h : Reach r b) :
    Bounded r b ∧ (r.cap ≤ median b ∨ ∃ i, Leads b i) := by
  induction h with
  | first a ha =>
    exact ⟨post_bounded (fun _ => Nat.zero_le _) _, post_classified ha (.inl rfl)⟩
  | next _ a ha ih =>
    exact ⟨post_bounded ih.1 _, post_classified ha (.inr (ih.2.resolve_left
      (Nat.not_le.mpr ha.1)))⟩

/-- Offer size needed to take a lead. Validity of a transaction is separate. -/
theorem flip_iff {r : Rules} {b : Book} (hb : Bounded r b) (a : Report) :
    Leads (post r b a) a.side ↔
      rival b a.side < r.cap ∧ rival b a.side < b a.side + a.offer := by
  specialize hb a.side
  unfold Leads
  rw [rival_post]
  simp [post, accepted, clipped]
  split <;> omega

theorem median_after_flip {r : Rules} {b : Book} {a : Report}
    (h : Leads (post r b a) a.side) :
    median (post r b a) = rival b a.side := by
  rw [median_at_leader h, rival_post]

/-- Least wallet balance required for a single strict takeover when not ahead.
Request at least the bond even if clipping charges less. -/
def takeCost (r : Rules) (b : Book) (i : Outcome) :=
  min (max r.bond (rival b i + 1 - b i)) (r.cap - b i)

theorem takeover_iff {r : Rules} {b : Book} {i : Outcome} {wallet : Nat}
    (hb : Bounded r b) (openBook : median b < r.cap) (behind : b i ≤ rival b i) :
    (∃ n, Allowed r b ⟨i, n⟩ ∧ accepted r b ⟨i, n⟩ ≤ wallet ∧
        Leads (post r b ⟨i, n⟩) i) ↔
    rival b i < r.cap ∧ takeCost r b i ≤ wallet := by
  simp only [Allowed, flip_iff hb (Report.mk i _), takeCost, accepted, clipped]
  constructor
  · rintro ⟨n, ⟨_, hn, _⟩, hw, hf⟩
    split at hw <;> omega
  · intro h
    refine ⟨max r.bond (rival b i + 1 - b i), ?_⟩
    split <;> omega

/-- Only the integer forward curve in the interior is an input. An application
must supply the contract's rounded values for the same bond and threshold. -/
abbrev Interior := Nat → Nat

def delay := 3 * 86400
def duration := 49 * 86400

def required (r : Rules) (curve : Interior) (elapsed : Nat) :=
  if elapsed ≤ delay then 0
  else if duration ≤ elapsed - delay then r.cap
  else curve (elapsed - delay)

/-- Solidity binary search, bounded by ceil(log₂(49 days in seconds)). -/
def crossing (curve : Interior) (target : Nat) : Nat → Nat → Nat → Nat
  | 0, _, u => u
  | fuel + 1, l, u =>
    if u - l ≤ 1 then u else
      let m := (l + u) / 2
      if curve m < target then crossing curve target fuel m u
      else crossing curve target fuel l m

private theorem crossing_bound (curve : Interior) (target fuel l u : Nat) (h : l ≤ u) :
    crossing curve target fuel l u ≤ u := by
  induction fuel generalizing l u with
  | zero => simp [crossing]
  | succ n ih =>
    simp only [crossing]
    split
    · exact Nat.le_refl _
    · split
      · exact ih _ _ (by omega)
      · exact Nat.le_trans (ih _ _ (by omega)) (by omega : (l + u) / 2 ≤ u)

/-- 23 steps suffice even when the interval is always rounded up. -/
theorem search_fuel : duration ≤ 2 ^ 23 := by decide

private theorem crossing_bracket (curve : Interior) (target fuel l u : Nat)
    (ord : l < u) (width : u - l ≤ 2 ^ fuel)
    (lo : curve l < target) (hi : target ≤ curve u) :
    let k := crossing curve target fuel l u
    0 < k ∧ k ≤ u ∧ curve (k - 1) < target ∧ target ≤ curve k := by
  induction fuel generalizing l u with
  | zero =>
    simp only [crossing, Nat.pow_zero] at *
    rw [show u - 1 = l by omega]
    omega
  | succ n ih =>
    rw [Nat.pow_succ] at width
    simp only [crossing]
    split
    · rw [show u - 1 = l by omega]
      omega
    split
    · exact ih _ _ (by omega) (by omega) (by assumption) hi
    · have h := ih l ((l + u) / 2) (by omega) (by omega) lo (by omega)
      simp only at h
      omega

def RegularCurve (r : Rules) (curve : Interior) : Prop :=
  curve 0 = r.bond ∧ curve duration = r.cap ∧
  ∀ i j, i ≤ j → j ≤ duration → curve i ≤ curve j

def deadline (r : Rules) (curve : Interior) (m : Nat) :=
  delay + (if m < r.bond then 0 else if r.cap ≤ m then duration
    else crossing curve (m + 1) 23 0 duration - 1)

theorem before_horizon {r : Rules} {m : Nat} (curve : Interior) (hm : m < r.cap) :
    deadline r curve m < delay + duration := by
  unfold deadline
  have hc := crossing_bound curve (m + 1) 23 0 duration (Nat.zero_le _)
  have hd : 0 < duration := by decide
  split
  · omega
  split <;> omega

inductive Result where
  | pending
  | needsFork
  | won (side : Outcome)
  deriving Repr, DecidableEq

open Result

def leader (b : Book) : Result :=
  if rival b invalid < b invalid then won invalid
  else if rival b yes < b yes then won yes
  else if rival b no < b no then won no
  else pending

/-- Applied only to nonempty accepted ordinary books. `needsFork` describes
eligibility for an own-question fork, not fork execution or a final answer. -/
def read (r : Rules) (curve : Interior) (elapsed : Nat) (b : Book) : Result :=
  if r.cap ≤ median b then needsFork
  else if elapsed ≤ deadline r curve (median b) ∨ required r curve elapsed ≤ median b
    then pending else leader b

theorem leader_of_leads {b : Book} {i : Outcome} (hi : Leads b i) : leader b = won i := by
  cases i <;> simp only [leader, Leads, rival] at * <;> repeat' first | rfl | omega | split

theorem read_after_horizon {r : Rules} {b : Book} {t : Nat}
    (curve : Interior) (ht : delay + duration ≤ t) (hm : median b < r.cap) :
    read r curve t b = leader b := by
  have hd : 0 < duration := by decide
  have hc := before_horizon curve hm
  simp [read, required, show ¬t ≤ delay by omega, show duration ≤ t - delay by omega,
    show ¬t ≤ deadline r curve (median b) by omega, Nat.not_le.mpr hm]

theorem local_progress {r : Rules} {b : Book} {t : Nat}
    (curve : Interior) (h : Reach r b) (ht : delay + duration ≤ t) :
    read r curve t b = needsFork ∨ ∃ i, read r curve t b = won i := by
  by_cases full : r.cap ≤ median b
  · exact .inl (by simp [read, full])
  rcases (classified h).2.resolve_left full with ⟨i, hi⟩
  rw [read_after_horizon curve ht (by omega), leader_of_leads hi]
  exact .inr ⟨i, rfl⟩

/-- Under the shape condition, the cached last-open second and the direct
forward quote agree, including plateaus and the activation boundary. -/
theorem deadline_iff {r : Rules} {curve : Interior} {m t : Nat}
    (hc : RegularCurve r curve) (hm : m < r.cap) :
    t ≤ deadline r curve m ↔ required r curve t ≤ m := by
  rcases hc with ⟨hb, ht, mono⟩
  have hd := before_horizon curve hm
  by_cases early : t ≤ delay
  · simp [required, early, deadline]
    omega
  by_cases late : duration ≤ t - delay
  · simp [required, early, late]
    omega
  simp only [required, early, late, if_false]
  by_cases small : m < r.bond
  · have := mono 0 (t - delay) (by omega) (by omega)
    simp [deadline, small]
    omega
  have hk := crossing_bracket curve (m + 1) 23 0 duration (by decide)
    search_fuel (by omega) (by omega)
  simp only at hk
  simp only [deadline, small, Nat.not_le.mpr hm, if_false]
  let k := crossing curve (m + 1) 23 0 duration
  by_cases before : t - delay < k
  · have := mono (t - delay) (k - 1) (by omega) (by omega)
    dsimp [k] at this
    omega
  have := mono k (t - delay) (by omega) (by omega)
  dsimp [k] at this
  omega

/-! Examples of clock boundaries. -/

namespace Boundary

/-- 5,242,880 REP unchanged between registration and opening, divisor 20.
The cap-to-bond ratio is 2^17, so the scaled logarithm has no series tail. -/
def rules : Rules := ⟨10^18, 131072 * 10^18⟩

private def extraTerms (rem : Nat) : Nat → Nat → Nat → Nat
  | 0, _, _ => 0
  | n+1, k, previous =>
    let term := (previous * rem) / (k * 1000000)
    if term = 0 then 0 else term + extraTerms rem n (k + 1) term

private theorem divide_mono {a b k : Nat} (h : a ≤ b) : a / k ≤ b / k := by
  by_cases zero : k = 0
  · simp [zero]
  · exact (Nat.le_div_iff_mul_le (by omega : 0 < k)).mpr (Nat.le_trans (Nat.div_mul_le_self a k) h)

/-- The nonzero tail is monotone in both the remainder and its initial term.
Early termination preserves the bound because all later terms would be zero. -/
private theorem tail_mono {a b : Nat} (hab : a ≤ b) (n k u v : Nat) (huv : u ≤ v) :
    extraTerms a n k u ≤ extraTerms b n k v := by
  induction n generalizing k u v with
  | zero => exact Nat.le_refl _
  | succ n ih =>
    have step := divide_mono (k := k * 1000000) (Nat.mul_le_mul huv hab)
    simp only [extraTerms]
    split
    · exact Nat.zero_le _
    · split
      · exact False.elim (by rename_i ne eq; exact ne (Nat.eq_zero_of_le_zero (eq ▸ step)))
      · exact Nat.add_le_add step (ih _ _ _ step)

def significand (x : Nat) := 1000000 + x + extraTerms x 14 2 x

theorem significand_mono {a b : Nat} (h : a ≤ b) : significand a ≤ significand b :=
  Nat.add_le_add (Nat.add_le_add_left h _) (tail_mono h 14 2 _ _ h)

theorem one_octave (x : Nat) :
    1000000 ≤ significand (x % 693147) ∧ significand (x % 693147) ≤ 2000000 := by
  have large := significand_mono (a := 0) (b := x % 693147) (Nat.zero_le _)
  have small := significand_mono (a := x % 693147) (b := 693146)
    (Nat.le_of_lt_succ (Nat.mod_lt x (by decide)))
  exact ⟨Nat.le_trans (by decide) large, Nat.le_trans small (by decide)⟩

def scaledExp (x : Nat) := significand (x % 693147) * 2 ^ (x / 693147)

/-- Within one binary interval use tail monotonicity. Across the boundary
the next power of two absorbs even the largest possible old significand. -/
theorem scaled_mono {a b : Nat} (h : a ≤ b) : scaledExp a ≤ scaledExp b := by
  unfold scaledExp
  have order := divide_mono (k := 693147) h
  rcases Nat.eq_or_lt_of_le order with eq | lt
  · have m : a % 693147 ≤ b % 693147 := by
      have ha := Nat.mod_add_div a 693147
      have hb := Nat.mod_add_div b 693147
      omega
    rw [eq]
    exact Nat.mul_le_mul_right _ (significand_mono m)
  · calc
      _ ≤ 2000000 * 2 ^ (a / 693147) := Nat.mul_le_mul_right _ (one_octave a).2
      _ = 1000000 * 2 ^ (a / 693147 + 1) := by
        rw [Nat.pow_succ, Nat.mul_comm _ 2, ← Nat.mul_assoc]
      _ ≤ _ := Nat.mul_le_mul (one_octave b).1 (Nat.pow_le_pow_right (by decide) lt)

/-- The cached logarithm is fixed for the game. Its numerical accuracy
affects the slope but plays no role in monotonicity. -/
def rounded (r : Rules) (log t : Nat) : Nat :=
  if t = 0 then r.bond
  else if t ≥ duration then r.cap
  else min r.cap (r.bond * scaledExp (log * t / duration) / 1000000)

private theorem interior_mono (r : Rules) (log : Nat) {i j : Nat} (h : i ≤ j) :
    r.bond * scaledExp (log * i / duration) / 1000000 ≤
      r.bond * scaledExp (log * j / duration) / 1000000 :=
  divide_mono (Nat.mul_le_mul_left _
    (scaled_mono (divide_mono (Nat.mul_le_mul_left _ h))))

theorem rounded_regular {r : Rules} (h : r.bond ≤ r.cap) (log : Nat) :
    RegularCurve r (rounded r log) := by
  refine ⟨by simp [rounded], by simp [rounded, show duration ≠ 0 by decide], ?_⟩
  intro i j le _
  have ordered := interior_mono r log le
  have first := interior_mono r log (Nat.zero_le j)
  simp only [Nat.mul_zero, Nat.zero_div, show scaledExp 0 = 1000000 by decide,
    Nat.mul_div_cancel _ (by decide : 0 < 1000000)] at first
  unfold rounded
  split <;> split <;> repeat' first | omega | split

theorem exact_deadline {r : Rules} (h : r.bond ≤ r.cap) (log : Nat)
    {m t : Nat} (hm : m < r.cap) :
    t ≤ deadline r (rounded r log) m ↔ required r (rounded r log) t ≤ m :=
  deadline_iff (rounded_regular h log) hm

def curve := rounded rules (17 * 693147)

def opening := post rules empty ⟨yes, rules.bond⟩
def change := post rules opening ⟨no, rules.bond + 1⟩

theorem no_extra_second :
    Allowed rules empty ⟨yes, rules.bond⟩ ∧
    Allowed rules opening ⟨no, rules.bond + 1⟩ ∧
    accepted rules opening ⟨no, rules.bond⟩ = rules.bond - 1 ∧
    deadline rules curve (median opening) = delay ∧
    deadline rules curve (median change) = delay ∧
    read rules curve delay opening = pending ∧
    read rules curve (delay + 1) change = won no := by
  unfold Allowed
  decide

end Boundary

/-! Market positions and reporter incentives. -/

def rewardPool (m : Nat) := m * 3 / 5

def rewardCap (m : Nat) := m + m / 2

def cumulativeReward (m total stop : Nat) :=
  let eligible := min total (rewardCap m)
  if eligible = 0 then 0 else min stop (rewardCap m) * rewardPool m / eligible

/-- Ordinary-game reward only, excluding the principal returned to winners.
Coordinates are cumulative positions on the winning side. -/
def ordinaryReward (m total start stop : Nat) :=
  cumulativeReward m total stop - cumulativeReward m total start

theorem sole_reward {m total : Nat} (h : 0 < total) :
    ordinaryReward m total 0 total = rewardPool m := by
  by_cases hm : m = 0
  · simp [hm, ordinaryReward, cumulativeReward, rewardPool, rewardCap]
  have pos : 0 < min total (rewardCap m) := by unfold rewardCap; omega
  simp [ordinaryReward, cumulativeReward, Nat.ne_of_gt pos, Nat.mul_div_cancel_left _ pos]

theorem beyond_cap {m total start stop : Nat}
    (h : rewardCap m ≤ start) (hs : start ≤ stop) :
    ordinaryReward m total start stop = 0 := by
  simp [ordinaryReward, cumulativeReward, Nat.min_eq_right h,
    Nat.min_eq_right (Nat.le_trans h hs)]

namespace Duel

/-- One opportunity for each of two distinct players. The first mover posts
x or waits. The second observes the result, posts x+1 or waits. -/
abbrev Move := Option Outcome

def settle (q p : Move) : Move :=
  match p with
  | none => q
  | some i => some i

def after (r : Rules) (x : Nat) (b : Book) : Move → Book
  | none => b
  | some j => post r b ⟨j, x⟩

def book (r : Rules) (x : Nat) (q p : Move) :=
  after r (x + 1) (after r x empty q) p

def overturned (q p : Move) : Prop :=
  q ≠ none ∧ p ≠ none ∧ q ≠ p

instance (q p : Move) : Decidable (overturned q p) := by
  unfold overturned
  infer_instance

def Sizes (r : Rules) (x : Nat) := 0 < r.bond ∧ r.bond ≤ x ∧ x < r.cap

private theorem first_book {r : Rules} {x : Nat} (h : Sizes r x) (j i : Outcome) :
    after r x empty (some j) i = if i = j then x else 0 := by
  unfold Sizes at h
  have hr : rival empty j = 0 := by cases j <;> simp [rival, empty]
  simp [after, post, accepted, clipped, hr, empty, Nat.min_eq_left (by omega : x ≤ r.cap),
    show x ≠ 0 by omega]

/-- Every second move has room, even on the first mover's side. -/
theorem reply_allowed {r : Rules} {x : Nat} (h : Sizes r x) (q : Move) (j : Outcome) :
    Allowed r (after r x empty q) ⟨j, x + 1⟩ := by
  have bounds (i) : after r x empty q i ≤ x := by
    cases q
    · simp [after, empty]
    rw [first_book h]; split <;> omega
  unfold Sizes at h
  have hm : median (after r x empty q) ≤ x := by
    have := bounds invalid
    have := bounds yes
    have := bounds no
    unfold median; omega
  have hr : rival (after r x empty q) j ≤ x := by
    cases j <;> simp [rival, Nat.max_le, bounds]
  have := bounds j
  simp only [Allowed, accepted, clipped]
  split <;> omega

theorem first_allowed {r : Rules} {x : Nat} (h : Sizes r x) (j : Outcome) :
    Allowed r empty ⟨j, x⟩ := by
  unfold Sizes at h
  cases j <;> simp [Allowed, accepted, clipped, empty, rival, median] <;> split <;> omega

private theorem first_rival {r : Rules} {x : Nat} (h : Sizes r x) (q : Move) (j : Outcome) :
    rival (after r x empty q) j = if overturned q (some j) then x else 0 := by
  cases q with
  | none => cases j <;> simp [after, rival, empty, overturned]
  | some i => cases j <;> cases i <;> simp [rival, first_book h, overturned]

theorem duel_book {r : Rules} {x : Nat} {q p : Move} {i : Outcome}
    (h : Sizes r x) (s : settle q p = some i) :
    Reach r (book r x q p) ∧ Leads (book r x q p) i ∧
    median (book r x q p) = (if overturned q p then x else 0) := by
  have cap := h.2.2
  cases p with
  | none =>
    simp [settle] at s
    subst q
    have lead : Leads (after r x empty (some i)) i := by
      unfold Leads
      rw [first_rival h, first_book h]
      have hp := h.1
      have hb := h.2.1
      simp [overturned]; omega
    exact ⟨.first _ (first_allowed h i), lead,
      by change median (after r x empty (some i)) = _; rw [median_at_leader lead, first_rival h]; simp [overturned]⟩
  | some j =>
    simp [settle] at s
    subst j
    have reach : Reach r (book r x q (some i)) := by
      have a := reply_allowed h q i
      cases q with
      | none => exact .first _ a
      | some j => exact .next (.first _ (first_allowed h j)) _ a
    have hb : Bounded r (after r x empty q) := by
      intro k
      cases q
      · simp [after, empty]
      rw [first_book h]; split <;> omega
    have lead : Leads (book r x q (some i)) i := by
      apply (flip_iff hb ⟨i, x + 1⟩).mpr
      simp only [first_rival h]
      split <;> omega
    exact ⟨reach, lead, (median_at_leader lead).trans
      ((rival_post r (after r x empty q) ⟨i, x + 1⟩).trans (first_rival h q i))⟩

theorem duel_result {r : Rules} {x : Nat} {q p : Move} {i : Outcome} {t : Nat}
    (curve : Interior) (ht : delay + duration ≤ t)
    (h : Sizes r x) (s : settle q p = some i) :
    read r curve t (book r x q p) = won i := by
  obtain ⟨_, lead, med⟩ := duel_book h s
  have hm : median (book r x q p) < r.cap := by
    have := h.2.2
    rw [med]; split <;> omega
  rw [read_after_horizon curve ht hm, leader_of_leads lead]

/-- Values are increments relative to an unresolved market, in a common
integer numeraire. The second player pays the same all-in fee on all reports. -/
structure Economy where
  x : Nat
  unit : Nat
  opener : Outcome → Int
  responder : Outcome → Int
  firstFee : Int
  fee : Int

def bonus (g : Economy) : Int := (rewardPool g.x * g.unit : Nat)

def loss (g : Economy) : Int := (g.x * g.unit : Nat)

def amount (v : Outcome → Int) : Move → Int
  | none => 0
  | some i => v i

def secondPay (g : Economy) (q p : Move) :=
  amount g.responder (settle q p) - (if p = none then 0 else g.fee) +
    if overturned q p then bonus g else 0

def firstPay (g : Economy) (q p : Move) :=
  amount g.opener (settle q p) - (if q = none then 0 else g.firstFee) -
    if overturned q p then loss g else 0

def Best (g : Economy) (q p : Move) : Prop :=
  ∀ a, secondPay g q a ≤ secondPay g q p

def SubgamePerfect (g : Economy) (q : Move) (reply : Move → Move) : Prop :=
  (∀ h, Best g h (reply h)) ∧ ∀ a, firstPay g a (reply a) ≤ firstPay g q (reply q)

def EntryValue (g : Economy) (truth : Outcome) : Prop :=
  g.fee < g.responder truth

/-- Two strict inequalities are equivalent to a gap above |bonus - fee|. -/
def ExposureGap (g : Economy) (truth : Outcome) : Prop :=
  ∀ i, i ≠ truth →
    g.responder i + bonus g - g.fee < g.responder truth ∧
    g.responder i < g.responder truth + bonus g - g.fee

def answer (truth : Outcome) (q : Move) : Move :=
  if q = some truth then none else some truth

def StrictResponse (g : Economy) (truth : Outcome) : Prop :=
  ∀ q p, p ≠ answer truth q → secondPay g q p < secondPay g q (answer truth q)

theorem strict_iff (g : Economy) (t : Outcome) :
    StrictResponse g t ↔ 0 < g.fee ∧ EntryValue g t ∧ ExposureGap g t := by
  constructor
  · intro hs
    have hc := hs (some t) (some t) (by simp [answer])
    have he := hs none none (by simp [answer])
    simp [answer, secondPay, amount, settle, overturned] at hc he
    refine ⟨by omega, by unfold EntryValue; omega, ?_⟩
    intro i hi
    have ha := hs (some t) (some i) (by simp [answer])
    have hb := hs (some i) none (by simp [answer, hi])
    simp [answer, secondPay, amount, settle, overturned, hi, Ne.symm hi] at ha hb
    omega
  · rintro ⟨hc, he, gap⟩ q p hp
    have top (i : Outcome) (hi : i ≠ t) : g.responder i < g.responder t := by
      have := gap i hi; omega
    unfold EntryValue at he
    cases q with
    | none =>
      cases p with
      | none => simp [answer, secondPay, amount, settle, overturned]; omega
      | some j =>
        simp [answer] at hp
        have := top j hp
        simp [answer, secondPay, amount, settle, overturned]; omega
    | some i =>
      by_cases hi : i = t
      · subst i
        cases p with
        | none => simp [answer] at hp
        | some j =>
          by_cases hj : j = t
          · subst j
            simp [answer, secondPay, amount, settle, overturned]; omega
          have := gap j hj
          simp [answer, secondPay, amount, settle, overturned, Ne.symm hj]; omega
      have := gap i hi
      cases p with
      | none =>
        simp [answer, secondPay, amount, settle, overturned, hi]; omega
      | some j =>
        simp [answer, hi] at hp
        have := top j hp
        simp [answer, secondPay, amount, settle, overturned, hi]
        have nonneg : 0 ≤ bonus g := Int.ofNat_nonneg _
        split <;> omega

private def prefer (v : Move → Int) (a b : Move) :=
  if v a ≤ v b then b else a

private theorem prefer_bound (v : Move → Int) (a b : Move) :
    v a ≤ v (prefer v a b) ∧ v b ≤ v (prefer v a b) := by
  unfold prefer; split <;> omega

theorem best_exists (g : Economy) (q : Move) : ∃ p, Best g q p := by
  let v := secondPay g q
  let a := prefer v none (some invalid)
  let b := prefer v (some yes) (some no)
  have left : v none ≤ v a ∧ v (some invalid) ≤ v a := prefer_bound _ _ _
  have right : v (some yes) ≤ v b ∧ v (some no) ≤ v b := prefer_bound _ _ _
  have both := prefer_bound v a b
  refine ⟨prefer v a b, ?_⟩
  intro p
  change v p ≤ v (prefer v a b)
  cases p with
  | none => omega
  | some i => cases i <;> omega

theorem best_is_answer {g : Economy} {t : Outcome} {q p : Move}
    (hs : StrictResponse g t) (h : Best g q p) : p = answer t q := by
  by_cases hp : p = answer t q
  · exact hp
  have := hs q p hp
  specialize h (answer t q)
  omega

theorem settled_answer (t : Outcome) (q : Move) : settle q (answer t q) = some t := by
  unfold answer; split
  · subst q; rfl
  · rfl

/-- Sharp for truth at all four responder histories. Some histories can be
off the equilibrium path for a particular first player's preferences. -/
theorem all_replies_iff {g : Economy} {t : Outcome} (fee : 0 < g.fee) :
    (∀ q p, Best g q p → settle q p = some t) ↔ EntryValue g t ∧ ExposureGap g t := by
  constructor
  · intro every
    have canonical (q p : Move) (hp : Best g q p) : p = answer t q := by
      have ok := every q p hp
      cases p with
      | none =>
        have : q = some t := ok
        simp [answer, this]
      | some i =>
        simp [settle] at ok
        subst i
        by_cases h : q = some t
        · subst q
          specialize hp none
          simp [secondPay, amount, settle, overturned] at hp
          omega
        simp [answer, h]
    apply And.right ((strict_iff g t).mp ?_)
    intro q p hp
    obtain ⟨best, hb⟩ := best_exists g q
    rw [canonical q best hb] at hb
    apply Decidable.byContradiction
    intro notLess
    apply hp
    apply canonical
    intro a
    specialize hb a
    omega
  · intro h q p hp
    rw [best_is_answer ((strict_iff g t).mpr ⟨fee, h⟩) hp, settled_answer]

/-- Endogenous opening and correction. The first mover free-rides on the
second when the latter strictly prefers to open and to correct. -/
theorem equilibrium_iff {g : Economy} {t : Outcome} {q : Move} {reply : Move → Move}
    (first : 0 < g.firstFee) (second : 0 < g.fee)
    (entry : EntryValue g t) (gap : ExposureGap g t) :
    SubgamePerfect g q reply ↔ q = none ∧ reply = answer t := by
  have hs := (strict_iff g t).mpr ⟨second, entry, gap⟩
  have noLoss : 0 ≤ loss g := Int.ofNat_nonneg _
  constructor
  · rintro ⟨hb, ha⟩
    have he : reply = answer t := funext fun h => best_is_answer hs (hb h)
    subst reply
    refine ⟨?_, rfl⟩
    cases q with
    | none => rfl
    | some i =>
      specialize ha none
      simp only [firstPay, settled_answer] at ha
      simp [overturned] at ha
      split at ha <;> omega
  · rintro ⟨rfl, rfl⟩
    constructor
    · intro h a
      by_cases eq : a = answer t h
      · rw [eq]; exact Int.le_refl _
      exact Int.le_of_lt (hs h a eq)
    intro a
    cases a with
    | none => exact Int.le_refl _
    | some i =>
      simp only [firstPay, settled_answer]
      simp [overturned]
      split <;> omega

theorem equilibrium_closes {r : Rules} {g : Economy} {truth : Outcome} {elapsed : Nat}
    (curve : Interior) (sizes : Sizes r g.x) (clock : delay + duration ≤ elapsed)
    (first : 0 < g.firstFee) (second : 0 < g.fee)
    (entry : EntryValue g truth) (gap : ExposureGap g truth) :
    (∃ q reply, SubgamePerfect g q reply) ∧
    ∀ q reply, SubgamePerfect g q reply →
      read r curve elapsed (book r g.x q (reply q)) = won truth := by
  refine ⟨⟨none, answer truth, (equilibrium_iff first second entry gap).mpr ⟨rfl, rfl⟩⟩, ?_⟩
  intro q reply h
  obtain ⟨_, rfl⟩ := (equilibrium_iff first second entry gap).mp h
  exact duel_result curve clock sizes (settled_answer _ _)

theorem moves (P : Move → Prop) :
    (∀ a, P a) ↔ P none ∧ P (some invalid) ∧ P (some yes) ∧ P (some no) := by
  constructor
  · intro h; exact ⟨h _, h _, h _, h _⟩
  · rintro ⟨a, b, c, d⟩ (_ | i)
    · exact a
    cases i <;> assumption

namespace Examples

def game (secondYes secondCost firstNo : Nat) : Economy where
  x := 10 * 10^18
  unit := 1
  opener := fun i => if i = no then (firstNo * 10^18 : Nat) else 0
  responder := fun i => if i = yes then (secondYes * 10^18 : Nat) else 0
  firstFee := 10^18
  fee := (secondCost * 10^18 : Nat)

theorem positive :
    Sizes Boundary.rules (game 8 2 20).x ∧
    SubgamePerfect (game 8 2 20) none (answer yes) := by
  refine ⟨by unfold Sizes; decide, ?_⟩
  have gap : ExposureGap (game 8 2 20) yes := by intro i; cases i <;> decide
  exact (equilibrium_iff (by decide) (by decide) (by unfold EntryValue; decide) gap).mpr
    ⟨rfl, rfl⟩

def pass : Move → Move := fun _ => none

def switch : Move → Move
  | none => none
  | some yes => some no
  | _ => some yes

/-- All feasible moves in each of the four responder subgames are checked. -/
theorem examples :
    SubgamePerfect (game 0 7 0) none pass ∧ settle none (pass none) = none ∧
    SubgamePerfect (game 0 6 20) (some no) pass ∧ settle (some no) (pass (some no)) = some no ∧
    SubgamePerfect (game 0 2 20) (some yes) switch ∧
      settle (some yes) (switch (some yes)) = some no := by
  simp only [SubgamePerfect, Best, moves]
  decide

/-- Equality in the gap still permits a false on-path result. -/
def tied : Move → Move
  | none => some yes
  | q => switch q

theorem equality :
    EntryValue (game 4 2 20) yes ∧
    SubgamePerfect (game 4 2 20) (some yes) tied ∧
    settle (some yes) (tied (some yes)) = some no := by
  simp only [EntryValue, SubgamePerfect, Best, moves]
  decide

end Examples

namespace Variable

/-- All affordable reply amounts, with the same fee and REP value for each. -/
abbrev Order := Option Report

def Legal (r : Rules) (g : Economy) (wallet : Nat) (q : Move) : Order → Prop
  | none => True
  | some d => Allowed r (after r g.x empty q) d ∧
      accepted r (after r g.x empty q) d ≤ wallet

def nominal (r : Rules) (g : Economy) (q : Move) : Order → Book
  | none => after r g.x empty q
  | some d => post r (after r g.x empty q) d

/-- A losing alternative leaves the previous outcome in place. -/
def project (g : Economy) (q : Move) : Order → Move
  | none => none
  | some d =>
    if overturned q (some d.side) ∧ d.offer ≤ g.x then none else some d.side

def forfeited (r : Rules) (g : Economy) (q : Move) : Order → Nat
  | none => 0
  | some d => if project g q (some d) = none then
      accepted r (after r g.x empty q) d else 0

def payoff (r : Rules) (g : Economy) (q : Move) (a : Order) :=
  secondPay g q (project g q a) -
    (if a.isSome ∧ project g q a = none then g.fee else 0) -
    (↑(forfeited r g q a * g.unit) : Int)

def BestOrder (r : Rules) (g : Economy) (wallet : Nat) (q : Move) (a : Order) :=
  Legal r g wallet q a ∧ ∀ b, Legal r g wallet q b → payoff r g q b ≤ payoff r g q a

variable {r : Rules} {g : Economy} {wallet : Nat} {q : Move} {a : Order}

theorem order_book {i : Outcome} (sizes : Sizes r g.x) (ok : Legal r g wallet q a)
    (win : settle q (project g q a) = some i) :
    Leads (nominal r g q a) i ∧
    median (nominal r g q a) =
      (if overturned q (project g q a) then g.x else forfeited r g q a) ∧
    median (nominal r g q a) < r.cap := by
  have cap := sizes.2.2
  cases a with
  | none =>
    have prev := (duel_book (q := q) (p := none) sizes win).2
    have hm : median (nominal r g q none) = 0 := by
      simpa [book, nominal, after, overturned] using prev.2
    exact ⟨prev.1, by simp [hm, project, forfeited, overturned], by omega⟩
  | some d =>
    have h := ok.1
    have hb : Bounded r (after r g.x empty q) := by
      cases q with
      | none => exact fun _ => Nat.zero_le _
      | some j => exact post_bounded (fun _ => Nat.zero_le _) _
    by_cases loses : overturned q (some d.side) ∧ d.offer ≤ g.x
    · simp [project, loses, settle] at win
      subst q
      have diff : i ≠ d.side := by simpa [overturned] using loses.1
      have low : accepted r (after r g.x empty (some i)) d < g.x := by
        have := loses.2
        simp [accepted, clipped, first_rival sizes, first_book sizes, Ne.symm diff, loses.1]
        have pos := sizes.1
        have base := sizes.2.1
        split <;> omega
      have lead : Leads (nominal r g (some i) (some d)) i := by
        apply leads_iff.mpr
        intro j hj
        simp only [nominal, post, first_book sizes, hj, diff, if_false, if_true]
        split <;> omega
      refine ⟨lead, ?_⟩
      rw [median_at_leader lead]
      have eq : rival (nominal r g (some i) (some d)) i =
          accepted r (after r g.x empty (some i)) d := by
        cases d with
        | mk side offer =>
          cases i <;> cases side <;> first | contradiction |
            simp [rival, nominal, post, first_book sizes]
      simp [project, loses, forfeited, overturned, eq, diff]
      omega
    · simp [project, loses, settle] at win
      subst i
      have lead : Leads (nominal r g q (some d)) d.side := by
        apply (flip_iff hb d).mpr
        have hn := h.2.1
        have pos := sizes.1
        rw [first_rival sizes]
        split
        · rename_i alt
          have := Nat.lt_of_not_ge (fun tooSmall => loses ⟨alt, tooSmall⟩)
          omega
        omega
      refine ⟨lead, ?_⟩
      rw [median_at_leader lead]
      simp only [nominal, rival_post, first_rival sizes, forfeited, project, loses, if_false]
      split <;> simp <;> omega

def representative (g : Economy) (p : Move) : Order := p.map fun i => ⟨i, g.x + 1⟩

theorem project_rep (g : Economy) (q p : Move) :
    project g q (representative g p) = p := by
  cases p <;> simp [representative, project]

theorem pay_rep (r : Rules) (g : Economy) (q p : Move) :
    payoff r g q (representative g p) = secondPay g q p := by
  cases p <;> simp [payoff, representative, project, forfeited, Nat.not_succ_le_self]

theorem legal_rep (sizes : Sizes r g.x) (cash : g.x + 1 ≤ wallet) (q p : Move) :
    Legal r g wallet q (representative g p) := by
  cases p with
  | none => exact True.intro
  | some i =>
    refine ⟨reply_allowed sizes q i, ?_⟩
    simp [accepted, clipped]; split <;> omega

theorem pay_bound (fee : 0 < g.fee) (q : Move) (a : Order) :
    payoff r g q a ≤ secondPay g q (project g q a) := by
  unfold payoff
  split <;> omega

theorem no_cash (sizes : Sizes r g.x) (fee : 0 < g.fee) (low : wallet ≤ g.x) (i : Outcome) :
    BestOrder r g wallet (some i) none := by
  refine ⟨True.intro, ?_⟩
  intro a ha
  have limit : project g (some i) a = none ∨ project g (some i) a = some i := by
    cases a with
    | none => exact .inl rfl
    | some d =>
      by_cases same : d.side = i
      · simp [project, same, overturned]
      have opp : overturned (some i) (some d.side) := by simp [overturned, Ne.symm same]
      have cash := ha.2
      have cap := sizes.2.2
      have small : d.offer ≤ g.x := by
        simp [accepted, clipped, first_rival sizes, first_book sizes, same, opp] at cash
        split at cash <;> omega
      simp [project, opp, small]
  apply Int.le_trans (pay_bound fee _ a)
  rcases limit with e | e <;> rw [e] <;>
    simp [payoff, project, forfeited, secondPay, amount, settle, overturned] <;> omega

theorem best_projects (sizes : Sizes r g.x) (fee : 0 < g.fee) (cash : g.x + 1 ≤ wallet)
    (best : BestOrder r g wallet q a) : Best g q (project g q a) := by
  intro p
  have := best.2 _ (legal_rep sizes cash q p)
  rw [pay_rep] at this
  exact Int.le_trans this (pay_bound fee _ _)

theorem best_rep {p : Move} (sizes : Sizes r g.x) (fee : 0 < g.fee) (cash : g.x + 1 ≤ wallet)
    (best : Best g q p) : BestOrder r g wallet q (representative g p) := by
  refine ⟨legal_rep sizes cash q p, ?_⟩
  intro a _
  rw [pay_rep]
  exact Int.le_trans (pay_bound fee _ _) (best _)

/-- The extra attoREP of liquidity is necessary for all-history truth.
All larger offers and possible tie trims are included. -/
theorem arbitrary_amounts_iff {t : Outcome} (sizes : Sizes r g.x) (fee : 0 < g.fee) :
    (∀ q a, BestOrder r g wallet q a → settle q (project g q a) = some t) ↔
      g.x + 1 ≤ wallet ∧ EntryValue g t ∧ ExposureGap g t := by
  constructor
  · intro every
    have cash : g.x + 1 ≤ wallet := by
      by_cases low : wallet ≤ g.x
      · have y := every _ _ (no_cash sizes fee low yes)
        have n := every _ _ (no_cash sizes fee low no)
        simp [settle, project] at y n
        cases t <;> contradiction
      omega
    refine ⟨cash, (all_replies_iff fee).mp ?_⟩
    intro q p best
    have := every _ _ (best_rep sizes fee cash best)
    rwa [project_rep] at this
  · rintro ⟨cash, incentives⟩ q a best
    exact (all_replies_iff fee).mpr incentives q _ (best_projects sizes fee cash best)

theorem order_closes {t : Outcome} {elapsed : Nat} (curve : Interior)
    (clock : delay + duration ≤ elapsed)
    (sizes : Sizes r g.x) (fee : 0 < g.fee) (cash : g.x + 1 ≤ wallet)
    (entry : EntryValue g t) (gap : ExposureGap g t) (best : BestOrder r g wallet q a) :
    read r curve elapsed (nominal r g q a) = won t := by
  have winner := (arbitrary_amounts_iff sizes fee).mpr ⟨cash, entry, gap⟩ q a best
  obtain ⟨lead, _, openBook⟩ := order_book sizes best.1 winner
  rw [read_after_horizon curve clock openBook, leader_of_leads lead]

/-- Vary the opening stake across the entire range [bond, g.x]. The lowest
reward makes correction hardest. The highest makes restraint hardest. -/
def EndpointGap (r : Rules) (g : Economy) (t : Outcome) :=
  ∀ i, i ≠ t →
    g.responder i + bonus g - g.fee < g.responder t ∧
    g.responder i < g.responder t + bonus {g with x := r.bond} - g.fee

private theorem bonus_mono (g : Economy) {x y : Nat} (h : x ≤ y) :
    bonus {g with x := x} ≤ bonus {g with x := y} := by
  apply Int.ofNat_le.mpr
  apply Nat.mul_le_mul_right
  simp only [rewardPool]
  omega

theorem range_iff {t : Outcome} (sizes : Sizes r g.x) (fee : 0 < g.fee) :
    (∀ x, r.bond ≤ x → x ≤ g.x →
      ∀ q a, BestOrder r {g with x := x} wallet q a →
        settle q (project {g with x := x} q a) = some t) ↔
      g.x + 1 ≤ wallet ∧ EntryValue g t ∧ EndpointGap r g t := by
  constructor
  · intro every
    have top := (arbitrary_amounts_iff sizes fee).mp
      (every g.x sizes.2.1 (Nat.le_refl _))
    have low : Sizes r r.bond :=
      ⟨sizes.1, Nat.le_refl _, Nat.lt_of_le_of_lt sizes.2.1 sizes.2.2⟩
    have bot := (arbitrary_amounts_iff (g := {g with x := r.bond}) low fee).mp
      (every r.bond (Nat.le_refl _) sizes.2.1)
    exact ⟨top.1, top.2.1, fun i h => ⟨(top.2.2 i h).1, (bot.2.2 i h).2⟩⟩
  · rintro ⟨cash, enter, gaps⟩ x lo hi
    have sx : Sizes r x := ⟨sizes.1, lo, Nat.lt_of_le_of_lt hi sizes.2.2⟩
    apply (arbitrary_amounts_iff (g := {g with x := x}) sx fee).mpr
    refine ⟨by simp; omega, enter, ?_⟩
    intro i h
    have low := bonus_mono g lo
    have high : bonus {g with x := x} ≤ bonus g := bonus_mono g hi
    have := gaps i h
    simp only
    omega

end Variable

end Duel

/-! Information and a sufficient condition for arbitrary later reports. -/

def Identifies {World Signal : Type} (reference : World → Outcome) (view : World → Signal)
    (decode : Signal → Outcome) := ∀ w, decode (view w) = reference w

theorem indistinguishable {World Signal : Type} {reference : World → Outcome}
    {view : World → Signal} {w v : World}
    (same : view w = view v) (different : reference w ≠ reference v) :
    ¬∃ decode, Identifies reference view decode := by
  rintro ⟨decode, h⟩
  apply different
  rw [← h w, ← h v, same]

/-- Common terminal observations, same output distribution. Failure includes
non-answer. Mass can be unnormalized and some of it can be abstention. -/
theorem one_world_at_most_half {World Signal : Type} {reference : World → Outcome}
    {view : World → Signal} {w v : World} (mass : Signal → Outcome → Nat) (total : Nat)
    (bounded : ∀ s, mass s invalid + mass s yes + mass s no ≤ total)
    (same : view w = view v) (different : reference w ≠ reference v) :
    2 * min (mass (view w) (reference w)) (mass (view v) (reference v)) ≤ total := by
  rw [same]
  specialize bounded (view v)
  generalize reference w = i at *
  generalize reference v = j at *
  cases i <;> cases j <;> first | contradiction | omega

namespace Opportunity

/-- Utility of a possible continuation relative to the same outside position.
REP includes the principal paid in and actual withdrawals, marked at the
respective dates and branches. All components use one numeraire. -/
structure Path where
  weight : Nat
  market : Int
  rep : Int
  outside : Int
  costs : Nat

def mass (paths : List Path) : Nat := (paths.map Path.weight).sum

def score (paths : List Path) : Int :=
  (paths.map fun p => (p.weight : Int) * (p.market + p.rep + p.outside - (p.costs : Int))).sum

/-- A plan includes future contingent moves. The immediate report, if any,
is executed at this history. Omitting feasible alternative plans invalidates
the application to a larger game. -/
structure Menu (Plan : Type) where
  before : Book
  guess : Outcome
  wallet : Nat
  possible : Plan → Prop
  report : Plan → Option Report
  forecast : Plan → List Path

variable {Plan : Type}

def Feasible (r : Rules) (m : Menu Plan) (a : Plan) : Prop :=
  m.possible a ∧ ∀ d, m.report a = some d →
    Allowed r m.before d ∧ accepted r m.before d ≤ m.wallet

def funded (r : Rules) (m : Menu Plan) (a : Plan) :=
  match m.report a with
  | none => m.before
  | some d => post r m.before d

def CommonMass (r : Rules) (m : Menu Plan) :=
  ∃ n : Nat, 0 < n ∧ ∀ a, Feasible r m a → mass (m.forecast a) = n

def Optimal (r : Rules) (m : Menu Plan) (a : Plan) :=
  CommonMass r m ∧ Feasible r m a ∧
  ∀ c, Feasible r m c → score (m.forecast c) ≤ score (m.forecast a)

/-- Compare a specific plan with every plan leaving a lower immediate stake.
No condition here names the final result or a best response. -/
def Margin (r : Rules) (m : Menu Plan) (k : Nat) :=
  ∃ c, Feasible r m c ∧ k ≤ funded r m c m.guess ∧
    ∀ a, Feasible r m a → funded r m a m.guess < k →
      score (m.forecast a) < score (m.forecast c)

theorem funded_by_choice {r : Rules} {m : Menu Plan} {k : Nat} {a : Plan}
    (margin : Margin r m k) (best : Optimal r m a) : k ≤ funded r m a m.guess := by
  obtain ⟨c, hc, _, better⟩ := margin
  have bound := best.2.2 c hc
  by_cases h : funded r m a m.guess < k
  · have := better a best.2.1 h; omega
  omega

theorem margin_iff {r : Rules} {m : Menu Plan} {k : Nat}
    (existsBest : ∃ a, Optimal r m a) :
    Margin r m k ↔ ∀ a, Optimal r m a → k ≤ funded r m a m.guess := by
  constructor
  · intro hm a ha; exact funded_by_choice hm ha
  intro all
  obtain ⟨c, hc⟩ := existsBest
  refine ⟨c, hc.2.1, all c hc, ?_⟩
  intro a ha low
  apply Decidable.byContradiction
  intro h
  have best : Optimal r m a := by
    refine ⟨hc.1, ha, ?_⟩
    intro b hb
    have := hc.2.2 b hb
    omega
  have := all a best
  omega

inductive Later (r : Rules) (b : Book) : Book → Prop where
  | now : Later r b b
  | next {c} : Later r b c → ∀ d, Allowed r c d → Later r b (post r c d)

theorem grows {r : Rules} {b c : Book} (h : Later r b c) (i : Outcome) : b i ≤ c i := by
  induction h with
  | now => exact Nat.le_refl _
  | next _ d _ ih => exact Nat.le_trans ih (post_grows _ _ d _)

/-- Either fill the side, or exceed all opposing funding limits. -/
def Sufficient (r : Rules) (m : Menu Plan) (k : Nat) (limits : Book) : Prop :=
  k = r.cap ∨ ∀ j, j ≠ m.guess → m.before j + limits j < k

def WithinLimits (m : Menu Plan) (limits last : Book) : Prop :=
  ∀ j, j ≠ m.guess → last j ≤ m.before j + limits j

theorem protected_leader {r : Rules} {m : Menu Plan} {k : Nat} {a : Plan}
    {limits last : Book}
    (margin : Margin r m k) (best : Optimal r m a)
    (later : Later r (funded r m a) last)
    (enough : Sufficient r m k limits)
    (bounds : k ≠ r.cap → WithinLimits m limits last)
    (openBook : median last < r.cap) : Leads last m.guess := by
  have stake := Nat.le_trans (funded_by_choice margin best) (grows later m.guess)
  by_cases equal : k = r.cap
  · generalize m.guess = i at stake ⊢
    cases i <;> simp [median, Leads, rival] at * <;> omega
  have small := Or.resolve_left enough equal
  apply leads_iff.mpr
  intro j hj
  exact Nat.lt_of_le_of_lt (bounds equal j hj) (Nat.lt_of_lt_of_le (small j hj) stake)

/-- Safety does not require waiting until the horizon. Apply at any prefix
after the covered order. Bounds on a longer continuation also hold at that
prefix by nominal monotonicity. -/
theorem protected_read {r : Rules} {m : Menu Plan} {k : Nat} {a : Plan}
    {limits last : Book} {truth i : Outcome} {elapsed : Nat} {curve : Interior}
    (signal : m.guess = truth) (margin : Margin r m k) (best : Optimal r m a)
    (later : Later r (funded r m a) last)
    (enough : Sufficient r m k limits)
    (bounds : k ≠ r.cap → WithinLimits m limits last)
    (used : read r curve elapsed last = won i) : i = truth := by
  unfold read at used
  split at used
  · contradiction
  rename_i openBook
  have lead := protected_leader margin best later enough bounds (by omega)
  rw [leader_of_leads lead, signal] at used
  split at used
  · contradiction
  exact (Result.won.inj used).symm

/-- Local protection is compatible with a fork. The target need not be a
majority of all REP or even a majority of the three reported balances. -/
theorem protected_result {r : Rules} {m : Menu Plan} {k : Nat} {a : Plan}
    {limits last : Book} {truth : Outcome} {elapsed : Nat} (curve : Interior)
    (signal : m.guess = truth) (margin : Margin r m k) (best : Optimal r m a)
    (later : Later r (funded r m a) last)
    (enough : Sufficient r m k limits)
    (bounds : k ≠ r.cap → WithinLimits m limits last)
    (clock : delay + duration ≤ elapsed) :
    read r curve elapsed last = won truth ∨ read r curve elapsed last = needsFork := by
  by_cases full : r.cap ≤ median last
  · exact .inr (by simp [read, full])
  have lead := protected_leader margin best later enough bounds (by omega)
  rw [read_after_horizon curve clock (by omega), leader_of_leads lead, signal]
  exact .inl rfl

end Opportunity

/-! Simultaneous one-report funding before any stake is released. -/

structure Contest where
  rules : Rules
  initial : Book
  side : Outcome

def Contest.cost (d : Contest) := takeCost d.rules d.initial d.side

def Contest.live (d : Contest) :=
  Bounded d.rules d.initial ∧ median d.initial < d.rules.cap ∧
  d.initial d.side ≤ rival d.initial d.side ∧ rival d.initial d.side < d.rules.cap

def JointlyFunded : List Contest → Nat → Prop
  | [], _ => True
  | d :: ds, wallet =>
    ∃ n, let a := Report.mk d.side n
         let paid := accepted d.rules d.initial a
         Allowed d.rules d.initial a ∧ paid ≤ wallet ∧
         Leads (post d.rules d.initial a) d.side ∧ JointlyFunded ds (wallet - paid)

theorem simultaneous_iff {ds : List Contest} {wallet : Nat}
    (eligible : ∀ d ∈ ds, d.live) :
    JointlyFunded ds wallet ↔ (ds.map Contest.cost).sum ≤ wallet := by
  induction ds generalizing wallet with
  | nil => simp [JointlyFunded]
  | cons d ds ih =>
    obtain ⟨hb, hm, behind, rivalOpen⟩ := eligible d (by simp)
    have one := @takeover_iff d.rules d.initial d.side
    have tail : ∀ c ∈ ds, c.live := fun c h => eligible c (by simp [h])
    simp only [JointlyFunded, ih tail, List.map_cons, List.sum_cons, Contest.cost]
    constructor
    · rintro ⟨n, ha, hw, hl, rest⟩
      have := ((@one (accepted d.rules d.initial ⟨d.side, n⟩) hb hm behind).mp
        ⟨n, ha, Nat.le_refl _, hl⟩).2
      omega
    · intro enough
      obtain ⟨n, ha, hw, hl⟩ := (@one d.cost hb hm behind).mpr ⟨rivalOpen, Nat.le_refl _⟩
      unfold Contest.cost at hw
      exact ⟨n, ha, by omega, hl, by omega⟩

/-- With a rival already full, matching the cap is the only one-report route
to non-decision on this side. Paying the remainder suffices. -/
theorem match_full_iff {r : Rules} {b : Book} {i : Outcome} {wallet : Nat}
    (openBook : median b < r.cap) (full : rival b i = r.cap) :
    (∃ n, Allowed r b ⟨i, n⟩ ∧ accepted r b ⟨i, n⟩ ≤ wallet ∧
      r.cap ≤ median (post r b ⟨i, n⟩)) ↔ r.cap - b i ≤ wallet := by
  have room : b i < r.cap := by
    cases i <;> simp [rival, median] at * <;> omega
  have fork (n : Nat) :
      r.cap ≤ median (post r b ⟨i, n⟩) ↔
      r.cap ≤ b i + accepted r b ⟨i, n⟩ := by
    cases i <;> simp [post, median, rival] at * <;> omega
  simp only [Allowed, accepted, clipped, fork, full, Nat.lt_irrefl, and_false, if_false]
  constructor
  · rintro ⟨n, _, hw, hh⟩
    omega
  intro enough
  exact ⟨max r.cap r.bond, by omega⟩

namespace Opportunity.Example

open Boundary

def unit : Nat := 10^18
def target := 10 * unit + 1

/-- After a No report of 10 REP. Weights are a responder's subjective
conditional forecast, not measured frequencies. -/
def menu (wins : Nat) : Menu Duel.Move where
  before := post rules empty ⟨no, 10 * unit⟩
  guess := yes
  wallet := target
  possible := fun _ => True
  report := fun a => a.map fun i => ⟨i, target⟩
  forecast
    | none => [⟨10, 0, 0, 0, 0⟩]
    | some no => [⟨10, 0, 0, 0, 2 * unit⟩]
    | some invalid => [⟨10, 0, 6 * unit, 0, 2 * unit⟩]
    | some yes =>
      [⟨wins, 8 * unit, 6 * unit, 0, 2 * unit⟩, ⟨10 - wins, 0, -(target : Int), 0, 2 * unit⟩]

private theorem all_feasible (w : Nat) (a : Duel.Move) : Feasible rules (menu w) a := by
  refine ⟨trivial, ?_⟩
  intro d hd
  cases a with
  | none => simp [menu] at hd
  | some i =>
    simp [menu] at hd
    subst d
    cases i <;> simp only [menu, Allowed] <;> decide

theorem choice_iff {w : Nat} (h : w ≤ 10) :
    Optimal rules (menu w) (some yes) ↔ 7 ≤ w := by
  have common : CommonMass rules (menu w) := by
    refine ⟨10, by decide, ?_⟩
    intro a _
    cases a with
    | none => rfl
    | some i => cases i <;> simp [menu, mass] <;> omega
  simp only [Optimal, common, all_feasible, true_and, forall_const, Duel.moves]
  have cases : w = 0 ∨ w = 1 ∨ w = 2 ∨ w = 3 ∨ w = 4 ∨ w = 5 ∨ w = 6 ∨
      w = 7 ∨ w = 8 ∨ w = 9 ∨ w = 10 := by omega
  rcases cases with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl <;> decide

theorem response :
    Margin rules (menu 9) target ∧
    Sufficient rules (menu 9) target empty ∧
    WithinLimits (menu 9) empty (funded rules (menu 9) (some yes)) := by
  refine ⟨⟨some yes, all_feasible _ _, by decide, ?_⟩, .inr ?_, ?_⟩
  · intro a _
    cases a with
    | none => decide
    | some i => cases i <;> decide
  · intro i; cases i <;> decide
  intro i; cases i <;> decide

end Opportunity.Example

end Statoblast.Outcomes
