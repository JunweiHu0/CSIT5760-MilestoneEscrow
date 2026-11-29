// Publishes the source of the recorded deployment on Etherscan.
// Usage: npx hardhat run deployment/verify.js --network sepolia
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const file = path.join(__dirname, `${hre.network.name}.json`);
  const { address, constructorArguments } = JSON.parse(fs.readFileSync(file, "utf8"));
  await hre.run("verify:verify", {
    address,
    constructorArguments,
    contract: "contracts/MilestoneEscrow.sol:MilestoneEscrow",
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
