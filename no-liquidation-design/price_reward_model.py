"""Can pool fees pay for a daily OpenOracle report?

A pot takes SHARE of the holding fees. Once the last accepted price is WAIT hours past its eligibility, the offer starts at
pot/1024 and doubles every hour up to the pot. A reporter acts when it is watching and the offer covers its cost plus
MARGIN. Watching lasts two hours on average. Amounts are ETH and the collateral is WETH.
Costs: measured gas plus the whole settlement bounty, because rival settlers can take it.
"""
import math
import random

GAS_REPORT, GAS_SETTLE, GAS_WITHDRAW, GAS_WORST_SETTLE = 600_000, 510_000, 150_000, 780_000   # first three are the reporter's
MARGIN, SHARE, CAP, WAIT = .25, .10, .001, 12          # CAP: largest pot as a share of claims
USABLE = 24 + 780/3600                                 # hours a price serves sales and the leak after eligibility
NANO_ETH = 1e-9


def bounty_now(base): return ((4_000_000*(1 + 1/63) + 310_000)*1.2 + 20_000)*3*(base + 10)*NANO_ETH
def bounty_lean(base): return 2*GAS_WORST_SETTLE*(base + 1)*NANO_ETH
def cost(base, bounty): return (GAS_REPORT + GAS_SETTLE + GAS_WITHDRAW)*(base + .1)*NANO_ETH + bounty(base)


def run(claims, fee, level, bounty, seed, rule='pot/1024', share=SHARE, watching=.8, days=365, step=1/12):
    """Returns reports a year, share of time with a usable price, longest gap in days, share of holding fees spent, reward / cost.

    `age` is hours since the last price became eligible: negative while a report is open. A step is five minutes.
    """
    rng = random.Random(seed); pot = last_paid = spent = need = 0.0; age = 0.0; gas = 0.0; n = usable = 0; longest = 0.0
    steps = int(days*24/step); on = rng.random() < watching; stop = step/2; start = min(1, stop*watching/max(1e-9, 1 - watching))
    income = claims*fee*share/8760*step; calm, shake = .05*step, .22*math.sqrt(step)
    for _ in range(steps):
        gas += -calm*gas + rng.gauss(0, shake)                      # base fee wanders around `level`, mostly within 0.25x to 4x
        age += step; pot = min(CAP*claims, pot + income)
        usable += age < USABLE; longest = max(longest, age)
        on = (rng.random() >= stop) if on else (rng.random() < start)
        if watching >= 1: on = True
        if age < WAIT or not on: continue
        low = {'pot/1024': pot/1024, 'half of last': max(last_paid/2, pot/1024), 'whole pot': pot}[rule]
        offer = min(pot, low*2**min(60, age - WAIT)); price = cost(level*math.exp(gas), bounty)
        if offer >= price*(1 + MARGIN): pot -= offer; spent += offer; need += price; last_paid = offer; age = -8/60; n += 1
    return n*365/days, usable/steps, longest/24, spent/(claims*fee*days/365), spent/need if need else 0


def mean(rows): return [sum(c)/len(rows) for c in zip(*rows)]


if __name__ == '__main__':
    seeds = range(10)
    print('Cost of one report in ETH, by base fee in nanoETH: gas, bounty today, bounty proposed')
    for b in (.2, 1, 5, 20): print(f'  {b:5}: {cost(b, lambda _: 0):.4f}  {bounty_now(b):.3f}  {bounty_lean(b):.4f}')
    for name, bounty in (('today', bounty_now), ('proposed', bounty_lean)):
        print(f'\nBounty {name}. Holding fee 10% a year, {SHARE:.0%} of it for prices, a reporter watches 80% of the time\n  claims ETH  base fee   reports/year  time with a usable price  longest gap, days  share of fees spent  reward/cost')
        for claims in (10, 50, 150, 500, 5_000, 50_000):
            for level in (1, 10):
                n, u, g, s, q = mean([run(claims, .10, level, bounty, seed) for seed in seeds])
                print(f'  {claims:10} {level:9} {n:14.0f} {u:25.0%} {g:18.1f} {s:20.1%} {q:12.1f}')
    print('\nHow the offer starts, by share of time a reporter watches (bounty proposed, 1 nanoETH): usable time, share of fees spent, reward/cost')
    for claims in (500, 5_000, 50_000):
        for rule in ('pot/1024', 'half of last', 'whole pot'):
            row = []
            for w in (1, .8, .5, .3, .1):
                _, u, _, s, q = mean([run(claims, .10, 1, bounty_lean, seed, rule=rule, watching=w) for seed in seeds]); row.append(f'{w:.0%}: {u:4.0%} {s:5.1%} {q:5.1f}x')
            print(f'  {claims:6} ETH {rule:13} ' + ' | '.join(row))
    print('\nLowest claims in ETH for a usable price 95% of the time (bounty proposed)')
    for fee in (.02, .05, .10):
        out = []
        for level in (1, 10):
            for share in (.05, .10, .20):
                claims = 5
                while mean([run(claims, fee, level, bounty_lean, seed, share=share, days=120) for seed in range(6)])[1] < .95: claims *= 1.25
                out.append(f'{claims:7.0f}')
        print(f'  fee {fee:4.0%}: base fee 1 nanoETH, share 5/10/20%: ' + ' '.join(out[:3]) + '   10 nanoETH: ' + ' '.join(out[3:]))
    print('\nSmaller step (1 minute) instead of 5, 5,000 ETH at 1 nanoETH: usable, share of fees spent, reward/cost')
    for step in (1/12, 1/60): _, u, _, s, q = mean([run(5_000, .10, 1, bounty_lean, seed, step=step) for seed in range(4)]); print(f'  {step*60:.0f} min: {u:.0%} {s:.2%} {q:.1f}x')
    print('\nTaking over a round by keeping the first report open with same-price disputes for one hour, share of claims')
    stake = .01; total = sum((.011 if i == 0 else .010)*stake*1.15**i for i in range(7)); print(f'  7 disputes: {total:.3%} (largest pot {CAP:.3%})')
