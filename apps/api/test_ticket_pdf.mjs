/**
 * Ticket PDFs: the standard 3.5 × 2 in ticket is one 252 × 144 pt landscape page; the A4 pass is unchanged;
 * an unpaid ticket's PDF (it carries the gate QR) is refused. No database or network.
 *
 *   node --test test_ticket_pdf.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { drawStandardTicketPdf, drawTicketPdf } from './src/services/ticketPdf.js';

const ticket = {
  id: '7b2c9d4e-1111-4222-8333-444455556666', price: 3000, status: 'ACTIVE', user: { name: 'Test Holder' },
  event: { name: 'A very long event name that has to fit on a small standard ticket somehow', type: 'MUSIC_CONCERT', city: 'Lahore', venue: 'Alhamra Open Air Theatre, Cultural Complex, The Mall', date: '2026-12-25T00:00:00Z', time: '8:00 PM' },
  seat: { row: 'B', seatNumber: '8', section: 'Silver Pass', tier: { name: 'Silver Pass' } },
};

async function render(size, draw, t = ticket) {
  const doc = new PDFDocument({ size, margin: 0, compress: false });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((r) => doc.on('end', r));
  draw(doc, t, { qrBuffer: await QRCode.toBuffer('TL1.test', { margin: 1, width: 200 }), photo: null, manualCode: 'TL-ABCD-EFGH' });
  doc.end();
  await done;
  return Buffer.concat(chunks).toString('latin1');
}
const pages = (pdf) => (pdf.match(/\/Type \/Page\b/g) || []).length;

test('standard ticket: exactly one 252 × 144 pt (3.5 × 2 in) landscape page, even with long names', async () => {
  const pdf = await render([252, 144], drawStandardTicketPdf);
  assert.equal(pages(pdf), 1);
  assert.match(pdf, /\/MediaBox \[0 0 252 144\]/);
  const ga = await render([252, 144], drawStandardTicketPdf, { ...ticket, seat: { kind: 'GA_SLOT', seatNumber: 41, tier: { name: 'General' } } });
  assert.equal(pages(ga), 1, 'general admission too');
});

test('A4 pass is still one A4 page', async () => {
  const pdf = await render('A4', drawTicketPdf);
  assert.equal(pages(pdf), 1);
  assert.match(pdf, /\/MediaBox \[0 0 595\.28 841\.89\]/);
});

test('PDF endpoint: format option and refusal for unpaid tickets (like the QR endpoint)', () => {
  const src = fs.readFileSync(new URL('./src/controllers/ticketController.js', import.meta.url), 'utf8');
  const pdf = src.slice(src.indexOf('export const downloadTicketPDF'), src.indexOf('export const getTicketQR'));
  assert.match(pdf, /req\.query\.format === 'standard'/);
  assert.match(pdf, /order: \{ select: \{ status: true \} \}/);
  const guard = pdf.indexOf("['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(ticket.order?.status)");
  assert.ok(guard > 0 && guard < pdf.indexOf('buildTicketPDF('), 'checked before any PDF is built');
  assert.match(pdf, /TICKET_NOT_PAID/);
});

test('PDF endpoint: strict entry prints a paper ticket only with the holder\'s CNIC digits, and its QR is the fixed pass', () => {
  const src = fs.readFileSync(new URL('./src/controllers/ticketController.js', import.meta.url), 'utf8');
  const pdf = src.slice(src.indexOf('export const downloadTicketPDF'), src.indexOf('export const getTicketQR'));
  const guard = pdf.indexOf('if (strictEntry() && !ticket.user?.idLast4)');
  assert.ok(guard > 0 && guard < pdf.indexOf('buildTicketPDF('), 'checked before any PDF is built');
  assert.match(pdf, /ADD_CNIC/);
  const build = fs.readFileSync(new URL('./src/services/qrTicketService.js', import.meta.url), 'utf8');
  assert.match(build, /generateQRBuffer\(signPass\(ticket\)\)/);
});

test('the A4 pass prints the CNIC digits next to the holder', async () => {
  const pdf = await render('A4', drawTicketPdf, { ...ticket, user: { name: 'Test Holder', idLast4: '4521' } });
  assert.match(pdf, /34353231/); // "4521" (pdfkit writes text as hex)
});
