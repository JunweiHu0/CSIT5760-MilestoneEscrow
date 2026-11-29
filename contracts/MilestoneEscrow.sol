// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title MilestoneEscrow
/// @notice Holds the full price of a freelance job in ETH and releases it milestone by milestone.
/// @dev Settling a milestone only credits `pendingWithdrawals`; ETH leaves the contract solely through
///      `withdraw`. The owner can pause new jobs and acceptances but has no path to escrowed funds.
contract MilestoneEscrow is Ownable, Pausable, ReentrancyGuard {
    enum JobStatus {
        Funded,
        Active,
        Completed,
        Cancelled
    }

    enum MilestoneStatus {
        Pending,
        Submitted,
        Disputed,
        Paid,
        Refunded
    }

    struct Job {
        address client;
        uint64 deadline; // last second in which work may be submitted
        uint32 reviewPeriod; // seconds the client has to dispute a submission
        address freelancer;
        JobStatus status;
        uint8 currentMilestone;
        uint8 milestoneCount;
        address arbiter;
        uint256 totalAmount;
        uint256 releasedAmount; // no longer escrowed: paid, refunded or reclaimed
    }

    struct Milestone {
        uint256 amount;
        bytes32 deliverableHash; // hash only; the work itself stays off-chain
        uint64 submittedAt;
        MilestoneStatus status;
    }

    uint256 public constant MAX_MILESTONES = 10;
    uint256 public constant MIN_REVIEW_PERIOD = 1 days;
    uint256 public constant MAX_REVIEW_PERIOD = 30 days;
    uint256 public constant MAX_JOB_DURATION = 365 days; // bounds how long funds can be locked (finding F-02)

    /// @notice Number of jobs created; job ids are 0 .. jobCount - 1.
    uint256 public jobCount;
    /// @notice ETH each account may withdraw.
    mapping(address account => uint256 amount) public pendingWithdrawals;

    mapping(uint256 jobId => Job) private _jobs;
    mapping(uint256 jobId => Milestone[]) private _milestones;

    event JobCreated(
        uint256 indexed jobId,
        address indexed client,
        address indexed freelancer,
        address arbiter,
        uint256 totalAmount,
        uint256 milestoneCount,
        uint256 deadline,
        uint256 reviewPeriod
    );
    event JobAccepted(uint256 indexed jobId, address indexed freelancer, address indexed arbiter);
    event JobCancelled(uint256 indexed jobId, uint256 refunded);
    event MilestoneSubmitted(
        uint256 indexed jobId,
        uint256 indexed index,
        bytes32 deliverableHash,
        uint256 reviewEndsAt
    );
    event MilestoneApproved(uint256 indexed jobId, uint256 indexed index, uint256 amount, bool byTimeout);
    event MilestoneDisputed(uint256 indexed jobId, uint256 indexed index);
    event DisputeResolved(uint256 indexed jobId, uint256 indexed index, bool paidFreelancer, uint256 amount);
    event JobCompleted(uint256 indexed jobId);
    event FundsReclaimed(uint256 indexed jobId, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);

    error JobNotFound();
    error NotClient();
    error NotFreelancer();
    error NotArbiter();
    error ZeroAddress();
    error PartiesNotDistinct();
    error InvalidMilestoneCount();
    error ZeroAmount();
    error AmountMismatch();
    error InvalidDeadline();
    error InvalidReviewPeriod();
    error EmptyDeliverable();
    error InvalidState();
    error WrongMilestone();
    error DeadlinePassed();
    error DeadlineNotPassed();
    error ReviewPeriodEnded();
    error ReviewPeriodNotEnded();
    error NothingToWithdraw();
    error TransferFailed();

    modifier onlyClient(uint256 jobId) {
        if (msg.sender != _existing(jobId).client) revert NotClient();
        _;
    }

    modifier onlyFreelancer(uint256 jobId) {
        if (msg.sender != _existing(jobId).freelancer) revert NotFreelancer();
        _;
    }

    modifier onlyArbiter(uint256 jobId) {
        if (msg.sender != _existing(jobId).arbiter) revert NotArbiter();
        _;
    }

    /// @param initialOwner Account that may pause and unpause new activity.
    constructor(address initialOwner) Ownable(initialOwner) {}

    // ------------------------------------------------------------------
    // Job lifecycle
    // ------------------------------------------------------------------

    /// @notice Creates a job and locks its full price.
    /// @param freelancer Account that will do the work.
    /// @param arbiter Account that decides disputes; the freelancer agrees to it by accepting.
    /// @param amounts Price of each milestone in wei (1 to 10 entries, none zero).
    /// @param deadline Unix time after which no work may be submitted (at most 365 days ahead).
    /// @param reviewPeriod Seconds the client has to dispute each submission (1 to 30 days).
    /// @return jobId Identifier of the new job.
    function createJob(
        address freelancer,
        address arbiter,
        uint256[] calldata amounts,
        uint256 deadline,
        uint256 reviewPeriod
    ) external payable whenNotPaused returns (uint256 jobId) {
        if (freelancer == address(0) || arbiter == address(0)) revert ZeroAddress();
        if (freelancer == msg.sender || arbiter == msg.sender || freelancer == arbiter) revert PartiesNotDistinct();
        uint256 count = amounts.length;
        if (count == 0 || count > MAX_MILESTONES) revert InvalidMilestoneCount();
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_JOB_DURATION) revert InvalidDeadline();
        if (reviewPeriod < MIN_REVIEW_PERIOD || reviewPeriod > MAX_REVIEW_PERIOD) revert InvalidReviewPeriod();

        jobId = jobCount++;
        uint256 total = 0;
        for (uint256 i = 0; i < count; i++) {
            uint256 amount = amounts[i];
            if (amount == 0) revert ZeroAmount();
            total += amount;
            _milestones[jobId].push(Milestone(amount, bytes32(0), 0, MilestoneStatus.Pending));
        }
        if (total != msg.value) revert AmountMismatch();

        // The casts cannot truncate: deadline, reviewPeriod and count were range-checked above.
        _jobs[jobId] = Job({
            client: msg.sender,
            deadline: uint64(deadline),
            reviewPeriod: uint32(reviewPeriod),
            freelancer: freelancer,
            status: JobStatus.Funded,
            currentMilestone: 0,
            milestoneCount: uint8(count),
            arbiter: arbiter,
            totalAmount: total,
            releasedAmount: 0
        });
        emit JobCreated(jobId, msg.sender, freelancer, arbiter, total, count, deadline, reviewPeriod);
    }

    /// @notice Client takes the money back before the freelancer has accepted.
    function cancelJob(uint256 jobId) external onlyClient(jobId) {
        Job storage job = _jobs[jobId];
        if (job.status != JobStatus.Funded) revert InvalidState();
        uint256 amount = _closeAndRefund(job);
        emit JobCancelled(jobId, amount);
    }

    /// @notice Freelancer agrees to the amounts, time limits and arbiter.
    function acceptJob(uint256 jobId) external whenNotPaused onlyFreelancer(jobId) {
        Job storage job = _jobs[jobId];
        if (job.status != JobStatus.Funded) revert InvalidState();
        if (block.timestamp > job.deadline) revert DeadlinePassed();
        job.status = JobStatus.Active;
        emit JobAccepted(jobId, msg.sender, job.arbiter);
    }

    /// @notice After the deadline, client recovers everything not yet settled, unless work is under review.
    function reclaimAfterDeadline(uint256 jobId) external onlyClient(jobId) {
        Job storage job = _jobs[jobId];
        if (job.status != JobStatus.Active) revert InvalidState();
        if (_milestones[jobId][job.currentMilestone].status != MilestoneStatus.Pending) revert InvalidState();
        if (block.timestamp <= job.deadline) revert DeadlineNotPassed();
        uint256 amount = _closeAndRefund(job);
        emit FundsReclaimed(jobId, amount);
    }

    // ------------------------------------------------------------------
    // Milestone lifecycle. Every call names the milestone it means, so a transaction that is mined late
    // cannot act on a later milestone than the one its sender looked at (finding F-01).
    // ------------------------------------------------------------------

    /// @notice Freelancer submits the current milestone and starts the review period.
    /// @param jobId Job to act on.
    /// @param index Milestone the caller means; must be the current one.
    /// @param deliverableHash Hash of the off-chain deliverable; must not be zero.
    function submitMilestone(uint256 jobId, uint256 index, bytes32 deliverableHash) external onlyFreelancer(jobId) {
        (Job storage job, Milestone storage milestone) = _current(jobId, index, MilestoneStatus.Pending);
        if (deliverableHash == bytes32(0)) revert EmptyDeliverable();
        if (block.timestamp > job.deadline) revert DeadlinePassed();
        milestone.status = MilestoneStatus.Submitted;
        milestone.submittedAt = uint64(block.timestamp);
        milestone.deliverableHash = deliverableHash;
        emit MilestoneSubmitted(jobId, index, deliverableHash, _reviewEnd(job, milestone));
    }

    /// @notice Client accepts the submitted work.
    function approveMilestone(uint256 jobId, uint256 index) external onlyClient(jobId) {
        (Job storage job, Milestone storage milestone) = _current(jobId, index, MilestoneStatus.Submitted);
        emit MilestoneApproved(jobId, index, milestone.amount, false);
        _settle(jobId, job, milestone, true);
    }

    /// @notice Client rejects the submitted work; allowed up to and including the last review second.
    function disputeMilestone(uint256 jobId, uint256 index) external onlyClient(jobId) {
        (Job storage job, Milestone storage milestone) = _current(jobId, index, MilestoneStatus.Submitted);
        if (block.timestamp > _reviewEnd(job, milestone)) revert ReviewPeriodEnded();
        milestone.status = MilestoneStatus.Disputed;
        emit MilestoneDisputed(jobId, index);
    }

    /// @notice Arbiter awards a disputed milestone to one side.
    function resolveDispute(uint256 jobId, uint256 index, bool payFreelancer) external onlyArbiter(jobId) {
        (Job storage job, Milestone storage milestone) = _current(jobId, index, MilestoneStatus.Disputed);
        emit DisputeResolved(jobId, index, payFreelancer, milestone.amount);
        _settle(jobId, job, milestone, payFreelancer);
    }

    /// @notice Freelancer is paid when the client did not react within the review period.
    function claimAfterTimeout(uint256 jobId, uint256 index) external onlyFreelancer(jobId) {
        (Job storage job, Milestone storage milestone) = _current(jobId, index, MilestoneStatus.Submitted);
        if (block.timestamp <= _reviewEnd(job, milestone)) revert ReviewPeriodNotEnded();
        emit MilestoneApproved(jobId, index, milestone.amount, true);
        _settle(jobId, job, milestone, true);
    }

    // ------------------------------------------------------------------
    // Withdrawal and emergency control
    // ------------------------------------------------------------------

    /// @notice Sends the caller's whole credited balance. Never pausable.
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingWithdrawals[msg.sender] = 0;
        emit Withdrawn(msg.sender, amount);
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Stops new jobs and acceptances. Work in progress, refunds and withdrawals continue.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Allows new jobs and acceptances again.
    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice Returns a job; reverts for an unknown id.
    function getJob(uint256 jobId) external view returns (Job memory) {
        return _existing(jobId);
    }

    /// @notice Returns all milestones of a job; reverts for an unknown id.
    function getMilestones(uint256 jobId) external view returns (Milestone[] memory) {
        if (jobId >= jobCount) revert JobNotFound();
        return _milestones[jobId];
    }

    // ------------------------------------------------------------------
    // Internal helpers
    // ------------------------------------------------------------------

    function _existing(uint256 jobId) private view returns (Job storage job) {
        if (jobId >= jobCount) revert JobNotFound();
        job = _jobs[jobId];
    }

    /// @dev Loads the current milestone and checks job state, index and milestone state together.
    function _current(
        uint256 jobId,
        uint256 index,
        MilestoneStatus required
    ) private view returns (Job storage job, Milestone storage milestone) {
        job = _jobs[jobId];
        if (job.status != JobStatus.Active) revert InvalidState();
        if (index != job.currentMilestone) revert WrongMilestone();
        milestone = _milestones[jobId][index];
        if (milestone.status != required) revert InvalidState();
    }

    function _reviewEnd(Job storage job, Milestone storage milestone) private view returns (uint256) {
        return uint256(milestone.submittedAt) + job.reviewPeriod;
    }

    /// @dev Credits one milestone to one side and advances the job. Makes no external call.
    function _settle(uint256 jobId, Job storage job, Milestone storage milestone, bool payFreelancer) private {
        uint256 amount = milestone.amount;
        milestone.status = payFreelancer ? MilestoneStatus.Paid : MilestoneStatus.Refunded;
        job.releasedAmount += amount;
        pendingWithdrawals[payFreelancer ? job.freelancer : job.client] += amount;

        if (job.currentMilestone + 1 == job.milestoneCount) {
            job.status = JobStatus.Completed;
            emit JobCompleted(jobId);
        } else {
            job.currentMilestone += 1;
        }
    }

    /// @dev Cancels a job and credits its unsettled remainder to the client.
    function _closeAndRefund(Job storage job) private returns (uint256 amount) {
        amount = job.totalAmount - job.releasedAmount;
        job.status = JobStatus.Cancelled;
        job.releasedAmount = job.totalAmount;
        pendingWithdrawals[job.client] += amount;
    }
}
