import Feed
import SolidCore.Solidity.Interpreter
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.Main8310
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

def scriptedAnswer? (rows : ScriptedResponder) : (q : Query) → Option (Answer q)
  | .resource resource => some (Query.defaultAnswer (.resource resource))
  | .external world (.call request) =>
    match rows.answerCall? world request with
    | some response => some response
    | none => precompileAnswerCall? world request
  | .external world (.create request) => rows.answerCreate? world request

/-- Compatibility authenticates each actual query and answer, including its
checkpoint world, rather than equating responses from different checkpoints. -/
def ScriptedCompatible (rows : ScriptedResponder) (trace : Interaction.Transcript) : Prop :=
  ∀ event ∈ trace, scriptedAnswer? rows event.query=some event.answer

/-- Fail-closed execution retaining every actual query and its caller-specific
answer. Resource queries use the same canonical answers as `SolI.runWith`. -/
def scriptedTrace {α : Type} (rows : ScriptedResponder) : SolI α → Option (α × Interaction.Transcript)
  | .done (.ok value) => some (value,[])
  | .done (.error _) => none
  | .request query resume =>
    match scriptedAnswer? rows query with
    | none => none
    | some answer =>
      match scriptedTrace rows (resume answer) with
      | none => none
      | some (value,trace) => some (value,{query,answer}::trace)

/-- A retained successful trace proves execution and authenticates each answer
at that query's own world; no oracle implementation is inferred. -/
theorem scriptedTrace_sound {α : Type} (rows : ScriptedResponder) (tree : SolI α)
    (value : α) (trace : Interaction.Transcript)
    (run : scriptedTrace rows tree=some (value,trace)) :
    Interaction.Executes tree trace (.ok value) ∧ ScriptedCompatible rows trace := by
  induction tree generalizing value trace with
  | done result =>
    cases result with
    | error err => cases run
    | ok out =>
      simp only [scriptedTrace,Option.some.injEq,Prod.mk.injEq] at run
      obtain ⟨rfl,rfl⟩ := run
      exact ⟨.done _,by simp [ScriptedCompatible]⟩
  | request query resume ih =>
    simp only [scriptedTrace] at run
    cases hit : scriptedAnswer? rows query with
    | none => simp [hit] at run
    | some answer =>
      cases next : scriptedTrace rows (resume answer) with
      | none => simp [hit,next] at run
      | some pair =>
        obtain ⟨out,tail⟩ := pair
        simp only [hit,next,Option.some.injEq,Prod.mk.injEq] at run
        obtain ⟨rfl,rfl⟩ := run
        obtain ⟨execution,compatible⟩ := ih answer out tail next
        refine ⟨.request answer execution,?_⟩
        intro event member
        rcases List.mem_cons.mp member with same|member
        · subst event;exact hit
        · exact compatible event member

def publicCloneCode : List Byte :=
  [0x36,0x3d,0x3d,0x37,0x3d,0x3d,0x3d,0x36,0x3d,0x73] ++
  wordToBytesBE 20 256 ++
  [0x5a,0xf4,0x3d,0x82,0x80,0x3e,0x90,0x3d,0x91,0x60,0x2b,0x57,0xfd,0x5b,0xf3] ++
  wordToBytesBE 32 2 ++ wordToBytesBE 32 0 ++ wordToBytesBE 32 3

def publicCloneState (c : Context) : State :=
  let seed := {State.empty with
    immutables:=State.empty.immutables.insert "targetPriceErrorForDispute" (.word 1)}
  adoptWorld (snapshotWorld {c with accountCodes:=[(c.self,publicCloneCode)]} seed) c seed

def floorWire := wordToBytesBE 4 1288540435
def exposureWire := wordToBytesBE 4 2603245787 ++ wordToBytesBE 32 0
def repWire := wordToBytesBE 4 2328446634 ++ wordToBytesBE 32 0

def publicCloneRows (rep : Nat) : ScriptedResponder := [
  .call {
    kind := .staticcall, target := 2, calldata := floorWire,
    success:=true,output:=wordToBytesBE 32 7},
  .call {
    kind := .staticcall, target := 2, calldata := exposureWire,
    success:=true,output:=wordToBytesBE 32 11},
  .call {
    kind := .staticcall, target := 2, calldata := repWire,
    success:=true,output:=wordToBytesBE 32 rep}]

/-- Public selector dispatch, including its epilogue, with output and transcript
retained together. A missing call or unmatched answer fails closed. -/
def publicMinimumTrace (contract : Contract) (rep price : Nat) :
    Option (CallResult × Interaction.Transcript) := do
  let call ← contract.call 200 (.selector 0xfa2b13dc) (publicCloneState contract.context) [.word price]
  scriptedTrace (publicCloneRows rep) call

/-- Every successful retained public result has its exact selector entry,
execution and caller-indexed compatible transcript. Success is an explicit
computed-result premise; this theorem does not universalize the examples. -/
theorem publicMinimumTrace_sound (contract : Contract) (rep price : Nat)
    (result : CallResult) (trace : Interaction.Transcript)
    (run : publicMinimumTrace contract rep price=some (result,trace)) :
    ∃ call, contract.call 200 (.selector 0xfa2b13dc) (publicCloneState contract.context)
        [.word price]=some call ∧
      Interaction.Executes call trace (.ok result) ∧ ScriptedCompatible (publicCloneRows rep) trace := by
  unfold publicMinimumTrace at run
  cases entry : contract.call 200 (.selector 0xfa2b13dc) (publicCloneState contract.context) [.word price] with
  | none => simp [entry] at run
  | some call =>
    simp only [entry] at run
    exact ⟨call,rfl,scriptedTrace_sound _ _ _ _ run⟩

def publicTraceCalls (trace : Interaction.Transcript) : List (Nat × List Byte × List Byte) :=
  trace.filterMap fun event => match event with
    | ⟨.external _ (.call request),answer⟩ =>
      some (addressToWord request.codeAddress,byteArrayToBytes request.calldata,byteArrayToBytes answer.returnData)
    | _ => none

def publicExpectedCalls (rep : Nat) : List (Nat × List Byte × List Byte) := [
  (2,floorWire,wordToBytesBE 32 7),
  (2,exposureWire,wordToBytesBE 32 11),
  (2,repWire,wordToBytesBE 32 rep)]


def callsMatch (rep : Nat) (trace : Interaction.Transcript) : Bool :=
  trace.length == 3 && publicTraceCalls trace == publicExpectedCalls rep

-- The two early guards must reject before any external query.
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => throw (IO.userError "translation failed")
  | .ok model =>
    match publicMinimumTrace model.core 101 0 with
    | some (.reverted _ (.error "Initial oracle price zero"),[]) => IO.println "PASS zero"
    | _ => throw (IO.userError "zero price")
    match publicMinimumTrace model.core 101 1 with
    | some (.reverted _ (.error "Oracle liquidation price is zero"),[]) => IO.println "PASS liquidation"
    | _ => throw (IO.userError "zero liquidation")
    match publicMinimumTrace model.core 101 (10^18) with
    | some (.returned _ [.word 8],trace) =>
      unless callsMatch 101 trace do throw (IO.userError "success transcript")
      IO.println "PASS success"
    | _ => throw (IO.userError "success")
    match publicMinimumTrace model.core (2^256-1) 2 with
    | some (.reverted _ (.panic 17),trace) =>
      unless callsMatch (2^256-1) trace do throw (IO.userError "overflow transcript")
      IO.println "PASS overflow"
    | _ => throw (IO.userError "overflow")

end Inv48.Main8310
#print axioms Inv48.Main8310.scriptedTrace_sound
#print axioms Inv48.Main8310.publicMinimumTrace_sound
