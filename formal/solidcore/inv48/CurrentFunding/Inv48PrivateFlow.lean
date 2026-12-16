import Inv48PrivateJoin
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def quoteCopySite (body : Stmt) : Bool := match atPath body [5,4] with
  | some (Stmt.block
          [Stmt.varDecl
             (Ty.uint256)
             "_ic_arg_0"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.var "proposedRepPerEthPrice"))),
           Stmt.varDecl
             (Ty.uint256)
             "_ic_arg_1"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.var "requestedInitialAttoWeth"))),
           Stmt.varDecl
             (Ty.uint256)
             "_ic_arg_2"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.var "bountyAttoEth"))),
           Stmt.memoryVarDecl
             (Ty.tuple
               [Ty.uint256,
                Ty.uint256,
                Ty.uint256,
                Ty.uint256])
             "_ret__quoteReportFunding_0"
             none,
           Stmt.captureReturn
             ["_ret__quoteReportFunding_0"]
             (Stmt.internalCall
               ["_ret__quoteReportFunding_0"]
               "__internal__quoteReportFunding(uint256,uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
               [Expr.var "_ic_arg_0",
                Expr.var "_ic_arg_1",
                Expr.var "_ic_arg_2"]),
           Stmt.assign
             (LValue.var "_sol_hoist_0")
             (Expr.var "_ret__quoteReportFunding_0")]) => true
  | _ => false

theorem quote_copy_source (body : Stmt) (valid : quoteCopySite body=true) :
    atPath body [5,4]=some (quoteBlock [quoteCopy]) := by
  unfold quoteCopySite at valid
  split at valid
  · assumption
  · contradiction

theorem suffix_path (body suffix tail k)
    (shape : body=.block (entryRows ++ [.block (prefixRows ++ suffix)] ++ tail)) :
    atPath body [5,4+k]=suffix[k]? := by
  rw [shape]
  change ((entryRows ++ [.block (prefixRows ++ suffix)] ++ tail)[5]?).bind (fun s => atPath s [4+k])=_
  rw [List.append_assoc,List.getElem?_append_right (by decide : entryRows.length≤5)]
  change atPath (.block (prefixRows ++ suffix)) [4+k]=_
  change ((prefixRows ++ suffix)[4+k]?).bind (fun s => atPath s [])=_
  rw [List.getElem?_append_right (by change 4≤4+k;omega : prefixRows.length≤4+k)]
  change (suffix[4+k-4]?).bind some=_
  simp

theorem four_rows {α : Type} (rows : List α) (a b c d : α)
    (h0 : rows[0]?=some a) (h1 : rows[1]?=some b)
    (h2 : rows[2]?=some c) (h3 : rows[3]?=some d) :
    ∃ tail, rows=[a,b,c,d]++tail := by
  cases rows with
  | nil => simp at h0
  | cons x rows =>
    simp only [List.getElem?_cons_zero,Option.some.injEq] at h0
    subst x
    cases rows with
    | nil => simp at h1
    | cons x rows =>
      simp only [List.getElem?_cons_succ,List.getElem?_cons_zero,Option.some.injEq] at h1
      subst x
      cases rows with
      | nil => simp at h2
      | cons x rows =>
        simp only [List.getElem?_cons_succ,List.getElem?_cons_zero,Option.some.injEq] at h2
        subst x
        cases rows with
        | nil => simp at h3
        | cons x rows =>
          simp only [List.getElem?_cons_succ,List.getElem?_cons_zero,Option.some.injEq] at h3
          subst x
          exact ⟨rows,rfl⟩

/-- Exact source indices establish that no statement intervenes between the
quote's return copy, its alias and the escrow argument block. -/
theorem flow_source (body suffix tail)
    (shape : body=.block (entryRows ++ [.block (prefixRows ++ suffix)] ++ tail))
    (quoteSite : quoteCopySite body=true) (transport : transportSite body=true)
    (escrow : escrowSite body=true) :
    ∃ escrowSuffix later, suffix=[quoteBlock [quoteCopy],
      .memoryVarDecl quoteType "quote" (some (.var hoist)),
      .varDecl .address "escrow" none,escrowBlock escrowSuffix]++later := by
  have q := quote_copy_source body quoteSite
  obtain ⟨_,aliasSite,decl⟩ := transport_source body transport
  obtain ⟨es,escrow⟩ := escrow_source body escrow
  rw [suffix_path body suffix tail 0 shape] at q
  have a : suffix[1]?=some (.memoryVarDecl quoteType "quote" (some (.var hoist))) := by
    simpa only [suffix_path body suffix tail 1 shape,hoist] using aliasSite
  have d : suffix[2]?=some (.varDecl .address "escrow" none) := by
    simpa only [suffix_path body suffix tail 2 shape] using decl
  have e : suffix[3]?=some (escrowBlock es) := by
    simpa only [suffix_path body suffix tail 3 shape] using escrow
  obtain ⟨later,joined⟩ := four_rows suffix _ _ _ _ q a d e
  exact ⟨es,later,joined⟩

/-- A whole private invocation determines the original quote arguments and the
escrow continuation together. Funding facts concern that observed callee result;
there are no independent quote, bounty, gas or escrow checkpoints. -/
theorem request_quote_escrow (n t c r body trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inputs r p supplied bounty gas) (valid : prefixSite body=true)
    (quoteSite : quoteCopySite body=true) (transport : transportSite body=true)
    (escrow : escrowSite body=true)
    (params : ∀ fn, t.lookup? quoteKey=some fn → fn.params=requestParams.take 3)
    (run : ExecutesOK (Stmt.eval (n+8) t c r body) trace (.normal after)) :
    ∃ (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv) (result : Result)
      (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved) ∧
      entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      ExecutesOK (Stmt.eval (n+3) t {c with checked:=true} entered fn.body) bodyTrace result ∧
      ∀ callee id a rep halt fee,
        fn.returns=[⟨"quote",quoteType,false⟩] → result=.normal callee →
        callee.lookupLocal? "quote"=some (.memoryRef id) →
        callee.loadMemory? id=some (quoteTuple a rep halt fee) → a<R → rep<R → halt<R →
        NumericCallee (n+3) t c escrowKey
          [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  obtain ⟨before,inside,suffix,tail,later,old,frame,rest,shape,retained,allocated,ordered⟩ :=
    request_suffix n t c r body trace after p supplied bounty gas hp hs hb hg inputs valid run
  obtain ⟨es,endRows,suffixEq⟩ := flow_source body suffix tail shape quoteSite transport escrow
  rw [suffixEq] at ordered
  obtain ⟨escrowAfter,_,_,_,flow,_⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨fn,entered,result,bodyTrace,found,entry,actual,joined⟩ :=
    quote_then_escrow (n+3) t c before es _ escrowAfter p supplied bounty gas old frame rest
      hp hs hb hg retained allocated flow
  obtain ⟨P,S,B,_,_⟩ := quote_entry fn _ entered _ p supplied bounty (params fn found) entry
  exact ⟨fn,_,entered,_,result,bodyTrace,found,entry,P,S,B,actual,joined⟩

def quoteSignature (fn : InternalFunction) : Bool := match fn.params,fn.returns with
  | [⟨"proposedRepPerEthPrice",.uint256,false⟩,⟨"requestedInitialAttoWeth",.uint256,false⟩,
      ⟨"bountyAttoEth",.uint256,false⟩],
    [⟨"quote",.tuple [.uint256,.uint256,.uint256,.uint256],false⟩] => true
  | _,_ => false

theorem quote_signature (fn : InternalFunction) (valid : quoteSignature fn=true) :
    fn.params=requestParams.take 3 ∧ fn.returns=[⟨"quote",quoteType,false⟩] := by
  unfold quoteSignature at valid
  split at valid
  · exact ⟨by assumption,by assumption⟩
  · contradiction

def escrowParams : List BindingDecl := [⟨"sponsor",.address,false⟩,
  ⟨"wethAmount",.uint256,false⟩,⟨"repAmount",.uint256,false⟩,
  ⟨"haltAmount",.uint256,false⟩,⟨"bounty",.uint256,false⟩,⟨"callbackGasLimit",.uint256,false⟩]

def escrowSignature (fn : InternalFunction) : Bool := match fn.params with
  | [⟨"sponsor",.address,false⟩,⟨"wethAmount",.uint256,false⟩,⟨"repAmount",.uint256,false⟩,
      ⟨"haltAmount",.uint256,false⟩,⟨"bounty",.uint256,false⟩,⟨"callbackGasLimit",.uint256,false⟩] => true
  | _ => false

theorem escrow_signature (fn : InternalFunction) (valid : escrowSignature fn=true) :
    fn.params=escrowParams := by
  unfold escrowSignature at valid
  split at valid
  · assumption
  · contradiction

/-- The selected escrow invocation binds the actual caller and funding fields
in its own parameter frame, retaining the caller's memory and saved locals. -/
theorem escrow_entry (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv)
    (sponsor weth rep halt bounty gas : Nat) (params : fn.params=escrowParams)
    (entry : internalCallEnter? fn [.word sponsor,.word weth,.word rep,.word halt,.word bounty,.word gas]
      caller=some (entered,saved)) :
    entered.lookupLocal? "sponsor"=some (.word sponsor) ∧
      entered.lookupLocal? "wethAmount"=some (.word weth) ∧
      entered.lookupLocal? "repAmount"=some (.word rep) ∧
      entered.lookupLocal? "haltAmount"=some (.word halt) ∧
      entered.lookupLocal? "bounty"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      saved=caller.locals ∧ entered.memory=caller.memory := by
  simp [internalCallEnter?,InternalFunction.initialFrame?,params,escrowParams,
    BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,Ty.coerceValue?] at entry
  obtain ⟨same,rfl⟩ := entry
  subst entered
  simp [Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]

/-- This body is the actual numeric escrow callee, ready for constructor,
collateral-pull, REP-return and start obligations. No replacement-token or
canonical-ledger facts are inferred merely from reaching it. -/
theorem numeric_escrow_entry (n t c weth rep halt bounty gas)
    (params : ∀ fn, t.lookup? escrowKey=some fn → fn.params=escrowParams)
    (actual : NumericCallee n t c escrowKey
      [.word c.sender,.word weth,.word rep,.word halt,.word bounty,.word gas]) :
    ∃ (fn : InternalFunction) (entered : Runtime) (result : Result) (trace : Interaction.Transcript),
      t.lookup? escrowKey=some fn ∧
      entered.lookupLocal? "sponsor"=some (.word c.sender) ∧
      entered.lookupLocal? "wethAmount"=some (.word weth) ∧
      entered.lookupLocal? "repAmount"=some (.word rep) ∧
      entered.lookupLocal? "haltAmount"=some (.word halt) ∧
      entered.lookupLocal? "bounty"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) trace result := by
  obtain ⟨fn,caller,entered,saved,result,trace,found,entry,body⟩ := actual
  obtain ⟨S,W,R,H,B,G,_,_⟩ := escrow_entry fn caller entered saved c.sender weth rep halt bounty gas
    (params fn found) entry
  exact ⟨fn,entered,result,trace,found,S,W,R,H,B,G,body⟩

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.quote_copy_source
#print axioms Inv48.PrivatePrefix.suffix_path
#print axioms Inv48.PrivatePrefix.four_rows
#print axioms Inv48.PrivatePrefix.flow_source
#print axioms Inv48.PrivatePrefix.request_quote_escrow

#print axioms Inv48.PrivatePrefix.quote_signature

#print axioms Inv48.PrivatePrefix.escrow_signature
#print axioms Inv48.PrivatePrefix.escrow_entry
#print axioms Inv48.PrivatePrefix.numeric_escrow_entry
