import Statoblast
#check Statoblast.Register.«A-BINDINGS»
#check Statoblast.Register.«A-EXECUTION»
#check Statoblast.Register.«A-FINALITY»
#check Statoblast.Register.«A-NAMES»
#check Statoblast.Register.«A-AUTHORITY»
#check Statoblast.Register.«A-NONCE»
#check Statoblast.Register.«A-READS»
#check Statoblast.Register.«A-RETIREMENT»
#check Statoblast.Register.«A-DELTA»
#check Statoblast.Register.«A-DELIVERY»
#check Statoblast.Register.«A-RECEIPTS»
#check Statoblast.Register.«A-BUFFER»
#check Statoblast.Register.«A-EFFECTS»
#check Statoblast.Register.«A-RECEIVER»
#check Statoblast.Register.«A-REFUND»
#check Statoblast.Register.«A-ADMISSION»
#check Statoblast.Register.«A-CLOCK»
#check Statoblast.Register.«A-BLOCKSPACE»
#check Statoblast.Register.«A-SUBMISSION»
#check Statoblast.Register.«A-DISPATCH»
#check Statoblast.Register.«A-INCLUSION»
#check Statoblast.Register.«A-RUN»
#check Statoblast.Register.«A-TRAFFIC»
#check Statoblast.Register.«A-REFERENCE»
#check Statoblast.Register.«A-EVIDENCE»
#check Statoblast.Register.«A-BELIEFS»
#check Statoblast.Register.«A-SIGNALS»
#check Statoblast.Register.«A-CONTROL»
#check Statoblast.Register.«A-ACCESS»
#check Statoblast.Register.«A-RESOURCES»
#check Statoblast.Register.«A-CONTRACTS»
#check Statoblast.Register.«A-NEEDS»
#check Statoblast.Register.«A-COSTS»
#check Statoblast.Register.«A-PEERS»
#check Statoblast.Register.«A-VALUES»
#check Statoblast.Register.«A-PERCEPTION»
#check Statoblast.Register.«A-RESPONSE»
#check Statoblast.Register.«A-FAULTS»
#check Statoblast.Register.«A-REVISION»
#check Statoblast.Register.«A-PACT»
#check Statoblast.Register.«A-RECOVERY»
#check Statoblast.Register.«A-EXPOSURE»
#check Statoblast.Register.«A-HORIZON»
#check Statoblast.Register.«A-QUOTE»
#check Statoblast.Register.«A-DRIFT»
#check Statoblast.Register.«A-SENSOR»
#check Statoblast.Register.«A-ALERT»
#check Statoblast.Register.«A-ORDERS»
#check Statoblast.Register.«A-CONTINUITY»
#check Statoblast.Register.«A-POPULATION»
#check Statoblast.Register.«A-BARGAIN»
#check Statoblast.Register.«A-FILL»
#check Statoblast.Register.«A-CONFIRM»
#check Statoblast.Register.«A-SKEW»
#check Statoblast.Register.«A-SLOT»
#check Statoblast.Register.«A-TRANSPORT»
#check Statoblast.Register.«A-MONEY»
#check Statoblast.Register.«A-PAR»
#print axioms Statoblast.Register.monotone
#print axioms Statoblast.Register.unequal
#check Statoblast.Register.«A-LINK»
#print axioms Statoblast.Register.sameAction
#check Statoblast.Register.«A-COMPUTE»
#check Statoblast.Register.«A-INFOSET»
#print axioms Statoblast.Register.window
#print axioms Statoblast.Register.skipped
#print axioms Statoblast.Register.decoder
#print axioms Statoblast.Register.buffer
#print axioms Statoblast.Register.clock
#print axioms Statoblast.Register.choice
#check Statoblast.Register.«A-EXPECTATION»
#print axioms Statoblast.Register.aggregateValues
#print axioms Statoblast.Register.aggregateChoice
#print axioms Statoblast.Register.reversal

namespace Statoblast.Forks.Examples

/-- A synthetic application choice paired with a branch balance at activation.
    The same minority allocation falls short without auction demand. -/
theorem minorityRecovery :
    let source := ten 10
    let sale := window 1 10 (2 * 10 ^ 18)
    let commitment := 4
    let backing := 8
    AResponse Network.application 0 .correct ∧ Serves Network.application true .correct ∧
    2 * commitment < source.commitment ∧ 2 * backing < source.rep ∧
    activationCash source sale commitment backing 6 (fun _ => 2) = source.target ∧
    activationCash source sale commitment backing 0 (fun _ => 2) < source.target := by
  refine ⟨Network.concreteService.2.2.2.1, ?_, by decide, by decide, by decide, by decide⟩
  simp [Serves, Truthful, Network.application]

#print axioms minorityRecovery
end Statoblast.Forks.Examples

#check Statoblast.Register.«A-BUNDLES»
#check Statoblast.Register.«A-CONTINUATIONS»
#check Statoblast.Register.«A-CONSENT»
#check Statoblast.Register.«A-LIKELIHOODS»

#print axioms Statoblast.Strategy.swap
#print axioms Statoblast.Strategy.nonpos
#print axioms Statoblast.Strategy.strict
#print axioms Statoblast.Strategy.eliminate
#print axioms Statoblast.Strategy.veto
#print axioms Statoblast.Strategy.upper
#print axioms Statoblast.Strategy.common
#print axioms Statoblast.Strategy.clue
#print axioms Statoblast.Strategy.least
#print axioms Statoblast.Strategy.necessaryBid
#print axioms Statoblast.Strategy.distinguish
#print axioms Statoblast.Strategy.jointExclusion
#print axioms Statoblast.Strategy.nonempty
#print axioms Statoblast.Strategy.cancellation
#print axioms Statoblast.Strategy.pooling
#print axioms Statoblast.Strategy.startup
#print axioms Statoblast.Strategy.transport
#print axioms Statoblast.Strategy.envelope
#print axioms Statoblast.Strategy.doubleCount
#print axioms Statoblast.Strategy.finish
#print axioms Statoblast.Strategy.stalled

#print axioms Statoblast.Sequential.survives
#print axioms Statoblast.Sequential.service
#print axioms Statoblast.Sequential.accounting
#print axioms Statoblast.Sequential.promised
#print axioms Statoblast.Sequential.later
#print axioms Statoblast.Sequential.deliveryThreshold
#print axioms Statoblast.Sequential.frozenLimit
#print axioms Statoblast.Sequential.saturation
#print axioms Statoblast.Sequential.oneObservation
#print axioms Statoblast.Sequential.secondObservation
#print axioms Statoblast.Sequential.lockedCredit

#print axioms Statoblast.RepeatedForks.delay
#print axioms Statoblast.RepeatedForks.cutoff
#print axioms Statoblast.RepeatedForks.current_runoff
#print axioms Statoblast.RepeatedForks.donor
#print axioms Statoblast.RepeatedForks.across_generations
#print axioms Statoblast.RepeatedForks.inverse_iff
#print axioms Statoblast.RepeatedForks.required_iff
#print axioms Statoblast.RepeatedForks.two_edges
#print axioms Statoblast.GenesisSupply.ledger_valid
#print axioms Statoblast.GenesisSupply.gross_exact
#print axioms Statoblast.GenesisSupply.migration
#print axioms Statoblast.GenesisSupply.recorded
#print axioms Statoblast.GenesisSupply.supply_exact
#print axioms Statoblast.GenesisSupply.overflow
#print axioms Statoblast.GenesisSupply.mainnet_sample
#print axioms Statoblast.ReleaseInputs.receipt_of_delivery
#print axioms Statoblast.ReleaseInputs.receipt_of_check
#print axioms Statoblast.ReleaseInputs.no_hook
#print axioms Statoblast.ReleaseInputs.no_refund
