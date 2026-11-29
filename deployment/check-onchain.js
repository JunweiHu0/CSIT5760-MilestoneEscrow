// Read-only check of the recorded deployment; needs no key.
//   npx hardhat run deployment/check-onchain.js --network sepolia
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const { ethers, network } = hre;
  const read = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
  const rec = read(`${network.name}.json`);
  const artifact = await hre.artifacts.readArtifact("MilestoneEscrow");
  const code = await ethers.provider.getCode(rec.address);
  console.log(`Contract            ${rec.address}`);
  console.log(`Runtime code        ${(code.length - 2) / 2} bytes, identical to local build: ${code === artifact.deployedBytecode}`);
  const tx = await ethers.provider.getTransaction(rec.transactionHash);
  const args = ethers.AbiCoder.defaultAbiCoder().encode(["address"], rec.constructorArguments);
  console.log(`Creation input      identical to local build + constructor argument: ${tx.data === artifact.bytecode + args.slice(2)}`);
  const escrow = await ethers.getContractAt("MilestoneEscrow", rec.address, ethers.provider);
  console.log(`owner()             ${await escrow.owner()}`);
  console.log(`paused()            ${await escrow.paused()}`);
  console.log(`jobCount()          ${await escrow.jobCount()}`);
  console.log(`getJob(0).status    ${(await escrow.getJob(0)).status} (3 = Cancelled)`);
  console.log(`Contract balance    ${await ethers.provider.getBalance(rec.address)} wei`);
  const list = [{ step: "deployment", hash: rec.transactionHash }, ...read(`${network.name}-demo.json`)];
  for (const { step, hash } of list) {
    const r = await ethers.provider.getTransactionReceipt(hash);
    const events = r.logs.filter((l) => l.address === rec.address).map((l) => escrow.interface.parseLog(l)).filter(Boolean)
      .map((e) => `${e.name}(${e.args.map(String).join(", ")})`);
    console.log(`\n${step}\n  tx ${hash}\n  block ${r.blockNumber}, status ${r.status}, gas used ${r.gasUsed}, fee ${ethers.formatEther(r.fee)} ETH`);
    events.forEach((e) => console.log(`  ${e}`));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
