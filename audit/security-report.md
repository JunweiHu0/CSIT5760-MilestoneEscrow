# Security report – MilestoneEscrow

CSIT5760 Final Project – review date 29 November 2026

## 1. Scope

- In scope: `contracts/MilestoneEscrow.sol` (339 lines), the source deployed and verified at
  `0x4dFA6177A947BC01721AFe30B56CA26a9eBE2e29` on Sepolia. Line numbers refer to this file.
- Out of scope: OpenZeppelin 5.1.0 (used as published), `contracts/mocks/` (test only), the wallet and the RPC provider.
- This is a self-review by the project author, not an independent audit. It does not show that the contract is free of defects.

## 2. Method

| Activity | Tool and version | Command | Evidence |
|---|---|---|---|
| Static analysis | Slither 0.11.6, solc 0.8.24 | `slither . --config-file slither.config.json` | `evidence/slither-output.txt` |
| Unit, role, state and random tests | Hardhat 2.30.0 | `npx hardhat test` | `evidence/test-output.txt` (69 passing) |
| Coverage | solidity-coverage 0.8.17 | `npx hardhat coverage` | `evidence/coverage-output.txt` (100 % statements, branches, functions, lines) |
| Mutation testing | own script | `node audit/mutation-test.js` | `evidence/mutation-output.txt` (34 of 34 killed) |
| Proof of concept for fixed findings | Hardhat, on the pre-review contract | see `evidence/poc-before-fix.js` | `evidence/poc-before-fix-output.txt` |
| Manual review | line by line; topics in section 5 | – | this report |

Severity: High = direct loss of other people's funds without special conditions; Medium = loss or lock of funds under
specific conditions; Low = limited impact or needs a user mistake; Info = no direct impact.

## 3. Findings

| ID | Severity | Title | Location | Status |
|---|---|---|---|---|
| F-01 | Medium | A late approval or dispute acts on the next milestone | submit/approve/dispute/resolve/claim, L212–250, check L308 | Fixed, retested |
| F-02 | Low | No upper limit for the deadline | `createJob`, L147 | Fixed, retested |
| F-03 | Info | Slither: timestamp comparisons (6 results) | L147, 188, 198, 215, 232, 247 | Not a defect, explained |
| F-04 | Info | Slither: low-level call (1 result) | `withdraw`, L262 | Intended, explained |
| F-05 | Medium | An inactive or dishonest arbiter | `resolveDispute`, L238–242 | Accepted (assumption) |
| F-06 | Low | Review and dispute time is not added to the deadline | L198, L215 | Accepted (limitation) |
| F-07 | Info | Ownership can be renounced while paused | L267–274 (Ownable) | Accepted |

### F-01 A late approval or dispute acts on the next milestone (Medium, fixed)

**Description.** In the first version, following the proposal, `approveMilestone(jobId)` and the other milestone functions
always acted on the current milestone. A transaction signed for milestone *n* could be mined after the freelancer had
called `claimAfterTimeout` for *n* and submitted *n+1*; it then applied to *n+1*.

**Impact.** The client pays for a milestone they have not seen. In the proof of concept the client meant to approve a 1 wei
milestone and the freelancer was credited 101 wei. It needs a pending client transaction at the right time, so Medium.

**Remediation.** Every milestone function takes the milestone index; `_current` (L308) reverts with `WrongMilestone` if it is
not the current one. This changes the interface described in the proposal.

**Retest.** T30 and T31 repeat the two sequences and revert; T23 rejects a skipped milestone; mutant M19 (check removed) is
killed by T23. The proof of concept only passes on `evidence/MilestoneEscrow_before_review.sol.txt`.

### F-02 No upper limit for the deadline (Low, fixed)

**Description.** Any future deadline was accepted, including a value in milliseconds or close to the uint64 maximum.

**Impact.** `reclaimAfterDeadline` is the client's only exit if the freelancer disappears after accepting. With a deadline in
milliseconds it would open after tens of thousands of years. It needs a mistake by the client, so Low.

**Remediation.** `MAX_JOB_DURATION = 365 days` (L51), checked in `createJob` (L147).

**Retest.** T13 checks +365 days (accepted) and one second more (rejected); T14 checks milliseconds and the uint256 maximum;
mutant M09 (limit removed) is killed by T13.

### F-03 Timestamp comparisons (Info)

Slither flags six comparisons with `block.timestamp`. They implement the deadline and review rules, which need a clock.
A proposer can shift a timestamp only by seconds, and the shortest period is one day, so the effect is limited to
transactions sent in the last seconds of a period. Which side of each limit applies is fixed by tests at ±1 s
(T13, T18, T22, T27–T29, T32, T38). Not a defect.

### F-04 Low-level call (Info)

`withdraw` uses `call` so that contract wallets that need more than 2,300 gas can be paid. The result is checked (L263), the
credit is cleared before the call (L260), and the function is `nonReentrant`. T59–T61 cover re-entrant and rejecting
receivers. Intended.

### F-05 Inactive or dishonest arbiter (Medium, accepted)

A disputed milestone can only leave that state through the arbiter; all other exits are closed on purpose (T36). If the
arbiter never acts, that milestone and the later ones stay locked, and the arbiter's decision is final. The proposal
assumes an honest, responsive arbiter. The freelancer sees and agrees to the arbiter by accepting (T17). An arbiter
timeout with a default outcome is future work; any default would favour one side, so it needs a design decision.

### F-06 Review and dispute time is not added to the deadline (Low, accepted)

The deadline is fixed. A client who uses the full review period or disputes leaves the freelancer less time for later
milestones, and can reclaim these after the deadline. Submitted work itself is protected (T40). The parties should choose
a deadline that leaves room for the review periods.

### F-07 Ownership can be renounced while paused (Info, accepted)

No new jobs could then be created or accepted. Running jobs, refunds and withdrawals do not depend on the pause (T64, T65, T69).

## 4. Interpretation of the tool results

- Slither: 8 contracts, 102 detectors, 7 results, all covered by F-03 and F-04. No reentrancy, access-control or
  locked-ether result. Slither did not find F-01 or F-02: both are rule errors, not code patterns, and came from manual review.
- Coverage of 100 % shows that all code runs in the tests, not that the assertions are strong. Mutation testing checks the
  latter for 34 hand-chosen changes; it is not exhaustive.
- M28 (no reentrancy guard) is killed only because T60 expects the guard's error. Without the guard the attack still earns
  nothing, because the credit is already zero (M27, credit not cleared, is killed by T56). The two protections are independent.

## 5. Manual review

| Topic | Result |
|---|---|
| Checks-effects-interactions | One external call in the contract (L262), after all state changes. `_settle` and `_closeAndRefund` make no calls. |
| Reentrancy | Guard on `withdraw` plus CEI. During the call, other functions can be entered, but their state is already consistent. T59, T60. |
| Access control | `onlyClient/onlyFreelancer/onlyArbiter` per job; owner limited to pause. Every wrong role incl. owner tested: T41–T49. |
| Input validation | Addresses, distinct parties, 1–10 milestones, non-zero amounts, exact sum, deadline, review period, non-zero hash: T07–T15, T23. |
| Repeated execution | `Paid`/`Refunded` and `Completed`/`Cancelled` are final; repeats revert: T19, T20, T25, T29, T35, T39, T56. |
| Ether handling | No `receive`; exact payment; pull payments; contract balance = escrowed + credited after each of 1,500 random calls (T68). |
| State transitions | Every function in every state: T50–T55. |
| Denial of service | Loop bounded by 10; a failing receiver blocks only itself (T61); no exit needs the owner. Remaining: F-05. |
| Timestamps | F-03. |
| Front-running | F-01. A client can cancel before the freelancer's acceptance is mined; the acceptance then reverts without loss. |
| Integer arithmetic | Checked arithmetic; overflow of the sum reverts (T10); casts follow range checks (L160). |
| Privacy | Addresses, amounts, times and hashes are public. Only a hash of the work is stored; a hash of guessable content can be guessed. |
| Emergency control | Pause stops new commitments only (T63–T65); the owner has no path to funds. |

## 6. Retest

After the fixes, all 69 tests pass, coverage is 100 %, 34 of 34 mutants are killed, and Slither reports only F-03 and F-04.
The deployed runtime code is byte-identical to the build that was tested (`deployment/onchain-check-output.txt`).
Remaining risks: F-05, F-06, F-07 and the limitations listed in the README.
