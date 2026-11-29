// Checks that the tests can fail: each mutant removes or weakens one rule of the contract, and at least one
// test must then fail. Works on a temporary copy; the project is not changed.
// Usage (from the project root): node audit/mutation-test.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const MUTANTS = [
  ["no client check", "if (msg.sender != _existing(jobId).client) revert NotClient();", "_existing(jobId);"],
  ["no freelancer check", "if (msg.sender != _existing(jobId).freelancer) revert NotFreelancer();", "_existing(jobId);"],
  ["no arbiter check", "if (msg.sender != _existing(jobId).arbiter) revert NotArbiter();", "_existing(jobId);"],
  ["no exact-sum check", "if (total != msg.value) revert AmountMismatch();", ""],
  ["sum may be below value", "total != msg.value", "total > msg.value"],
  ["zero amounts allowed", "if (amount == 0) revert ZeroAmount();", ""],
  ["11 milestones allowed", "count > MAX_MILESTONES", "count > MAX_MILESTONES + 1"],
  ["deadline = now allowed", "deadline <= block.timestamp ||", "deadline < block.timestamp ||"],
  ["no upper deadline limit (F-02)", "deadline > block.timestamp + MAX_JOB_DURATION", "deadline > type(uint64).max"],
  ["parties may be equal", "freelancer == msg.sender || arbiter == msg.sender || freelancer == arbiter", "freelancer == msg.sender"],
  ["cancel in any state", "if (job.status != JobStatus.Funded) revert InvalidState();\n        uint256 amount", "uint256 amount"],
  ["accept in any state", "if (job.status != JobStatus.Funded) revert InvalidState();\n        if (block", "if (block"],
  ["accept one second late", "if (block.timestamp > job.deadline) revert DeadlinePassed();\n        job.status", "if (block.timestamp > job.deadline + 1) revert DeadlinePassed();\n        job.status"],
  ["submit one second late", "if (block.timestamp > job.deadline) revert DeadlinePassed();\n        milestone", "if (block.timestamp > job.deadline + 1) revert DeadlinePassed();\n        milestone"],
  ["reclaim one second early", "block.timestamp <= job.deadline", "block.timestamp < job.deadline"],
  ["reclaim work under review", "if (_milestones[jobId][job.currentMilestone].status != MilestoneStatus.Pending) revert InvalidState();", ""],
  ["dispute one second late", "block.timestamp > _reviewEnd(job, milestone)", "block.timestamp > _reviewEnd(job, milestone) + 1"],
  ["claim one second early", "block.timestamp <= _reviewEnd(job, milestone)", "block.timestamp < _reviewEnd(job, milestone)"],
  ["no index check (F-01)", "if (index != job.currentMilestone) revert WrongMilestone();", "index = job.currentMilestone;"],
  ["no milestone state check", "if (milestone.status != required) revert InvalidState();", ""],
  ["empty hash allowed", "if (deliverableHash == bytes32(0)) revert EmptyDeliverable();", ""],
  ["arbiter decision inverted", "payFreelancer ? job.freelancer : job.client", "payFreelancer ? job.client : job.freelancer"],
  ["settled amount not recorded", "job.releasedAmount += amount;", ""],
  ["reclaim ignores settled part", "amount = job.totalAmount - job.releasedAmount;", "amount = job.totalAmount;"],
  ["credit overwritten, not added", "pendingWithdrawals[job.client] += amount;", "pendingWithdrawals[job.client] = amount;"],
  ["job never completes", "job.currentMilestone + 1 == job.milestoneCount", "job.currentMilestone == job.milestoneCount"],
  ["credit not cleared", "pendingWithdrawals[msg.sender] = 0;", ""],
  ["no reentrancy guard", "function withdraw() external nonReentrant", "function withdraw() external"],
  ["failed transfer ignored", "if (!ok) revert TransferFailed();", "ok;"],
  ["anyone may pause", "function pause() external onlyOwner", "function pause() external"],
  ["anyone may unpause", "function unpause() external onlyOwner", "function unpause() external"],
  ["withdraw is pausable", "function withdraw() external nonReentrant", "function withdraw() external nonReentrant whenNotPaused"],
  ["createJob ignores pause", "external payable whenNotPaused returns", "external payable returns"],
  ["acceptJob ignores pause", "external whenNotPaused onlyFreelancer(jobId)", "external onlyFreelancer(jobId)"],
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mut-"));
for (const item of ["contracts", "tests", "package.json", "hardhat.config.js"]) {
  fs.cpSync(path.join(ROOT, item), path.join(tmp, item), { recursive: true });
}
fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(tmp, "node_modules"), "junction");
const target = path.join(tmp, "contracts", "MilestoneEscrow.sol");
const original = fs.readFileSync(target, "utf8").replace(/\r\n/g, "\n");

// The random test T68 is left out for speed, so only the deterministic tests count here.
const run = () =>
  spawnSync(process.execPath, [path.join("node_modules", "hardhat", "internal", "cli", "cli.js"), "test", "--bail", "--grep", "^(?!.*T68)"],
    { cwd: tmp, encoding: "utf8" });

const base = run();
if (base.status !== 0) throw new Error("Tests fail on the unchanged contract:\n" + base.stdout + base.stderr);
console.log("Baseline: unchanged contract passes\n");
let killed = 0;
const problems = [];
MUTANTS.forEach(([name, from, to], i) => {
  if (original.split(from).length !== 2) throw new Error(`Mutant "${name}": pattern must occur exactly once`);
  fs.writeFileSync(target, original.replace(from, to));
  const r = run();
  const out = r.stdout + r.stderr;
  const failed = /\d+ failing/.test(out) && (out.match(/^\s+1\) (T\d+|.*T\d+)/m) || [])[1];
  if (failed) killed++;
  else problems.push(name);
  const test = failed ? (failed.match(/T\d+/) || ["?"])[0] : "-";
  console.log(`M${String(i + 1).padStart(2, "0")}  ${failed ? "killed by " + test : "SURVIVED or did not compile"}  ${name}`);
});
fs.rmSync(path.join(tmp, "node_modules"));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${killed} of ${MUTANTS.length} mutants killed`);
if (problems.length) console.log("Not killed: " + problems.join("; "));
