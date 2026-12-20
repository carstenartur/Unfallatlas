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

  function render(container) {
    const panel = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Schulstraße mit Kontrollgebiet vergleichen';
    const note = document.createElement('p');
    note.textContent = 'Nur lokal. Die sechs Zeilen beziehen sich auf eigene Gebiete, unabhängig vom Kartenausschnitt. '
      + 'Gebiet, Zeitraum und Quelle eintragen. Durchfahrten über den gesamten Zeitraum zählen. '
      + 'Die Vorlage enthält keine Messwerte.';
    const input = document.createElement('textarea');
    input.rows = 10;
    input.style.width = '100%';
    input.setAttribute('aria-label', 'Sechs Beobachtungen als JSON');
    input.value = JSON.stringify(['school', 'control', 'diversion'].flatMap(group =>
      ['before', 'after'].map(phase => ({group, area: '', phase, start: 'JJJJ-MM-TT',
        end: 'JJJJ-MM-TT', crashes: null, passages: null, source: ''}))), null, 2);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Vergleich berechnen';
    const result = document.createElement('div');
    result.setAttribute('role', 'status');
    input.addEventListener('input', () => result.replaceChildren());
    button.addEventListener('click', () => {
      result.replaceChildren();
      try {
        const report = compare(JSON.parse(input.value));
        const format = value => value === null ? 'Zählung fehlt' : value.toLocaleString('de-DE');
        for (const [group, label] of [['school', 'Schulstraße'], ['control', 'Kontrollgebiet'],
          ['diversion', 'Ausweichstrecke']]) {
          const {before, after} = report.changes[group];
          const line = document.createElement('p');
          line.textContent = label + ' (' + before.area + ') · ' + format(before.rate) + ' → ' + format(after.rate);
          result.append(line);
        }
        const adjusted = document.createElement('p');
        adjusted.textContent = 'Änderung gegenüber Kontrollgebiet · Schulstraße ' + format(report.schoolAdjusted)
          + ' · Ausweichstrecke ' + format(report.diversionAdjusted)
          + '. Alle Werte je Million Durchfahrten. Kleine Fallzahlen und abweichende Vortrends prüfen. Kein Kausalnachweis.';
        result.append(adjusted);
      } catch (error) {
        result.textContent = 'Bitte Eingaben prüfen. ' + error.message;
      }
    });
    panel.append(summary, note, input, button, result);
    container.append(panel);
  }

  window.UA = window.UA || {};
  window.UA.SchoolStreet = Object.freeze({compare, render});
})();
