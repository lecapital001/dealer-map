(function () {
  'use strict';
  const root = document.querySelector('[data-monthly-dashboard]');
  if (!root) return;
  const number = new Intl.NumberFormat('en-GB');
  const day = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(p => [p.type, p.value])); return `${p.year}-${p.month}-${p.day}`; };
  let snapshot = null, busy = false;
  function render(failed) {
    const today = day(), current = snapshot?.through === today && snapshot?.from === today.slice(0, 7) + '-01';
    const month = new Date(today + 'T12:00:00Z').toLocaleDateString('en-GB', { timeZone: 'Europe/London', month: 'long' });
    root.querySelector('[data-monthly-title]').textContent = month + '. So far.';
    root.querySelector('[data-monthly-range]').textContent = '1–' + Number(today.slice(-2)) + ' ' + month;
    for (const [key, field] of [['audits', 'auditsCompleted'], ['vehicles', 'vehiclesChecked'], ['meister', 'meisterChecks']]) {
      const value = current ? snapshot[field] : null;
      root.querySelector(`[data-monthly-value="${key}"]`).textContent = Number.isSafeInteger(value) && value >= 0 ? (key === 'meister' && snapshot.missingMeisterIdentities ? '≥' : '') + number.format(value) : '—';
    }
    const note = root.querySelector('[data-monthly-note]');
    const errors = current ? Object.keys(snapshot.errors || {}) : [];
    note.textContent = !current ? failed ? 'Monthly reporting unavailable · retrying' : 'Loading this month’s activity…' : failed ? 'Saved monthly figures · retrying' : errors.length ? 'Monthly ' + errors.join(', ') + ' unavailable · retrying' : snapshot.missingMeisterIdentities ? `${snapshot.missingMeisterIdentities} archived checks need identity · confirmed MEISTER total shown` : 'Month to date · audits by scheduled date · settled vehicle checks included';
  }
  async function refresh() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      let data, continuation = null;
      for (let batch = 0; batch < 100; batch++) {
        const res = await fetch(root.dataset.monthlyDashboard, { cache: 'no-store', signal: AbortSignal.timeout(23000), ...(continuation ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ continuation }) } : {}) });
        if (!res.ok) throw new Error('Unavailable');
        data = await res.json();
        if (data.complete !== false) break;
        if (!data.available || data.through !== day() || typeof data.continuation !== 'string') throw new Error('Invalid continuation');
        continuation = data.continuation;
        root.querySelector('[data-monthly-note]').textContent = (snapshot?.through === day() ? 'Refreshing monthly totals' : 'Loading monthly totals') + ' · ' + number.format(data.recordsRead || 0) + ' records read';
      }
      if (data?.complete === false) throw new Error('Incomplete monthly refresh');
      if (!data.available || data.through !== day() || data.from !== day().slice(0, 7) + '-01' || !['auditsCompleted', 'vehiclesChecked', 'meisterChecks'].every(key => data[key] === null || Number.isSafeInteger(data[key]) && data[key] >= 0)) throw new Error('Invalid monthly snapshot');
      // Keep a previous valid source total during a temporary partial-source failure.
      if (snapshot?.through === data.through) for (const key of ['auditsCompleted', 'vehiclesChecked', 'meisterChecks']) if (data[key] === null && Number.isSafeInteger(snapshot[key])) {
        data[key] = snapshot[key];
        if (key === 'meisterChecks') data.missingMeisterIdentities = snapshot.missingMeisterIdentities;
      }
      snapshot = data;render(false);
    } catch { render(true); }
    finally { busy = false; }
  }
  document.addEventListener('dealer-audits-updated', () => {
    const data = window.DealerAuditData;
    root.querySelector('[data-schedule-completed]').textContent = data ? number.format(data.completedToday) : '—';
  });
  render(false);refresh();
  setInterval(() => { render(false);refresh(); }, 300000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(false);refresh(); } });
})();
