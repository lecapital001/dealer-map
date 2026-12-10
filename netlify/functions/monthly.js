const { monthlyRange, summarizeMonthly } = require('../../lib/monthly-summary');
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,OPTIONS', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
function createHandler({ env = process.env, fetcher = fetch, now = () => new Date(), pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  let cache = null, pending = null;
  return async event => {
    if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
    if (event.httpMethod !== 'GET') return { statusCode: 405, headers, body: JSON.stringify({ available: false, error: 'Read-only endpoint' }) };
    const base = env.AIRTABLE_BASE_ID, token = env.AIRTABLE_TOKEN;
    if (!base || !token || !env.AIRTABLE_AUDIT_VISITS_TABLE) return { statusCode: 503, headers, body: JSON.stringify({ available: false, error: 'Monthly reporting is not configured' }) };
    const time = now(), range = monthlyRange(time), key = range.through;
    if (cache?.key === key && Date.now() - cache.at < 300000) return { statusCode: 200, headers, body: JSON.stringify(cache.data) };
    if (!pending || pending.key !== key) {
      const signal = AbortSignal.timeout(50000);
      const dateRange = (field, zone = false) => {
        const source = zone ? `SET_TIMEZONE({${field}}, 'Europe/London')` : `{${field}}`;
        const date = `DATETIME_PARSE(DATETIME_FORMAT(${source}, 'YYYY-MM-DD'))`;
        return `AND({${field}} != BLANK(), NOT(IS_BEFORE(${date}, DATETIME_PARSE('${range.from}'))), NOT(IS_AFTER(${date}, DATETIME_PARSE('${range.through}'))))`;
      };
      async function list(table, fields, formula) {
        const records = [], seen = new Set(); let offset;
        do {
          const url = new URL(`https://api.airtable.com/v0/${encodeURIComponent(base)}/${encodeURIComponent(table)}`);
          fields.forEach(field => url.searchParams.append('fields[]', field));
          url.searchParams.set('pageSize', '100');url.searchParams.set('filterByFormula', formula);
          if (offset) url.searchParams.set('offset', offset);
          let response;
          for (let retry = 0; retry < 2; retry++) {
            response = await fetcher(url, { headers: { Authorization: `Bearer ${token}` }, signal });
            if (response.status !== 429 || retry) break;
            await pause(1500);
          }
          if (!response.ok) {
            const upstream = await response.json().catch(() => ({}));
            const known = ['INVALID_FILTER_BY_FORMULA', 'UNKNOWN_FIELD_NAME', 'AUTHENTICATION_REQUIRED', 'INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND'];
            const code = known.includes(upstream.error?.type) ? upstream.error.type : `HTTP_${response.status}`;
            throw Object.assign(new Error('Monthly source unavailable'), { code });
          }
          const data = await response.json();
          if (!Array.isArray(data.records) || data.records.some(r => !r?.id || !r.fields)) throw new Error('Invalid records');
          records.push(...data.records);offset = data.offset;
          if (records.length > 30000 || offset && (typeof offset !== 'string' || seen.has(offset))) throw new Error('Invalid pagination');
          if (offset) seen.add(offset);
          // One shared archive scan serves both vehicle and MEISTER totals.
          await pause(220);
        } while (offset);
        return records;
      }
      const work = (async () => {
        // Sequential reads keep requests below Airtable's per-base rate limit.
        const sourceErrors = {};
        const safeRead = async (source, ...args) => { try { return await list(...args); } catch (error) { sourceErrors[source] = error.code || 'READ_FAILED'; return null; } };
        const visits = await safeRead('visits', env.AIRTABLE_AUDIT_VISITS_TABLE, ['Audit Date', 'Visit Status'], dateRange('Audit Date'));
        const live = await safeRead('live', env.AIRTABLE_VEHICLES_TABLE || 'tbl94CHYOKqCxgqLc', ['MEISTER Checked ?', 'VIN', 'Registration'], dateRange('MEISTER Checked ?'));
        const archived = await safeRead('archive', env.AIRTABLE_AUDITED_VEHICLES_TABLE || 'tblWGNorphd092WF3', ['Date Audited', 'MEISTER Checked ?', 'Vehicle Record ID', 'VIN', 'Registration'], `OR(${dateRange('Date Audited', true)}, ${dateRange('MEISTER Checked ?')})`);
        const data = summarizeMonthly({ visits, live, archived, now: time });
        if (Object.keys(sourceErrors).length) data.sourceErrors = sourceErrors;
        if (!Object.keys(data.errors).length) cache = { key, at: Date.now(), data };
        return data;
      })();
      pending = { key, work };
      work.finally(() => { if (pending?.work === work) pending = null; }).catch(() => {});
    }
    try { return { statusCode: 200, headers, body: JSON.stringify(await pending.work) }; }
    catch { return { statusCode: 503, headers, body: JSON.stringify({ available: false, error: 'Monthly reporting could not be refreshed' }) }; }
  };
}
exports.handler = createHandler();
exports.createHandler = createHandler;
