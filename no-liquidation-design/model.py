"""Fork economics of Statoblast: today's rules against the no-liquidation design.

Cash is in collateral. A position is (commitment, REP, branch): T true, F false, A abstains.
REP was worth 1 when it was pledged and is worth v when the fork is decided.
Fork cost is excluded, which favours the attacker.
"""
import random
import sys

M = float(sys.argv[1]) if len(sys.argv) > 1 else 2.0   # security multiplier
BACKING = M / 0.95           # REP needed per unit of commitment, with the price margin
CANCEL = 4                   # one confirmed commitment cancels up to this much that chose elsewhere
CONFIRM = 0.8                # a confirmed branch is worth at least this share of parent REP


def rep(pos, branch): return sum(r for _, r, b in pos if b == branch)


def today(cash, pos, v, **_):
    total = sum(c for c, _, _ in pos); chosen = sum(c for c, _, b in pos if b != 'A'); out = {}
    for b in 'TF':
        k = sum(c for c, _, x in pos if x == b)
        out[b] = max(cash * k / total, min(cash * k / chosen if chosen else 0, 0.6 * M * k))
    return out


def capped(cash, pos, b):
    """Today's split, with a cap for contested pools that hold more collateral than commitment."""
    total = sum(c for c, _, _ in pos); chosen = sum(c for c, _, x in pos if x != 'A'); k = sum(c for c, _, x in pos if x == b)
    if not k: return 0
    own = cash * k / total
    if own > k: own = k + (own - k) * max(0, k - CANCEL * (chosen - k)) / k
    return min(cash * k / chosen, max(own, 0.6 * M * k))


def new(cash, pos, v, true_value=1.0, false_value=0.02, priced=True, **_):
    """Branch values are shares of parent REP's value. Without a confirmed branch: today's split with a cap."""
    base = {b: capped(cash, pos, b) for b in 'TF'}; values = dict(T=true_value, F=false_value)
    confirmed = [b for b in 'TF' if priced and values[b] >= CONFIRM]
    if len(confirmed) != 1: return base
    w = confirmed[0]; o = 'F' if w == 'T' else 'T'
    cw, co = (sum(c for c, _, x in pos if x == b) for b in (w, o))
    won = min(cash, max(base[w], M * cw))
    return {w: won, o: min(cash - won, base[o] * max(0, co - CANCEL * cw) / co) if co else 0}


def auction(short, inventory, v, paid):  # paid: collateral paid per unit of REP value
    raised = min(short, inventory * v * paid)
    return raised, raised / paid


def outcome(rule, paid, cash, pos, v, **kw):
    """Attacker profit, the same if it also wins the whole repair auction, true-branch collateral."""
    carried = rule(cash, pos, v, **kw); assert sum(carried.values()) <= cash * (1 + 1e-9)
    raised, sold = auction(cash - carried['T'], sum(r for _, r, _ in pos) - rep(pos, 'T'), v, paid)
    profit = carried['F'] - rep(pos, 'F') * v
    # Buying cheaply is open to everybody. Only REP the attacker itself forfeited is a rebate on its choice.
    rebate = (sold - raised) * rep(pos, 'F') / max(1e-9, sum(r for _, r, _ in pos) - rep(pos, 'T'))
    return profit, profit + rebate, carried['T'] + raised


LOT = 0.95 / M               # today's auction pays at most this per unit of REP value
CASES = [
    ('today', today, LOT, {}),
    ('new, true branch confirmed', new, LOT, {}),
    ('new, not confirmed', new, LOT, dict(priced=False)),
    ('new, false branch confirmed', new, LOT, dict(true_value=.1, false_value=1.0)),
]

if __name__ == '__main__':
    h = lambda c, b, k=1: (c, c * BACKING * k, b)

    def show(title, cash, pos, v):
        print('\n' + title)
        for name, rule, paid, kw in CASES:
            p, q, t = outcome(rule, paid, cash, pos, v, **kw)
            print(f'  {name:46} attacker {p:+6.0f} (with own REP bought back {q:+6.0f})  holders {t:4.0f}/{cash}')
    for v in (1, .5, .2, .05): show(f'50% true, 50% false, REP x{v}', 300, [h(200, 'T'), h(200, 'F')], v)
    for v in (1, .5, .2): show(f'25% true, 25% false, 50% abstain, REP x{v}', 300, [h(200, 'A'), h(100, 'T'), h(100, 'F')], v)
    for v in (1, .5, .2): show(f'10% false, the rest abstain, REP x{v}', 300, [h(360, 'A'), h(40, 'F')], v)
    for v in (.5, .2, .02): show(f'honest sole provider, REP x{v}', 200, [h(200, 'T')], v)
    print('\nOutsider adds fresh, fully backed commitment before the fork and chooses false: best profit (with own REP bought back)')
    def outsider(cash, base, rule, v, kw):
        got = [outcome(rule, LOT, cash, base + [(c, c * BACKING / v, 'F')], v, **kw) for c in (1, 5, 20, 40, 80, 150, 200, 800)]
        return f'{max(g[0] for g in got):+.1f} ({max(g[1] for g in got):+.1f})'
    for v in (1, .2, .05):
        print(f'  full pool, REP x{v}: ' + ', '.join(f'{name} {outsider(300, [h(200, "T"), h(200, "T")], rule, v, kw)}' for name, rule, _, kw in CASES))
    print('  child with cash 300 and commitment 150: ' + ', '.join(f'{name} {outsider(300, [h(150, "T")], rule, 1, kw)}' for name, rule, _, kw in CASES))
    print('  same child, half of its owners choose false: ' + ', '.join(f"REP x{v} {outcome(new, LOT, 300, [h(75, 'T'), h(75, 'F')], v, priced=False)[0]:+.0f}" for v in (1, .8, .6, .5)))
    print('\nChild with cash 300 and commitment 150, not confirmed, REP unchanged: holders')
    for false in (0, 5, 15, 30, 75):
        pos = [h(150 - false, 'T'), h(false, 'F')]
        print(f'  {false} choose false: ' + ', '.join(f'{name} {outcome(rule, LOT, 300, pos, 1, priced=False)[2]:.0f} (attacker {outcome(rule, LOT, 300, pos, 1, priced=False)[0]:+.0f})' for name, rule in (('today', today), ('new', new))))
    for false in range(1, 150):
        pos = [h(150 - false, 'T'), h(false, 'F')]; t = today(300, pos, 1); n = new(300, pos, 1, priced=False)
        assert n['T'] <= t['T'] + 1e-9 and n['F'] <= t['F'] + 1e-9
        v = 1.0
        while v > 0 and n['F'] < false * BACKING * v: v -= .01
        if false in (60, 75, 100, 120, 130, 149): print(f'  {false} of 150 choose false: pays once REP is below x{v:.2f}')
    print('\nDilution: an honest owner (400) and a dust position (1) with extra REP both choose the true branch, cash 300')
    for extra in (1, 9, 19):
        pos = [h(400, 'T'), (1, 400 * BACKING * extra, 'T')]
        print(f'  extra REP {extra}x: ' + ', '.join(f"{name} {rule(300, pos, 1, **kw)['T']:.0f}" for name, rule, _, kw in CASES[:3]))
    random.seed(3); stats = {}
    for _ in range(200_000):
        v = random.choice([1, .9, .8, .65, .5, .35, .2, .1, .05, .02])
        pos = [h(random.uniform(1, 200), random.choice('TTAF'), random.choice([1, 1, 1.3, 2])) for _ in range(random.randint(2, 6))]
        cash = random.uniform(.2, 1) * sum(c for c, _, _ in pos)
        if rep(pos, 'F') == 0 or rep(pos, 'T') == 0: continue
        rich = sum(r for _, r, _ in pos) * v >= cash
        for name, rule, paid, kw in CASES:
            p, q, t = outcome(rule, paid, cash, pos, v, **kw)
            s = stats.setdefault((not rich, name), [0, 0, 0, -9, 0]); s[0] += 1; s[1] += p > 1e-6 * cash; s[2] += q > 1e-6 * cash; s[3] = max(s[3], q / cash); s[4] += t / cash
    print('\n200,000 random forks')
    for poor in (False, True):
        print('  all pledged REP is worth', 'less than' if poor else 'at least', 'the collateral')
        for (x, name), s in stats.items():
            if x == poor: print(f'    {name:46} false pays {100*s[1]/s[0]:5.1f}%  with buyback {100*s[2]/s[0]:5.1f}% (worst {s[3]:+.2f})  true branch funded {100*s[4]/s[0]:5.1f}%')
