# MilestoneEscrow: A Milestone-Based Freelance Payment Escrow with Timeout Protection and Arbitration

CSIT5760 Blockchain and Smart Contracts – Individual Final Project

## 1. Summary

A client locks the full price of a freelance job in ETH, split into 1–10 milestones. The freelancer submits the
milestones in order. Each one is paid when the client approves it, when the client stays silent for the whole review
period, or when the arbiter decides a dispute in the freelancer's favour; otherwise the arbiter refunds the client.
If the deadline passes and nothing is under review, the client takes back what has not been settled. All payments are
credited first and collected with `withdraw()`.

## 2. Deployed contract (Sepolia, chain ID 11155111)

| | |
|---|---|
| Address | `0x4dFA6177A947BC01721AFe30B56CA26a9eBE2e29` |
| Verified source | https://sepolia.etherscan.io/address/0x4dFA6177A947BC01721AFe30B56CA26a9eBE2e29#code |
| Deployment transaction | https://sepolia.etherscan.io/tx/0x7fb257565fc1ded29d13fa56c9a17f1143259bf302a7e93050190e15bde54095 |
| Block / time | 12237460 / 2026-11-29 14:54:12 UTC |
| Repository | https://github.com/JunweiHu0/CSIT5760-MilestoneEscrow |
| Settings | Solidity 0.8.24, optimizer 200 runs, EVM `cancun` |

Full details: `deployment/deployment-information.txt`.

## 3. Prerequisites

- Node.js 22 LTS or newer and npm (developed with Node 26.13.1, npm 11.20)
- For Slither only: Python 3.10+ and `pip install slither-analyzer==0.11.6`
- For Sepolia only: a test account with Sepolia ETH, and an Etherscan API key for verification

## 4. Install

```
npm ci
```

On Windows, if PowerShell blocks `npx`, use `npx.cmd` and `npm.cmd`.

## 5. Compile

```
npx hardhat compile
```

## 6. Test

```
npx hardhat test                  # 68 tests, about 1-2 minutes (T68 is a random invariant test)
npx hardhat coverage              # line / branch coverage
npx hardhat run deployment/demo.js   # a complete 3-milestone job on the local network
node audit/mutation-test.js       # 34 mutants, several minutes
slither . --config-file slither.config.json
```

The compiler warns about `selfdestruct` in `contracts/mocks/TestActors.sol`. That file is used by the tests only
(it forces ETH into the escrow) and is not deployed.

## 7. Deploy

Secrets are kept in Hardhat's configuration variables, outside this folder. Each command asks for the value.

```
npx hardhat vars set SEPOLIA_PRIVATE_KEY     # a test account only
npx hardhat vars set ETHERSCAN_API_KEY
npx hardhat vars set SEPOLIA_RPC_URL         # optional; a public node is the default
npx hardhat run deployment/deploy.js --network sepolia
npx hardhat run deployment/verify.js --network sepolia
npx hardhat run deployment/demo.js   --network sepolia
```

`deploy.js` overwrites `deployment/sepolia.json`. The owner is the deployer unless `ESCROW_OWNER` is set.
To check the existing deployment without any key:

```
npx hardhat run deployment/check-onchain.js --network sepolia
```

## 8. External libraries and tools

| Package | Version | Use |
|---|---|---|
| @openzeppelin/contracts | 5.1.0 | Ownable, Pausable, ReentrancyGuard |
| hardhat | 2.30.0 | compile, test, deploy |
| @nomicfoundation/hardhat-toolbox | 6.1.2 | test and verification plug-ins |
| ethers | 6.17.0 | via toolbox |
| solidity-coverage | 0.8.17 | via toolbox |
| @nomicfoundation/hardhat-verify | 2.1.4 | via toolbox |
| slither-analyzer | 0.11.6 | static analysis |

Exact versions of all packages are in `package-lock.json`.

## 9. Roles and accounts

| Role | Who | May do |
|---|---|---|
| Client | account that calls `createJob` | fund, cancel before acceptance, approve, dispute, reclaim after the deadline |
| Freelancer | named by the client | accept, submit, claim after the review period |
| Arbiter | named by the client, agreed to by the freelancer's acceptance | decide disputed milestones of that job |
| Owner | constructor argument | pause / unpause `createJob` and `acceptJob` only; no access to funds |
| Anyone | | withdraw their own credit, read jobs |

Client, freelancer and arbiter must be three different accounts. The arbiter is assumed to be honest and responsive.

## 10. Interacting with the contract

With Remix or the Etherscan "Write Contract" tab:

1. Client: `createJob(freelancer, arbiter, [amount1, amount2, …], deadline, reviewPeriod)` with value = the exact sum.
   Amounts are in wei, `deadline` is a Unix time in **seconds** (at most 365 days ahead), `reviewPeriod` is in seconds
   (86400 to 2592000).
2. Freelancer: `acceptJob(jobId)`.
3. Freelancer: `submitMilestone(jobId, index, hash)`; `hash` is e.g. the keccak256 of the delivered file.
4. Client: `approveMilestone(jobId, index)` or, within the review period, `disputeMilestone(jobId, index)`.
   If the client does neither: freelancer calls `claimAfterTimeout(jobId, index)` after the review period.
5. Arbiter, if disputed: `resolveDispute(jobId, index, payFreelancer)`.
6. Anyone with a credit: `withdraw()`.

Before acceptance the client can call `cancelJob(jobId)`; after the deadline, `reclaimAfterDeadline(jobId)`.
`getJob`, `getMilestones` and `pendingWithdrawals` show the state. `index` starts at 0 and must be the current milestone.

## 11. Known limitations

- A disputed milestone stays locked until the arbiter acts; there is no arbiter timeout and no replacement.
- Time spent in review or dispute is not added to the deadline, so a slow client reduces the time left for later milestones.
- A dispute costs the client nothing but gas, and an award is all or nothing.
- The contract cannot judge the work; the hash only proves which file was submitted.
- ETH only. ETH forced into the contract (e.g. by `selfdestruct`) cannot be recovered.
- An account that cannot receive ETH cannot withdraw its credit; nobody else is affected.
- If the owner renounces ownership while paused, no new jobs can be created. Running jobs are unaffected.
- Not audited by a third party; test network only.

## 12. Security considerations

- Pull payments: settling only changes credits. `withdraw` is the only function that sends ETH; it clears the credit
  before the call and is `nonReentrant`. It cannot be paused.
- Every restricted function checks the caller and the state. Calls on a milestone name its index, so a transaction
  mined late cannot act on the next milestone (finding F-01).
- Deadlines are limited to 365 days so funds cannot be locked by a wrong unit (finding F-02).
- Addresses, amounts, times and hashes are public on-chain. Do not put personal data or the work itself on-chain.
- Details, tool output and retests: `audit/security-report.md`.

## 13. Folder structure

```
README.md
contracts/     MilestoneEscrow.sol, mocks/TestActors.sol (test only)
tests/         MilestoneEscrow.test.js
deployment/    deployment-information.txt, scripts, records and outputs
audit/         security-report.md, mutation-test.js, evidence/
screenshots/   deployment.png, verification.png, testing.png
package.json, package-lock.json, hardhat.config.js, slither.config.json, .solcover.js
```

## 14. Acknowledgement

Library: OpenZeppelin Contracts 5.1.0 (MIT). Sources consulted are listed in the report; no code was copied from other
escrow projects. AI-assisted content: the contract, tests, scripts and documentation were prepared with AI assistance.
