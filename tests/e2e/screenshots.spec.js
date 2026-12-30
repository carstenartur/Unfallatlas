/**
 * Screenshot-Tests für die Werkbank V2 Dokumentation
 * Erstellt automatisch Screenshots und speichert sie unter docs/screenshots/
 */

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertStableScreenshotSnapshot,
  captureDataScreenshot,
  recordScreenshotEvidence,
  setupCDNRoutes,
  waitForScreenshotReady
} from './helpers.js';
import networkFixtureRouting from './fixtures/network/routing.cjs';
import documentationLinks from '../../scripts/documentation-deeplink-contract.cjs';

const { classifyNominatimFixture, classifyOverpassFixture } = networkFixtureRouting;

/** Hilfsfunktion: Seite mit URL-Parametern laden und auf Datenladen warten */
async function loadPage(page, params = '') {
  // Live map providers and optional application requests may remain active.
  // Pixel capture is gated later by waitForScreenshotReady(), so navigation
  // only needs the deterministic DOM boundary here.
  await page.goto('/werkbank_v2.html' + params, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    document.documentElement.dataset.mapSourceMode = 'fixture';
  });
}

/** Hilfsfunktion: Warten bis Städte geladen sind (prüft auch ob Lade-Placeholder verschwunden) */
async function waitForCities(page) {
  await page.waitForFunction(() => {
    const select = document.querySelector('#citySel');
    if (!select) return false;
    const opts = select.querySelectorAll('option');
    return opts.length > 1 && ![...opts].some(o => o.textContent.includes('Lade'));
  }, null, { timeout: 30000 });
}

const MAP_MODE_BASE_QUERY = '?city=Bonn&includeCyclist=1&includePedestrian=1&includeCar=1&includeMotorcycle=0' +
  '&involvementMode=or&severity=all&dayType=all&roadCondition=all&hourFrom=0&hourTo=23' +
  '&centerLat=50.7330&centerLon=7.0950&zoom=15';

function mapModeQuery(mode, extraParams = '') {
  return `${MAP_MODE_BASE_QUERY}&mapMode=${mode}${extraParams}`;
}

function parseLocalAccidentCount(text) {
  const match = String(text || '').match(/lokal\s+([\d.\s]+)\s+Unfälle/i);
  if (!match) return 0;
  return Number(match[1].replace(/\D/g, '')) || 0;
}

/**
 * The report may legitimately replace #exportHtml while late asynchronous
 * evidence is adopted. Resolve the semantic section on every poll instead of
 * retaining a DOM node that can become detached during Playwright's action
 * stability check. A missing or permanently invisible section remains a hard
 * failure with a precise diagnostic.
 */
async function scrollCurrentExportSectionIntoView(page, label) {
  await expect.poll(async () => page.evaluate((expectedLabel) => {
    const root = document.querySelector('#exportHtml');
    if (!root) return { found: false, connected: false, inViewport: false };

    const candidates = [...root.querySelectorAll('*')].filter((element) =>
      String(element.textContent || '').trim() === expectedLabel
    );
    const element = candidates.find((candidate) =>
      candidate.isConnected && ![...candidate.children].some((child) =>
        String(child.textContent || '').trim() === expectedLabel
      )
    );
    if (!element) return { found: false, connected: false, inViewport: false };

    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = element.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    return {
      found: true,
      connected: element.isConnected,
      inViewport: element.isConnected && rect.width > 0 && rect.height > 0 &&
        rect.right > 0 && rect.left < viewportWidth &&
        rect.bottom > 0 && rect.top < viewportHeight,
    };
  }, label), {
    message: `Der Exportabschnitt „${label}“ wurde nicht dauerhaft als verbundener, sichtbarer DOM-Knoten erkannt.`,
    timeout: 10000,
    intervals: [50, 100, 250, 500],
  }).toEqual({ found: true, connected: true, inViewport: true });

  // Re-resolve once more through a Playwright assertion. Assertions retry on
  // DOM replacement, unlike a previously started scroll action on a stale node.
  await expect(page.locator('#exportHtml').getByText(label, { exact: true })).toBeInViewport();
}

/**
 * README feature images must remain visibly useful after GitHub scales them
 * down. Semantic lifecycle readiness alone is insufficient: at least a few
 * numbered accident clusters must actually remain visible in the map area.
 */
async function assertFeaturedAccidentSignal(page, options = {}) {
  const minimumClusters = Math.max(1, Number(options.minimumClusters) || 3);
  const outsideModal = options.outsideModal === true;
  const evidence = await page.locator('#map').evaluate((map, expected) => {
    const mapRect = map.getBoundingClientRect();
    const modal = expected.outsideModal
      ? document.querySelector('#modalOverlay .modal')
      : null;
    const modalRect = modal && modal.getBoundingClientRect();
    const visibleClusters = [...map.querySelectorAll('.marker-cluster')].filter((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const insideMap = rect.width > 0 && rect.height > 0 &&
        centerX >= mapRect.left && centerX <= mapRect.right &&
        centerY >= mapRect.top && centerY <= mapRect.bottom;
      const visuallyPresent = style.display !== 'none' && style.visibility !== 'hidden' &&
        Number(style.opacity || '1') > 0;
      const outsideOverlay = !modalRect ||
        rect.right <= modalRect.left || rect.left >= modalRect.right ||
        rect.bottom <= modalRect.top || rect.top >= modalRect.bottom;
      return insideMap && visuallyPresent && outsideOverlay;
    }).length;
    return {
      visibleClusters,
      mapWidth: mapRect.width,
      mapHeight: mapRect.height,
      modalWidth: modalRect ? modalRect.width : 0,
      modalHeight: modalRect ? modalRect.height : 0,
    };
  }, { minimumClusters, outsideModal });
  expect(evidence.visibleClusters).toBeGreaterThanOrEqual(minimumClusters);
  return evidence;
}

const DETERMINISTIC_MAP_TILES = Object.freeze({
  standard: readFileSync(resolve(process.cwd(), 'tests/e2e/fixtures/map-tiles/standard.svg')),
  orthophoto: readFileSync(resolve(process.cwd(), 'tests/e2e/fixtures/map-tiles/orthophoto.svg')),
  labels: readFileSync(resolve(process.cwd(), 'tests/e2e/fixtures/map-tiles/labels.svg'))
});
const DETERMINISTIC_EXTERNAL_DATA = Object.freeze({
  nominatim: Object.freeze({
    bonn: readFileSync(resolve(process.cwd(), 'tests/e2e/fixtures/network/nominatim-reverse-bonn.json')),
    hannover: readFileSync(resolve(process.cwd(), 'tests/e2e/fixtures/network/nominatim-reverse-hannover.json'))
  }),
  overpass: Object.freeze({
    bonn: readFileSync(resolve(process.cwd(), 'tests/e2e/fixtures/network/overpass-bonn.json')),
    hannover: readFileSync(resolve(process.cwd(), 'tests/e2e/fixtures/network/overpass-hannover.json'))
  })
});
const UNEXPECTED_EXTERNAL_REQUESTS = new WeakMap();

async function setupDeterministicBasemapTiles(page, options = {}) {
  const { orthophotoAvailable = true } = options;
  const unexpectedExternalRequests = [];
  UNEXPECTED_EXTERNAL_REQUESTS.set(page, unexpectedExternalRequests);
  await page.route(/^https:\/\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const isStandard = /(^|\.)tile\.openstreetmap\.org$/i.test(url.hostname);
    const isLabels = /(^|\.)basemaps\.cartocdn\.com$/i.test(url.hostname) &&
      url.pathname.startsWith('/light_only_labels/');
    const isOrthophoto = (
      (url.hostname === 'www.bonn.de' && url.pathname.startsWith('/stadtplan-wms/services/orthofoto/MapServer/WMSServer')) ||
      (url.hostname === 'www.wms.nrw.de' && url.pathname.startsWith('/geobasis/wms_nw_dop')) ||
      (url.hostname === 'opendata.lgln.niedersachsen.de' && url.pathname.startsWith('/doorman/noauth/dop_wms')) ||
      (url.hostname === 'sg.geodatenzentrum.de' && url.pathname.startsWith('/wms_dop20')) ||
      (url.hostname === 'server.arcgisonline.com' &&
        url.pathname.startsWith('/ArcGIS/rest/services/World_Imagery/MapServer/tile/'))
    );
    const nominatimFixture = classifyNominatimFixture(request.url());
    const overpassFixture = classifyOverpassFixture(
      request.url(),
      request.postDataBuffer() || request.postData()
    );

    if (isStandard || isLabels) {
      const body = isLabels ? DETERMINISTIC_MAP_TILES.labels : DETERMINISTIC_MAP_TILES.standard;
      await route.fulfill({ status: 200, contentType: 'image/svg+xml', body });
      return;
    }
    if (isOrthophoto) {
      if (!orthophotoAvailable) {
        await route.fulfill({ status: 503, contentType: 'text/plain; charset=utf-8', body: 'Orthophoto unavailable' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: DETERMINISTIC_MAP_TILES.orthophoto });
      return;
    }
    if (nominatimFixture) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: DETERMINISTIC_EXTERNAL_DATA.nominatim[nominatimFixture]
      });
      return;
    }
    if (overpassFixture) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: DETERMINISTIC_EXTERNAL_DATA.overpass[overpassFixture]
      });
      return;
    }
    // The PDF-rendering test installs explicit routes for these local fixture
    // bytes after page setup. Fall through only to those later handlers.
    if (url.hostname === 'pdfjs-test-cdn') {
      await route.fallback();
      return;
    }
    // Canonical artifacts are network-hermetic: every new external request,
    // independent of resource type, is evidence failure rather than a live
    // provider-dependent input.
    const postData = request.postDataBuffer();
    const diagnosticBody = postData ? ` body=${postData.toString('utf8').slice(0, 240)}` : '';
    unexpectedExternalRequests.push(
      `${request.method()} ${request.resourceType()} ${request.url()}${diagnosticBody}`
    );
    await route.abort('blockedbyclient');
  });
}

function assertNoUnexpectedExternalRequests(page) {
  const unexpected = UNEXPECTED_EXTERNAL_REQUESTS.get(page) || [];
  if (unexpected.length > 0) {
    throw new Error(`Canonical screenshot requested unmocked external resources:\n${unexpected.join('\n')}`);
  }
}

/**
 * Frame the fixed-height panel so the core filters end with a complete,
 * collapsed context-filter affordance instead of a heading clipped by the
 * lower screenshot edge. The sticky panel header remains visible and the
 * context controls are still available through the real disclosure widget.
 */
async function prepareCoreFilterPanelCapture(page) {
  const section = page.locator('#ctxFilterSection');
  await section.waitFor({ state: 'visible', timeout: 30000 });
  const geometry = await page.locator('#panel').evaluate(panel => {
    const contextSection = panel.querySelector('#ctxFilterSection');
    if (!contextSection) throw new Error('Context filter section is missing');
    const disclosure = contextSection.querySelector('details');
    if (disclosure) disclosure.open = false;

    panel.scrollTop = Math.max(
      0,
      // Keep at least two rendered pixels of lower-edge clearance while preserving the city
      // selector below the opaque sticky header. A ten-pixel overscroll put
      // the selector six pixels underneath the header at the canonical
      // 1280x640 capture size.
      contextSection.offsetTop + contextSection.offsetHeight - panel.clientHeight + 3
    );
    const panelRect = panel.getBoundingClientRect();
    const sectionRect = contextSection.getBoundingClientRect();
    const header = panel.querySelector('.panelHeader');
    const headerRect = header && header.getBoundingClientRect();
    const headerCap = header && getComputedStyle(header, '::before');
    const capInset = side => Number.parseFloat(headerCap && headerCap[side]);
    const city = panel.querySelector('#citySel');
    const cityRect = city && city.getBoundingClientRect();
    return {
      panelTop: panelRect.top,
      panelLeft: panelRect.left,
      panelRight: panelRect.right,
      panelBottom: panelRect.bottom,
      headerBottom: headerRect && headerRect.bottom,
      headerBackground: header && getComputedStyle(header).backgroundColor,
      headerCapBackground: headerCap && headerCap.backgroundColor,
      headerCapTop: headerRect && headerRect.top + capInset('top'),
      headerCapLeft: headerRect && headerRect.left + capInset('left'),
      headerCapRight: headerRect && headerRect.right - capInset('right'),
      cityTop: cityRect && cityRect.top,
      cityBottom: cityRect && cityRect.bottom,
      sectionTop: sectionRect.top,
      sectionBottom: sectionRect.bottom,
      disclosureOpen: disclosure ? disclosure.open : null
    };
  });
  expect(geometry.disclosureOpen).toBe(false);
  expect(geometry.headerBackground).toBe('rgb(255, 255, 255)');
  expect(geometry.headerCapBackground).toBe('rgb(255, 255, 255)');
  expect(geometry.headerCapTop).toBeLessThanOrEqual(geometry.panelTop + 0.5);
  expect(geometry.headerCapLeft).toBeLessThanOrEqual(geometry.panelLeft + 0.5);
  expect(geometry.headerCapRight).toBeGreaterThanOrEqual(geometry.panelRight - 0.5);
  expect(geometry.cityTop).toBeGreaterThanOrEqual(geometry.headerBottom);
  expect(geometry.cityBottom).toBeLessThanOrEqual(geometry.panelBottom);
  expect(geometry.sectionTop).toBeGreaterThanOrEqual(geometry.headerBottom);
  expect(geometry.sectionBottom).toBeLessThanOrEqual(geometry.panelBottom - 2);
}

test.describe('Werkbank V2 – Dokumentations-Screenshots', () => {
  // Kanonische Dokumentations-Screenshots verwenden die vollständige
  // 1280×640-Werkbank. Auch bedienfeldorientierte Szenarien behalten die Karte
  // sichtbar, damit Filterzustand und räumliches Ergebnis gemeinsam belegt sind.
  test.use({ viewport: { width: 1280, height: 640 } });

  test.beforeEach(async ({ page }, testInfo) => {
    await setupDeterministicBasemapTiles(page, {
      orthophotoAvailable: !testInfo.title.startsWith('25 ')
    });
  });
  test.afterEach(async ({ page }) => assertNoUnexpectedExternalRequests(page));

  test('01 Startansicht', async ({ page }) => {
    await loadPage(page);
    await waitForCities(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/01-startansicht.png',
      fullPage: true,
      city: 'Hannover',
      layers: ['cluster', 'heatmap']
    });
  });

  test('02 Stadtauswahl', async ({ page }) => {
    await loadPage(page);
    await waitForCities(page);
    await prepareCoreFilterPanelCapture(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/02-stadtauswahl.png',
      fullPage: true,
      city: 'Hannover',
      layers: ['cluster', 'heatmap']
    });
  });

  test('03 Filter', async ({ page }) => {
    await loadPage(page);
    await waitForCities(page);
    const initialRender = await waitForScreenshotReady(page, {
      city: 'Hannover',
      layers: ['cluster', 'heatmap']
    });
    // Schwere auf "Getötete" setzen
    await page.locator('#severity').selectOption('1');
    // Alle 6 Beteiligungsfilter sichtbar: Rad, Fuß, PKW, Krad, Lkw, Sonstig
    // Lkw und Sonstig anwählen, damit alle 6 Checkboxen im angehakten Zustand gezeigt werden
    const gkfz = page.locator('#incGkfz');
    if (!(await gkfz.isChecked())) await gkfz.click();
    const son = page.locator('#incSon');
    if (!(await son.isChecked())) await son.click();
    await prepareCoreFilterPanelCapture(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/03-filter.png',
      fullPage: true,
      city: 'Hannover',
      layers: ['cluster', 'heatmap'],
      afterRevision: initialRender.render.revision
    });
  });

  test('04 Cluster-Ansicht', async ({ page }) => {
    await loadPage(page,
      '?city=Hannover&showCluster=1&showHeatmap=0' +
      '&showSchools=0&showKindergartens=0&showArgumentation=0');
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/04-cluster-ansicht.png',
      selector: '#map',
      city: 'Hannover',
      layers: ['cluster']
    });
  });

  test('05 Heatmap-Ansicht', async ({ page }) => {
    test.setTimeout(60000);
    // Bonn als Stadt angeben damit Daten geladen werden und die Heatmap sichtbar ist
    await loadPage(page, '?city=Bonn&showHeatmap=1&showCluster=0');
    await waitForCities(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/05-heatmap-ansicht.png',
      selector: '#map',
      city: 'Bonn',
      layers: ['heatmap']
    });
  });

  test('06 Legende', async ({ page }) => {
    await loadPage(page);
    await page.locator('#legendBtn').click();
    const legend = page.locator('#legendBox');
    await expect(legend).toBeVisible();
    await expect(legend).toContainText('Legende / Hinweise');
    await expect(legend.locator('li')).toHaveCount(4);
    await legend.scrollIntoViewIfNeeded();
    await expect(legend).toBeInViewport();
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/06-legende.png',
      fullPage: true,
      city: 'Hannover',
      layers: ['cluster', 'heatmap']
    });
  });

  test('07 Export-Modal', async ({ page }) => {
    // Allow time for data loading and the separate 30 s export deadline.
    test.setTimeout(60000);
    await loadPage(page);
    await waitForCities(page);
    await waitForScreenshotReady(page, {
      city: 'Hannover',
      layers: ['cluster', 'heatmap']
    });
    await page.locator('#btnOpenExport').click();
    await page.locator('#modalOverlay').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const prog = document.querySelector('#exportProgress');
      return prog && prog.textContent.includes('Fertig');
    }, null, { timeout: 30000 });
    await page.waitForTimeout(1000);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/07-export-modal.png',
      fullPage: true,
      city: 'Hannover',
      layers: ['cluster', 'heatmap']
    });
  });

  test('08 Stundenfilter', async ({ page }) => {
    await loadPage(page);
    const initialRender = await waitForScreenshotReady(page, {
      city: 'Hannover',
      layers: ['cluster', 'heatmap']
    });
    await page.locator('#hFrom').fill('6');
    await page.locator('#hTo').fill('18');
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/08-stundenfilter.png',
      fullPage: true,
      city: 'Hannover',
      layers: ['cluster', 'heatmap'],
      afterRevision: initialRender.render.revision
    });
  });

  // --- Neue Screenshots ---

  test('09 Bereich markieren', async ({ page }) => {
    // Bonn mit vordefinierten Auswahlgrenzen (Hauptbahnhof-Bereich)
    await loadPage(page,
      '?city=Bonn&includeCyclist=1&includePedestrian=1&includeCar=1&includeMotorcycle=0' +
      '&involvementMode=or&showCluster=1&showHeatmap=0&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=0&hourTo=23' +
      '&centerLat=50.7330&centerLon=7.0950&zoom=15' +
      '&selSouth=50.7300&selWest=7.0900&selNorth=50.7360&selEast=7.1000');
    await waitForCities(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/09-bereich-markieren.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });

  test('10 Auto und Fahrrad UND-Modus', async ({ page }) => {
    // Bonn: Nur Unfälle mit Auto UND Fahrrad beteiligt
    await loadPage(page,
      '?city=Bonn&includeCyclist=1&includePedestrian=0&includeCar=1&includeMotorcycle=0' +
      '&involvementMode=and&showCluster=1&showHeatmap=0&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=0&hourTo=23' +
      '&centerLat=50.7350&centerLon=7.1000&zoom=14');
    await waitForCities(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/10-auto-fahrrad-und.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });

  test('11 Fahrrad-Alleinunfälle', async ({ page }) => {
    // Bonn: Nur Fahrrad-Alleinunfälle (Solo-Modus)
    await loadPage(page,
      '?city=Bonn&includeCyclist=1&includePedestrian=0&includeCar=0&includeMotorcycle=0' +
      '&involvementMode=solo&showCluster=1&showHeatmap=0&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=0&hourTo=23' +
      '&centerLat=50.7350&centerLon=7.1000&zoom=13');
    await waitForCities(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/11-fahrrad-alleinunfaelle.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });

  test('12 POI-Ansicht mit Schulen und Kitas', async ({ page }) => {
    // Bonn: Herangezoomt (Zoom 15+), damit POIs sichtbar werden
    await loadPage(page,
      '?city=Bonn&includeCyclist=1&includePedestrian=1&includeCar=0&includeMotorcycle=0' +
      '&involvementMode=or&showCluster=1&showHeatmap=0&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=0&hourTo=23' +
      '&centerLat=50.7350&centerLon=7.0950&zoom=16');
    await waitForCities(page);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/12-poi-schulen-kitas.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster', 'poi']
    });
  });

  test('13 Bonn Hauptbahnhof – Rad/Pkw mit sichtbaren Clustern und Heatmap', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 640 });
    // Bonn Hbf: Fahrrad+Auto UND-Modus, Bereich markiert, Cluster und Heatmap gemeinsam sichtbar.
    await loadPage(page,
      '?city=Bonn&includeCyclist=1&includePedestrian=0&includeCar=1&includeMotorcycle=0' +
      '&involvementMode=and&showCluster=1&showHeatmap=1&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=0&hourTo=23' +
      '&centerLat=50.7326&centerLon=7.0963&zoom=16' +
      '&selSouth=50.7300&selWest=7.0910&selNorth=50.7355&selEast=7.1010');
    await waitForCities(page);
    await waitForScreenshotReady(page, { city: 'Bonn', layers: ['cluster', 'heatmap'] });
    await assertFeaturedAccidentSignal(page, { minimumClusters: 5 });
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/13-bonn-hbf-radunfaelle.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster', 'heatmap']
    });
  });

  test('14 Export mit Filterkontext', async ({ page }) => {
    await page.setViewportSize({ width: 1774, height: 887 });
    // Bonn mit Auswahl und spezifischen Filtern, dann Export öffnen
    await loadPage(page,
      '?city=Bonn&includeCyclist=1&includePedestrian=0&includeCar=1&includeMotorcycle=0' +
      '&involvementMode=and&showCluster=1&showHeatmap=0&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=6&hourTo=18' +
      '&centerLat=50.7330&centerLon=7.0950&zoom=15' +
      '&selSouth=50.7300&selWest=7.0900&selNorth=50.7360&selEast=7.1000');
    await waitForCities(page);
    await waitForScreenshotReady(page, { city: 'Bonn', layers: ['cluster'] });
    await page.locator('#btnOpenExport').click();
    await page.locator('#modalOverlay').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const prog = document.querySelector('#exportProgress');
      return prog && prog.textContent.includes('Fertig');
    }, null, { timeout: 30000 });
    await page.waitForTimeout(1000);
    await assertFeaturedAccidentSignal(page, { minimumClusters: 3, outsideModal: true });
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/14-export-filterkontext.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });

  test('16 Antrag-Inhalt (durchgescrollt)', async ({ page }) => {
    test.setTimeout(60000);
    await loadPage(page,
      '?city=Bonn&includeCyclist=1&includePedestrian=0&includeCar=1&includeMotorcycle=0' +
      '&involvementMode=and&showCluster=1&showHeatmap=0&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=6&hourTo=18' +
      '&centerLat=50.7330&centerLon=7.0950&zoom=15' +
      '&selSouth=50.7300&selWest=7.0900&selNorth=50.7360&selEast=7.1000');
    await waitForCities(page);
    await waitForScreenshotReady(page, { city: 'Bonn', layers: ['cluster'] });
    await page.locator('#btnOpenExport').click();
    await page.locator('#modalOverlay').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const prog = document.querySelector('#exportProgress');
      return prog && prog.textContent.includes('Fertig');
    }, null, { timeout: 30000 });
    const exportHtml = page.locator('#exportHtml');
    const summary = exportHtml.locator('div').filter({ hasText: 'Auswertung:' }).first();
    await expect(summary).toBeVisible();
    const localAccidents = parseLocalAccidentCount(await summary.textContent());
    expect(localAccidents).toBeGreaterThan(0);

    // Resolve the currently connected semantic section on every poll. The
    // report may be atomically replaced while late evidence is adopted.
    await scrollCurrentExportSectionIntoView(page, `Unfälle im ausgewerteten Ausschnitt nach schwerster Folge (n = ${localAccidents.toLocaleString('de-DE')})`);
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/16-antrag-inhalt.png',
      fullPage: false,
      city: 'Bonn',
      layers: ['cluster']
    });
  });
  // 17–20 (Slope-Diagnose) bleiben bewusst ausgesetzt, bis ein versioniertes
  // Context-Dataset bzw. Fixture echte Overlay-Geometrie bereitstellt. Die
  // früheren Szenarien warteten nur auf Cluster/Heatmap und lieferten dadurch
  // Empty-State-Karten als vermeintlichen Slope-Beleg (QA #400).

  test('21 Kartenmodus Standard (stabil)', async ({ page }) => {
    await loadPage(page, mapModeQuery('standard', '&showCluster=1&showHeatmap=0'));
    await waitForCities(page);
    await expect(page.locator('#mapLayerStatus')).toContainText('Kartenmodus: Standardkarte.');
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/21-mapmode-standard.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });

  test('22 Kartenmodus Orthofoto (stabil)', async ({ page }) => {
    await loadPage(page, mapModeQuery('orthophoto', '&showCluster=1&showHeatmap=0'));
    await waitForCities(page);
    await expect(page.locator('#mapLayerStatus')).toContainText('Kartenmodus: Orthofoto.');
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/22-mapmode-orthophoto.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });

  test('23 Kartenmodus Hybrid (stabil)', async ({ page }) => {
    await loadPage(page, mapModeQuery('hybrid', '&showCluster=1&showHeatmap=0'));
    await waitForCities(page);
    await expect(page.locator('#mapLayerStatus')).toContainText('Kartenmodus: Hybrid.');
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/23-mapmode-hybrid.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });

  test('24 Kartenmodus Analyse (stabil)', async ({ page }) => {
    await loadPage(page, mapModeQuery('analysis', '&showCluster=0&showHeatmap=1&orthophotoOpacity=65'));
    await waitForCities(page);
    await expect(page.locator('#mapLayerStatus')).toContainText('Kartenmodus: Analyseansicht.');
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/24-mapmode-analysis.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['heatmap']
    });
  });

  test('26 Mobile Stellensuche nach wiederkehrenden Mustern in Hannover-Mitte', async ({ page }) => {
    const path = 'docs/screenshots/26-hannover-mitte-stellensuche.png';
    await page.setViewportSize({ width: 580, height: 1040 });
    await loadPage(page, '?' + new URLSearchParams(documentationLinks.SCREENSHOT_SCENARIOS[path].query));
    const panel = page.locator('#siteDiscoveryPanel');
    await expect(panel.locator('#siteDiscoveryDistrict')).toHaveValue('Mitte');
    await expect(panel.locator('#siteDiscoveryPriority')).toHaveValue('pattern');
    const result = panel.getByRole('list', { name: 'Gefundene Netzstellen' }).getByRole('button').first();
    await expect(result).toContainText('Fälle desselben Musters in mehreren Jahren');
    await expect(panel.locator('.site-discovery-status')).toContainText('Stadtbezirk Mitte');
    // Das Bedienpanel befindet sich auf dem Telefon unter der Karte. Filter und
    // erster Treffer müssen unterhalb des mitlaufenden Stadtkopfs lesbar sein.
    await waitForScreenshotReady(page, { city: 'Hannover', layers: ['cluster'] });
    const framing = await panel.locator('#siteDiscoveryTitle').evaluate(title => {
      const sidebar = title.closest('.panel');
      const headerBottom = sidebar.querySelector('.ua-sticky-city-row').getBoundingClientRect().bottom;
      sidebar.scrollTop += title.getBoundingClientRect().top - headerBottom - 10;
      return {
        titleTop: title.getBoundingClientRect().top,
        headerBottom,
        firstResultBottom: sidebar.querySelector('.site-discovery-result').getBoundingClientRect().bottom,
        panelBottom: sidebar.getBoundingClientRect().bottom
      };
    });
    expect(framing.titleTop).toBeGreaterThanOrEqual(framing.headerBottom);
    expect(framing.firstResultBottom).toBeLessThanOrEqual(framing.panelBottom);
    await captureDataScreenshot(page, { path, city: 'Hannover', layers: ['cluster'] });
  });

  test('27 Beleg und ausstehende Wirkungskontrolle am Aegidientorplatz', async ({ page }) => {
    const path = 'docs/screenshots/27-hannover-fall-wirkungskontrolle.png';
    await page.setViewportSize({ width: 1040, height: 760 });
    await loadPage(page, '?' + new URLSearchParams(documentationLinks.SCREENSHOT_SCENARIOS[path].query));
    const detail = page.locator('.site-discovery-detail');
    await expect(detail.getByRole('heading', { name: 'Aegidientorplatz – westlicher Bereich' })).toBeVisible();
    const evaluation = detail.locator('.site-evaluation');
    await evaluation.locator(':scope > summary').click();
    await expect(evaluation.getByRole('link')).toHaveAttribute('href', /^https:\/\/www\.hannover\.de\/.+Aegidientorplatz-bleibt$/);
    await expect(evaluation).toContainText('In Betrieb seit 2026-03');
    await expect(evaluation).toContainText('Wirkung offen.');
    await expect(evaluation).toContainText('2025 und 2027');
    await evaluation.scrollIntoViewIfNeeded();
    await captureDataScreenshot(page, { path, city: 'Hannover', layers: ['cluster'] });
  });

  test('25 Kartenmodus Orthofoto – Fallback bei Tile-Fehler', async ({ page }) => {
    await loadPage(page, mapModeQuery('orthophoto', '&showCluster=1&showHeatmap=0'));
    await waitForCities(page);
    const status = page.locator('#mapLayerStatus');
    await expect(status).toContainText('Kartenmodus: Standardkarte.');
    await expect(status).toContainText('Fallback');
    await captureDataScreenshot(page, {
      path: 'docs/screenshots/25-mapmode-orthophoto-fallback.png',
      fullPage: true,
      city: 'Bonn',
      layers: ['cluster']
    });
  });
});

test.describe('Werkbank V2 – PDF-Export Rendering', () => {
  test.use({ viewport: { width: 1774, height: 887 } });

  test.beforeEach(async ({ page }) => {
    await setupDeterministicBasemapTiles(page);
  });
  test.afterEach(async ({ page }) => assertNoUnexpectedExternalRequests(page));

  test('15 PDF-Export – Unfallinhalt geprüft und Belegseite gerendert', async ({ page }) => {
    // 90 s: Stadtdaten laden (≤10 s) + pdfmake-Export (≤30 s) + pdfjs-Rendering (≤30 s)
    test.setTimeout(90000);

    // Laufzeit-CDNs blockieren; pdfjs-Testmodule werden separat lokal geroutet.
    await setupCDNRoutes(page);

    const path = await import('path');
    const fs = await import('fs');
    const root = path.resolve(process.cwd());
    const pdfjsFile = path.join(root, 'node_modules/pdfjs-dist/build/pdf.min.mjs');
    const workerFile = path.join(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs');

    if (!fs.existsSync(pdfjsFile) || !fs.existsSync(workerFile)) {
      throw new Error('pdfjs-dist not found in node_modules – run npm install');
    }

    // Werkbank laden, Export-Modal öffnen
    await page.goto('/werkbank_v2.html?city=Bonn&includeCyclist=1&includePedestrian=0&includeCar=1&includeMotorcycle=0' +
      '&involvementMode=and&showCluster=1&showHeatmap=0&showOnlyAboveAverage=0' +
      '&severity=all&dayType=all&roadCondition=all&hourFrom=0&hourTo=23' +
      '&centerLat=50.7330&centerLon=7.0950&zoom=15' +
      '&selSouth=50.7300&selWest=7.0900&selNorth=50.7360&selEast=7.1000', {
      waitUntil: 'domcontentloaded'
    });
    await waitForCities(page);
    // Semantische Daten- und Layer-Readiness, damit der PDF-Export nicht nur
    // einen bereits aktualisierten Statustext, sondern vollständig gerenderte
    // und vollständige Stadtdaten verwendet.
    await waitForScreenshotReady(page, { city: 'Bonn', layers: ['cluster'] });

    await page.locator('#btnOpenExport').click();
    await page.locator('#modalOverlay .modal').waitFor({ state: 'visible' });

    // Warten bis computeExportReport() (inkl. lokal geroutetem Nominatim-Fixture) abgeschlossen ist
    await page.locator('#exportProgress').waitFor({ state: 'visible' });
    await expect(page.locator('#exportProgress')).toContainText('Fertig', { timeout: 30000 });

    const exportSummary = page.locator('#exportHtml div').filter({ hasText: 'Auswertung:' }).first();
    const expectedLocalAccidents = parseLocalAccidentCount(await exportSummary.textContent());
    expect(expectedLocalAccidents).toBeGreaterThan(0);

    // Die veröffentlichte PDF-Vorschau muss die Kartenanlage enthalten.
    await expect(page.locator('#cbIncludeMap')).toBeChecked();

    // PDF herunterladen (event-driven: Download-Event und Klick gleichzeitig)
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      page.locator('#btnExportPDF').click()
    ]);

    const filePath = await download.path();
    if (!filePath) {
      throw new Error('Download path is null – cannot read PDF file. Try running with a local browser context.');
    }
    // pdfjs-dist über lokale node_modules bereitstellen (kein Netzwerkzugriff nötig)
    await page.route('https://pdfjs-test-cdn/pdf.min.mjs', async (r) => {
      await r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(pdfjsFile) });
    });
    await page.route('https://pdfjs-test-cdn/pdf.worker.min.mjs', async (r) => {
      await r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(workerFile) });
    });
    // PDF-Datei selbst über Route bereitstellen
    await page.route('https://pdfjs-test-cdn/document.pdf', async (r) => {
      await r.fulfill({ status: 200, contentType: 'application/pdf', body: fs.readFileSync(filePath) });
    });

    // Zwei semantisch ausgewählte vollständige PDF-Seiten werden als
    // Gesamtvorschau gerendert: Methodik/Beschlussvorschlag links sowie
    // die vollständige Auswahlkarte rechts. Das Vorhandensein der Übersicht
    // wird separat im PDF-Text geprüft. So dokumentiert das Bild den
    // tatsächlichen Export statt zufälliger Seitenpositionen.
    await page.setContent(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>PDF Spread Preview</title>
  <style>
    html, body { margin: 0; width: 1774px; height: 887px; overflow: hidden; background: #eef1f5; }
    #pdf-spread {
      box-sizing: border-box; width: 1774px; height: 887px; padding: 2px 18px;
      display: flex; align-items: center; justify-content: center; gap: 24px;
    }
    #pdf-spread canvas { display: block; background: #fff; box-shadow: 0 1px 8px rgba(0,0,0,.18); }
  </style>
</head>
<body>
  <div id="pdf-spread">
    <canvas id="pdf-page-1"></canvas>
    <canvas id="pdf-page-2"></canvas>
  </div>
  <script type="module">
    window.addEventListener('error', (e) => {
      if (!window.__pdfRendered) window.__pdfError = window.__pdfError || String(e.message || e);
    });
    window.addEventListener('unhandledrejection', (e) => {
      if (!window.__pdfRendered) window.__pdfError = window.__pdfError || String(e.reason || e);
    });
    try {
      const { getDocument, GlobalWorkerOptions } = await import('https://pdfjs-test-cdn/pdf.min.mjs');
      GlobalWorkerOptions.workerSrc = 'https://pdfjs-test-cdn/pdf.worker.min.mjs';
      const pdfDoc = await getDocument({ url: 'https://pdfjs-test-cdn/document.pdf' }).promise;
      const expectedLocalAccidents = ${expectedLocalAccidents};
      const pageTexts = [];
      for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber += 1) {
        const candidate = await pdfDoc.getPage(pageNumber);
        const textContent = await candidate.getTextContent();
        pageTexts.push(textContent.items.map((item) => item.str || '').join(' ').replace(/\\s+/g, ' ').trim());
      }
      if (pdfDoc.numPages < 2) throw new Error('Expected at least two PDF pages for the documentation spread');
      let proposalPageIndex = pageTexts.findIndex((text) =>
        text.includes('ANTRAG / BESCHLUSSVORSCHLAG')
      );
      if (proposalPageIndex < 0) {
        proposalPageIndex = pageTexts.findIndex((text) =>
          text.includes('Methodik') && text.includes('eindeutige Zählbereiche')
        );
      }
      const overviewPageIndex = pageTexts.findIndex((text) =>
        text.includes('Abbildung 1: Übersichtskarte')
      );
      const mapPageIndex = pageTexts.findIndex((text) =>
        text.includes('Abbildung 2: Auswahl-Karte')
      );
      if (proposalPageIndex < 0) throw new Error('PDF proposal/methodology page was not found');
      if (overviewPageIndex < 0) throw new Error('PDF overview map page was not found');
      if (mapPageIndex < 0) throw new Error('PDF selection map page was not found');
      const proposalPageNumber = proposalPageIndex + 1;
      const mapPageNumber = mapPageIndex + 1;
      if (proposalPageNumber === mapPageNumber) throw new Error('PDF preview pages must be distinct');
      const spreadPageNumbers = [proposalPageNumber, mapPageNumber];
      for (const [index, pageNumber] of spreadPageNumbers.entries()) {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        const unitViewport = pdfPage.getViewport({ scale: 1 });
        const scale = 862 / unitViewport.height;
        const viewport = pdfPage.getViewport({ scale });
        const canvas = document.getElementById('pdf-page-' + (index + 1));
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      }
      window.__pdfText = pageTexts.join('\\n');
      window.__pdfPageCount = pdfDoc.numPages;
      window.__pdfRenderedPages = spreadPageNumbers;
      window.__pdfRenderedPageTexts = spreadPageNumbers.map((pageNumber) => pageTexts[pageNumber - 1] || '');
      window.__pdfRenderedSpreadText = window.__pdfRenderedPageTexts.join('\\n');
      window.__pdfExpectedLocalAccidents = expectedLocalAccidents;
      window.__pdfRendered = true;
    } catch (err) {
      window.__pdfError = String(err);
    }
  </script>
</body>
</html>`);

    // Warten bis PDF gerendert ist – event-driven über window.__pdfRendered
    await page.waitForFunction(
      () => window.__pdfRendered === true || typeof window.__pdfError === 'string',
      null,
      { timeout: 30000 }
    );

    // Sicherstellen, dass kein Fehler aufgetreten ist
    const pdfError = await page.evaluate(() => window.__pdfError);
    if (pdfError) {
      throw new Error('PDF rendering failed: ' + pdfError);
    }

    const pdfDiagnostics = await page.evaluate(() => ({
      text: window.__pdfText || '',
      pageCount: window.__pdfPageCount || 0,
      renderedPages: window.__pdfRenderedPages || [],
      renderedPageTexts: window.__pdfRenderedPageTexts || [],
      renderedSpreadText: window.__pdfRenderedSpreadText || '',
    }));
    expect(pdfDiagnostics.pageCount).toBeGreaterThanOrEqual(2);
    expect(pdfDiagnostics.renderedPages).toHaveLength(2);
    expect(new Set(pdfDiagnostics.renderedPages).size).toBe(2);
    expect(pdfDiagnostics.renderedPageTexts).toHaveLength(2);
    expect(pdfDiagnostics.text).toContain('Unfälle');
    expect(pdfDiagnostics.text).toMatch(
      new RegExp(`(?:^|\\D)${expectedLocalAccidents}\\s+Unfälle`, 'i')
    );
    const [proposalPageText, mapPageText] = pdfDiagnostics.renderedPageTexts;
    expect(proposalPageText).toMatch(
      new RegExp(`(?:^|\\D)${expectedLocalAccidents}\\s+Unfälle`, 'i')
    );
    expect(proposalPageText).toMatch(/Methodik|ANTRAG\s*\/\s*BESCHLUSSVORSCHLAG/i);
    expect(pdfDiagnostics.text).toContain('Abbildung 1: Übersichtskarte');
    expect(mapPageText).toContain('Abbildung 2: Auswahl-Karte');

    // Screenshot zweier repräsentativer vollständiger PDF-Seiten: Methodik und
    // Beschlussvorschlag auf der ersten, vollständige Auswahlkarte auf der zweiten.
    const screenshotPath = 'docs/screenshots/15-export-pdf-rendered.png';
    // The application may legitimately complete a later render while the export
    // modal and PDF generator are running. Bind stability only to the actual
    // pixel-capture window, as required by assertStableScreenshotSnapshot().
    const beforeCaptureSnapshot = await waitForScreenshotReady(page, { city: 'Bonn', layers: ['cluster'] });
    await page.locator('#pdf-spread').screenshot({ path: screenshotPath });
    const afterCaptureSnapshot = await waitForScreenshotReady(page, { city: 'Bonn', layers: ['cluster'] });
    assertStableScreenshotSnapshot(
      beforeCaptureSnapshot,
      afterCaptureSnapshot,
      { city: 'Bonn', layers: ['cluster'] },
      screenshotPath
    );
    await recordScreenshotEvidence(screenshotPath, afterCaptureSnapshot, {
      city: 'Bonn',
      layers: ['cluster']
    });
  });
});
