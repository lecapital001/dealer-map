const { londonDay } = require('./audit-summary');
const { summarizeMeister } = require('./meister-summary');
function monthlyRange(now = new Date()) {
  const through = londonDay(now);
  return { from: through.slice(0, 7) + '-01', through, timeZone: 'Europe/London' };
}
function summarizeMonthly({ visits, archived, live, now = new Date() }) {
  const range = monthlyRange(now);
  const inRange = day => day && day >= range.from && day <= range.through;
  const result = { available: true, ...range, generatedAt: new Date(now).toISOString(),
    auditsCompleted: null, vehiclesChecked: null, meisterChecks: null, missingMeisterIdentities: 0,
    auditBasis: 'Audit Results by Audit Date: Completed, Completed via VONR, Remote and Signed Off, matching LEAPS monthly reporting; pending escalation excluded.',
    vehicleBasis: 'Audited Vehicles rows by Date Audited in Europe/London; repeat archive appearances count as in LEAPS.',
    meisterBasis: 'Distinct vehicles per recorded MEISTER check date, summed this month; live and archived copies deduplicated, including settled vehicles.', errors: {} };
  if (Array.isArray(visits)) {
    const seen = new Set();
    result.auditsCompleted = 0;
    for (const visit of visits) {
      const day = String(visit.fields['Audit Date'] || '').slice(0, 10);
      const status = String(visit.fields['Visit Status'] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (inRange(day) && !seen.has(visit.id) && ['completed', 'completedviavonr', 'remote', 'signedoff'].includes(status)) result.auditsCompleted++;
      seen.add(visit.id);
    }
  } else result.errors.audits = 'MONTHLY_AUDITS_UNAVAILABLE';
  if (Array.isArray(archived)) {
    const seen = new Set();
    for (const row of archived) if (row.fields['Date Audited'] && inRange(londonDay(row.fields['Date Audited']))) seen.add(row.id);
    result.vehiclesChecked = seen.size;
  } else result.errors.vehicles = 'MONTHLY_ARCHIVE_UNAVAILABLE';
  if (Array.isArray(live) && Array.isArray(archived)) {
    const byDay = new Map();
    for (const [kind, records] of [['live', live], ['archived', archived]]) for (const row of records) {
      const day = String(row.fields['MEISTER Checked ?'] || '').slice(0, 10);
      if (!inRange(day)) continue;
      if (!byDay.has(day)) byDay.set(day, { live: [], archived: [] });
      byDay.get(day)[kind].push(row);
    }
    result.meisterChecks = 0;
    for (const [day, records] of byDay) {
      const total = summarizeMeister(records.live, records.archived, new Date(day + 'T12:00:00Z'));
      result.meisterChecks += total.completedToday;
      result.missingMeisterIdentities += total.missingVehicleIdentities;
    }
  } else result.errors.meister = 'MONTHLY_MEISTER_UNAVAILABLE';
  return result;
}
module.exports = { monthlyRange, summarizeMonthly };
