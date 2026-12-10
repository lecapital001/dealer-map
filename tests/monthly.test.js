const { test } = require('node:test');
const assert = require('node:assert/strict');
const { monthlyRange, summarizeMonthly } = require('../lib/monthly-summary');
const { createHandler } = require('../netlify/functions/monthly');
const now = new Date('2026-12-10T14:00:00Z');
const visit = (id, date, status) => ({ id, fields: { 'Audit Date': date, 'Visit Status': status } });
const car = (id, day, link, registration = 'SB66KXY', audited = day + 'T12:00:00Z') => ({ id, fields: { 'MEISTER Checked ?': day, Registration: registration, 'Vehicle Record ID': link ? [link] : [], 'Date Audited': audited } });
test('month boundaries follow London at summer and winter midnight', () => {
  assert.deepEqual(monthlyRange(new Date('2026-03-31T23:30:00Z')), { from: '2026-04-01', through: '2026-04-01', timeZone: 'Europe/London' });
  assert.equal(monthlyRange(new Date('2026-12-31T23:30:00Z')).from, '2026-12-01');
});
test('month-to-date excludes prior months, future days and cancelled/incomplete audits', () => {
  const result = summarizeMonthly({ now, visits: [visit('a', '2026-12-01', 'Completed'), visit('a', '2026-12-01', 'Completed'), visit('b', '2026-12-10', 'Signed Off'), visit('c', '2026-12-10', 'Completed via VONR'), visit('d', '2026-12-02', 'Started'), visit('e', '2026-12-03', 'Cancelled'), visit('f', '2026-11-30', 'Completed'), visit('g', '2026-12-11', 'Completed')], live: [], archived: [] });
  assert.equal(result.auditsCompleted, 3);assert.equal(result.vehiclesChecked, 0);assert.equal(result.meisterChecks, 0);
});
test('vehicle rows match LEAPS while MEISTER deduplicates per day, retaining repeat checks and settled vehicles', () => {
  const result = summarizeMonthly({ now, visits: [], live: [car('live', '2026-12-10')], archived: [car('a', '2026-12-01', null), car('b', '2026-12-01', null), car('c', '2026-12-10', 'live'), car('d', '2026-12-10', null), car('old', '2026-11-30', null, 'OLD123'), car('future', '2026-12-11', null, 'NEXT123')] });
  assert.equal(result.vehiclesChecked, 4);assert.equal(result.meisterChecks, 2);assert.equal(result.missingMeisterIdentities, 0);
});
test('unidentified checks retain a numeric lower bound; source failures affect only dependent metrics', () => {
  const record = car('a', '2026-12-10', null, '');
  const result = summarizeMonthly({ now, visits: null, live: [], archived: [record] });
  assert.equal(result.auditsCompleted, null);assert.equal(result.vehiclesChecked, 1);assert.equal(result.meisterChecks, 0);assert.equal(result.missingMeisterIdentities, 1);assert.equal(result.errors.audits, 'MONTHLY_AUDITS_UNAVAILABLE');
});
test('archive Date Audited uses UK day, not the independent MEISTER date', () => {
  const result = summarizeMonthly({ now: new Date('2026-04-01T10:00:00Z'), visits: [], live: [], archived: [car('a', '2026-03-31', null, 'SB66KXY', '2026-03-31T23:30:00Z')] });
  assert.equal(result.vehiclesChecked, 1);assert.equal(result.meisterChecks, 0);
});
const env = { AIRTABLE_BASE_ID: 'base', AIRTABLE_TOKEN: 'private-token', AIRTABLE_AUDIT_VISITS_TABLE: 'visits' };
test('handler paginates, shares one archive scan, caches and returns aggregates only', async () => {
  const calls = [];
  const handler = createHandler({ env, now: () => now, pause: async () => {}, fetcher: async url => {
    calls.push(url);
    const records = url.pathname.endsWith('/Audit%20Results') ? [visit('visit-private', '2026-12-10', 'Completed')] : url.pathname.endsWith('tbl94CHYOKqCxgqLc') ? [] : [car(url.searchParams.has('offset') ? 'b' : 'a', '2026-12-10')];
    return { ok: true, json: async () => ({ records, ...(!url.pathname.endsWith('/Audit%20Results') && !url.pathname.endsWith('tbl94CHYOKqCxgqLc') && !url.searchParams.has('offset') ? { offset: 'next' } : {}) }) };
  } });
  const response = await handler({ httpMethod: 'GET' });
  assert.equal(response.statusCode, 200);assert.equal(JSON.parse(response.body).vehiclesChecked, 2);assert.equal(JSON.parse(response.body).meisterChecks, 1);
  assert.equal(calls.length, 4);await handler({ httpMethod: 'GET' });assert.equal(calls.length, 4);
  assert(calls[2].searchParams.get('filterByFormula').includes('Europe/London'));
  for (const call of calls) {
    const formula = call.searchParams.get('filterByFormula');
    assert(formula.includes('2026-12'));assert(!formula.includes('DATETIME_PARSE(DATETIME_FORMAT'));
    assert(formula.includes('IS_SAME') || formula.includes("'YYYY-MM'"));
    assert(!formula.includes(' >= '));
  }
  for (const secret of ['private-token', 'SB66KXY', 'visit-private']) assert(!response.body.includes(secret));
});
test('partial archive pagination failure never claims a complete archive count', async () => {
  const handler = createHandler({ env, now: () => now, pause: async () => {}, fetcher: async url => url.searchParams.has('offset') ? { ok: false, status: 403 } : { ok: true, json: async () => ({ records: [], ...(url.pathname.endsWith('tblWGNorphd092WF3') ? { offset: 'next' } : {}) }) } });
  const data = JSON.parse((await handler({ httpMethod: 'GET' })).body);
  assert.equal(data.auditsCompleted, 0);assert.equal(data.vehiclesChecked, null);assert.equal(data.meisterChecks, null);
});
test('month change invalidates a warm cached snapshot', async () => {
  let time = now, calls = 0;
  const handler = createHandler({ env, now: () => time, pause: async () => {}, fetcher: async () => { calls++;return { ok: true, json: async () => ({ records: [] }) }; } });
  await handler({ httpMethod: 'GET' });time = new Date('2027-01-01T10:00:00Z');
  const data = JSON.parse((await handler({ httpMethod: 'GET' })).body);assert.equal(data.from, '2027-01-01');assert.equal(calls, 6);
});
test('large reports resume across cold instances without exposing records or displaying partial totals', async () => {
  const fetcher = async url => {
    const archive = url.pathname.endsWith('tblWGNorphd092WF3');
    const page = Number(url.searchParams.get('offset') || 0);
    return { ok: true, json: async () => ({ records: archive ? [car('private-row-' + page, '2026-12-10')] : [], ...(archive && page < 6 ? { offset: String(page + 1) } : {}) }) };
  };
  let event = { httpMethod: 'GET' }, data, batches = 0;
  do {
    const handler = createHandler({ env, now: () => now, pause: async () => {}, pagesPerRequest: 2, fetcher });
    const response = await handler(event);assert.equal(response.statusCode, 200);data = JSON.parse(response.body);batches++;
    for (const secret of ['private-row-', 'SB66KXY', 'private-token']) assert(!response.body.includes(secret));
    if (data.complete === false) { assert(!('vehiclesChecked' in data));assert.equal(typeof data.continuation, 'string');event = { httpMethod: 'POST', body: JSON.stringify({ continuation: data.continuation }) }; }
  } while (data.complete === false && batches < 10);
  assert.equal(data.complete, true);assert.equal(batches, 5);assert.equal(data.vehiclesChecked, 7);assert.equal(data.meisterChecks, 1);
});
test('tampered or old-day continuation tokens are rejected without upstream requests', async () => {
  let calls = 0;
  const options = { env, now: () => now, pause: async () => {}, pagesPerRequest: 1, fetcher: async () => { calls++;return { ok: true, json: async () => ({ records: [] }) }; } };
  const first = JSON.parse((await createHandler(options)({ httpMethod: 'GET' })).body);
  const bytes = Buffer.from(first.continuation, 'base64url');bytes[30] ^= 1;
  assert.equal((await createHandler(options)({ httpMethod: 'POST', body: JSON.stringify({ continuation: bytes.toString('base64url') }) })).statusCode, 400);
  assert.equal((await createHandler({ ...options, now: () => new Date('2027-01-01T10:00:00Z') })({ httpMethod: 'POST', body: JSON.stringify({ continuation: first.continuation }) })).statusCode, 400);
  assert.equal(calls, 1);
});

test('historical Audit Results retain completed VONR and Remote, excluding pending escalation', () => {
 const r=summarizeMonthly({now,visits:[visit('v','2026-12-01','Completed via VONR'),visit('r','2026-12-02','Remote'),visit('p','2026-12-03','Pending escalation')],live:[],archived:[]});assert.equal(r.auditsCompleted,2);
});
