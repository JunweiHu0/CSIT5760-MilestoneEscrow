require("@nomicfoundation/hardhat-toolbox");
const { vars } = require("hardhat/config");

// Secrets come from Hardhat configuration variables (npx hardhat vars set NAME), which are stored
// outside this project. Nothing secret is written to a project file.
const RPC = vars.get("SEPOLIA_RPC_URL", "https://ethereum-sepolia-rpc.publicnode.com");
const KEY = vars.get("SEPOLIA_PRIVATE_KEY", "");
const ETHERSCAN = vars.get("ETHERSCAN_API_KEY", "");

/** @type import("hardhat/config").HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun" },
  },
  paths: { tests: "./tests" },
  networks: {
    sepolia: { url: RPC, chainId: 11155111, accounts: KEY ? [KEY] : [] },
  },
  etherscan: { apiKey: ETHERSCAN },
  sourcify: { enabled: false },
};
