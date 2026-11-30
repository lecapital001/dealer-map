const { londonDay } = require('./audit-summary');
function summarizeMeister(live, archived, now = new Date()) {
  const today = londonDay(now), parents = new Map(), archiveRows = new Set();
  let missingVehicleIdentities = 0;
  const checkedToday = record => String(record.fields['MEISTER Checked ?'] || '').slice(0, 10) === today;
  // Keep every available alias: a settled vehicle may have lost its live link,
  // while another archive copy or a live check still identifies the same car.
  const normalized = value => typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  const aliases = fields => {
    const vin = normalized(fields.VIN), registration = normalized(fields.Registration);
    return [vin && `vin:${vin}`, registration && `registration:${registration}`].filter(Boolean);
  };
  function find(key) {
    if (!parents.has(key)) parents.set(key, key);
    let root = key;
    while (parents.get(root) !== root) root = parents.get(root);
    while (parents.get(key) !== key) { const next = parents.get(key); parents.set(key, root); key = next; }
    return root;
  }
  function add(keys) {
    const root = find(keys[0]);
    for (const key of keys.slice(1)) parents.set(find(key), root);
  }
  for (const record of live) if (checkedToday(record)) add([`record:${record.id}`, ...aliases(record.fields)]);
  for (const record of archived) {
    if (archiveRows.has(record.id) || !checkedToday(record)) continue;
    archiveRows.add(record.id);
    const ids = record.fields['Vehicle Record ID'];
    const keys = aliases(record.fields);
    if (Array.isArray(ids) && ids.length === 1 && typeof ids[0] === 'string' && ids[0]) keys.unshift(`record:${ids[0]}`);
    if (keys.length) add(keys);
    else missingVehicleIdentities++;
  }
  const completedToday = new Set([...parents.keys()].map(find)).size;
  return { available: true, date: today, timeZone: 'Europe/London', generatedAt: new Date(now).toISOString(),
    completedToday, knownCompletedToday: completedToday, missingVehicleIdentities, partial: missingVehicleIdentities > 0,
    basis: 'Distinct identified vehicles whose MEISTER Checked ? date is today; live and archive copies matched by vehicle link, VIN or registration, including settled vehicles. Unidentified checks are flagged separately.' };
}
module.exports = { summarizeMeister };
