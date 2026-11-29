// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {MilestoneEscrow} from "../MilestoneEscrow.sol";

/// @dev Test only. A freelancer contract that tries to re-enter withdraw() while it is being paid.
contract ReentrantFreelancer {
    MilestoneEscrow private immutable escrow;
    bool public swallow; // true: ignore the failed inner call; false: bubble it up
    uint256 public attempts;
    uint256 public successes;
    bytes4 public lastError;

    constructor(MilestoneEscrow escrow_) {
        escrow = escrow_;
    }

    function setSwallow(bool value) external {
        swallow = value;
    }

    function accept(uint256 jobId) external {
        escrow.acceptJob(jobId);
    }

    function submit(uint256 jobId, uint256 index, bytes32 hash_) external {
        escrow.submitMilestone(jobId, index, hash_);
    }

    function attack() external {
        escrow.withdraw();
    }

    receive() external payable {
        attempts++;
        if (swallow) {
            try escrow.withdraw() {
                successes++;
            } catch (bytes memory reason) {
                lastError = bytes4(reason);
            }
        } else {
            escrow.withdraw();
        }
    }
}

/// @dev Test only. A freelancer contract that cannot receive ETH.
contract RejectingFreelancer {
    MilestoneEscrow private immutable escrow;

    constructor(MilestoneEscrow escrow_) {
        escrow = escrow_;
    }

    function accept(uint256 jobId) external {
        escrow.acceptJob(jobId);
    }

    function submit(uint256 jobId, uint256 index, bytes32 hash_) external {
        escrow.submitMilestone(jobId, index, hash_);
    }

    function pull() external {
        escrow.withdraw();
    }
}

/// @dev Test only. Forces ETH into a contract that has no receive function.
contract ForceSender {
    constructor(address payable target) payable {
        selfdestruct(target);
    }
}
