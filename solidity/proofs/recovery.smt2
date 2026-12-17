; Run z3 recovery.smt2. Every query must return unsat.
; Mathematical integers model Math.mulDiv with a full-width intermediate.
; For 0 <= position <= total the quotient fits whenever the amount fits.
(set-logic QF_NIA)
(declare-const amount Int)
(declare-const total Int)
(declare-const a Int)
(declare-const b Int)
(declare-const c Int)
(assert (and (>= amount 0) (> total 0) (<= 0 a) (<= a b) (<= b c) (<= c total)))
(define-fun cumulative ((x Int)) Int (div (* amount x) total))
(define-fun payout ((x Int) (y Int)) Int (- (cumulative y) (cumulative x)))

; The same step is used for question shares -> units and units -> unassigned cash.
; Any next partial claim spends a nonnegative amount within the remaining budget.
(push)
(assert (not (and (<= 0 (cumulative a)) (<= 0 (payout a b)) (<= (+ (cumulative a) (payout a b)) amount))))
(check-sat)
(pop)

; Refining an interval at any split cannot change its aggregate payout.
; Induction over adjacent splits then covers any finite partition.
(push)
(assert (not (= (+ (payout a b) (payout b c)) (payout a c))))
(check-sat)
(pop)

; Complete coverage consumes every unit.
(push)
(assert (not (= (payout 0 total) amount)))
(check-sat)
(pop)

; A single payment differs from the exact fractional entitlement by less than one.
; This does not imply that changing claimant order preserves individual payouts.
(define-fun errorScaled () Int (- (* total (payout a b)) (* amount (- b a))))
(push)
(assert (not (and (< (- total) errorScaled) (< errorScaled total))))
(check-sat)
(pop)
