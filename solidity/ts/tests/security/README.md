# Security regression suite

From the repository root, `bun run test:security-regressions` runs every test in this directory and the `audit*Fuzz.test.ts` files one level up. A new test that reproduces a security finding belongs here, in a file named after the behavior it protects.

General protocol behavior belongs in the owning Statoblast, Trading, REP, or OpenOracle suite rather than in this collection.
