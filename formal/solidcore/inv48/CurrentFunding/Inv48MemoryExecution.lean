import Inv48HoistExecution
open SolidCore.Solidity.Source EvmCompiler.Simulation
-- These private interpreter helpers wrap every aggregate index access.
open Lean Elab Tactic Meta in
elab "unfold_current_quote_index" : tactic => do
  let scope := Name.mkNum `_private.SolidCore.Solidity.Interpreter 0
  for helper in [`SolidCore.Solidity.Source.Runtime.derefIndexContainer,
      `SolidCore.Solidity.Source.Runtime.derefIndexResult,
      `SolidCore.Solidity.Source.Value.isCalldataAggregatePointer] do
    try liftMetaTactic1 fun goal => return some (← unfoldTarget goal (scope ++ helper)) catch _ => pure ()

namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 2000000

def quoteTuple (a b c d : Nat) : Value :=
  .tuple [.word a,.word b,.word c,.word d]

def quoteType : Ty := .tuple [.uint256,.uint256,.uint256,.uint256]

/-- The quote return slot starts as the default four-word tuple in the
actual internal-function entry frame. Signature authentication is explicit. -/
theorem quote_entry_binding (fn : InternalFunction) (runtime : Runtime) (price supplied bounty)
    (params : fn.params = [⟨"proposedRepPerEthPrice",.uint256,false⟩,
      ⟨"requestedInitialAttoWeth",.uint256,false⟩,⟨"bountyAttoEth",.uint256,false⟩])
    (returns : fn.returns = [⟨"quote",quoteType,false⟩]) :
    ∃ entered, internalCallEnter? fn [.word price,.word supplied,.word bounty] runtime =
      some (entered,runtime.locals) ∧
      entered.lookupLocal? "quote" = some (quoteTuple 0 0 0 0) := by
  unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
  rw [params,returns]
  simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
    BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,quoteType,
    Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?,quoteTuple]

theorem allocation_read (runtime : Runtime) (value : Value) :
    (runtime.allocMemory value).1.loadMemory? runtime.nextMemory = some value := by
  simp [Runtime.allocMemory,Runtime.loadMemory?,MemoryMap.lookup?,MemoryMap.insertLoop]

theorem raw_assign_memory (runtime : Runtime) (name value after)
    (assigned : runtime.assignLocalRaw? name value = some after) :
    after.memory = runtime.memory ∧ after.lookupLocal? name = some value := by
  unfold Runtime.assignLocalRaw? at assigned
  cases found : LocalEnv.assign? runtime.locals name value with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found,Option.some.injEq] at assigned
    subst after
    exact ⟨rfl,locals_assign_lookup _ _ _ _ found⟩

/-- The canonical reference is the allocation counter at the executed
localization, not an independently chosen quote fixture. -/
theorem quote_localization (n table context runtime trace after a b c d)
    (entry : runtime.lookupLocal? "quote" = some (quoteTuple a b c d))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.memoryLocalize quoteType "quote")) trace (.ok (.normal after))) :
    trace = [] ∧ after.lookupLocal? "quote" = some (.memoryRef runtime.nextMemory) ∧
      after.loadMemory? runtime.nextMemory = some (quoteTuple a b c d) := by
  simp only [Stmt.eval,Runtime.localizeMemoryLocal,entry] at run
  change Interaction.Executes (match (runtime.allocMemory (quoteTuple a b c d)).1.assignLocalRaw?
      "quote" (.memoryRef runtime.nextMemory) with
      | some updated => pure (Result.normal updated)
      | none => pure (Result.reverted runtime RevertData.typeMismatch)) trace (Except.ok (Result.normal after)) at run
  cases assigned : (runtime.allocMemory (quoteTuple a b c d)).1.assignLocalRaw?
      "quote" (.memoryRef runtime.nextMemory) with
  | none => rw [assigned] at run; cases run
  | some changed =>
    rw [assigned] at run
    cases run
    obtain ⟨memory,binding⟩ := raw_assign_memory _ _ _ _ assigned
    exact ⟨rfl,binding,by unfold Runtime.loadMemory?; rw [memory]; exact allocation_read _ _⟩

/-- A fresh allocation preserves every older cell, independently of the
allocated payload (including the aggregate callee's runtime-code bytes). -/
theorem allocation_preserves_earlier (runtime : Runtime) (value : Value) (id : Nat)
    (earlier : id < runtime.nextMemory) :
    (runtime.allocMemory value).1.loadMemory? id = runtime.loadMemory? id := by
  simp [Runtime.allocMemory,Runtime.loadMemory?,MemoryMap.lookup?,MemoryMap.insertLoop,
    Std.HashMap.getElem?_insert,Nat.ne_of_gt earlier]

/-- Raw reference installation changes only the local environment, so the
allocation frontier established by localization cannot be reset by it. -/
theorem raw_assign_allocation (runtime : Runtime) (name value after)
    (assigned : runtime.assignLocalRaw? name value = some after) :
    after.nextMemory = runtime.nextMemory ∧
      after.nextMemoryByte = runtime.nextMemoryByte := by
  unfold Runtime.assignLocalRaw? at assigned
  cases found : LocalEnv.assign? runtime.locals name value with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found,Option.some.injEq] at assigned
    subst after
    exact ⟨rfl,rfl⟩

/-- Localization advances the frontier past the actual quote id. This proves
the freshness inequality needed by subsequent callee allocations. -/
theorem quote_localization_frontier (n table context runtime trace after a b c d)
    (entry : runtime.lookupLocal? "quote" = some (quoteTuple a b c d))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.memoryLocalize quoteType "quote")) trace (.ok (.normal after))) :
    after.nextMemory = runtime.nextMemory+1 ∧ runtime.nextMemory < after.nextMemory := by
  simp only [Stmt.eval,Runtime.localizeMemoryLocal,entry] at run
  change Interaction.Executes (match (runtime.allocMemory (quoteTuple a b c d)).1.assignLocalRaw?
      "quote" (.memoryRef runtime.nextMemory) with
      | some updated => pure (Result.normal updated)
      | none => pure (Result.reverted runtime RevertData.typeMismatch)) trace (Except.ok (Result.normal after)) at run
  cases assigned : (runtime.allocMemory (quoteTuple a b c d)).1.assignLocalRaw?
      "quote" (.memoryRef runtime.nextMemory) with
  | none => rw [assigned] at run; cases run
  | some changed =>
    rw [assigned] at run
    cases run
    have counter := (raw_assign_allocation _ _ _ _ assigned).1
    change after.nextMemory = runtime.nextMemory+1 at counter
    exact ⟨counter,by omega⟩

/-- An actual resolved tuple write has a concrete memory readback. The four
scalar fields cannot cause nested allocation in memoryStoredValue. -/
theorem quote_rep_cell_write (context runtime id a b c d word after)
    (cell : runtime.loadMemory? id = some (quoteTuple a b c d))
    (write : (ResolvedLValue.valueIndex (.memoryCell id) 1).write context runtime
      (.word word) = .ok after) :
    after.loadMemory? id = some (quoteTuple a word c d) := by
  have read : (ResolvedLValue.memoryCell id).read context runtime =
      .ok (quoteTuple a b c d) := by
    simp [ResolvedLValue.read,ResolvedLValue.readRaw,cell,Runtime.derefMemoryValue,quoteTuple,Bind.bind,Except.bind]
  simp only [ResolvedLValue.write,read] at write
  change (do
    let updated ← (quoteTuple a b c d).setIndex? 1 (.word word)
    (ResolvedLValue.memoryCell id).writeContainer context runtime updated) = .ok after at write
  have index : (quoteTuple a b c d).setIndex? 1 (.word word) =
      .ok (quoteTuple a word c d) := by rfl
  rw [index] at write
  change (match runtime.storeMemory? id (quoteTuple a word c d) with
    | some updated => Except.ok updated
    | none => Except.error RevertData.typeMismatch) = Except.ok after at write
  simp only [Runtime.storeMemory?,cell] at write
  cases write
  simp [Runtime.loadMemory?,MemoryMap.lookup?,MemoryMap.insertLoop]
  rfl

/-- A scalar tuple-field update stores precisely the updated four-word tuple. -/
theorem quote_tuple_cell_write (context runtime id a b c d index word after e f g h)
    (cell : runtime.loadMemory? id = some (quoteTuple a b c d))
    (indexValue : (quoteTuple a b c d).setIndex? index (.word word) =
      .ok (quoteTuple e f g h))
    (write : (ResolvedLValue.valueIndex (.memoryCell id) index).write context runtime
      (.word word) = .ok after) :
    after.loadMemory? id = some (quoteTuple e f g h) := by
  have read : (ResolvedLValue.memoryCell id).read context runtime =
      .ok (quoteTuple a b c d) := by
    simp [ResolvedLValue.read,ResolvedLValue.readRaw,cell,Runtime.derefMemoryValue,
      quoteTuple,Bind.bind,Except.bind]
  simp only [ResolvedLValue.write,read] at write
  change (do
    let updated ← (quoteTuple a b c d).setIndex? index (.word word)
    (ResolvedLValue.memoryCell id).writeContainer context runtime updated) = .ok after at write
  rw [indexValue] at write
  change (match runtime.storeMemory? id (quoteTuple e f g h) with
    | some updated => Except.ok updated
    | none => Except.error RevertData.typeMismatch) = Except.ok after at write
  simp only [Runtime.storeMemory?,cell] at write
  cases write
  simp [Runtime.loadMemory?,MemoryMap.lookup?,MemoryMap.insertLoop]
  rfl

/-- Writes to quote[0], quote[2], and quote[3] preserve the REP field in
actual memory; no disjointness of different fields is merely assumed. -/
theorem quote_other_field_write (context runtime id a b c d index word after)
    (cell : runtime.loadMemory? id = some (quoteTuple a b c d))
    (other : index = 0 ∨ index = 2 ∨ index = 3)
    (write : (ResolvedLValue.valueIndex (.memoryCell id) index).write context runtime
      (.word word) = .ok after) :
    ∃ e g h, after.loadMemory? id = some (quoteTuple e b g h) := by
  rcases other with rfl | rfl | rfl
  · exact ⟨word,c,d,quote_tuple_cell_write _ _ _ _ _ _ _ _ _ _ _ _ _ _ cell rfl write⟩
  · exact ⟨a,word,d,quote_tuple_cell_write _ _ _ _ _ _ _ _ _ _ _ _ _ _ cell rfl write⟩
  · exact ⟨a,c,word,quote_tuple_cell_write _ _ _ _ _ _ _ _ _ _ _ _ _ _ cell rfl write⟩

/-- The canonical local reference determines the exact resolver target and
runtime. No storage-alias or separate resolver-execution premise is needed. -/
theorem quote_rep_resolver (context runtime id)
    (binding : runtime.lookupLocal? "quote" = some (.memoryRef id)) :
    ((LValue.index (.var "quote") (.word 1)).resolveWithRuntime context runtime).caught =
      pure (.ok (.valueIndex (.memoryCell id) 1,runtime)) := by
  simp [LValue.resolveWithRuntime,LValue.toExpr,Expr.resolveLValue,
    Expr.orderFuel,Expr.resolveLValueFuel,Runtime.lookupStorageBase?,binding,
    Expr.evalFuel,ResolvedLValue.readRaw,Value.expectWord,
    SolI.caught,Bind.bind,Pure.pure,Interaction.pure,
    MonadExcept.tryCatch,tryCatchThe,MonadExceptOf.tryCatch]
  rfl

theorem rep_writeback_cell_read (n table context runtime id a b c d word trace after)
    (binding : runtime.lookupLocal? "quote" = some (.memoryRef id))
    (cell : runtime.loadMemory? id = some (quoteTuple a b c d))
    (fit : word < Inv32Division.R)
    (hoist : runtime.lookupLocal? "_sol_hoist_0" = some (.word word))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime repWriteback)
      trace (.ok (.normal after))) :
    trace = [] ∧ after.loadMemory? id = some (quoteTuple a word c d) := by
  obtain ⟨target,resolved,resolution,write⟩ :=
    rep_writeback_execution _ _ _ _ _ _ _ fit hoist run
  rw [quote_rep_resolver _ _ _ binding] at resolution
  cases resolution
  exact ⟨rfl,quote_rep_cell_write _ _ _ _ _ _ _ _ _ cell write⟩

theorem assign_word_memory (runtime : Runtime) (name old word after)
    (previous : runtime.lookupLocal? name = some (.word old))
    (assigned : runtime.assignLocal? name (.word word) = some after) :
    after.memory = runtime.memory := by
  simp only [Runtime.assignLocal?,previous,Value.coerceLike?] at assigned
  cases found : LocalEnv.assign? runtime.locals name (.word word) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found,Option.some.injEq] at assigned
    subst after
    rfl

/-- A scalar return destination excludes the memory-reference assignment
branch. This is the alias condition used to frame whole-call writeback. -/
theorem single_word_return_frame (runtime : Runtime) (name old word after)
    (previous : runtime.lookupLocal? name = some (.word old))
    (assigned : runtime.assignNamedValuesRef? [name] [.word word] = some after) :
    after.memory = runtime.memory ∧
      ∀ other, other ≠ name → after.lookupLocal? other = runtime.lookupLocal? other := by
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  cases found : runtime.assignLocal? name (.word word) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found,Option.some.injEq] at assigned
    subst after
    exact ⟨assign_word_memory _ _ _ _ _ previous found,
      fun other different => assign_word_other _ _ _ _ _ _ different previous found⟩

/-- Successful scalar assignment cannot allocate or advance either memory counter. -/
theorem assign_word_allocation (runtime : Runtime) (name old word after)
    (previous : runtime.lookupLocal? name = some (.word old))
    (assigned : runtime.assignLocal? name (.word word) = some after) :
    after.nextMemory = runtime.nextMemory ∧
      after.nextMemoryByte = runtime.nextMemoryByte := by
  simp only [Runtime.assignLocal?,previous,Value.coerceLike?] at assigned
  cases found : LocalEnv.assign? runtime.locals name (.word word) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found,Option.some.injEq] at assigned
    subst after
    exact ⟨rfl,rfl⟩

/-- The actual entry cleanup is a scalar self-assignment, including resolver
and writeback. In particular it cannot localize or overwrite the quote tuple. -/
theorem cleanup_self_execution (n table context runtime name word trace after)
    (previous : runtime.lookupLocal? name = some (.word word))
    (fit : word < Inv32Division.R)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.assign (.var name) (.castOp .uintCleanup 256 (.var name))))
      trace (.ok (.normal after))) :
    trace = [] ∧ runtime.assignLocal? name (.word word) = some after := by
  have rhs : Expr.eval context runtime (.castOp .uintCleanup 256 (.var name)) =
      pure (.word word,runtime) := by
    change Expr.evalFuel 3 context runtime (.castOp .uintCleanup 256 (.var name)) = _
    apply Inv32Guards.clean 2 _ _ _ _ fit
    exact variable_word_eval _ _ _ _ _ previous
  have preserving := cast_rhs_preserving _ _ _ _ _ _ rhs
  have resolver : ((LValue.var name).resolveWithRuntime context runtime).caught =
      pure (.ok (.local name,runtime)) := by
    simp [LValue.resolveWithRuntime,LValue.toExpr,Expr.resolveLValue,
      Expr.resolveLValueFuel,Runtime.lookupStorageBase?,previous,
      SolI.caught,Pure.pure,Interaction.pure,
      MonadExcept.tryCatch,tryCatchThe,MonadExceptOf.tryCatch]
    rfl
  simp only [Stmt.eval] at run
  split at run
  all_goals
    simp only [rhs,preserving] at run
    obtain ⟨result,_,_,split,expression,tail⟩ := normal_bind _ _ _ _ run
    cases expression
    dsimp only at tail
    rw [resolver] at tail
    obtain ⟨result,_,_,splitTarget,resolution,tail⟩ := normal_bind _ _ _ _ tail
    cases resolution
    dsimp only [ResolvedLValue.write] at tail
    cases assigned : runtime.assignLocal? name (.word word) with
    | none => simp [assigned] at tail; cases tail
    | some changed =>
      simp only [assigned] at tail
      cases tail
      simpa using split.trans (by simpa using splitTarget)

/-- All frame facts needed to carry the quote through each of the three
production parameter cleanups are consequences of its executed writeback. -/
theorem cleanup_self_quote_frame (n table context runtime name word trace after)
    (previous : runtime.lookupLocal? name = some (.word word))
    (fit : word < Inv32Division.R) (different : "quote" ≠ name)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.assign (.var name) (.castOp .uintCleanup 256 (.var name))))
      trace (.ok (.normal after))) :
    trace = [] ∧ after.memory = runtime.memory ∧
      after.nextMemory = runtime.nextMemory ∧
      after.nextMemoryByte = runtime.nextMemoryByte ∧
      after.lookupLocal? "quote" = runtime.lookupLocal? "quote" := by
  obtain ⟨empty,assigned⟩ := cleanup_self_execution _ _ _ _ _ _ _ _ previous fit run
  obtain ⟨counter,bytes⟩ := assign_word_allocation _ _ _ _ _ previous assigned
  exact ⟨empty,assign_word_memory _ _ _ _ _ previous assigned,counter,bytes,
    assign_word_other _ _ _ _ _ _ different previous assigned⟩

def parameterCleanup (name : String) : Stmt :=
  .assign (.var name) (.castOp .uintCleanup 256 (.var name))

/-- Composition over observed normal executions carries the actual quote
binding and allocation frontier across every scalar parameter cleanup. -/
theorem cleanup_sequence_frame (n table context runtime) (names : List String) (trace after)
    (different : ∀ name ∈ names, "quote" ≠ name)
    (words : ∀ name ∈ names, ∃ word, runtime.lookupLocal? name = some (.word word) ∧
      word < Inv32Division.R)
    (run : Ordered (n+1) table context runtime (names.map parameterCleanup) trace after) :
    trace = [] ∧ after.memory = runtime.memory ∧
      after.nextMemory = runtime.nextMemory ∧
      after.nextMemoryByte = runtime.nextMemoryByte ∧
      after.lookupLocal? "quote" = runtime.lookupLocal? "quote" := by
  induction names generalizing runtime trace with
  | nil => cases run; exact ⟨rfl,rfl,rfl,rfl,rfl⟩
  | cons name rest ih =>
    cases run with
    | cons step tail =>
      rename_i mid first later
      obtain ⟨word,read,fit⟩ := words name (by simp)
      obtain ⟨empty,assigned⟩ := cleanup_self_execution _ _ _ _ _ _ _ _ read fit step
      obtain ⟨_,memory,counter,bytes,binding⟩ := cleanup_self_quote_frame
        _ _ _ _ _ _ _ _ read fit (different name (by simp)) step
      have remaining : ∀ other ∈ rest, ∃ value,
          mid.lookupLocal? other = some (Value.word value) ∧ value < Inv32Division.R := by
        intro other member
        obtain ⟨value,previous,bound⟩ := words other (by simp [member])
        by_cases equal : other = name
        · subst other
          exact ⟨word,assign_word_lookup _ _ _ _ _ read assigned,fit⟩
        · exact ⟨value,(assign_word_other _ _ _ _ _ _ equal read assigned).trans previous,bound⟩
      obtain ⟨later,mem,ctr,byt,ref⟩ := ih _ _ (fun other member => different other (by simp [member]))
        remaining tail
      exact ⟨by simp [empty,later],mem.trans memory,ctr.trans counter,
        byt.trans bytes,ref.trans binding⟩

/-- The allocated id is the original entry frontier, even after the observed
parameter cleanup prelude. No independent reference or cell fixture is used. -/
theorem cleanup_then_localization (n table context runtime) (names : List String) (first localized
    prefixTrace localTrace a b c d)
    (different : ∀ name ∈ names, "quote" ≠ name)
    (words : ∀ name ∈ names, ∃ word, runtime.lookupLocal? name = some (.word word) ∧
      word < Inv32Division.R)
    (entry : runtime.lookupLocal? "quote" = some (quoteTuple a b c d))
    (prelude : Ordered (n+1) table context runtime (names.map parameterCleanup) prefixTrace first)
    (localization : Interaction.Executes (Stmt.eval (n+1) table context first
      (.memoryLocalize quoteType "quote")) localTrace (.ok (.normal localized))) :
    prefixTrace = [] ∧ localTrace = [] ∧
      localized.lookupLocal? "quote" = some (.memoryRef runtime.nextMemory) ∧
      localized.loadMemory? runtime.nextMemory = some (quoteTuple a b c d) := by
  obtain ⟨empty,_,counter,_,binding⟩ := cleanup_sequence_frame
    _ _ _ _ _ _ _ different words prelude
  obtain ⟨localEmpty,reference,cell⟩ := quote_localization _ _ _ _ _ _ _ _ _ _
    (binding.trans entry) localization
  rw [counter] at reference cell
  exact ⟨empty,localEmpty,reference,cell⟩

def quoteParameterNames : List String :=
  ["proposedRepPerEthPrice","requestedInitialAttoWeth","bountyAttoEth"]

/-- Extract the canonical allocation from the observed enclosing quote block.
The ordered prefix, localization, and suffix belong to the same execution. -/
theorem quote_initial_allocation (n table context runtime suffix trace final price supplied bounty)
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice" = some (.word price))
    (suppliedRead : runtime.lookupLocal? "requestedInitialAttoWeth" = some (.word supplied))
    (bountyRead : runtime.lookupLocal? "bountyAttoEth" = some (.word bounty))
    (priceFit : price < Inv32Division.R) (suppliedFit : supplied < Inv32Division.R)
    (bountyFit : bounty < Inv32Division.R)
    (entry : runtime.lookupLocal? "quote" = some (quoteTuple 0 0 0 0))
    (run : Interaction.Executes (Stmt.eval (n+2) table context runtime
      (.block (quoteParameterNames.map parameterCleanup ++
        .memoryLocalize quoteType "quote" :: suffix))) trace (.ok (.normal final))) :
    ∃ allocated inner,
      final = inner.popScope ∧
      allocated.lookupLocal? "quote" = some (.memoryRef runtime.nextMemory) ∧
      allocated.loadMemory? runtime.nextMemory = some (quoteTuple 0 0 0 0) ∧
      runtime.nextMemory < allocated.nextMemory ∧
      Ordered (n+1) table context allocated suffix trace inner := by
  obtain ⟨inner,exited,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨first,prefixTrace,remaining,split,prelude,tail⟩ := ordered_split
    _ _ _ _ _ _ _ _ ordered
  cases tail with
  | cons localization suffixRun =>
    rename_i allocated localTrace suffixTrace
    have different : ∀ name ∈ quoteParameterNames, "quote" ≠ name := by
      simp [quoteParameterNames]
    have words : ∀ name ∈ quoteParameterNames, ∃ word,
        runtime.pushScope.lookupLocal? name = some (.word word) ∧ word < Inv32Division.R := by
      intro name member
      simp only [quoteParameterNames,List.mem_cons,List.not_mem_nil,or_false] at member
      rcases member with rfl | rfl | rfl
      · exact ⟨price,(lookup_push_scope _ _).trans priceRead,priceFit⟩
      · exact ⟨supplied,(lookup_push_scope _ _).trans suppliedRead,suppliedFit⟩
      · exact ⟨bounty,(lookup_push_scope _ _).trans bountyRead,bountyFit⟩
    obtain ⟨prefixEmpty,localEmpty,reference,cell⟩ := cleanup_then_localization
      _ _ _ _ _ _ _ _ _ _ _ _ _ different words
      ((lookup_push_scope _ _).trans entry) prelude localization
    have frontier := quote_localization_frontier _ _ _ _ _ _ _ _ _ _
      (by
        have frame := cleanup_sequence_frame _ _ _ _ _ _ _ different words prelude
        exact frame.2.2.2.2.trans ((lookup_push_scope _ _).trans entry)) localization
    have counter := (cleanup_sequence_frame _ _ _ _ _ _ _ different words prelude).2.2.1
    have traceEqual : trace = suffixTrace := by simpa [prefixEmpty,localEmpty] using split
    rw [traceEqual]
    exact ⟨allocated,inner,exited,reference,cell,by simpa only [counter,Runtime.pushScope] using frontier.2,suffixRun⟩

/-- Framing the floor mulDiv uses its whole-call semantics, including nested
product512 execution. Arithmetic fit and current table links stay explicit. -/
theorem floor_call_memory (fuel table context runtime target old a b den trace after)
    (product : Inv32Internal.ProductLinked table)
    (floor : Inv32FloorCall.FloorLinked table)
    (ha : a < Inv32Division.R) (hb : b < Inv32Division.R)
    (hd : den < Inv32Division.R) (positive : 0 < den)
    (fits : a*b/den < Inv32Division.R) (enough : 12 ≤ fuel)
    (X : runtime.lookupLocal? "_ic_arg_0" = some (.word a))
    (Y : runtime.lookupLocal? "_ic_arg_1" = some (.word b))
    (D : runtime.lookupLocal? "_ic_arg_2" = some (.word den))
    (destination : runtime.lookupLocal? target = some (.word old))
    (run : Interaction.Executes (Stmt.eval (fuel+1) table context runtime
      (.internalCall [target] Inv32Bodies.Floor.key
        [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"])) trace (.ok (.normal after))) :
    trace = [] ∧ after.memory = runtime.memory ∧
      ∀ other, other ≠ target → after.lookupLocal? other = runtime.lookupLocal? other := by
  rw [Inv32FloorCall.successAt table product floor fuel context runtime
    "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" [target] a b den
    ha hb hd positive fits X Y D enough] at run
  obtain ⟨empty,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl run
  exact ⟨empty,single_word_return_frame _ _ _ _ _ destination assigned⟩

/-- The REP guard's numeric interpretation follows from its actual memory
cell, rather than an assumed comparison-value observation. -/
theorem rep_guard_from_cell (context runtime id a word c d)
    (binding : runtime.lookupLocal? "quote" = some (.memoryRef id))
    (cell : runtime.loadMemory? id = some (quoteTuple a word c d))
    (fit : word < Inv32Division.R) :
    AuthenticatesBound context runtime pinnedRepCond word (2^128-1) := by
  have expression : Expr.eval context runtime pinnedRepCond =
      pure (.word (boolWord (decide (word ≤ 2^128-1))),runtime) := by
    have clean := Inv32Guards.cleanupWord context.checked word fit
    have boundClean := Inv32Guards.cleanupWord context.checked (2^128-1) (by decide)
    change uintCleanup? context.checked 256 (.word 340282366920938463463374607431768211455) =
      .ok (.word 340282366920938463463374607431768211455) at boundClean
    simp [Expr.eval,pinnedRepCond,Expr.orderFuel,Expr.evalFuel,
      Expr.hasStorageRoot,Expr.hasStorageRefRoot,Runtime.lookupStorageBase?,
      binding,Runtime.derefMemoryValue,cell,quoteTuple,Expr.evalListFuel,
      Bind.bind,Pure.pure,Interaction.pure,
      boundClean,normWord,SolidCore.Solidity.Shared.norm,
      SolidCore.Solidity.Shared.wordModulus,EvmYul.UInt256.size,
      liftM,MonadLiftT.monadLift,MonadLift.monadLift,SolI.ofExcept]
    unfold_current_quote_index
    simp [Value.expectWord,Runtime.derefMemoryValue,Value.index?,
      SolidCore.Solidity.Shared.norm,SolidCore.Solidity.Shared.wordModulus,
      EvmYul.UInt256.size,listGet?]
    rw [clean]
    have compare : BinaryOp.apply context.checked .le (.word word) (.word (2^128-1)) =
        .ok (.word (boolWord (decide (word ≤ 2^128-1)))) := by
      have val (v : Nat) (h : v < Inv32Division.R) :
          (SolidCore.Solidity.Shared.toEvmWord v).val.val = v := by
        change (v%Inv32Division.R)%Inv32Division.R = v
        simp [Nat.mod_eq_of_lt h]
      have truth : (SolidCore.Solidity.Shared.toEvmWord word >
          SolidCore.Solidity.Shared.toEvmWord (2^128-1)) ↔ 2^128-1 < word := by
        change (SolidCore.Solidity.Shared.toEvmWord (2^128-1)).val.val <
          (SolidCore.Solidity.Shared.toEvmWord word).val.val ↔ _
        rw [val _ (by decide),val _ fit]
      simp [BinaryOp.apply,BinaryOp.applyWord,Value.forceAbiLazy,
        BinaryOp.preservesFixedBytesWidth,SolidCore.Solidity.Shared.gtWord,
        SolidCore.Solidity.Shared.liftEvmBinary,EvmYul.UInt256.gt,
        Bool.toUInt256,Bind.bind,Except.bind,Functor.map,Except.map]
      split <;> rename_i cmp
      · have denied : ¬ word ≤ 2^128-1 := by have := truth.mp cmp; omega
        change ¬ word ≤ 340282366920938463463374607431768211455 at denied
        simp [wordTruthy,boolWord,denied]
        decide
      · have allowed : word ≤ 2^128-1 := by
          by_contra denied
          exact cmp (truth.mpr (by omega))
        change word ≤ 340282366920938463463374607431768211455 at allowed
        simp [wordTruthy,boolWord,allowed]
        rfl
    change (do
      let result ← SolI.ofExcept (BinaryOp.apply context.checked .le (.word word) (.word (2^128-1)))
      pure (result,runtime)) = _
    rw [compare]
    rfl
  intro trace value evaluated run
  rw [expression] at run
  cases run
  rfl

/-- The REP comparison premise is derived here from interpreter memory reads.
This bridge deliberately exposes the remaining memory-frame obligation at the
actual guard checkpoint; it does not claim that arbitrary callees preserve it. -/
theorem quote_cell_ceiling_funding (n table context runtime body trace final
    floor minimumRep price supplied id collateral halt baseFee)
    (linked : CurrentQuoteBody table body) (sites : currentSites body = true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final)))
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hx : supplied<Inv32Division.R) (hy : price<Inv32Division.R) (positive : 0<price)
    (X : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_0" = some (.word supplied))
    (Y : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_1" = some (.word price))
    (D : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_2" = some (.word (10^18)))
    (U : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_3" = some (.word 1))
    (canonicalMinimumReads : AuthenticatesBound context
      (recoverGuard minimumPath (n+22) table context runtime body trace final pinnedMinimumCond
        (some "Report funding below minimum") (pinned_guard_sites body sites).1 run).before
      pinnedMinimumCond (Inv48.minimum floor minimumRep price) supplied)
    (quoteBinding : (recoverGuard repWidthPath (n+22) table context runtime body trace final pinnedRepCond
        (some "REP report exceeds uint128") (pinned_guard_sites body sites).2 run).before.lookupLocal? "quote" = some (.memoryRef id))
    (quoteCell : (recoverGuard repWidthPath (n+22) table context runtime body trace final pinnedRepCond
        (some "REP report exceeds uint128") (pinned_guard_sites body sites).2 run).before.loadMemory? id =
      some (quoteTuple collateral (Inv03.ceilQuot (supplied*price) (10^18)) halt baseFee)) :
    CurrentQuoteBody table body ∧ floor ≤ supplied ∧
      minimumRep ≤ Inv03.ceilQuot (supplied*price) (10^18) ∧
      supplied*price ≤ (2^128-1)*10^18 ∧
      Inv03.ceilQuot (supplied*price) (10^18) < Inv32Division.R := by
  have observed := quote_successful_ceiling_checkpoint _ _ _ _ _ _ _ _ _
    sites run links rejectionLinks hx hy X Y D U
  have returnedRepFieldReads := rep_guard_from_cell context _ id collateral
    (Inv03.ceilQuot (supplied*price) (10^18)) halt baseFee quoteBinding quoteCell observed.1
  exact quote_successful_ceiling_funding n table context runtime body trace final
    floor minimumRep price supplied linked sites run links rejectionLinks hx hy positive
    X Y D U canonicalMinimumReads returnedRepFieldReads

#print axioms quote_initial_allocation
#print axioms allocation_preserves_earlier
#print axioms raw_assign_allocation
#print axioms quote_localization_frontier
#print axioms cleanup_sequence_frame
#print axioms cleanup_then_localization
#print axioms assign_word_allocation
#print axioms cleanup_self_execution
#print axioms cleanup_self_quote_frame
#print axioms allocation_read
#print axioms raw_assign_memory
#print axioms quote_localization
#print axioms quote_rep_cell_write
#print axioms quote_rep_resolver
#print axioms rep_writeback_cell_read
#print axioms rep_guard_from_cell
#print axioms quote_tuple_cell_write
#print axioms quote_other_field_write
#print axioms assign_word_memory
#print axioms single_word_return_frame
#print axioms floor_call_memory
#print axioms quote_entry_binding
#print axioms quote_cell_ceiling_funding
end Inv48.MainExecution
