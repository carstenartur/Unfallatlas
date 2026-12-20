(() => {
  'use strict';

  // Aggregated, disjoint observations. Traffic counts cover the same intervals as crashes.
  function compare(rows) {
    const groups = ['school', 'control', 'diversion'];
    const phases = ['before', 'after'];
    const windows = {};
    const cells = new Map();
    const areas = new Map();
    const validDate = day => /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day))
      && new Date(day).toISOString().startsWith(day);
    for (const row of rows) {
      const {group, area, phase, start, end, crashes, passages, source} = row;
      const key = group + '/' + phase;
      if (!groups.includes(group) || !phases.includes(phase) || cells.has(key)
          || !validDate(start) || !validDate(end) || start > end
          || !Number.isSafeInteger(crashes) || crashes < 0
          || (passages !== null && (!Number.isSafeInteger(passages) || passages < 0))
          || !source?.trim() || !area?.trim()) throw new Error('Ungültige oder doppelte Beobachtung');
      if (areas.has(group) && areas.get(group) !== area) throw new Error('Gebietswechsel');
      areas.set(group, area);
      if (windows[phase] && (windows[phase].start !== start || windows[phase].end !== end)) {
        throw new Error('Abweichende Zeiträume');
      }
      windows[phase] = {start, end};
      cells.set(key, {...row, rate: passages ? crashes * 1e6 / passages : null});
    }
    if (cells.size !== 6 || new Set(areas.values()).size !== 3
        || windows.before.end >= windows.after.start) throw new Error('Gebiete oder Zeitfenster prüfen');
    const changes = {};
    for (const group of groups) {
      const [before, after] = phases.map(phase => cells.get(group + '/' + phase));
      const delta = before.rate === null || after.rate === null ? null : after.rate - before.rate;
      changes[group] = {before, after, delta};
    }
    function adjusted(group) {
      const {delta} = changes[group];
      return delta === null || changes.control.delta === null ? null : delta - changes.control.delta;
    }
    return {changes, schoolAdjusted: adjusted('school'), diversionAdjusted: adjusted('diversion')};
  }

  window.UA = window.UA || {};
  window.UA.SchoolStreet = Object.freeze({compare});
})();
