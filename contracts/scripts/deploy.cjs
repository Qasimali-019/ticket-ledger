// Deploys TicketLedgerNFT v2 (custodial wallets, owner-signed transfers, 110% resale cap in the contract).
// Testnets and local chains only: refuses Polygon mainnet (and any chain not listed below).
//   npx hardhat run scripts/deploy.cjs --network amoy        (needs DEPLOYER_PRIVATE_KEY with faucet POL)
// Then authorize the API relayer: NFT_CONTRACT=0x… MINTER=0x… EXECUTE=1 npx hardhat run scripts/set-minter.cjs --network amoy
const hre = require("hardhat");
const { feeOverrides } = require("./fees.cjs");

const ALLOWED = { 80002: "Polygon Amoy testnet", 31337: "Local Hardhat chain" };
const EXPLORER = { 80002: "https://amoy.polygonscan.com" };

async function main() {
  const { chainId } = await hre.ethers.provider.getNetwork();
  const id = Number(chainId);
  if (!ALLOWED[id]) throw new Error(`Refusing to deploy to chain ${id}: only ${Object.entries(ALLOWED).map(([k, v]) => `${v} (${k})`).join(", ")}.`);

  const [deployer] = await hre.ethers.getSigners();
  console.log(`Network: ${ALLOWED[id]} (${id})`);
  console.log("Deployer:", deployer.address);

  // The owner can be a separate wallet: CONTRACT_OWNER_ADDRESS. Never the API's relayer wallet.
  const owner = process.env.CONTRACT_OWNER_ADDRESS ? hre.ethers.getAddress(process.env.CONTRACT_OWNER_ADDRESS) : deployer.address;
  if (process.env.NFT_MINTER_ADDRESS && owner.toLowerCase() === process.env.NFT_MINTER_ADDRESS.toLowerCase()) {
    throw new Error("CONTRACT_OWNER_ADDRESS must not be the API relayer wallet.");
  }
  console.log("Contract owner:", owner);

  const TicketLedgerNFT = await hre.ethers.getContractFactory("TicketLedgerNFT");
  const fees = await feeOverrides(hre.ethers.provider, id);
  const ticketNFT = await TicketLedgerNFT.deploy(owner, fees);
  const deployTx = ticketNFT.deploymentTransaction();
  console.log("Deployment transaction:", deployTx.hash, EXPLORER[id] ? `(${EXPLORER[id]}/tx/${deployTx.hash})` : "");
  const receipt = await deployTx.wait();
  if (!receipt || receipt.status !== 1) throw new Error("The deployment transaction did not succeed.");

  const contractAddress = await ticketNFT.getAddress();
  console.log("TicketLedgerNFT v2 deployed:", contractAddress);
  console.log("Deploy block:", receipt.blockNumber);
  if (EXPLORER[id]) console.log("Explorer:", `${EXPLORER[id]}/address/${contractAddress}`);
  console.log("\nAPI .env:");
  console.log(`  TICKET_NFT_CONTRACT_ADDRESS=${contractAddress}`);
  console.log(`  NFT_DEPLOY_BLOCK=${receipt.blockNumber}`);
  console.log(`  NFT_CHAIN_ID=${id}`);
  return contractAddress;
}

main().catch((error) => {
  console.error("Deployment failed:", error.message);
  process.exitCode = 1;
});
