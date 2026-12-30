import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const input = query => c.evaluate(`document.querySelector('#search').value=${JSON.stringify(query)}; document.querySelector('#search').dispatchEvent(new Event('input'));`);
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const submit = async query => {
  await input(query);
  await c.click('#search-submit');
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  return ids();
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `delete Navigator.prototype.serviceWorker;` });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`typeof ChaseCards !== 'undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(() => {
    const card = (id,name,rarity) => ({id,name,rarity,localId:id.slice(id.lastIndexOf('-')+1),set:{id:id.slice(0,id.lastIndexOf('-'))}});
    const fixtures = [card('svp-159','Magneton','Promo'),card('mep-024','Oricorio ex','Promo'),
      card('sv08-238','Pikachu ex','Special illustration rare'),card('sv02-173','Pikachu','Illustration rare'),
      card('swsh11tg-TG05','Pikachu','Full Art Trainer'),card('swsh12.5gg-GG30','Pikachu','Full Art Trainer'),
      card('base1-58','Pikachu','Common'),card('A1-001','Pikachu','Promo')];
    const nativeFetch = window.fetch;
    const matches = (value,filter) => !filter || filter.slice(3).split('|').includes(value);
    window.cardSearchRequests = [];
    window.fetch = async (url,options) => {
      if (!String(url).startsWith('https://api.tcgdex.net/v2/en/')) return nativeFetch(url,options);
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/sets')) return Response.json(['mep','svp','sv08','sv02','swsh12.5gg','swsh11tg','base1'].map(id=>({id})));
      cardSearchRequests.push(parsed.href);
      const params = parsed.searchParams;
      return Response.json(fixtures.filter(item => matches(item.rarity,params.get('rarity')) && matches(item.set.id,params.get('set.id'))));
    };
    ChaseCards.imageURL = () => '/assets/icon-192.png';
    ChaseCards.detail = async card => card;
  })()`);

  assert.deepEqual(await submit('magneton PROMO 159'), ['en:svp-159']);
  assert.deepEqual(await submit('oricorio promo 024'), ['en:mep-024']);
  assert.deepEqual(await submit('PROMO'), ['en:mep-024','en:svp-159']);
  console.log('PASS PROMO finds Magneton 159 and Oricorio 024, accepts mixed case, and excludes Pocket');

  const art = ['en:sv08-238','en:sv02-173','en:swsh12.5gg-GG30','en:swsh11tg-TG05'];
  assert.deepEqual(await submit('ART'), art);
  assert.deepEqual(await submit('ART IR'), art);
  assert.deepEqual(await submit('IR SIR'), art.slice(0,2));
  assert.deepEqual(await submit('TG'), ['en:swsh11tg-TG05']);
  assert.deepEqual(await submit('GG'), ['en:swsh12.5gg-GG30']);
  assert.deepEqual(await submit('ART PROMO'), ['en:mep-024','en:svp-159',...art]);
  assert.deepEqual(await submit('pikachu ART PROMO GG30'), ['en:swsh12.5gg-GG30']);
  console.log('PASS ART excludes promos; union searches preserve newest-first order, exact numbers, and unique cards');

  for (const width of [390,320]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height:844, deviceScaleFactor:1, mobile:true });
    const layout = await c.evaluate(`(() => {
      const form=document.querySelector('#search-form').getBoundingClientRect();
      return {overflow:document.documentElement.scrollWidth>innerWidth,formFits:form.left>=0&&form.right<=innerWidth};
    })()`);
    assert.equal(layout.overflow,false);
    assert.equal(layout.formFits,true);
    assert.deepEqual(await submit('pikachu GG GG30'), ['en:swsh12.5gg-GG30']);
  }
  console.log('PASS shortcut searches fit 390px and 320px phone layouts');
  assert.deepEqual(c.errors,[]);
} catch (error) {
  console.error('Browser state:', await c.evaluate(`({url:location.href,ready:document.readyState,cards:typeof ChaseCards,loading:document.querySelector('#grid')?.dataset.loading})`));
  console.error('Page errors:', c.errors);
  throw error;
} finally { await c.close(); }
