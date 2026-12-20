const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const context = {window: {}};
vm.runInNewContext(fs.readFileSync('js/ua.school_street.js', 'utf8'), context);
const {compare} = context.window.UA.SchoolStreet;
const rows = ['school', 'control', 'diversion'].flatMap((group, i) =>
  ['before', 'after'].map((phase, j) => ({
    group, area: group, phase, start: (2021+j)+'-01-01', end: (2021+j)+'-12-31',
    crashes: j ? [1,3,5][i] : 4, passages: 500000, source: 'synthetisch'
  })));

test('Schulstraße und Ausweichstrecke relativ zum Vergleichsgebiet', () => {
  assert.equal(compare(rows).schoolAdjusted, -4);
  assert.equal(compare(rows).diversionAdjusted, 4);
  assert.equal(compare(rows.map(r => ({...r, crashes: 1}))).schoolAdjusted, 0);
  assert.equal(compare(rows.map(r => ({...r, passages: 0}))).schoolAdjusted, null);
  assert.throws(() => compare(rows.slice(1)));
  assert.throws(() => compare(rows.map(r => ({...r, area: 'X'}))));
});

test('Lokale Eingabe zeigt Ergebnisse und entfernt veraltete Werte', () => {
  const {JSDOM} = require('jsdom');
  const dom = new JSDOM('<main></main>', {runScripts: 'outside-only'});
  const {window} = dom;
  window.eval(fs.readFileSync('js/ua.school_street.js', 'utf8'));
  const box = window.document.querySelector('main');
  window.UA.SchoolStreet.render(box);
  const input = box.querySelector('textarea');
  input.value = JSON.stringify(rows);
  box.querySelector('button').click();
  assert.match(box.textContent, /Schulstraße -4/);
  input.dispatchEvent(new window.Event('input'));
  assert.equal(box.querySelector('[role=status]').textContent, '');
  dom.window.close();
});
