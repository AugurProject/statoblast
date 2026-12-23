; Run z3 economics.smt2. Every query must return unsat.
; These are arithmetic lemmas over mathematical integers, assuming valid inputs
; and successful contract arithmetic. They do not model calls or token transfers.
(set-logic QF_NIA)
(declare-const x Int)
(declare-const y Int)
(declare-const factor Int)
(declare-const dx Int)
(declare-const dy Int)
; Successful YES/NO swaps in either direction. The effective input factor is
; 10000 minus the fee in basis points. Fees stay in the pair.
(assert (and (> x 0) (> y 0) (> factor 0) (<= factor 10000) (> dx 0) (> dy 0) (< dy y)))
(define-fun productFalls () Bool (< (* (+ x dx) (- y dy)) (* x y)))
(push)
(assert (= dy (div (* y dx factor) (+ (* x 10000) (* dx factor)))))
(assert productFalls)
(check-sat)
(pop)
(push)
(define-fun denominator () Int (* (- y dy) factor))
(assert (= dx (div (+ (* x dy 10000) (- denominator 1)) denominator)))
(assert productFalls)
(check-sat)
(pop)

; SecurityPoolCapitalMath caps each fill by the unpaid vested takeover reward. A tenth
; is available when the clock starts and the rest vests linearly over two hours.
; principal is source REP plus takeover rewards paid for this observation.
; If the prior payments cover the current allowance the next reward is zero.
(declare-const principal Int)
(declare-const elapsed Int)
(declare-const paid Int)
(declare-const fill Int)
(declare-const full Int)
(define-fun unlocked () Int (div (* principal (+ (* 7200 1000) (* 9000 (ite (< elapsed 7200) elapsed 7200)))) (* 7200 10000)))
(define-fun available () Int (ite (> unlocked paid) (- unlocked paid) 0))
(define-fun reward () Int (div (* available fill) full))
(push)
(assert (and (>= principal 0) (>= elapsed 0) (<= 0 paid) (<= paid principal) (> fill 0) (<= fill full)))
(assert (not (and (>= reward 0) (<= (+ paid reward) principal)
                  (ite (>= paid unlocked) (= reward 0) (<= (+ paid reward) unlocked)))))
(check-sat)
(pop)

; Reserve the resolution fee before scheduling the holding fee. A normalized
; stream can spend only its remaining budget. If the reserve already exceeds
; the budget, no additional charge can be scheduled.
(declare-const annualBps Int)
(declare-const period Int)
(declare-const budget Int)
(define-fun yearBps () Int (* 10000 365 86400))
(define-fun charge ((seconds Int)) Int (div (+ (* principal annualBps seconds) (- yearBps 1)) yearBps))
(define-fun reserve () Int (charge period))
(define-fun spendable () Int (ite (> budget reserve) (- budget reserve) 0))
(push)
(assert (and (>= principal 0) (<= 0 annualBps) (<= annualBps 10000) (>= period 0) (>= budget 0)))
(assert (not (and (<= 0 spendable) (<= spendable budget) (<= reserve (* period (charge 1))) (= (+ spendable (ite (< budget reserve) budget reserve)) budget))))
(check-sat)
(pop)
