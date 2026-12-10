import { Resolver } from 'node:dns/promises';
import { SIGNUP_EMAIL_DOMAINS, emailDomainTypo } from '../config/auth.js';

/*
 * Can an address at this domain receive email? Used when an account is created or its email is corrected: any
 * provider, university or company is welcome as long as its domain publishes a mail server (MX record).
 * Whether the mailbox itself exists is proven by the 6-digit code sent to it.
 */

// Throw-away inboxes: they do receive email, but anyone can read them and they vanish with the account's tickets
const DISPOSABLE = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com', 'burnermail.io', 'byom.de', 'discard.email',
  'dispostable.com', 'dropmail.me', 'emailondeck.com', 'fakeinbox.com', 'fakemail.net', 'getairmail.com', 'getnada.com',
  'grr.la', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net',
  'guerrillamail.org', 'guerrillamailblock.com', 'harakirimail.com', 'inboxkitten.com', 'mail-temp.com', 'mail.tm',
  'mailcatch.com', 'maildrop.cc', 'mailinator.com', 'mailinator.net', 'mailnesia.com', 'mailnull.com', 'mailpoof.com',
  'mailsac.com', 'mintemail.com', 'moakt.com', 'mohmal.com', 'mytemp.email', 'nada.email', 'sharklasers.com',
  'spam4.me', 'spambox.us', 'spamgourmet.com', 'temp-mail.io', 'temp-mail.org', 'tempail.com', 'tempinbox.com',
  'tempmail.com', 'tempmail.dev', 'tempmail.net', 'tempmailo.com', 'tempr.email', 'throwaway.email', 'throwawaymail.com',
  'trashmail.com', 'trashmail.de', 'trashmail.net', 'yopmail.com', 'yopmail.fr', 'yopmail.net',
]);
const isDisposable = (domain) => domain.split('.').some((_, i, parts) => DISPOSABLE.has(parts.slice(i).join('.')));

const OPTIONS = { timeout: 2500, tries: 1 };
const NO_MAIL = new Set(['ENOTFOUND', 'ENODATA']); // the domain does not exist, or has no mail server
const system = new Resolver(OPTIONS);
const open = new Resolver(OPTIONS);
open.setServers(['1.1.1.1', '8.8.8.8']);

const cache = new Map(); // domain -> { at, ok }
const KEEP_MS = 10 * 60 * 1000;
const MAX_KEPT = 2000;

/** true: receives email; false: does not; null: could not be found out just now (our own DNS trouble). */
export async function domainReceivesEmail(domain, resolvers = [system, open]) {
  const kept = cache.get(domain);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.ok;
  let ok = null;
  for (const [i, resolver] of resolvers.entries()) {
    try {
      const records = await resolver.resolveMx(domain);
      // A single record with an empty name ("null MX") is how a domain says it takes no email
      ok = records.some((r) => r.exchange && r.exchange !== '.');
      break;
    } catch (e) {
      if (NO_MAIL.has(e.code) || (e.code === 'ESERVFAIL' && i === resolvers.length - 1)) { ok = false; break; }
    }
  }
  if (ok !== null) {
    if (cache.size >= MAX_KEPT) cache.delete(cache.keys().next().value);
    cache.set(domain, { at: Date.now(), ok });
  }
  return ok;
}

/** Why this address cannot be used for an account, as a message for the form; null when it can. */
export async function emailDomainProblem(email, resolvers) {
  const [local, domain] = String(email).toLowerCase().split('@');
  if (SIGNUP_EMAIL_DOMAINS.includes(domain)) return null;
  const meant = emailDomainTypo(domain);
  if (meant) return `Did you mean ${local}@${meant}?`;
  if (isDisposable(domain)) return 'Temporary email addresses aren’t accepted. Use your own email.';
  // Not knowing is no reason to turn someone away: the code still has to arrive before the account works
  return (await domainReceivesEmail(domain, resolvers)) === false
    ? `${domain} can’t receive email. Check the spelling or use another address.`
    : null;
}
