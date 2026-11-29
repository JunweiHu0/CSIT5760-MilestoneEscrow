// Deploys MilestoneEscrow and records the facts of the deployment.
// Usage: npx hardhat run deployment/deploy.js --network sepolia
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const { ethers, network } = hre;
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No account: run `npx hardhat vars set SEPOLIA_PRIVATE_KEY` first");
  const owner = process.env.ESCROW_OWNER || deployer.address; // constructor argument
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Network   ${network.name}`);
  console.log(`Deployer  ${deployer.address} (${ethers.formatEther(balance)} ETH)`);

  const factory = await ethers.getContractFactory("MilestoneEscrow");
  const escrow = await factory.deploy(owner);
  const tx = escrow.deploymentTransaction();
  console.log(`Sent      ${tx.hash}`);
  const receipt = await tx.wait(network.name === "sepolia" ? 2 : 1);
  const block = await ethers.provider.getBlock(receipt.blockNumber);
  const address = receipt.contractAddress;

  // Read back what was deployed before recording it.
  const escrowAt = await ethers.getContractAt("MilestoneEscrow", address);
  if ((await escrowAt.owner()) !== owner) throw new Error("Owner mismatch after deployment");

  const compiler = hre.config.solidity.compilers[0];
  const record = {
    network: network.name,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    contract: "MilestoneEscrow",
    address,
    deployer: deployer.address,
    constructorArguments: [owner],
    transactionHash: tx.hash,
    blockNumber: receipt.blockNumber,
    timestampUTC: new Date(block.timestamp * 1000).toISOString(),
    gasUsed: receipt.gasUsed.toString(),
    feeETH: ethers.formatEther(receipt.fee),
    compiler: compiler.version,
    optimizer: compiler.settings.optimizer,
    evmVersion: compiler.settings.evmVersion,
    tool: `Hardhat ${hre.version}`,
  };
  console.log(JSON.stringify(record, null, 2));
  if (network.name !== "hardhat") {
    fs.writeFileSync(path.join(__dirname, `${network.name}.json`), JSON.stringify(record, null, 2) + "\n");
    console.log(`Saved deployment/${network.name}.json`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
