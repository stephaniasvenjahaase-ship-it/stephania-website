// Prüft alle HTML-Seiten im Hauptordner. Aufruf: node .github/pruefung.cjs <Ordner mit den Werkzeugen>
const fs = require('fs'), path = require('path'), http = require('http');
const { spawnSync } = require('child_process');
const werkzeuge = path.resolve(process.argv[2], 'node_modules');
const { chromium } = require(path.join(werkzeuge, 'playwright-core'));
const axe = fs.readFileSync(path.join(werkzeuge, 'axe-core/axe.min.js'), 'utf8');

const wurzel = path.resolve(__dirname, '..');
const seiten = fs.readdirSync(wurzel).filter(d => d.endsWith('.html'));
const typen = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg' };
const fehler = new Set(), hinweise = [];

// Kleiner Server nur für diese Prüfung
const server = http.createServer((anfrage, antwort) => {
  const ziel = new URL(anfrage.url, 'http://x').pathname;
  const datei = path.join(wurzel, ziel === '/' ? 'index.html' : ziel);
  if (!fs.existsSync(datei) || fs.statSync(datei).isDirectory()) { antwort.writeHead(404); return antwort.end(); }
  antwort.writeHead(200, { 'Content-Type': typen[path.extname(datei)] || 'text/plain' });
  antwort.end(fs.readFileSync(datei));
});

async function pruefen() {
  if (!seiten.length) throw new Error('Keine HTML-Seiten gefunden.');

  // 1. Gültiges HTML
  const vnu = spawnSync('java', ['-jar', path.join(werkzeuge, 'vnu-jar/build/dist/vnu.jar'), '--errors-only', ...seiten],
    { cwd: wurzel, encoding: 'utf8' });
  if (vnu.error) throw vnu.error;
  if (vnu.status !== 0) fehler.add('HTML:\n' + vnu.stderr.trim());

  await new Promise(fertig => server.listen(0, '127.0.0.1', fertig));
  const adresse = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
  const marken = {}, links = [];

  for (const seite of seiten) for (const colorScheme of ['light', 'dark']) for (const breite of [320, 1280]) {
    const wo = `${seite} (${breite} Pixel, ${colorScheme === 'dark' ? 'dunkel' : 'hell'})`;
    const tab = await browser.newPage({ viewport: { width: breite, height: 800 }, colorScheme });

    // 2. Fremde Server, fehlende Dateien, Meldungen in der Konsole
    await tab.route('**/*', weg => {
      const url = weg.request().url();
      if (url.startsWith(adresse) || url.startsWith('data:')) return weg.continue();
      fehler.add(`Fremder Server in ${seite}: ${url}`);
      return weg.abort();
    });
    tab.on('response', a => { if (a.status() >= 400) fehler.add(`Datei fehlt in ${seite}: ${new URL(a.url()).pathname}`); });
    tab.on('console', m => { if (m.type() === 'error') fehler.add(`Konsole in ${seite}: ${m.text()}`); });
    tab.on('pageerror', e => fehler.add(`Skriptfehler in ${seite}: ${e.message}`));
    await tab.goto(`${adresse}/${seite}`, { waitUntil: 'networkidle' });
    await tab.evaluate(() => document.fonts.ready.then(() => {}));

    // 3. Seitliches Scrollen
    const zuBreit = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (zuBreit > 0) fehler.add(`Seitliches Scrollen in ${wo}: ${zuBreit} Pixel zu breit`);

    // 4. Barrierefreiheit
    await tab.evaluate(axe);
    const funde = await tab.evaluate(() => axe.run(document, { resultTypes: ['violations'] }));
    for (const f of funde.violations) fehler.add(`Barrierefreiheit in ${wo}: ${f.help} (${f.id}) bei ${f.nodes.map(n => n.target).join(', ')}`);

    marken[seite] = await tab.evaluate(() => [...document.querySelectorAll('[id]')].map(e => e.id));
    links.push(...await tab.evaluate(() => [...document.links].map(a => a.href)).then(l => l.map(href => ({ seite, href }))));
    await tab.close();
  }
  await browser.close();

  // 5. Interne Links und Sprungmarken
  for (const { seite, href } of links) {
    const url = new URL(href);
    if (url.origin !== adresse) continue;
    const ziel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const marke = decodeURIComponent(url.hash.slice(1));
    if (!fs.existsSync(path.join(wurzel, ziel))) fehler.add(`Toter Link in ${seite}: ${ziel}`);
    else if (marke && marke !== 'top' && marken[ziel] && !marken[ziel].includes(marke)) fehler.add(`Tote Sprungmarke in ${seite}: ${ziel}#${marke}`);
  }

  // 6. Reste, die vor der Veröffentlichung weg müssen. Nur ein Hinweis, macht den Lauf nicht rot.
  for (const seite of seiten) {
    const text = fs.readFileSync(path.join(wurzel, seite), 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, m => m.includes('WHATSAPP-NUMMER') ? 'WHATSAPP-NUMMER' : ' ');
    const klammern = (text.match(/\[[^\]\n]{2,}\]/g) || []).filter(t => !/^\[[\s{"]/.test(t)).length;
    const nummern = text.split('WHATSAPP-NUMMER').length - 1;
    if (klammern) hinweise.push(`${seite}: ${klammern} Platzhalter in eckigen Klammern`);
    if (nummern) hinweise.push(`${seite}: ${nummern} Links ohne echte WhatsApp-Nummer`);
    if (/\bEntwurf\b/.test(text)) hinweise.push(`${seite}: Hinweis „Entwurf“`);
  }
}

pruefen().catch(e => fehler.add(`Prüfung abgebrochen: ${e.message}`)).finally(() => {
  server.close();
  const github = process.env.GITHUB_ACTIONS;
  const zeile = t => t.replace(/%/g, '%25').replace(/\r?\n/g, '%0A');
  for (const h of hinweise) console.log(github ? `::warning title=Vor der Veröffentlichung::${zeile(h)}` : `Hinweis: ${h}`);
  for (const f of fehler) console.log(github ? `::error title=Prüfung::${zeile(f)}` : `Fehler: ${f}`);
  console.log(`${seiten.length} Seiten geprüft, ${fehler.size} Fehler, ${hinweise.length} Hinweise.`);
  process.exit(fehler.size ? 1 : 0);
});
