const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const DAY = 86400;
const REVIEW = 3 * DAY;
const ETH = ethers.parseEther;
const HASH = ethers.id("deliverable");
const JobStatus = { Funded: 0n, Active: 1n, Completed: 2n, Cancelled: 3n };
const MStatus = { Pending: 0n, Submitted: 1n, Disputed: 2n, Paid: 3n, Refunded: 4n };
const AMOUNTS = [ETH("1"), ETH("2"), ETH("3")];
const TOTAL = ETH("6");

async function deploy() {
  const [owner, client, freelancer, arbiter, stranger, client2, freelancer2] = await ethers.getSigners();
  const escrow = await ethers.deployContract("MilestoneEscrow", [owner.address]);
  return { escrow, owner, client, freelancer, arbiter, stranger, client2, freelancer2 };
}

async function create(f, o = {}) {
  const amounts = o.amounts ?? AMOUNTS;
  const deadline = o.deadline ?? (await time.latest()) + 30 * DAY;
  const value = o.value ?? amounts.reduce((a, b) => a + b, 0n);
  const id = await f.escrow.jobCount();
  const tx = await f.escrow
    .connect(o.from ?? f.client)
    .createJob(o.freelancer ?? f.freelancer, o.arbiter ?? f.arbiter, amounts, deadline, o.review ?? REVIEW, { value });
  return { id, tx, deadline };
}

async function funded() {
  const f = await deploy();
  return { ...f, ...(await create(f)) };
}

async function active() {
  const f = await funded();
  await f.escrow.connect(f.freelancer).acceptJob(f.id);
  return f;
}

async function submitted() {
  const f = await active();
  await f.escrow.connect(f.freelancer).submitMilestone(f.id, 0, HASH);
  const reviewEnd = (await time.latest()) + REVIEW;
  return { ...f, reviewEnd };
}

async function disputed() {
  const f = await submitted();
  await f.escrow.connect(f.client).disputeMilestone(f.id, 0);
  return f;
}

// Every state a job can be in, used to prove that each function works in one state only.
async function settledAll() {
  const f = await active();
  for (let i = 0; i < 3; i++) {
    await f.escrow.connect(f.freelancer).submitMilestone(f.id, i, HASH);
    await f.escrow.connect(f.client).approveMilestone(f.id, i);
  }
  return f;
}

async function cancelled() {
  const f = await funded();
  await f.escrow.connect(f.client).cancelJob(f.id);
  return f;
}

const err = (f, promise, name) => expect(promise).to.be.revertedWithCustomError(f.escrow, name);

describe("MilestoneEscrow", () => {
  describe("Deployment", () => {
    it("T01 sets the owner, starts empty and publishes its limits", async () => {
      const f = await loadFixture(deploy);
      expect(await f.escrow.owner()).to.equal(f.owner.address);
      expect(await f.escrow.jobCount()).to.equal(0n);
      expect(await f.escrow.paused()).to.equal(false);
      expect(await f.escrow.MAX_MILESTONES()).to.equal(10n);
      expect(await f.escrow.MIN_REVIEW_PERIOD()).to.equal(BigInt(DAY));
      expect(await f.escrow.MAX_REVIEW_PERIOD()).to.equal(BigInt(30 * DAY));
      expect(await f.escrow.MAX_JOB_DURATION()).to.equal(BigInt(365 * DAY));
    });

    it("T02 rejects the zero address as owner", async () => {
      const f = await loadFixture(deploy);
      await expect(ethers.deployContract("MilestoneEscrow", [ethers.ZeroAddress]))
        .to.be.revertedWithCustomError(f.escrow, "OwnableInvalidOwner");
    });

    it("T03 rejects plain ETH transfers", async () => {
      const f = await loadFixture(deploy);
      await expect(f.client.sendTransaction({ to: f.escrow, value: 1n })).to.be.reverted;
    });

    it("T04 reverts for unknown jobs in every function", async () => {
      const f = await loadFixture(deploy);
      const e = f.escrow;
      for (const call of [
        e.getJob(0), e.getMilestones(0), e.cancelJob(0), e.acceptJob(0), e.reclaimAfterDeadline(0),
        e.submitMilestone(0, 0, HASH), e.approveMilestone(0, 0), e.disputeMilestone(0, 0),
        e.resolveDispute(0, 0, true), e.claimAfterTimeout(0, 0),
      ]) await err(f, call, "JobNotFound");
    });
  });

  describe("createJob", () => {
    it("T05 stores the job, locks the exact sum and emits JobCreated", async () => {
      const f = await loadFixture(deploy);
      const { id, tx, deadline } = await create(f);
      await expect(tx).to.emit(f.escrow, "JobCreated").withArgs(
        id, f.client.address, f.freelancer.address, f.arbiter.address, TOTAL, 3n, deadline, REVIEW
      );
      await expect(tx).to.changeEtherBalances([f.client, f.escrow], [-TOTAL, TOTAL]);
      const job = await f.escrow.getJob(id);
      expect(job.client).to.equal(f.client.address);
      expect(job.freelancer).to.equal(f.freelancer.address);
      expect(job.arbiter).to.equal(f.arbiter.address);
      expect(job.status).to.equal(JobStatus.Funded);
      expect(job.totalAmount).to.equal(TOTAL);
      expect(job.releasedAmount).to.equal(0n);
      expect(job.deadline).to.equal(BigInt(deadline));
      expect(job.reviewPeriod).to.equal(BigInt(REVIEW));
      const ms = await f.escrow.getMilestones(id);
      expect(ms.map((m) => m.amount)).to.deep.equal(AMOUNTS);
      expect(ms.every((m) => m.status === MStatus.Pending && m.submittedAt === 0n)).to.equal(true);
    });

    it("T06 accepts exactly 1 and exactly 10 milestones", async () => {
      const f = await loadFixture(deploy);
      await create(f, { amounts: [1n] });
      await create(f, { amounts: Array(10).fill(1n) });
      expect((await f.escrow.getJob(0)).milestoneCount).to.equal(1n);
      expect((await f.escrow.getJob(1)).milestoneCount).to.equal(10n);
    });

    it("T07 rejects 0 and 11 milestones", async () => {
      const f = await loadFixture(deploy);
      await err(f, create(f, { amounts: [] }), "InvalidMilestoneCount");
      await err(f, create(f, { amounts: Array(11).fill(1n) }), "InvalidMilestoneCount");
    });

    it("T08 rejects a payment 1 wei below or above the sum, and no payment", async () => {
      const f = await loadFixture(deploy);
      for (const value of [TOTAL - 1n, TOTAL + 1n, 0n]) await err(f, create(f, { value }), "AmountMismatch");
    });

    it("T09 rejects a zero milestone in any position", async () => {
      const f = await loadFixture(deploy);
      for (const amounts of [[0n], [0n, 1n], [1n, 0n, 1n], [1n, 0n]]) await err(f, create(f, { amounts }), "ZeroAmount");
    });

    it("T10 rejects amounts whose sum overflows uint256", async () => {
      const f = await loadFixture(deploy);
      await expect(create(f, { amounts: [ethers.MaxUint256, 2n], value: 1n })).to.be.revertedWithPanic(0x11);
    });

    it("T11 rejects a zero freelancer or arbiter", async () => {
      const f = await loadFixture(deploy);
      await err(f, create(f, { freelancer: ethers.ZeroAddress }), "ZeroAddress");
      await err(f, create(f, { arbiter: ethers.ZeroAddress }), "ZeroAddress");
    });

    it("T12 rejects any two equal parties", async () => {
      const f = await loadFixture(deploy);
      await err(f, create(f, { freelancer: f.client }), "PartiesNotDistinct");
      await err(f, create(f, { arbiter: f.client }), "PartiesNotDistinct");
      await err(f, create(f, { arbiter: f.freelancer }), "PartiesNotDistinct");
    });

    it("T13 deadline boundaries: now rejected, now+1 accepted, +365 days accepted, +1 s more rejected (F-02)", async () => {
      const f = await loadFixture(deploy);
      const at = (await time.latest()) + 100;
      for (const [deadline, ok] of [[at, false], [at + 1, true], [at + 365 * DAY, true], [at + 365 * DAY + 1, false]]) {
        const s = await ethers.provider.send("evm_snapshot", []);
        await time.setNextBlockTimestamp(at);
        if (ok) await create(f, { deadline });
        else await err(f, create(f, { deadline }), "InvalidDeadline");
        await ethers.provider.send("evm_revert", [s]);
      }
    });

    it("T14 rejects a deadline in the past, in milliseconds, or at the uint256 maximum (F-02)", async () => {
      const f = await loadFixture(deploy);
      const now = await time.latest();
      for (const deadline of [0, now - 1, now * 1000, ethers.MaxUint256]) {
        await err(f, create(f, { deadline }), "InvalidDeadline");
      }
    });

    it("T15 review period boundaries: 1 and 30 days accepted, one second outside rejected", async () => {
      const f = await loadFixture(deploy);
      await create(f, { review: DAY });
      await create(f, { review: 30 * DAY });
      for (const review of [0, DAY - 1, 30 * DAY + 1, ethers.MaxUint256]) {
        await err(f, create(f, { review }), "InvalidReviewPeriod");
      }
    });
  });

  describe("cancelJob and acceptJob", () => {
    it("T16 client cancels an unaccepted job and is credited in full", async () => {
      const f = await loadFixture(funded);
      await expect(f.escrow.connect(f.client).cancelJob(f.id)).to.emit(f.escrow, "JobCancelled").withArgs(f.id, TOTAL);
      expect((await f.escrow.getJob(f.id)).status).to.equal(JobStatus.Cancelled);
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(TOTAL);
    });

    it("T17 freelancer accepts; the event records the arbiter that was agreed", async () => {
      const f = await loadFixture(funded);
      await expect(f.escrow.connect(f.freelancer).acceptJob(f.id))
        .to.emit(f.escrow, "JobAccepted").withArgs(f.id, f.freelancer.address, f.arbiter.address);
      expect((await f.escrow.getJob(f.id)).status).to.equal(JobStatus.Active);
    });

    it("T18 accept works in the deadline second and fails one second later; the client can then cancel", async () => {
      const f = await loadFixture(funded);
      const s = await ethers.provider.send("evm_snapshot", []);
      await time.setNextBlockTimestamp(f.deadline);
      await f.escrow.connect(f.freelancer).acceptJob(f.id);
      await ethers.provider.send("evm_revert", [s]);
      await time.setNextBlockTimestamp(f.deadline + 1);
      await err(f, f.escrow.connect(f.freelancer).acceptJob(f.id), "DeadlinePassed");
      await f.escrow.connect(f.client).cancelJob(f.id);
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(TOTAL);
    });

    it("T19 a second accept fails", async () => {
      const f = await loadFixture(active);
      await err(f, f.escrow.connect(f.freelancer).acceptJob(f.id), "InvalidState");
    });

    it("T20 a second cancel fails and credits nothing more", async () => {
      const f = await loadFixture(cancelled);
      await err(f, f.escrow.connect(f.client).cancelJob(f.id), "InvalidState");
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(TOTAL);
    });
  });

  describe("submitMilestone", () => {
    it("T21 records hash and time and emits the end of the review period", async () => {
      const f = await loadFixture(active);
      const tx = await f.escrow.connect(f.freelancer).submitMilestone(f.id, 0, HASH);
      const now = await time.latest();
      await expect(tx).to.emit(f.escrow, "MilestoneSubmitted").withArgs(f.id, 0n, HASH, now + REVIEW);
      const m = (await f.escrow.getMilestones(f.id))[0];
      expect(m.status).to.equal(MStatus.Submitted);
      expect(m.deliverableHash).to.equal(HASH);
      expect(m.submittedAt).to.equal(BigInt(now));
    });

    it("T22 works in the deadline second, fails one second later", async () => {
      const f = await loadFixture(active);
      const s = await ethers.provider.send("evm_snapshot", []);
      await time.setNextBlockTimestamp(f.deadline);
      await f.escrow.connect(f.freelancer).submitMilestone(f.id, 0, HASH);
      await ethers.provider.send("evm_revert", [s]);
      await time.setNextBlockTimestamp(f.deadline + 1);
      await err(f, f.escrow.connect(f.freelancer).submitMilestone(f.id, 0, HASH), "DeadlinePassed");
    });

    it("T23 rejects an empty hash, a second submission and a skipped milestone", async () => {
      const f = await loadFixture(active);
      const e = f.escrow.connect(f.freelancer);
      await err(f, e.submitMilestone(f.id, 0, ethers.ZeroHash), "EmptyDeliverable");
      await err(f, e.submitMilestone(f.id, 1, HASH), "WrongMilestone");
      await e.submitMilestone(f.id, 0, HASH);
      await err(f, e.submitMilestone(f.id, 0, HASH), "InvalidState");
    });
  });

  describe("approveMilestone and claimAfterTimeout", () => {
    it("T24 approval credits the freelancer, advances the job and moves no ETH", async () => {
      const f = await loadFixture(submitted);
      const tx = f.escrow.connect(f.client).approveMilestone(f.id, 0);
      await expect(tx).to.emit(f.escrow, "MilestoneApproved").withArgs(f.id, 0n, AMOUNTS[0], false);
      await expect(tx).to.changeEtherBalance(f.escrow, 0n);
      const job = await f.escrow.getJob(f.id);
      expect(job.currentMilestone).to.equal(1n);
      expect(job.releasedAmount).to.equal(AMOUNTS[0]);
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
    });

    it("T25 a second approval of the same milestone fails", async () => {
      const f = await loadFixture(submitted);
      await f.escrow.connect(f.client).approveMilestone(f.id, 0);
      await err(f, f.escrow.connect(f.client).approveMilestone(f.id, 0), "WrongMilestone");
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
    });

    it("T26 approval is still possible after the review period while unclaimed", async () => {
      const f = await loadFixture(submitted);
      await time.increaseTo(f.reviewEnd + 10);
      await f.escrow.connect(f.client).approveMilestone(f.id, 0);
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
    });

    it("T27 claim fails one second before the review end", async () => {
      const f = await loadFixture(submitted);
      await time.setNextBlockTimestamp(f.reviewEnd - 1);
      await err(f, f.escrow.connect(f.freelancer).claimAfterTimeout(f.id, 0), "ReviewPeriodNotEnded");
    });

    it("T28 claim fails in the last review second", async () => {
      const f = await loadFixture(submitted);
      await time.setNextBlockTimestamp(f.reviewEnd);
      await err(f, f.escrow.connect(f.freelancer).claimAfterTimeout(f.id, 0), "ReviewPeriodNotEnded");
    });

    it("T29 claim succeeds one second after the review end and cannot be repeated", async () => {
      const f = await loadFixture(submitted);
      await time.setNextBlockTimestamp(f.reviewEnd + 1);
      const e = f.escrow.connect(f.freelancer);
      await expect(e.claimAfterTimeout(f.id, 0))
        .to.emit(f.escrow, "MilestoneApproved").withArgs(f.id, 0n, AMOUNTS[0], true);
      await err(f, e.claimAfterTimeout(f.id, 0), "WrongMilestone");
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
    });

    it("T30 a late approval cannot hit the next milestone (F-01)", async () => {
      const f = await loadFixture(submitted);
      const late = await f.escrow.approveMilestone.populateTransaction(f.id, 0);
      await time.increaseTo(f.reviewEnd + 1);
      await f.escrow.connect(f.freelancer).claimAfterTimeout(f.id, 0);
      await f.escrow.connect(f.freelancer).submitMilestone(f.id, 1, ethers.id("junk"));
      await err(f, f.client.sendTransaction(late), "WrongMilestone");
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
      expect((await f.escrow.getMilestones(f.id))[1].status).to.equal(MStatus.Submitted);
    });

    it("T31 a late dispute cannot hit the next milestone (F-01)", async () => {
      const f = await loadFixture(submitted);
      const late = await f.escrow.disputeMilestone.populateTransaction(f.id, 0);
      await time.increaseTo(f.reviewEnd + 1);
      await f.escrow.connect(f.freelancer).claimAfterTimeout(f.id, 0);
      await f.escrow.connect(f.freelancer).submitMilestone(f.id, 1, HASH);
      await err(f, f.client.sendTransaction(late), "WrongMilestone");
    });
  });

  describe("Disputes", () => {
    it("T32 dispute works one second before and in the last review second, fails one second later", async () => {
      const f = await loadFixture(submitted);
      for (const [offset, ok] of [[-1, true], [0, true], [1, false]]) {
        const s = await ethers.provider.send("evm_snapshot", []);
        await time.setNextBlockTimestamp(f.reviewEnd + offset);
        const tx = f.escrow.connect(f.client).disputeMilestone(f.id, 0);
        if (ok) await expect(tx).to.emit(f.escrow, "MilestoneDisputed").withArgs(f.id, 0n);
        else await err(f, tx, "ReviewPeriodEnded");
        await ethers.provider.send("evm_revert", [s]);
      }
    });

    it("T33 the arbiter can pay the freelancer", async () => {
      const f = await loadFixture(disputed);
      await expect(f.escrow.connect(f.arbiter).resolveDispute(f.id, 0, true))
        .to.emit(f.escrow, "DisputeResolved").withArgs(f.id, 0n, true, AMOUNTS[0]);
      expect((await f.escrow.getMilestones(f.id))[0].status).to.equal(MStatus.Paid);
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(0n);
    });

    it("T34 the arbiter can refund the client; the job continues", async () => {
      const f = await loadFixture(disputed);
      await f.escrow.connect(f.arbiter).resolveDispute(f.id, 0, false);
      expect((await f.escrow.getMilestones(f.id))[0].status).to.equal(MStatus.Refunded);
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(AMOUNTS[0]);
      expect(await f.escrow.pendingWithdrawals(f.arbiter)).to.equal(0n);
      await f.escrow.connect(f.freelancer).submitMilestone(f.id, 1, HASH);
      expect((await f.escrow.getJob(f.id)).currentMilestone).to.equal(1n);
    });

    it("T35 a second resolution and a second dispute fail", async () => {
      const f = await loadFixture(disputed);
      await err(f, f.escrow.connect(f.client).disputeMilestone(f.id, 0), "InvalidState");
      await f.escrow.connect(f.arbiter).resolveDispute(f.id, 0, true);
      await err(f, f.escrow.connect(f.arbiter).resolveDispute(f.id, 0, false), "WrongMilestone");
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(0n);
    });

    it("T36 a disputed milestone cannot be approved, claimed or reclaimed, however late", async () => {
      const f = await loadFixture(disputed);
      await time.increaseTo(f.deadline + 365 * DAY);
      await err(f, f.escrow.connect(f.client).approveMilestone(f.id, 0), "InvalidState");
      await err(f, f.escrow.connect(f.freelancer).claimAfterTimeout(f.id, 0), "InvalidState");
      await err(f, f.escrow.connect(f.client).reclaimAfterDeadline(f.id), "InvalidState");
      await f.escrow.connect(f.arbiter).resolveDispute(f.id, 0, false);
      await f.escrow.connect(f.client).reclaimAfterDeadline(f.id);
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(TOTAL);
    });

    it("T37 an arbiter of another job has no power here", async () => {
      const f = await loadFixture(disputed);
      await create(f, { arbiter: f.stranger });
      await err(f, f.escrow.connect(f.stranger).resolveDispute(f.id, 0, true), "NotArbiter");
    });
  });

  describe("reclaimAfterDeadline", () => {
    it("T38 fails in the deadline second and succeeds one second later", async () => {
      const f = await loadFixture(active);
      const s = await ethers.provider.send("evm_snapshot", []);
      await time.setNextBlockTimestamp(f.deadline);
      await err(f, f.escrow.connect(f.client).reclaimAfterDeadline(f.id), "DeadlineNotPassed");
      await ethers.provider.send("evm_revert", [s]);
      await time.setNextBlockTimestamp(f.deadline + 1);
      await expect(f.escrow.connect(f.client).reclaimAfterDeadline(f.id))
        .to.emit(f.escrow, "FundsReclaimed").withArgs(f.id, TOTAL);
      expect((await f.escrow.getJob(f.id)).status).to.equal(JobStatus.Cancelled);
    });

    it("T39 returns only the unsettled remainder and cannot be repeated", async () => {
      const f = await loadFixture(submitted);
      await f.escrow.connect(f.client).approveMilestone(f.id, 0);
      await time.increaseTo(f.deadline + 1);
      await f.escrow.connect(f.client).reclaimAfterDeadline(f.id);
      expect(await f.escrow.pendingWithdrawals(f.client)).to.equal(TOTAL - AMOUNTS[0]);
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
      await err(f, f.escrow.connect(f.client).reclaimAfterDeadline(f.id), "InvalidState");
    });

    it("T40 work submitted before the deadline is protected; the freelancer still gets paid", async () => {
      const f = await loadFixture(active);
      await time.setNextBlockTimestamp(f.deadline);
      await f.escrow.connect(f.freelancer).submitMilestone(f.id, 0, HASH);
      await err(f, f.escrow.connect(f.client).reclaimAfterDeadline(f.id), "InvalidState");
      await time.increaseTo(f.deadline + REVIEW + 1);
      await f.escrow.connect(f.freelancer).claimAfterTimeout(f.id, 0);
      expect(await f.escrow.pendingWithdrawals(f.freelancer)).to.equal(AMOUNTS[0]);
    });
  });

  describe("Roles: every restricted function, every wrong account", () => {
    const cases = [
      ["cancelJob", funded, (e, id) => e.cancelJob(id), "client", "NotClient"],
      ["acceptJob", funded, (e, id) => e.acceptJob(id), "freelancer", "NotFreelancer"],
      ["submitMilestone", active, (e, id) => e.submitMilestone(id, 0, HASH), "freelancer", "NotFreelancer"],
      ["approveMilestone", submitted, (e, id) => e.approveMilestone(id, 0), "client", "NotClient"],
      ["disputeMilestone", submitted, (e, id) => e.disputeMilestone(id, 0), "client", "NotClient"],
      ["resolveDispute", disputed, (e, id) => e.resolveDispute(id, 0, true), "arbiter", "NotArbiter"],
      ["claimAfterTimeout", submitted, (e, id) => e.claimAfterTimeout(id, 0), "freelancer", "NotFreelancer", 4 * DAY],
      ["reclaimAfterDeadline", active, (e, id) => e.reclaimAfterDeadline(id), "client", "NotClient", 31 * DAY],
    ];
    cases.forEach(([name, fixture, call, role, error, wait], i) => {
      it(`T${41 + i} ${name}: only the ${role}; the contract owner is rejected too`, async () => {
        const f = await loadFixture(fixture);
        if (wait) await time.increase(wait);
        for (const who of ["owner", "client", "freelancer", "arbiter", "stranger"]) {
          if (who !== role) await err(f, call(f.escrow.connect(f[who]), f.id), error);
        }
        await call(f.escrow.connect(f[role]), f.id); // same state, right account: succeeds
      });
    });

    it("T49 pause and unpause: only the owner", async () => {
      const f = await loadFixture(funded);
      for (const who of ["client", "freelancer", "arbiter", "stranger"]) {
        await err(f, f.escrow.connect(f[who]).pause(), "OwnableUnauthorizedAccount");
        await err(f, f.escrow.connect(f[who]).unpause(), "OwnableUnauthorizedAccount");
      }
    });
  });

  describe("State machine: every function in every state", () => {
    const states = { Funded: funded, Pending: active, Submitted: submitted, Disputed: disputed, Completed: settledAll, Cancelled: cancelled };
    const calls = {
      cancelJob: ["client", (e, id) => e.cancelJob(id), ["Funded"]],
      acceptJob: ["freelancer", (e, id) => e.acceptJob(id), ["Funded"]],
      submitMilestone: ["freelancer", (e, id, i) => e.submitMilestone(id, i, HASH), ["Pending"]],
      approveMilestone: ["client", (e, id, i) => e.approveMilestone(id, i), ["Submitted"]],
      disputeMilestone: ["client", (e, id, i) => e.disputeMilestone(id, i), ["Submitted"]],
      resolveDispute: ["arbiter", (e, id, i) => e.resolveDispute(id, i, true), ["Disputed"]],
    };
    Object.entries(states).forEach(([state, fixture], i) => {
      it(`T${50 + i} state ${state}: exactly the allowed functions succeed`, async () => {
        const f = await loadFixture(fixture);
        const index = (await f.escrow.getJob(f.id)).currentMilestone;
        for (const [role, call, allowed] of Object.values(calls)) {
          const s = await ethers.provider.send("evm_snapshot", []);
          const tx = call(f.escrow.connect(f[role]), f.id, index);
          if (allowed.includes(state)) await expect(tx).not.to.be.reverted;
          else await err(f, tx, "InvalidState");
          await ethers.provider.send("evm_revert", [s]);
        }
        // Time-dependent exits, long after every time limit has passed.
        await time.increase(400 * DAY);
        for (const [role, call, allowed] of [
          ["freelancer", (e) => e.claimAfterTimeout(f.id, index), "Submitted"],
          ["client", (e) => e.reclaimAfterDeadline(f.id), "Pending"],
        ]) {
          const s = await ethers.provider.send("evm_snapshot", []);
          const tx = call(f.escrow.connect(f[role]));
          if (state === allowed) await expect(tx).not.to.be.reverted;
          else await err(f, tx, "InvalidState");
          await ethers.provider.send("evm_revert", [s]);
        }
      });
    });
  });

  describe("withdraw", () => {
    it("T56 pays the whole credit once; a second call fails", async () => {
      const f = await loadFixture(settledAll);
      const tx = f.escrow.connect(f.freelancer).withdraw();
      await expect(tx).to.emit(f.escrow, "Withdrawn").withArgs(f.freelancer.address, TOTAL);
      await expect(tx).to.changeEtherBalances([f.escrow, f.freelancer], [-TOTAL, TOTAL]);
      await err(f, f.escrow.connect(f.freelancer).withdraw(), "NothingToWithdraw");
    });

    it("T57 accounts without credit, including the owner, get nothing", async () => {
      const f = await loadFixture(settledAll);
      for (const who of [f.owner, f.arbiter, f.stranger, f.client]) {
        await err(f, f.escrow.connect(who).withdraw(), "NothingToWithdraw");
      }
    });

    it("T58 one withdrawal collects credits from several jobs", async () => {
      const f = await loadFixture(cancelled);
      const second = await create(f, { amounts: [5n] });
      await f.escrow.connect(f.client).cancelJob(second.id);
      await expect(f.escrow.connect(f.client).withdraw()).to.changeEtherBalance(f.client, TOTAL + 5n);
    });

    async function withContractFreelancer(f, kind) {
      const actor = await ethers.deployContract(kind, [f.escrow]);
      const job = await create(f, { freelancer: actor, amounts: [ETH("1")] });
      await create(f, { from: f.client2, amounts: [ETH("10")] }); // other people's money in the same contract
      await actor.accept(job.id);
      await actor.submit(job.id, 0, HASH);
      await f.escrow.connect(f.client).approveMilestone(job.id, 0);
      return { actor, job };
    }

    it("T59 re-entrancy that bubbles up reverts the whole withdrawal; the credit is kept", async () => {
      const f = await loadFixture(deploy);
      const { actor } = await withContractFreelancer(f, "ReentrantFreelancer");
      await err(f, actor.attack(), "TransferFailed");
      expect(await f.escrow.pendingWithdrawals(actor)).to.equal(ETH("1"));
      expect(await ethers.provider.getBalance(f.escrow)).to.equal(ETH("11"));
    });

    it("T60 re-entrancy that swallows the error still receives its own credit only", async () => {
      const f = await loadFixture(deploy);
      const { actor } = await withContractFreelancer(f, "ReentrantFreelancer");
      await actor.setSwallow(true);
      await actor.attack();
      expect(await actor.attempts()).to.equal(1n);
      expect(await actor.successes()).to.equal(0n);
      expect(await actor.lastError()).to.equal(f.escrow.interface.getError("ReentrancyGuardReentrantCall").selector);
      expect(await ethers.provider.getBalance(actor)).to.equal(ETH("1"));
      expect(await ethers.provider.getBalance(f.escrow)).to.equal(ETH("10"));
    });

    it("T61 a receiver that rejects ETH blocks only itself", async () => {
      const f = await loadFixture(deploy);
      const { actor } = await withContractFreelancer(f, "RejectingFreelancer");
      await err(f, actor.pull(), "TransferFailed");
      expect(await f.escrow.pendingWithdrawals(actor)).to.equal(ETH("1"));
      expect((await f.escrow.getJob(0)).status).to.equal(JobStatus.Completed);
      await f.escrow.connect(f.client2).cancelJob(1);
      await expect(f.escrow.connect(f.client2).withdraw()).to.changeEtherBalance(f.client2, ETH("10"));
    });

    it("T62 forced ETH cannot be withdrawn and does not disturb accounting", async () => {
      const f = await loadFixture(cancelled);
      await ethers.deployContract("ForceSender", [f.escrow], { value: 7n });
      await expect(f.escrow.connect(f.client).withdraw()).to.changeEtherBalance(f.client, TOTAL);
      expect(await ethers.provider.getBalance(f.escrow)).to.equal(7n);
    });
  });

  describe("Pause", () => {
    it("T63 stops createJob and acceptJob, and unpause restores them", async () => {
      const f = await loadFixture(funded);
      await f.escrow.pause();
      await err(f, create(f), "EnforcedPause");
      await err(f, f.escrow.connect(f.freelancer).acceptJob(f.id), "EnforcedPause");
      await f.escrow.unpause();
      await create(f);
      await f.escrow.connect(f.freelancer).acceptJob(f.id);
    });

    it("T64 every step of a running job and withdraw still work while paused", async () => {
      const f = await loadFixture(active);
      const e = f.escrow;
      await e.pause();
      await e.connect(f.freelancer).submitMilestone(f.id, 0, HASH);
      await e.connect(f.client).approveMilestone(f.id, 0);
      await e.connect(f.freelancer).submitMilestone(f.id, 1, HASH);
      await e.connect(f.client).disputeMilestone(f.id, 1);
      await e.connect(f.arbiter).resolveDispute(f.id, 1, false);
      await e.connect(f.freelancer).submitMilestone(f.id, 2, HASH);
      await time.increase(REVIEW + 1);
      await e.connect(f.freelancer).claimAfterTimeout(f.id, 2);
      await e.connect(f.freelancer).withdraw();
      await e.connect(f.client).withdraw();
      expect(await ethers.provider.getBalance(e)).to.equal(0n);
    });

    it("T65 cancel and reclaim still work while paused", async () => {
      const f = await loadFixture(active);
      const other = await create(f);
      await f.escrow.pause();
      await f.escrow.connect(f.client).cancelJob(other.id);
      await time.increaseTo(f.deadline + 1);
      await f.escrow.connect(f.client).reclaimAfterDeadline(f.id);
      await expect(f.escrow.connect(f.client).withdraw()).to.changeEtherBalance(f.client, TOTAL * 2n);
    });
  });

  describe("Whole life cycle and accounting", () => {
    it("T66 ten milestones complete in order; the last one closes the job", async () => {
      const f = await loadFixture(deploy);
      const amounts = Array.from({ length: 10 }, (_, i) => BigInt(i + 1));
      const { id } = await create(f, { amounts });
      await f.escrow.connect(f.freelancer).acceptJob(id);
      for (let i = 0; i < 10; i++) {
        await f.escrow.connect(f.freelancer).submitMilestone(id, i, HASH);
        const tx = f.escrow.connect(f.client).approveMilestone(id, i);
        if (i === 9) await expect(tx).to.emit(f.escrow, "JobCompleted").withArgs(id);
        else await expect(tx).not.to.emit(f.escrow, "JobCompleted");
      }
      expect((await f.escrow.getJob(id)).status).to.equal(JobStatus.Completed);
      await expect(f.escrow.connect(f.freelancer).withdraw()).to.changeEtherBalance(f.freelancer, 55n);
      expect(await ethers.provider.getBalance(f.escrow)).to.equal(0n);
    });

    it("T67 two jobs with the same parties do not affect each other", async () => {
      const f = await loadFixture(submitted);
      const other = await create(f, { amounts: [9n] });
      await f.escrow.connect(f.freelancer).acceptJob(other.id);
      await f.escrow.connect(f.client).approveMilestone(f.id, 0);
      const job = await f.escrow.getJob(other.id);
      expect(job.releasedAmount).to.equal(0n);
      expect((await f.escrow.getMilestones(other.id))[0].status).to.equal(MStatus.Pending);
    });

    it("T68 invariant: 10 random runs of 150 calls; balance = escrowed + credited, each milestone settled once", async function () {
      this.timeout(300000);
      let ok = 0;
      let rejected = 0;
      const accepted = {}; // per function
      for (let seed = 1; seed <= 10; seed++) {
        const f = await deploy();
        let x = seed * 2654435761;
        const rnd = (n) => {
          x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x6d2b79f5) | 0;
          return (x >>> 0) % n;
        };
        const users = [f.client, f.freelancer, f.arbiter, f.stranger, f.client2, f.freelancer2];
        let paidIn = 0n;
        let paidOut = 0n;
        const settled = new Map();
        for (let step = 0; step < 150; step++) {
          const n = Number(await f.escrow.jobCount());
          const id = n ? rnd(n) : 0;
          const job = n ? await f.escrow.getJob(id) : null;
          const i = job ? job.currentMilestone : 0n;
          const signers = Object.fromEntries(users.map((u) => [u.address, u]));
          // Mostly the right account, sometimes a random one.
          const as = (address) => f.escrow.connect(rnd(8) === 0 || !job ? users[rnd(6)] : signers[address]);
          if (rnd(6) === 0) await time.increase(rnd(5 * DAY) + 1);
          const before = await ethers.provider.getBalance(f.escrow);
          try {
            // Half of the calls fit the state of the job, the other half are arbitrary.
            let action = rnd(11);
            if (n === 0) action = 0;
            else if (rnd(2)) {
              const m = (await f.escrow.getMilestones(id))[Number(i)];
              if (job.status === JobStatus.Funded) action = [1, 2, 2][rnd(3)];
              else if (job.status === JobStatus.Active) action = { 0: [3, 4, 3, 9], 1: [5, 6, 6, 8], 2: [7, 7, 7, 7] }[Number(m.status)][rnd(4)];
              else action = [0, 10][rnd(2)];
            }
            switch (action) {
              case 0: {
                const amounts = Array.from({ length: 1 + rnd(4) }, () => BigInt(1 + rnd(1000)));
                await create(f, { from: rnd(2) ? f.client : f.client2, freelancer: rnd(2) ? f.freelancer : f.freelancer2, amounts });
                break;
              }
              case 1: await as(job.client).cancelJob(id); break;
              case 2: await as(job.freelancer).acceptJob(id); break;
              case 3:
              case 4: await as(job.freelancer).submitMilestone(id, i, HASH); break;
              case 5: await as(job.client).approveMilestone(id, i); break;
              case 6: await as(job.client).disputeMilestone(id, i); break;
              case 7: await as(job.arbiter).resolveDispute(id, i, rnd(2) === 0); break;
              case 8: await as(job.freelancer).claimAfterTimeout(id, i); break;
              case 9: await as(job.client).reclaimAfterDeadline(id); break;
              default: await f.escrow.connect(users[rnd(6)]).withdraw();
            }
            ok++;
            const name = ["createJob", "cancelJob", "acceptJob", "submitMilestone", "submitMilestone", "approveMilestone",
              "disputeMilestone", "resolveDispute", "claimAfterTimeout", "reclaimAfterDeadline", "withdraw"][action];
            accepted[name] = (accepted[name] ?? 0) + 1;
          } catch (e) {
            if (!/reverted/.test(e.message)) throw e;
            rejected++;
          }
          const after = await ethers.provider.getBalance(f.escrow);
          if (after > before) paidIn += after - before;
          else paidOut += before - after;

          let escrowed = 0n;
          for (let j = 0; j < Number(await f.escrow.jobCount()); j++) {
            const jb = await f.escrow.getJob(j);
            expect(jb.releasedAmount <= jb.totalAmount).to.equal(true);
            escrowed += jb.totalAmount - jb.releasedAmount;
            (await f.escrow.getMilestones(j)).forEach((m, k) => {
              const key = `${j}/${k}`;
              if (settled.has(key)) expect(m.status).to.equal(settled.get(key)); // final once settled
              else if (m.status >= MStatus.Paid) settled.set(key, m.status);
            });
          }
          let credited = 0n;
          for (const u of [...users, f.owner]) credited += await f.escrow.pendingWithdrawals(u);
          expect(after).to.equal(escrowed + credited);
          expect(after).to.equal(paidIn - paidOut);
        }
      }
      expect(Object.keys(accepted)).to.have.lengthOf(10); // every function succeeded at least once
      console.log(`        1500 calls: ${ok} accepted, ${rejected} rejected, invariant held after each`);
      console.log(`        accepted: ${JSON.stringify(accepted)}`);
    });
  });

  describe("Ownership changes", () => {
    it("T69 only the owner can transfer or renounce; pause follows the owner; renouncing while paused leaves funds reachable", async () => {
      const f = await loadFixture(active);
      const e = f.escrow;
      await err(f, e.connect(f.stranger).transferOwnership(f.stranger), "OwnableUnauthorizedAccount");
      await err(f, e.connect(f.stranger).renounceOwnership(), "OwnableUnauthorizedAccount");
      await err(f, e.transferOwnership(ethers.ZeroAddress), "OwnableInvalidOwner");
      await expect(e.transferOwnership(f.stranger)).to.emit(e, "OwnershipTransferred").withArgs(f.owner.address, f.stranger.address);
      await err(f, e.pause(), "OwnableUnauthorizedAccount");
      await e.connect(f.stranger).pause();
      await e.connect(f.stranger).renounceOwnership();
      expect(await e.owner()).to.equal(ethers.ZeroAddress);
      await err(f, e.connect(f.stranger).unpause(), "OwnableUnauthorizedAccount");
      await err(f, create(f), "EnforcedPause"); // no new job can ever start (F-07)
      await e.connect(f.freelancer).submitMilestone(f.id, 0, HASH);
      await e.connect(f.client).approveMilestone(f.id, 0);
      await expect(e.connect(f.freelancer).withdraw()).to.changeEtherBalance(f.freelancer, AMOUNTS[0]);
      await time.increaseTo(f.deadline + 1);
      await e.connect(f.client).reclaimAfterDeadline(f.id);
      await expect(e.connect(f.client).withdraw()).to.changeEtherBalance(f.client, TOTAL - AMOUNTS[0]);
    });
  });
});
