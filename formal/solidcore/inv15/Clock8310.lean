/- Main 8310f23, SecurityPoolForkCoordinator._securityPoolTimeAt and
nativeTimeForSecurityPoolTime. The origin is identity. For a known child,
the active base is the second before activation. In preparation the inverse
is a display projection and no inverse property is claimed. -/
namespace Inv15.Main8310

def forward (active first : Bool) (activation inherited wall : Nat) :=
  if !active || (decide (wall < activation) && !first) then inherited
  else inherited + 1 + (wall - activation)

def inverse (activation inherited logical : Nat) :=
  activation - 1 - inherited + logical

theorem running (a i w : Nat) (base : i < a) (start : a - 1 ≤ w) :
    forward true false a i w = i + (w - (a - 1)) := by
  simp [forward]
  split <;> omega

theorem native_roundtrip (a i w : Nat) (base : i < a) (start : a - 1 ≤ w)
    (native : w < 2^48) (_logical : forward true false a i w < 2^48) :
    inverse a i (forward true false a i w) = w ∧
    inverse a i (forward true false a i w) < 2^48 := by
  rw [running a i w base start]
  unfold inverse
  omega

theorem logical_roundtrip (a i t : Nat) (base : i < a) (start : i ≤ t)
    (logical : t < 2^48) (_native : inverse a i t < 2^48) :
    forward true false a i (inverse a i t) = t ∧
    forward true false a i (inverse a i t) < 2^48 := by
  rw [running a i _ base (by unfold inverse; omega)]
  unfold inverse
  omega

theorem preparation (a i w : Nat) (first : Bool) :
    forward false first a i w = i := by simp [forward]

/-- securityPoolTime uses USE_FIRST_ACTIVE_SECOND even when a fork
predates activation. After a fork, cost elapsed and the finality test
are independent of any further progress of the native clock. -/
def current (a i fork now : Nat) :=
  forward true true a i (if fork = 0 then now else min fork now)

theorem reporting (a i fork now start deadline : Nat) (positive : 0 < fork)
    (stopped : fork ≤ now) :
    current a i fork now - start = i + 1 + (fork - a) - start ∧
    (current a i fork now > deadline ↔ i + 1 + (fork - a) > deadline) := by
  simp [current, Nat.ne_of_gt positive, Nat.min_eq_left stopped, forward]

end Inv15.Main8310
#print axioms Inv15.Main8310.running
#print axioms Inv15.Main8310.native_roundtrip
#print axioms Inv15.Main8310.logical_roundtrip
#print axioms Inv15.Main8310.preparation
#print axioms Inv15.Main8310.reporting
