// Walks through the escrow with small amounts and prints each transaction.
//   local:   npx hardhat run deployment/demo.js                    (full job, five accounts)
//   sepolia: npx hardhat run deployment/demo.js --network sepolia  (create, cancel, withdraw with one account)
// The Sepolia run uses one funded account, so the freelancer and arbiter are fresh random addresses
// whose keys are discarded; the job is cancelled and its 0.0003 ETH is withdrawn again.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const { ethers, network } = hre;
  const signers = await ethers.getSigners();
  const local = network.name === "hardhat";
  const DAY = 86400;
  const now = (await ethers.provider.getBlock("latest")).timestamp;
  let gasTotal = 0n;

  const log = [];
  const send = async (label, promise) => {
    const tx = await promise;
    const receipt = await tx.wait();
    gasTotal += receipt.gasUsed;
    console.log(`${label.padEnd(34)} gas ${String(receipt.gasUsed).padStart(7)}  ${tx.hash}`);
    log.push({ step: label, hash: tx.hash, block: receipt.blockNumber, gasUsed: receipt.gasUsed.toString() });
    return receipt;
  };

  if (local) {
    const [owner, client, freelancer, arbiter] = signers;
    const escrow = await ethers.deployContract("MilestoneEscrow", [owner.address]);
    const amounts = ["0.1", "0.2", "0.3"].map(ethers.parseEther);
    await send("createJob (3 milestones, 0.6 ETH)",
      escrow.connect(client).createJob(freelancer, arbiter, amounts, now + 30 * DAY, 3 * DAY, { value: ethers.parseEther("0.6") }));
    await send("acceptJob", escrow.connect(freelancer).acceptJob(0));
    await send("submitMilestone 0", escrow.connect(freelancer).submitMilestone(0, 0, ethers.id("design")));
    await send("approveMilestone 0", escrow.connect(client).approveMilestone(0, 0));
    await send("submitMilestone 1", escrow.connect(freelancer).submitMilestone(0, 1, ethers.id("code")));
    await send("disputeMilestone 1", escrow.connect(client).disputeMilestone(0, 1));
    await send("resolveDispute 1 (refund)", escrow.connect(arbiter).resolveDispute(0, 1, false));
    await send("submitMilestone 2", escrow.connect(freelancer).submitMilestone(0, 2, ethers.id("tests")));
    await ethers.provider.send("evm_increaseTime", [3 * DAY + 1]);
    await send("claimAfterTimeout 2", escrow.connect(freelancer).claimAfterTimeout(0, 2));
    await send("withdraw (freelancer, 0.4 ETH)", escrow.connect(freelancer).withdraw());
    await send("withdraw (client, 0.2 ETH)", escrow.connect(client).withdraw());
    console.log(`Contract balance: ${await ethers.provider.getBalance(escrow)} wei, total gas ${gasTotal}`);
    return;
  }

  const { address } = JSON.parse(fs.readFileSync(path.join(__dirname, `${network.name}.json`), "utf8"));
  const escrow = await ethers.getContractAt("MilestoneEscrow", address, signers[0]);
  const jobId = await escrow.jobCount();
  // The default 1 gwei tip is far above the Sepolia base fee, so a small one is set here.
  const fees = { maxPriorityFeePerGas: ethers.parseUnits("0.05", "gwei"), maxFeePerGas: ethers.parseUnits("0.1", "gwei") };
  const amounts = [ethers.parseEther("0.0001"), ethers.parseEther("0.0002")];
  await send("createJob (2 milestones)", escrow.createJob(
    ethers.Wallet.createRandom().address, ethers.Wallet.createRandom().address,
    amounts, now + 30 * DAY, 3 * DAY, { value: amounts[0] + amounts[1], ...fees }));
  await send(`cancelJob ${jobId}`, escrow.cancelJob(jobId, fees));
  await send("withdraw", escrow.withdraw(fees));
  console.log(`Job ${jobId} status: ${(await escrow.getJob(jobId)).status} (3 = Cancelled)`);
  console.log(`Contract balance: ${await ethers.provider.getBalance(address)} wei`);
  fs.writeFileSync(path.join(__dirname, `${network.name}-demo.json`), JSON.stringify(log, null, 2) + "\n");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
