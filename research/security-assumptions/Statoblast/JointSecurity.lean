import Statoblast.Assumptions
import Statoblast.BookMath

/-! Finite traces across questions. Each resource scan is for one genuinely
    fungible balance. Calendars count available transaction positions, not
    wall-clock seconds. All inputs are conditional on a common history. -/
namespace Statoblast.JointSecurity

/-- Cash or stake due together at this cut, then usable receipts before the next.
    Represent an earlier receipt as a separate step. -/
structure Flow where
  due : List Nat
  receipt : Nat

def funded : Nat → List Flow → Prop
  | _, [] => True
  | cash, f :: fs => f.due.sum ≤ cash ∧ funded (cash - f.due.sum + f.receipt) fs

/-- Smallest opening balance. Saturation prevents future surplus paying an
    earlier debit. -/
def minimum : List Flow → Nat
  | [] => 0
  | f :: fs => f.due.sum + (minimum fs - f.receipt)

theorem funded_iff (fs : List Flow) (cash : Nat) :
    funded cash fs ↔ minimum fs ≤ cash := by
  induction fs generalizing cash with
  | nil => simp [funded, minimum]
  | cons f fs ih => rw [funded, minimum, ih]; omega

/-- Collapse all later cuts to one required opening allocation per balance,
    conditional on the specified receipts. No transfer across owners or assets. -/
theorem joint_iff {Owner Asset : Type} (cash : Owner → Asset → Nat)
    (plan : Owner → Asset → List Flow) :
    (∀ i a, funded (cash i a) (plan i a)) ↔
      Assumptions.«A-RESOURCES» (fun (_ : Unit) => cash)
        (fun _ i a => [minimum (plan i a)]) := by
  simp [Assumptions.«A-RESOURCES», funded_iff]

theorem reuse :
    minimum [⟨[6], 6⟩, ⟨[5], 0⟩] = 6 ∧
    minimum [⟨[5], 0⟩, ⟨[6], 6⟩] = 11 ∧
    minimum [⟨[6, 5], 6⟩] = 11 := by decide

/-- Special case of entry with unchanged active weight, positive purchases
    and exact demand increments. The empty plan needs no capacity. -/
def reservations (active : Nat) : Nat → List Nat → Prop
  | _, [] => True
  | demand, x :: xs => x ≤ active - demand ∧ reservations active (demand + x) xs

theorem batch_iff (active demand : Nat) (xs : List Nat)
    (positive : ∀ x ∈ xs, 0 < x) :
    reservations active demand xs ↔ xs.sum ≤ active - demand := by
  induction xs generalizing demand with
  | nil => simp [reservations]
  | cons x xs ih =>
    have pos := positive x (by simp)
    rw [reservations, ih _ (fun y h => positive y (by simp [h])), List.sum_cons]
    omega

private theorem same_sum {xs ys : List Nat} (perm : xs.Perm ys) : xs.sum = ys.sum := by
  induction perm with
  | nil => rfl
  | cons _ _ ih => simp [ih]
  | swap => simp [Nat.add_left_comm]
  | trans _ _ left right => exact left.trans right

theorem order_independent {xs ys : List Nat} (perm : xs.Perm ys)
    (positive : ∀ x ∈ xs, 0 < x) (active demand : Nat) :
    reservations active demand xs ↔ reservations active demand ys := by
  rw [batch_iff _ _ _ positive, batch_iff _ _ _ (fun x h => positive x (perm.mem_iff.mpr h)),
    same_sum perm]

/-- Two top-ups on distinct impaired active books paid by one sponsor.
    Inputs are the checkpointed required and active cash reads before repair and freeze. -/
structure Repair where
  target : Nat
  active : Nat
  cap : Nat

def gap (r : Repair) := r.target - r.active
def permitted (r : Repair) := r.active < r.target ∧ gap r ≤ r.cap

theorem sponsor_iff (a b : Repair) (cash : Nat) :
    (permitted a ∧ permitted b ∧ funded cash [⟨[gap a], 0⟩, ⟨[gap b], 0⟩]) ↔
    (0 < gap a ∧ gap a ≤ a.cap ∧ 0 < gap b ∧ gap b ≤ b.cap ∧
      gap a + gap b ≤ cash) := by
  simp only [funded_iff, minimum, List.sum_cons, List.sum_nil, permitted, gap]
  omega

/-- Entire questions removed successively from a runoff book with no fee
    accrual or carried remainder. Sub-unit dust stays with remaining units. -/
def runoff (b : BookMath.Backing) (weight : Nat) : BookMath.Backing :=
  ⟨b.cash - (BookMath.release b weight).cash, b.units - weight, 0⟩

theorem last_question (b : BookMath.Backing) (weight : Nat) (partialWeight : weight < b.units) :
    (BookMath.release b weight).cash +
      (BookMath.release (runoff b weight) (b.units - weight)).cash = b.cash := by
  have bound := BookMath.payout_bound b (Nat.le_of_lt partialWeight)
  have last : b.units - weight ≠ 0 := by omega
  have full : (BookMath.release (runoff b weight) (b.units - weight)).cash =
      (runoff b weight).cash := by
    rw [BookMath.release, if_neg last, if_pos (by rfl)]
  rw [full]
  exact Nat.add_sub_of_le bound

theorem order_matters :
    (BookMath.release ⟨1, 2 * BookMath.scale, 0⟩ BookMath.scale).cash = 0 ∧
    (BookMath.release (runoff ⟨1, 2 * BookMath.scale, 0⟩ BookMath.scale)
      BookMath.scale).cash = 1 := by decide

/-- Each call uses one distinct opportunity in a common ordered calendar.
    Its admissible positions form an inclusive interval. -/
structure Job where
  first : Nat
  last : Nat

def schedulable : Nat → List Job → Prop
  | _, [] => True
  | next, j :: js => ∃ t, next ≤ t ∧ j.first ≤ t ∧ t ≤ j.last ∧ schedulable (t + 1) js

def earliest : Nat → List Job → Bool
  | _, [] => true
  | next, j :: js =>
    let t := max next j.first
    decide (t ≤ j.last) && earliest (t + 1) js

private theorem earlier {js : List Job} {a b : Nat} (le : a ≤ b)
    (ok : schedulable b js) : schedulable a js := by
  cases js with
  | nil => trivial
  | cons j js =>
    obtain ⟨t, after, rest⟩ := ok
    exact ⟨t, Nat.le_trans le after, rest⟩

theorem schedule_iff (js : List Job) (next : Nat) :
    earliest next js = true ↔ schedulable next js := by
  induction js generalizing next with
  | nil => simp [earliest, schedulable]
  | cons j js ih =>
    simp only [earliest, Bool.and_eq_true, decide_eq_true_eq, ih, schedulable]
    constructor
    · exact fun ⟨last, tail⟩ =>
        ⟨_, Nat.le_max_left _ _, Nat.le_max_right _ _, last, tail⟩
    · rintro ⟨t, start, first, last, tail⟩
      exact ⟨by omega, earlier (by omega) tail⟩

theorem collision :
    earliest 0 [⟨0, 0⟩] = true ∧ earliest 0 [⟨0, 0⟩, ⟨0, 0⟩] = false ∧
    earliest 0 [⟨0, 1⟩, ⟨0, 0⟩] = false ∧ earliest 0 [⟨0, 0⟩, ⟨0, 1⟩] = true := by decide

/-- A fixed order has fixed cash flows and windows, independent of the exact
    slots used within those windows. The order can encode precedence constraints. -/
theorem common_order_iff {Order : Type} (allowed : Order → Prop)
    (jobs : Order → List Job) (flows : Order → List Flow) (cash : Nat) :
    (∃ o, allowed o ∧ schedulable 0 (jobs o) ∧ funded cash (flows o)) ↔
    (∃ o, allowed o ∧ earliest 0 (jobs o) = true ∧ minimum (flows o) ≤ cash) := by
  simp only [schedule_iff, funded_iff]

/-- Running the refundable use first is affordable. Running the urgent spend
    first meets both deadlines. The two witnesses cannot be combined. -/
theorem incompatible_orders :
    let jobs := fun first : Bool => if first then [Job.mk 0 1, ⟨0, 0⟩] else [Job.mk 0 0, ⟨0, 1⟩]
    let flows := fun first : Bool =>
      if first then [Flow.mk [6] 6, ⟨[5], 0⟩] else [Flow.mk [5] 0, ⟨[6], 6⟩]
    (∃ o, schedulable 0 (jobs o)) ∧ (∃ o, funded 10 (flows o)) ∧
      ¬ ∃ o, schedulable 0 (jobs o) ∧ funded 10 (flows o) := by
  simp only [← schedule_iff, funded_iff]
  decide

end Statoblast.JointSecurity
