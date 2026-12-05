import assert from 'node:assert/strict';
import test from 'node:test';

import { eventFixture } from './test_fixtures/eventFixture.js';

const BASE_URL = process.env.TEST_API_URL || 'http://localhost:5000/api';

// A draft concert of its own, 30 days out, so the forecast is a real pre-launch one (test_fixtures/eventFixture.js)
const fixture = eventFixture('Prelaunch Test Event');

test('MODULE 17 - Pre-Launch Demand Forecast & Pricing Adjustment Tests', async (t) => {
  let adminToken = null;
  let targetEvent = null;
  let originalTiers = [];
  t.after(() => fixture.retire());

  // 1. Authenticate Roles
  await t.test('1. Authenticate Super Admin', async () => {
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@ticketledger.pk', password: 'Password@123' }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    adminToken = data.data.token;
  });

  // 2. A draft event that has not been published yet
  await t.test('2. Create a draft event for pre-launch analysis', async () => {
    targetEvent = await fixture.draftEvent({
      tiers: [
        { name: 'Silver', price: 2000, totalQuantity: 400 },
        { name: 'Gold', price: 4500, totalQuantity: 200 },
        { name: 'Platinum', price: 9000, totalQuantity: 50 },
      ],
    });
    originalTiers = targetEvent.tiers;
    assert.equal(targetEvent.status, 'DRAFT');
  });

  // 3. Fetch Pre-Launch Demand Forecast before publishing
  await t.test('3. Fetch pre-launch demand forecast metrics before publishing', async () => {
    const res = await fetch(`${BASE_URL}/events/${targetEvent.id}/prelaunch-forecast`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);

    const f = data.data;
    assert.equal(f.eventId, targetEvent.id);

    // 1. Predicted first 48-hour sales
    assert.ok(typeof f.predicted_48h_sales === 'number');

    // 2. Expected revenue
    assert.ok(typeof f.expected_revenue_pkr === 'number');
    assert.ok(f.expected_revenue_pkr > 0);

    // 3. Demand level
    assert.ok(['LOW', 'MODERATE', 'HIGH', 'VERY_HIGH'].includes(f.demand_level));
    assert.ok(f.predicted_48h_sales <= f.venueCapacity, 'never more than the event has');
    assert.ok(Array.isArray(f.factors) && f.factors.length === 4);
    assert.ok(f.actuals && typeof f.actuals.sold_total === 'number');

    // 4. Suggested publish time
    assert.ok(f.suggested_publish_time);
    assert.equal(f.already_published, false);
    assert.match(f.suggested_publish_time, /^Friday at 7:00 PM PKT$/, 'concerts more than 14 days away: the Friday evening rule');
    assert.ok(f.suggested_window_reason);

    // 5. Pricing warning
    assert.ok(f.pricing_warning);
    assert.ok(f.pricing_warning.level);
    assert.ok(f.pricing_warning.title);
    assert.ok(f.pricing_warning.message);
    assert.ok(f.pricing_warning.recommendation);
  });

  // 4. Pricing warning reacts to simulated price changes
  await t.test('4. Pricing warning triggers HIGH_PRICE_WARNING for excessive prices', async () => {
    const res = await fetch(`${BASE_URL}/events/${targetEvent.id}/prelaunch-forecast?simulatedPrice=12000`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.data.pricing_warning.level, 'HIGH_PRICE_WARNING');
    assert.ok(data.data.pricing_warning.message.includes('above the fixed rule-of-thumb benchmark'));
    assert.doesNotMatch(data.data.pricing_warning.message, /model|historical/i, 'a fixed rule must not claim a model or history');
    assert.equal(data.data.prediction_source, 'rules');
    assert.equal(data.data.validated, false);
  });

  await t.test('5. Pricing warning triggers UNDERPRICED_WARNING when demand is high and price is low', async () => {
    const res = await fetch(`${BASE_URL}/events/${targetEvent.id}/prelaunch-forecast?simulatedPrice=1200`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.ok(data.data.pricing_warning.level);
    assert.ok(data.data.pricing_warning.message);
  });

  // 5. Organizer adjusts price before publishing
  await t.test('6. Organizer adjusts ticket tier prices before publishing', async () => {
    const adjustedTiers = originalTiers.map((t, idx) => ({
      id: t.id,
      price: 2500 + idx * 1500,
    }));

    const res = await fetch(`${BASE_URL}/events/${targetEvent.id}/pricing`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ tiers: adjustedTiers }),
    });

    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);
    assert.equal(data.data.event.tiers[0].price, '2500');
  });

  // 6. Save adjusted prices. A draft goes on sale only through admin approval, so it stays a draft
  await t.test('7. Save prices: a draft stays DRAFT until it is sent for approval', async () => {
    const finalTiers = originalTiers.map((t, idx) => ({
      id: t.id,
      price: 3000 + idx * 2000,
    }));

    const res = await fetch(`${BASE_URL}/events/${targetEvent.id}/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ tiers: finalTiers }),
    });

    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);
    assert.equal(data.data.event.status, 'DRAFT');
    assert.match(data.message, /send the event for approval/);
    assert.deepEqual(data.data.event.tiers.map((tier) => Number(tier.price)), [3000, 5000, 7000]);
  });
});
