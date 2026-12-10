// Which email addresses can open an account (config/auth.js, services/emailDomainService.js). No network: DNS is faked.
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const { EMAIL_DOMAIN_PATTERN, emailDomainTypo } = await import('./src/config/auth.js');
const { domainReceivesEmail, emailDomainProblem } = await import('./src/services/emailDomainService.js');
const web = await import('../web/src/lib/validation.js');
const fail = (code) => async () => { throw Object.assign(new Error(code), { code }); };
const dns = (answer) => ({ resolveMx: typeof answer === 'string' ? fail(answer) : async () => answer });
const mail = [{ exchange: 'mx.example', priority: 1 }];

test('a university or company domain with a mail server is accepted', async () => {
  assert.equal(await emailDomainProblem('232482@students.au.edu.pk', [dns(mail)]), null);
  assert.equal(await emailDomainProblem('info@some-company.pk', [dns(mail)]), null);
});

test('a domain that takes no email is refused: unknown, no mail server, or a null MX', async () => {
  assert.match(await emailDomainProblem('a@unknown-one.com', [dns('ENOTFOUND')]), /can’t receive email/);
  assert.match(await emailDomainProblem('a@unknown-two.com', [dns('ENODATA')]), /can’t receive email/);
  assert.match(await emailDomainProblem('a@unknown-three.com', [dns([{ exchange: '', priority: 0 }])]), /can’t receive email/);
});

test('our own DNS trouble: the second resolver is asked, and nobody is turned away when both are down', async () => {
  assert.equal(await domainReceivesEmail('second-answers.com', [dns('ECONNREFUSED'), dns(mail)]), true);
  assert.equal(await domainReceivesEmail('second-denies.com', [dns('ETIMEOUT'), dns('ENOTFOUND')]), false);
  assert.equal(await domainReceivesEmail('both-down.com', [dns('ECONNREFUSED'), dns('ETIMEOUT')]), null);
  assert.equal(await emailDomainProblem('a@both-down.com', [dns('ECONNREFUSED'), dns('ETIMEOUT')]), null);
});

test('known providers need no lookup; throw-away inboxes are refused', async () => {
  const never = { resolveMx: async () => assert.fail('looked up') };
  assert.equal(await emailDomainProblem('person@gmail.com', [never]), null);
  assert.match(await emailDomainProblem('x@mailinator.com', [never]), /Temporary/);
  assert.match(await emailDomainProblem('x@inbox.yopmail.com', [never]), /Temporary/);
});

test('typing slips of big providers are named; real look-alikes are left alone', () => {
  for (const [typed, meant] of [['gmial.com', 'gmail.com'], ['gmail.co', 'gmail.com'], ['gmai.com', 'gmail.com'], ['gmaill.com', 'gmail.com'], ['yaho.com', 'yahoo.com'], ['hotmial.com', 'hotmail.com'], ['outlok.com', 'outlook.com']]) assert.equal(emailDomainTypo(typed), meant, typed);
  for (const real of ['mail.com', 'email.com', 'students.au.edu.pk', 'yahoo.co.uk', 'nust.edu.pk', 'gmail.com']) assert.equal(emailDomainTypo(real), null, real);
});

test('the form and the API agree', () => {
  assert.deepEqual(web.SIGNUP_EMAIL_DOMAINS.length > 10, true);
  assert.equal(String(web.EMAIL_DOMAIN_PATTERN), String(EMAIL_DOMAIN_PATTERN));
  assert.equal(String(web.emailDomainTypo).replace(/\s/g, ''), String(emailDomainTypo).replace(/\s/g, ''));
  for (const ok of ['232482@students.au.edu.pk', 'person@gmail.com']) assert.equal(web.validateSignupEmail(ok), null, ok);
  for (const bad of ['abc', 'abc@', '@gmail.com', 'a b@gmail.com', 'abc@gmail', 'abc@.com', 'abc@-x.com', 'abc@x..com', 'abc@gmial.com', 'abc@gmail.com', '.abc@au.edu.pk']) assert.ok(web.validateSignupEmail(bad), bad);
  assert.equal(web.needsEmailCheck('232482@students.au.edu.pk'), true);
  assert.equal(web.needsEmailCheck('person@gmail.com'), false);
});
