const { createHash, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const { monthlyRange, summarizeMonthly } = require('./monthly-summary');
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'Content-Type', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const response = (statusCode, data) => ({ statusCode, headers, body: JSON.stringify(data) });
function createHandler({ env = process.env, fetcher = fetch, now = () => new Date(), pause = ms => new Promise(resolve => setTimeout(resolve, ms)), pagesPerRequest = 4 } = {}) {
  let cache = null;
  return async event => {
    if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
    if (!['GET', 'POST'].includes(event.httpMethod)) return response(405, { available: false, error: 'Read-only reporting endpoint' });
    const base = env.AIRTABLE_BASE_ID, token = env.AIRTABLE_TOKEN;
    if (!base || !token) return response(503, { available: false, error: 'Monthly reporting is not configured' });
    const time = now(), range = monthlyRange(time), key = range.through;
    if (cache?.key === key && Date.now() - cache.at < 300000) return response(200, cache.data);
    // Continuations carry encrypted, authenticated working state, not public records.
    // Any function instance can resume a batch without depending on warm memory.
    const encryptionKey = createHash('sha256').update(token + '|' + base + '|monthly-report-v2').digest();
    let state;
    try {
      if (event.httpMethod === 'POST') {
        const body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body || '{}');
        if (typeof body.continuation !== 'string' || body.continuation.length > 4000000) throw new Error('Invalid continuation');
        const packed = Buffer.from(body.continuation, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', encryptionKey, packed.subarray(0, 12));
        decipher.setAuthTag(packed.subarray(12, 28));
        const compressed = Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]);
        state = JSON.parse(gunzipSync(compressed, { maxOutputLength: 20000000 }).toString());
        if (state.key !== key || Date.now() - state.at > 900000) throw new Error('Expired continuation');
      } else state = { key, at: Date.now(), phase: 0, offset: null, seen: [], records: { visits: [], live: [], archived: [] }, sourceErrors: {} };
    } catch { return response(400, { available: false, error: 'Monthly refresh expired; start a new refresh' }); }
    const dateRange = (field, zone = false) => {
      // Select the month directly. Parsing a timezone-formatted archive date back
      // into a datetime silently excluded thousands of valid archive rows.
      // The summary independently enforces the through-today boundary.
      return zone
        ? `AND({${field}} != BLANK(), DATETIME_FORMAT(SET_TIMEZONE({${field}}, 'Europe/London'), 'YYYY-MM') = '${range.from.slice(0, 7)}')`
        : `IS_SAME({${field}}, '${range.from}', 'month')`;
    };
    const sources = [
      { name: 'visits', table: env.AIRTABLE_AUDIT_RESULTS_TABLE || 'Audit Results', fields: ['Audit Date', 'Visit Status'], formula: dateRange('Audit Date') },
      { name: 'live', table: env.AIRTABLE_VEHICLES_TABLE || 'tbl94CHYOKqCxgqLc', fields: ['MEISTER Checked ?', 'VIN', 'Registration'], formula: dateRange('MEISTER Checked ?') },
      { name: 'archived', table: env.AIRTABLE_AUDITED_VEHICLES_TABLE || 'tblWGNorphd092WF3', fields: ['Date Audited', 'MEISTER Checked ?', 'Vehicle Record ID', 'VIN', 'Registration'], formula: `OR(${dateRange('Date Audited', true)}, ${dateRange('MEISTER Checked ?')})` },
    ];
    const signal = AbortSignal.timeout(18000);
    for (let pages = 0; pages < pagesPerRequest && state.phase < sources.length; pages++) {
      const source = sources[state.phase];
      try {
        const url = new URL(`https://api.airtable.com/v0/${encodeURIComponent(base)}/${encodeURIComponent(source.table)}`);
        source.fields.forEach(field => url.searchParams.append('fields[]', field));
        url.searchParams.set('pageSize', '100');url.searchParams.set('filterByFormula', source.formula);
        if (state.offset) url.searchParams.set('offset', state.offset);
        let res;
        for (let retry = 0; retry < 2; retry++) {
          res = await fetcher(url, { headers: { Authorization: `Bearer ${token}` }, signal });
          if (res.status !== 429 || retry) break;
          await pause(1500);
        }
        if (!res.ok) {
          const upstream = typeof res.json === 'function' ? await res.json().catch(() => ({})) : {};
          const known = ['INVALID_FILTER_BY_FORMULA', 'UNKNOWN_FIELD_NAME', 'AUTHENTICATION_REQUIRED', 'INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND'];
          throw Object.assign(new Error('Source unavailable'), { code: known.includes(upstream.error?.type) ? upstream.error.type : `HTTP_${res.status}` });
        }
        const data = await res.json();
        if (!Array.isArray(data.records) || data.records.some(r => !r?.id || !r.fields)) throw new Error('Invalid records');
        state.records[source.name].push(...data.records);
        if (state.records[source.name].length > 30000 || data.offset && (typeof data.offset !== 'string' || state.seen.includes(data.offset))) throw new Error('Invalid pagination');
        state.offset = data.offset || null;
        if (state.offset) state.seen.push(state.offset);
        else { state.phase++;state.seen = []; }
      } catch (error) {
        state.records[source.name] = null;state.sourceErrors[source.name] = error.code || 'READ_FAILED';
        state.phase++;state.offset = null;state.seen = [];
      }
      await pause(220);
    }
    if (state.phase < sources.length) {
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey, nonce);
      const compressed = gzipSync(Buffer.from(JSON.stringify(state)));
      const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
      const continuation = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
      if (continuation.length > 4000000) return response(503, { available: false, error: 'Monthly report exceeds refresh capacity' });
      return response(200, { available: true, complete: false, ...range, recordsRead: Object.values(state.records).reduce((n, rows) => n + (rows?.length || 0), 0), continuation });
    }
    const data = { ...summarizeMonthly({ ...state.records, now: time }), complete: true };
    if (Object.keys(state.sourceErrors).length) data.sourceErrors = state.sourceErrors;
    if (!Object.keys(data.errors).length) cache = { key, at: Date.now(), data };
    return response(200, data);
  };
}
exports.handler = createHandler();
exports.createHandler = createHandler;
