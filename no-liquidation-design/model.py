"""Fork economics of Statoblast: collateral follows the owners' choices, then repair auctions refill each branch.

Cash is in collateral. A position is (commitment, REP, branch): T true, F false, A abstains.
REP was worth 1 when it was pledged and is worth v when the fork is decided.
Fork cost is excluded, which favours the attacker.
"""
import random
import sys

M = float(sys.argv[1]) if len(sys.argv) > 1 else 2.0   # security multiplier
BACKING = M / 0.95           # REP needed per unit of commitment, with the price margin


def rep(pos, branch): return sum(r for _, r, b in pos if b == branch)


def split(cash, pos):
    total = sum(c for c, _, _ in pos); chosen = sum(c for c, _, b in pos if b != 'A'); out = {}
    for b in 'TF':
        k = sum(c for c, _, x in pos if x == b)
        out[b] = max(cash * k / total, min(cash * k / chosen if chosen else 0, 0.6 * M * k))
    return out


def auction(short, inventory, v, paid):  # paid: collateral paid per unit of REP value
    raised = min(short, inventory * v * paid)
    return raised, raised / paid


def outcome(cash, pos, v):
    """Attacker profit, the same if it also wins the whole repair auction, true-branch collateral."""
    carried = split(cash, pos); assert sum(carried.values()) <= cash * (1 + 1e-9)
    raised, sold = auction(cash - carried['T'], sum(r for _, r, _ in pos) - rep(pos, 'T'), v, LOT)
    profit = carried['F'] - rep(pos, 'F') * v
    # Buying cheaply is open to everybody. Only REP the attacker itself forfeited is a rebate on its choice.
    rebate = (sold - raised) * rep(pos, 'F') / max(1e-9, sum(r for _, r, _ in pos) - rep(pos, 'T'))
    return profit, profit + rebate, carried['T'] + raised


LOT = 0.95 / M               # the auction pays at most this per unit of REP value

if __name__ == '__main__':
    h = lambda c, b, k=1: (c, c * BACKING * k, b)

    def show(title, cash, pos, v):
        p, q, t = outcome(cash, pos, v)
        print(f'  {title:46} attacker {p:+6.0f} (with own REP bought back {q:+6.0f})  holders {t:4.0f}/{cash}')
    for v in (1, .5, .2, .05): show(f'50% true, 50% false, REP x{v}', 300, [h(200, 'T'), h(200, 'F')], v)
    for v in (1, .5, .2): show(f'25% true, 25% false, 50% abstain, REP x{v}', 300, [h(200, 'A'), h(100, 'T'), h(100, 'F')], v)
    for v in (1, .5, .2): show(f'10% false, the rest abstain, REP x{v}', 300, [h(360, 'A'), h(40, 'F')], v)
    for v in (.5, .2, .02): show(f'honest sole provider, REP x{v}', 200, [h(200, 'T')], v)
    for false in (0, 15, 75): show(f'child with commitment 150, {false} choose false', 300, [h(150 - false, 'T'), h(false, 'F')], 1)
    print('\nOutsider adds fresh, fully backed commitment before the fork and chooses false: best profit (with own REP bought back)')

    def outsider(cash, base, v):
        got = [outcome(cash, base + [(c, c * BACKING / v, 'F')], v) for c in (1, 5, 20, 40, 80, 150, 200, 800)]
        return f'{max(g[0] for g in got):+.1f} ({max(g[1] for g in got):+.1f})'
    for v in (1, .2, .05): print(f'  full pool, REP x{v}: {outsider(300, [h(200, "T"), h(200, "T")], v)}')
    print(f'  child with cash 300 and commitment 150: {outsider(300, [h(150, "T")], 1)}')
    random.seed(3); stats = {}
    for _ in range(200_000):
        v = random.choice([1, .9, .8, .65, .5, .35, .2, .1, .05, .02])
        pos = [h(random.uniform(1, 200), random.choice('TTAF'), random.choice([1, 1, 1.3, 2])) for _ in range(random.randint(2, 6))]
        cash = random.uniform(.2, 1) * sum(c for c, _, _ in pos)
        if rep(pos, 'F') == 0 or rep(pos, 'T') == 0: continue
        poor = sum(r for _, r, _ in pos) * v < cash
        p, q, t = outcome(cash, pos, v)
        s = stats.setdefault(poor, [0, 0, 0, -9, 0]); s[0] += 1; s[1] += p > 1e-6 * cash; s[2] += q > 1e-6 * cash; s[3] = max(s[3], q / cash); s[4] += t / cash
    print('\n200,000 random forks')
    for poor, s in sorted(stats.items()):
        print(f'  pledged REP worth {"less than" if poor else "at least"} the collateral: false pays {100*s[1]/s[0]:5.1f}%  with buyback {100*s[2]/s[0]:5.1f}% (worst {s[3]:+.2f})  true branch funded {100*s[4]/s[0]:5.1f}%')
