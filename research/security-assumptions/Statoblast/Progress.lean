import Std

/-! Scheduling in the canonical trace. Times order opportunities. Windows are
    closed here, so an exclusive integer cutoff d uses last = d - 1 for d > 0.
    A slot names one payload, funded caller and nonce, on one chain. -/
namespace Statoblast.Progress

structure Window where
  start : Nat
  sendBy : Nat
  last : Nat
  ordered : start ≤ sendBy
  slack : sendBy ≤ last

def Window.inTime (w : Window) (t : Nat) : Prop := w.start ≤ t ∧ t ≤ w.last

structure Ticket where
  w : Window
  sent : Option Nat
  included : Option Nat

def ASubmit (a : Ticket) : Prop :=
  ∃ t, a.sent = some t ∧ a.w.start ≤ t ∧ t ≤ a.w.sendBy

/-- Inclusion does not assert a favorable return value. -/
def AInclude (a : Ticket) : Prop :=
  ∀ t, a.sent = some t → a.w.start ≤ t → t ≤ a.w.sendBy →
    ∃ u, a.included = some u ∧ t ≤ u ∧ u ≤ a.w.last

def Arrives (a : Ticket) : Prop :=
  ∃ u, a.included = some u ∧ a.w.inTime u

theorem arrives {a : Ticket} (s : ASubmit a) (i : AInclude a) : Arrives a := by
  obtain ⟨t, sent, early, late⟩ := s
  obtain ⟨u, blockTime, afterSend, byEnd⟩ := i t sent early late
  exact ⟨u, blockTime, Nat.le_trans early afterSend, byEnd⟩

/-- A more primitive timing budget can imply the deadline-specific assumption. -/
def Latency (a : Ticket) (b : Nat) : Prop :=
  ∀ t, a.sent = some t → ∃ u, a.included = some u ∧ t ≤ u ∧ u ≤ t + b

theorem budget {a : Ticket} {b : Nat} (speed : Latency a b)
    (margin : a.w.sendBy + b ≤ a.w.last) : AInclude a := by
  intro t sent _ late
  obtain ⟨u, blockTime, afterSend, byEnd⟩ := speed t sent
  exact ⟨u, blockTime, afterSend, by omega⟩

/-- A payoff in signed, scaled expected utility units at the actual information set.
    Values cover all continuation effects under the strategies used in this comparison. -/
structure Decision where
  send : Int
  waitOrOther : Int
  choseSend : Bool

def AResponse (d : Decision) (ε : Nat) : Prop :=
  if d.choseSend then d.waitOrOther ≤ d.send + ε else d.send ≤ d.waitOrOther + ε

def ADispatch (d : Decision) (a : Ticket) : Prop :=
  d.choseSend = true → ASubmit a

theorem voluntary {d : Decision} {a : Ticket} {ε : Nat} (r : AResponse d ε)
    (margin : d.waitOrOther + ε < d.send) (dispatch : ADispatch d a) : ASubmit a := by
  apply dispatch
  unfold AResponse at r
  split at r
  · assumption
  · omega

theorem tie_can_wait : AResponse ⟨5, 5, false⟩ 0 := by unfold AResponse; decide

/-- The selected finalized trace agrees with the chain's specified transaction
    semantics on the context, input and pre-state fixed for this call.
    Semantics includes reverts. The functional correctness of the code running
    under those semantics is a separate internal proof obligation. -/
structure Call (Result : Type) where
  ticket : Ticket
  evm : Nat → Result
  actual : Nat → Result

def AExecution {R : Type} (a : Call R) : Prop :=
  ∀ u, a.ticket.included = some u → a.actual u = a.evm u

def Effective {R : Type} (a : Call R) (post : Nat → R → Prop) : Prop :=
  ∃ u, a.ticket.included = some u ∧ a.ticket.w.inTime u ∧ post u (a.actual u)

theorem service {R : Type} {a : Call R} {post : Nat → R → Prop}
    {guard external : Nat → Prop} (execution : AExecution a)
    (sent : ASubmit a.ticket) (included : AInclude a.ticket)
    (openAt : ∀ u, a.ticket.included = some u → a.ticket.w.inTime u → guard u)
    (able : ∀ u, a.ticket.included = some u → a.ticket.w.inTime u → external u)
    (correct : ∀ u, guard u → external u → post u (a.evm u)) : Effective a post := by
  obtain ⟨u, blockTime, time⟩ := arrives sent included
  refine ⟨u, blockTime, time, ?_⟩
  rw [execution u blockTime]
  exact correct u (openAt u blockTime time) (able u blockTime time)

/-- Natural trace indices distinguish multiple calls with the same timestamp.
    Only waits up to an actual required threshold need clock progress. -/
def AClock (stamp : Nat → Nat) (base deadline : Nat) : Prop :=
  ∃ k, base ≤ k ∧ deadline ≤ stamp k

theorem clockFromRate {stamp : Nat → Nat} {base : Nat}
    (tick : ∀ n, base ≤ n → stamp n < stamp (n + 1)) (d : Nat) :
    AClock stamp base d := by
  have grow : ∀ n, n ≤ stamp (base + n) := by
    intro n
    induction n with
    | zero => omega
    | succ n ih =>
      have t := tick (base + n) (by omega)
      rw [← Nat.add_assoc]
      omega
  exact ⟨base + d, by omega, grow d⟩

/-- Per-path well-foundedness. The rank need not decrease at every transaction.
    A witness for the next progress point may be arbitrarily far in the future. -/
theorem terminates (rank : Nat → Nat) (terminal : Nat → Prop)
    (step : ∀ i, ¬ terminal i → ∃ j, i < j ∧ rank j < rank i) (start : Nat) :
    ∃ j, start ≤ j ∧ terminal j := by
  suffices go : ∀ bound i, rank i ≤ bound → ∃ j, i ≤ j ∧ terminal j from
    go (rank start) start (Nat.le_refl _)
  intro bound
  induction bound with
  | zero =>
    intro i hi
    by_cases h : terminal i
    · exact ⟨i, Nat.le_refl _, h⟩
    · obtain ⟨j, _, smaller⟩ := step i h
      omega
  | succ n ih =>
    intro i hi
    by_cases h : terminal i
    · exact ⟨i, Nat.le_refl _, h⟩
    · obtain ⟨j, later, smaller⟩ := step i h
      obtain ⟨k, le, done⟩ := ih j (by omega)
      exact ⟨k, by omega, done⟩

/-- An eventually uninterrupted suffix suffices for eventual completion, without
    a numerical cap on prior restarts. `disturbance i` means a reset at index i. -/
def Quiet (disturbance : Nat → Prop) (start : Nat) : Prop :=
  ∀ i, start ≤ i → ¬ disturbance i

theorem completionOnSuffix (rank : Nat → Nat) (terminal disturbance : Nat → Prop)
    (step : ∀ i, ¬ terminal i →
      (∃ j, i ≤ j ∧ disturbance j) ∨ ∃ j, i < j ∧ rank j < rank i)
    {start : Nat} (suffixFree : Quiet disturbance start) :
    ∃ k, start ≤ k ∧ terminal k := by
  obtain ⟨i, _, done⟩ := terminates (fun i => rank (start + i))
    (fun i => terminal (start + i)) (by
      intro i unfinished
      rcases step (start + i) unfinished with ⟨j, afterI, reset⟩ | ⟨j, afterI, smaller⟩
      · exact False.elim (suffixFree j (by omega) reset)
      · refine ⟨j - start, by omega, ?_⟩
        dsimp only
        rwa [Nat.add_sub_of_le (by omega : start ≤ j)]) 0
  exact ⟨start + i, by omega, done⟩

def window : Window := ⟨10, 12, 14, by decide, by decide⟩
def absent : Ticket := ⟨window, none, none⟩
def dropped : Ticket := ⟨window, some 11, none⟩
def ready : Ticket := ⟨window, some 11, some 13⟩

theorem nobody : AInclude absent ∧ ¬ ASubmit absent ∧ ¬ Arrives absent := by
  simp [AInclude, absent, ASubmit, Arrives]

theorem omitted : ASubmit dropped ∧ ¬ AInclude dropped ∧ ¬ Arrives dropped := by
  simp [ASubmit, dropped, window, AInclude, Arrives]

theorem onTime : ASubmit ready ∧ AInclude ready := by
  simp [ASubmit, ready, window, AInclude]

def closesEarly : Call Bool := ⟨ready, fun u => decide (u < 13), fun u => decide (u < 13)⟩

theorem closedBeforeExecution : AExecution closesEarly ∧ Arrives closesEarly.ticket ∧
    closesEarly.evm 11 = true ∧ ¬ Effective closesEarly (fun _ x => x = true) := by
  refine ⟨fun _ _ => rfl, arrives onTime.1 onTime.2, rfl, ?_⟩
  simp [Effective, closesEarly, ready]

theorem executionMatters :
    ∃ a : Call Bool, ASubmit a.ticket ∧ AInclude a.ticket ∧ (∀ t, a.evm t = true) ∧
      ¬ AExecution a ∧ ¬ Effective a (fun _ x => x = true) := by
  refine ⟨⟨ready, fun _ => true, fun _ => false⟩, onTime.1, onTime.2, fun _ => rfl, ?_, ?_⟩
  · simp [AExecution, ready]
  · simp [Effective]

theorem stoppedClock : ¬ AClock (fun _ => 5) 0 6 := by simp [AClock]

/-- Every activation can name another child with a larger generation.
    This abstract transition graph has no terminal vertex. -/
theorem infiniteRestarts :
    (∀ i : Nat, ∃ j, i < j ∧ j = i + 1) ∧
      ¬ (∃ i : Nat, ¬ ∃ j, i < j ∧ j = i + 1) := by
  have more : ∀ i : Nat, ∃ j, i < j ∧ j = i + 1 := fun i => ⟨i + 1, by omega, rfl⟩
  exact ⟨more, fun ⟨i, no⟩ => no (more i)⟩

end Statoblast.Progress
