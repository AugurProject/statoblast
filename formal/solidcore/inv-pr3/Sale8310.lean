namespace Sale8310

/-- Only the timing guards are projected here. Stage.Started uses the
parent schedule, while Stage.Active reads the child's own fork time. -/
def reporting (active started : Bool) (choice close now childFork : Nat) : Prop :=
  if active then childFork = 0 else started = true ∧ choice ≤ now ∧ now < close

def eligible (close settled expiry cash rep exposure inventory : Nat) (fresh : Bool) : Prop :=
  settled ≠ 0 ∧ settled ≤ close ∧ (fresh = true → close < expiry) ∧
  exposure ≤ cash ∧ inventory ≤ rep ∧ close-settled ≤ 86400

theorem preparation (choice now fork : Nat) (begun : choice ≤ now) :
    let close := choice + 7*86400
    (reporting false true choice close now fork ↔ now < close) ∧
    (now < close ↔ ¬ (now ≥ close)) := by
  simp [reporting,begun]

theorem closing (close settled expiry cash rep exposure inventory : Nat) :
    eligible close settled expiry cash rep exposure inventory false ↔
      0 < settled ∧ settled ≤ close ∧ close ≤ settled + 86400 ∧
      exposure ≤ cash ∧ inventory ≤ rep := by
  simp [eligible]
  omega

theorem expired (settled expiry close finalized : Nat) (positive : 0 < settled)
    (recent : settled ≤ close) (lastDay : close ≤ settled+86400)
    (late : close ≤ finalized) (expired : expiry ≤ close) (cash rep : Nat) :
    eligible close settled expiry cash rep cash rep false ∧ expiry ≤ finalized ∧
      ¬ eligible close settled expiry cash rep cash rep true := by
  rw [closing]
  simp [eligible]
  omega

theorem ownChoice (fork close activation : Nat) (ready : close ≤ activation) :
    let deadline := max fork activation + 8*7*86400
    close < deadline ∧ (fork ≤ activation → deadline = activation + 8*7*86400) ∧
      (activation < fork → deadline = fork + 8*7*86400) := by
  dsimp only
  omega

end Sale8310
#print axioms Sale8310.preparation
#print axioms Sale8310.closing
#print axioms Sale8310.expired
#print axioms Sale8310.ownChoice
