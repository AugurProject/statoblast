namespace Inv53

/-- Two projections of an already valid, unclaimed bid. The first claim
updates the public flag. The auction reducer returns without modifying its
bid map for events other than BidSubmitted and BidSettled. -/
inductive Step where
  | claim
  | refund
  | unrelated

structure Published where
  claimed : Bool
  settled : Bool

def update (bid : Published) : Step → Published
  | .claim => {bid with claimed := true}
  | .refund => {bid with settled := true}
  | .unrelated => bid

def reduceBid {α : Type} (bid : α) (refund : α → α) : Step → α
  | .refund => refund bid
  | _ => bid

/-- Even an arbitrary decoder of the entire per-bid replay record cannot
recover the published flag at both prefixes. This does not concern the raw
event stream or its identity set, which do distinguish these histories. -/
theorem claimed_not_recoverable {α : Type} (row : α) (refund : α → α)
    (read : α → Bool) (bid : Published) (fresh : bid.claimed = false) :
    ¬ (read row = bid.claimed ∧ read (reduceBid row refund .claim) = (update bid .claim).claimed) := by
  simp [fresh,reduceBid,update]

end Inv53
#print axioms Inv53.claimed_not_recoverable
