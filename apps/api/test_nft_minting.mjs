import assert from 'node:assert/strict';
import test from 'node:test';

const BASE_URL = process.env.TEST_API_URL || 'http://localhost:5000/api';

test('MODULE 8 - NFT Issuance & Anti-Scalping Cap Tests (simulated or on-chain, labelled honestly)', async (t) => {
  let customerToken = null;
  let eventId = null;
  let selectedSeat = null;
  let orderId = null;
  let mintedTicketId = null;
  let simulated = null; // set from the mint result: the sandbox server runs in simulation mode

  // 1. Authenticate Customer
  await t.test('1. Authenticate Customer', async () => {
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'customer@ticketledger.pk',
        password: 'Password@123',
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);
    customerToken = data.data.token;
  });

  // 2. Find available seat on PSL 2026 Final
  await t.test('2. Identify available seat for NFT issuance', async () => {
    const eventsRes = await fetch(`${BASE_URL}/events?search=PSL`);
    const eventsData = await eventsRes.json();
    eventId = eventsData.data.events[0].id;

    const seatsRes = await fetch(`${BASE_URL}/seats/event/${eventId}`, {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    const seatsData = await seatsRes.json();
    const available = seatsData.data.seats.filter((s) => s.status === 'AVAILABLE');
    assert.ok(available.length > 0, 'Must have at least 1 available seat');
    selectedSeat = available[0];
  });

  // 3. Lock seat and initiate booking
  await t.test('3. Lock seat and initiate booking', async () => {
    // Lock seat
    const lockRes = await fetch(`${BASE_URL}/seats/lock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({ seatId: selectedSeat.id }),
    });
    assert.equal(lockRes.status, 200);

    // Initiate
    const initRes = await fetch(`${BASE_URL}/bookings/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({
        eventId,
        seatIds: [selectedSeat.id],
        paymentMethod: 'MOCK',
      }),
    });
    const initData = await initRes.json();
    assert.equal(initRes.status, 201);
    orderId = initData.data.orderId;
    assert.ok(orderId);
  });

  // 4. Confirm booking: the NFT is issued at once. The sandbox server mints in simulation mode (no relayer key), so
  // the record must say so and never show a contract, chain or explorer link; a live server must show all three.
  // The real on-chain path (mint, read-back, transfer, cap, invalidation) is covered by test_nft_chain_e2e.mjs.
  await t.test('4. Confirm booking and verify the NFT is issued, labelled honestly (simulated or on-chain)', async () => {
    const confirmRes = await fetch(`${BASE_URL}/bookings/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({
        orderId,
        paymentDetails: { paymentTxId: `TX_MOCK_${Date.now()}` },
      }),
    });

    const confirmData = await confirmRes.json();
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmData.success, true);
    assert.equal(confirmData.data.issuance.status, 'MINTED');
    assert.match(confirmData.message, /NFT tickets minted/i);

    const nfts = confirmData.data.nftTickets;
    assert.ok(Array.isArray(nfts));
    assert.equal(nfts.length, 1);

    const firstNFT = nfts[0];
    assert.equal(firstNFT.outcome, 'MINTED');
    assert.ok(firstNFT.tokenId > 0);
    assert.match(firstNFT.txHash, /^0x[a-fA-F0-9]{64}$/);
    simulated = firstNFT.simulated;
    assert.equal(typeof simulated, 'boolean');
    // Only a chain read-back earns "verified"; a simulated record never does
    assert.equal(firstNFT.verified, !simulated);

    mintedTicketId = confirmData.data.order.tickets[0].id;
    assert.equal(firstNFT.ticketId, mintedTicketId);
  });

  // 5. Explicit Batch Mint endpoint is idempotent
  await t.test('5. Explicit mint endpoint is idempotent for already minted tickets', async () => {
    const mintRes = await fetch(`${BASE_URL}/tickets/mint/${orderId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${customerToken}` },
    });

    const mintData = await mintRes.json();
    assert.equal(mintRes.status, 200);
    assert.equal(mintData.success, true);
    assert.equal(mintData.data.totalMinted, 1);
    assert.equal(mintData.data.nfts[0].outcome, 'ALREADY_MINTED');
    assert.equal(mintData.data.nfts[0].ticketId, mintedTicketId);
  });

  // 6. Retrieve customer's NFT collection
  await t.test('6. Customer retrieves NFT tickets gallery; chain fields only for a real on-chain token', async () => {
    const nftsRes = await fetch(`${BASE_URL}/tickets/my-nfts`, {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    const nftsData = await nftsRes.json();
    assert.equal(nftsRes.status, 200);
    assert.equal(nftsData.success, true);
    assert.ok(nftsData.data.tickets.length > 0);

    const targetTicket = nftsData.data.tickets.find((t) => t.id === mintedTicketId);
    assert.ok(targetTicket);
    const chain = targetTicket.blockchain;
    assert.equal(chain.isMinted, true);
    assert.equal(chain.simulated, simulated);
    if (simulated) {
      assert.equal(chain.mintStatus, 'SIMULATED');
      assert.equal(chain.mintLabel, 'NFT simulated (not on-chain)');
      assert.equal(chain.network, 'Simulated record (not on a blockchain)');
      assert.equal(chain.chainId, null);
      assert.equal(chain.contractAddress, null);
      assert.equal(chain.onChain, null);
      assert.equal(chain.polygonscanTxUrl, null, 'a simulated record never links to an explorer');
    } else {
      assert.equal(chain.network, 'Polygon Amoy testnet');
      assert.equal(chain.chainId, 80002);
      assert.match(chain.contractAddress, /^0x[a-fA-F0-9]{40}$/);
      assert.match(chain.polygonscanTxUrl, /amoy\.polygonscan\.com\/tx\/0x/);
    }

    // Anti-Scalping resale cap check: price * 1.10
    const expectedCap = Math.floor(targetTicket.price * 1.1);
    assert.equal(targetTicket.resalePriceCap, expectedCap);
  });

  // 7. Retrieve single NFT record
  await t.test('7. Single NFT ticket record matches the gallery and is labelled the same way', async () => {
    const singleRes = await fetch(`${BASE_URL}/tickets/nft/${mintedTicketId}`, {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    const singleData = await singleRes.json();
    assert.equal(singleRes.status, 200);
    assert.equal(singleData.success, true);

    const ticket = singleData.data.ticket;
    assert.equal(ticket.id, mintedTicketId);
    assert.ok(ticket.blockchain.tokenId);
    assert.ok(ticket.blockchain.txHash);
    assert.equal(ticket.blockchain.simulated, simulated);
    if (simulated) {
      assert.equal(ticket.blockchain.mintStatus, 'SIMULATED');
      assert.equal(ticket.blockchain.polygonscanUrl, null);
    } else {
      assert.match(ticket.blockchain.polygonscanUrl, /amoy\.polygonscan\.com\/tx\/0x/);
    }
  });
});
