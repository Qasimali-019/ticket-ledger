const { expect } = require("chai");
const { ethers } = require("hardhat");

/*
 * TicketLedgerNFT v2: minting, contract-enforced transfers (owner signature + 110% cap), invalidation, used
 * tickets, and that the standard ERC-721 transfer and approval paths cannot bypass any of it.
 * Prices are PKR paisa: 3,000.00 PKR = 300000, cap 3,300.00 PKR = 330000.
 */
describe("TicketLedgerNFT v2", function () {
  const PRICE = 300000n; // PKR 3,000.00
  const CAP = 330000n; // PKR 3,300.00
  let nft, owner, relayer, alice, bob, carol, stranger;

  const hash = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
  const deadline = async (secs = 3600) => BigInt((await ethers.provider.getBlock("latest")).timestamp + secs);

  async function sign(signer, tokenId, to, price, dl) {
    const { chainId } = await ethers.provider.getNetwork();
    const domain = { name: "TicketLedgerNFT", version: "2", chainId, verifyingContract: await nft.getAddress() };
    const types = { TicketTransfer: [
      { name: "tokenId", type: "uint256" }, { name: "to", type: "address" }, { name: "price", type: "uint256" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
    ] };
    const nonce = await nft.transferNonces(tokenId);
    return signer.signTypedData(domain, types, { tokenId, to, price, nonce, deadline: dl });
  }

  async function mintTo(to, seat = "A-1", price = PRICE) {
    await nft.connect(relayer).mintTicket(to.address, "data:application/json;base64,e30=", "evt-1", "tier-gold", seat, price, hash(`ticket-${seat}`));
    return nft.seatToTokenId(`evt-1-${seat}`);
  }

  beforeEach(async function () {
    [owner, relayer, alice, bob, carol, stranger] = await ethers.getSigners();
    nft = await (await ethers.getContractFactory("TicketLedgerNFT")).deploy(owner.address);
    await nft.waitForDeployment();
    await nft.setMinterStatus(relayer.address, true);
  });

  describe("minting", function () {
    it("mints one token to the customer's wallet with the 110% cap stored", async function () {
      const tokenId = await mintTo(alice);
      expect(tokenId).to.equal(1n);
      expect(await nft.ownerOf(tokenId)).to.equal(alice.address);
      const t = await nft.tickets(tokenId);
      expect(t.originalPrice).to.equal(PRICE);
      expect(t.resalePriceCap).to.equal(CAP);
      expect(await nft.PRICE_CURRENCY()).to.equal("PKR");
    });

    it("emits TicketMinted", async function () {
      await expect(nft.connect(relayer).mintTicket(alice.address, "u", "evt-1", "t", "A-2", PRICE, hash("x")))
        .to.emit(nft, "TicketMinted").withArgs(1n, alice.address, "evt-1", "A-2", PRICE, CAP);
    });

    it("rejects an unauthorized minter", async function () {
      await expect(nft.connect(stranger).mintTicket(alice.address, "u", "evt-1", "t", "A-1", PRICE, hash("x")))
        .to.be.revertedWithCustomError(nft, "NotAuthorizedOperator");
    });

    it("rejects a second token for the same event seat", async function () {
      await mintTo(alice, "A-1");
      await expect(mintTo(bob, "A-1")).to.be.revertedWithCustomError(nft, "SeatAlreadyMinted");
    });

    it("only the owner can authorize operators", async function () {
      await expect(nft.connect(relayer).setMinterStatus(stranger.address, true)).to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount");
    });
  });

  describe("controlled transfer", function () {
    it("moves a ticket with the owner's signature (peer-to-peer, price 0)", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, 0n, dl);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig))
        .to.emit(nft, "TicketTransferred").withArgs(tokenId, alice.address, bob.address, 0n, false);
      expect(await nft.ownerOf(tokenId)).to.equal(bob.address);
      expect(await nft.transferNonces(tokenId)).to.equal(1n);
    });

    it("rejects a transfer signed by someone other than the owner (including the relayer)", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      for (const signer of [bob, relayer, owner]) {
        const sig = await sign(signer, tokenId, bob.address, 0n, dl);
        await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig))
          .to.be.revertedWithCustomError(nft, "InvalidOwnerSignature");
      }
    });

    it("rejects a non-operator submitting even a valid owner signature", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, 0n, dl);
      await expect(nft.connect(stranger).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig))
        .to.be.revertedWithCustomError(nft, "NotAuthorizedOperator");
    });

    it("rejects replaying a used authorization", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, 0n, dl);
      await nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig))
        .to.be.revertedWithCustomError(nft, "InvalidRecipient"); // bob already owns it
      // Even back to alice, the old signature (nonce 0) no longer matches
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, carol.address, 0n, dl, sig))
        .to.be.revertedWithCustomError(nft, "InvalidOwnerSignature");
    });

    it("rejects an expired authorization", async function () {
      const tokenId = await mintTo(alice);
      const dl = BigInt((await ethers.provider.getBlock("latest")).timestamp - 1);
      const sig = await sign(alice, tokenId, bob.address, 0n, dl);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig))
        .to.be.revertedWithCustomError(nft, "AuthorizationExpired");
    });
  });

  describe("110% resale cap, enforced in the transfer itself", function () {
    it("allows a resale at exactly 110% (PKR 3,300.00 for a PKR 3,000.00 ticket)", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, CAP, dl);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, CAP, dl, sig))
        .to.emit(nft, "TicketTransferred").withArgs(tokenId, alice.address, bob.address, CAP, true);
      expect(await nft.ownerOf(tokenId)).to.equal(bob.address);
    });

    it("allows a resale below the cap", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, 250000n, dl);
      await nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 250000n, dl, sig);
      expect(await nft.ownerOf(tokenId)).to.equal(bob.address);
    });

    it("rejects one paisa over the cap, even with a valid owner signature for that price", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, CAP + 1n, dl);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, CAP + 1n, dl, sig))
        .to.be.revertedWithCustomError(nft, "ResalePriceAboveCap").withArgs(CAP + 1n, CAP);
      expect(await nft.ownerOf(tokenId)).to.equal(alice.address);
    });

    it("rejects a signature for one price used with another", async function () {
      const tokenId = await mintTo(alice);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, 100000n, dl);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 300000n, dl, sig))
        .to.be.revertedWithCustomError(nft, "InvalidOwnerSignature");
    });

    it("validateResalePrice agrees with the transfer path", async function () {
      const tokenId = await mintTo(alice);
      expect(await nft.validateResalePrice(tokenId, CAP)).to.equal(true);
      expect(await nft.validateResalePrice(tokenId, CAP + 1n)).to.equal(false);
    });
  });

  describe("standard ERC-721 paths cannot bypass the rules", function () {
    it("transferFrom by the owner is rejected", async function () {
      const tokenId = await mintTo(alice);
      await expect(nft.connect(alice).transferFrom(alice.address, bob.address, tokenId)).to.be.revertedWithCustomError(nft, "TransfersRestricted");
    });

    it("safeTransferFrom (both overloads) is rejected", async function () {
      const tokenId = await mintTo(alice);
      await expect(nft.connect(alice)["safeTransferFrom(address,address,uint256)"](alice.address, bob.address, tokenId))
        .to.be.revertedWithCustomError(nft, "TransfersRestricted");
      await expect(nft.connect(alice)["safeTransferFrom(address,address,uint256,bytes)"](alice.address, bob.address, tokenId, "0x"))
        .to.be.revertedWithCustomError(nft, "TransfersRestricted");
    });

    it("approve and setApprovalForAll are disabled", async function () {
      const tokenId = await mintTo(alice);
      await expect(nft.connect(alice).approve(bob.address, tokenId)).to.be.revertedWithCustomError(nft, "ApprovalsDisabled");
      await expect(nft.connect(alice).setApprovalForAll(bob.address, true)).to.be.revertedWithCustomError(nft, "ApprovalsDisabled");
    });

    it("the contract owner cannot move a customer's token with transferFrom either", async function () {
      const tokenId = await mintTo(alice);
      await expect(nft.connect(owner).transferFrom(alice.address, bob.address, tokenId)).to.be.reverted;
      expect(await nft.ownerOf(tokenId)).to.equal(alice.address);
    });
  });

  describe("invalidated and used tickets", function () {
    it("an invalidated (refunded / cancelled) ticket cannot be transferred or resold", async function () {
      const tokenId = await mintTo(alice);
      await expect(nft.connect(relayer).invalidateTicket(tokenId, "refund")).to.emit(nft, "TicketInvalidated").withArgs(tokenId, "refund");
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, 0n, dl);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig))
        .to.be.revertedWithCustomError(nft, "TicketIsInvalidated");
      expect(await nft.validateResalePrice(tokenId, PRICE)).to.equal(false);
      const state = await nft.ticketState(tokenId);
      expect(state.isInvalidated).to.equal(true);
      expect(state.currentOwner).to.equal(alice.address);
    });

    it("a used (admitted) ticket cannot be transferred", async function () {
      const tokenId = await mintTo(alice);
      await expect(nft.connect(relayer).markUsed(tokenId)).to.emit(nft, "TicketUsed").withArgs(tokenId);
      const dl = await deadline();
      const sig = await sign(alice, tokenId, bob.address, 0n, dl);
      await expect(nft.connect(relayer).transferWithAuthorization(tokenId, bob.address, 0n, dl, sig))
        .to.be.revertedWithCustomError(nft, "TicketIsUsed");
    });

    it("only operators can invalidate or mark used", async function () {
      const tokenId = await mintTo(alice);
      await expect(nft.connect(alice).invalidateTicket(tokenId, "x")).to.be.revertedWithCustomError(nft, "NotAuthorizedOperator");
      await expect(nft.connect(alice).markUsed(tokenId)).to.be.revertedWithCustomError(nft, "NotAuthorizedOperator");
    });

    it("a nonexistent token is reported as such", async function () {
      await expect(nft.ticketState(99n)).to.be.revertedWithCustomError(nft, "ERC721NonexistentToken");
    });
  });

  it("batch mint creates one token per seat", async function () {
    await nft.connect(relayer).batchMintTickets([alice.address, bob.address], ["u1", "u2"], "evt-9", ["t", "t"], ["B-1", "B-2"], [PRICE, PRICE], [hash("1"), hash("2")]);
    expect(await nft.ownerOf(1n)).to.equal(alice.address);
    expect(await nft.ownerOf(2n)).to.equal(bob.address);
  });
});
