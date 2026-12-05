// EIP-1559 fees for owner transactions (deploy, set-minter) that Polygon will actually mine.
// Polygon PoS (Amoy included) does not mine a transaction tipping under 25 gwei, and its base fee swings between
// blocks; the default estimate sent the first deploy and set-minter at a 37.8 gwei max fee and they sat pending for
// good (2026-12-05). Same rule as applyFeeFloor in apps/api/src/services/nftService.js: tip at least
// MIN_PRIORITY_GWEI (default 30), max fee at least 2 x base + tip and 2 x eth_gasPrice. Local chains: defaults.
async function feeOverrides(provider, chainId) {
  if (Number(chainId) === 31337) return {};
  const { parseUnits } = require("ethers");
  const minTip = parseUnits(String(process.env.MIN_PRIORITY_GWEI || 30), "gwei");
  const [fee, block] = await Promise.all([provider.getFeeData(), provider.getBlock("latest")]);
  const base = block?.baseFeePerGas ?? 0n;
  const tip = fee.maxPriorityFeePerGas != null && fee.maxPriorityFeePerGas > minTip ? fee.maxPriorityFeePerGas : minTip;
  let maxFee = 2n * base + tip;
  if (fee.maxFeePerGas != null && fee.maxFeePerGas > maxFee) maxFee = fee.maxFeePerGas;
  if (fee.gasPrice != null && 2n * fee.gasPrice > maxFee) maxFee = 2n * fee.gasPrice;
  return { type: 2, maxPriorityFeePerGas: tip, maxFeePerGas: maxFee };
}

module.exports = { feeOverrides };
