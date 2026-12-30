import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const sv01Set = {
  cardCount: { official: 198, total: 258 }, id: 'sv01',
  logo: 'https://assets.tcgdex.net/en/sv/sv01/logo', name: 'Scarlet & Violet',
  symbol: 'https://assets.tcgdex.net/univ/sv/sv01/symbol'
};
// Relevant fields captured from the English TCGdex card API on 2026-10-02.
const snapshots = [
  {
    id: 'sv01-207', name: 'Dondozo', localId: '207', image: 'https://assets.tcgdex.net/en/sv/sv01/207', set: sv01Set,
    variants: { firstEdition: false, holo: true, normal: false, reverse: false, wPromo: false },
    variants_detailed: [{ type: 'holo', size: 'standard', variantId: 'jr7oetx1mqug9' }],
    thirdParty: { cardmarket: 702503, tcgplayer: 487060 },
    pricing: {
      cardmarket: {
        updated: '2026-10-01T10:33:06.947Z', unit: 'EUR', idProduct: 702503,
        avg: 15.82, low: 4.8, trend: 13.84, avg1: 17.5, avg7: 13.07, avg30: 15.62,
        'avg-holo': null, 'low-holo': null, 'trend-holo': 0, 'avg1-holo': null, 'avg7-holo': null, 'avg30-holo': null
      },
      tcgplayer: {
        unit: 'USD', updated: '2026-10-01T10:33:31.269Z',
        holofoil: { productId: 487060, lowPrice: 11, midPrice: 15, highPrice: 266.6, marketPrice: 15.31, directLowPrice: 15 }
      }
    }
  },
  {
    id: 'sv01-210', name: 'Drowzee', localId: '210', image: 'https://assets.tcgdex.net/en/sv/sv01/210', set: sv01Set,
    variants: { firstEdition: false, holo: true, normal: false, reverse: false, wPromo: false },
    variants_detailed: [{ type: 'holo', size: 'standard', variantId: 'jr7oetx1mqug9' }],
    thirdParty: { cardmarket: 702506, tcgplayer: 490070 },
    pricing: {
      cardmarket: {
        updated: '2026-10-01T10:33:06.975Z', unit: 'EUR', idProduct: 702506,
        avg: 48.43, low: 18.9, trend: 36.98, avg1: 38, avg7: 38.4, avg30: 48.18,
        'avg-holo': null, 'low-holo': null, 'trend-holo': 0, 'avg1-holo': null, 'avg7-holo': null, 'avg30-holo': null
      },
      tcgplayer: {
        unit: 'USD', updated: '2026-10-01T10:33:31.269Z',
        holofoil: { productId: 490070, lowPrice: 41.15, midPrice: 58, highPrice: 444.94, marketPrice: 49.3, directLowPrice: 47.25 }
      }
    }
  },
  {
    id: 'sv01-001', name: 'Pineco', localId: '001', image: 'https://assets.tcgdex.net/en/sv/sv01/001', set: sv01Set,
    variants: { firstEdition: false, holo: false, normal: true, reverse: true, wPromo: false },
    variants_detailed: [
      { type: 'normal', size: 'standard', variantId: 'endfynwn4n10gzq' },
      { type: 'reverse', size: 'standard', variantId: 'cm4kqul3x1bwlz1f' }
    ],
    thirdParty: { cardmarket: 702298, tcgplayer: 487828 },
    pricing: {
      cardmarket: {
        updated: '2026-10-01T10:33:07.047Z', unit: 'EUR', idProduct: 702298,
        avg: 0.06, low: 0.02, trend: 0.02, avg1: 0.02, avg7: 0.03, avg30: 0.06,
        'avg-holo': 0.15, 'low-holo': 0.02, 'trend-holo': 0.18, 'avg1-holo': 0.2, 'avg7-holo': 0.2, 'avg30-holo': 0.15
      },
      tcgplayer: {
        unit: 'USD', updated: '2026-10-01T10:33:31.269Z',
        normal: { productId: 487828, lowPrice: 0.01, midPrice: 0.15, highPrice: 19.84, marketPrice: 0.13, directLowPrice: null },
        'reverse-holofoil': { productId: 487828, lowPrice: 0.04, midPrice: 0.25, highPrice: 19.84, marketPrice: 0.19, directLowPrice: null }
      }
    }
  }
];
const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const values = () => c.evaluate(`Array.from(document.querySelectorAll('.price-button'), element => ({
  text:element.textContent,href:element.href,label:element.getAttribute('aria-label'),font:parseFloat(getComputedStyle(element).fontSize)
}))`);
const open = async id => {
  await c.click('#grid .card-tile[data-id="en:' + id + '"]');
  await c.wait(`history.state?.chaseViewer===${JSON.stringify('en:' + id)} && !document.querySelector('#viewer').hidden`);
};
const close = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const fixture = `
  delete Navigator.prototype.serviceWorker;
  window.detailRequests=[];
  const originalFetch=fetch.bind(window);
  const make=(id,usd,eur,product)=>{
    const pricing={tcgplayer:{unit:'USD',updated:'2026-10-01T10:33:06.947Z',normal:{productId:product,marketPrice:usd}},
      cardmarket:{unit:'EUR',updated:'2026-10-01T10:33:06.947Z',idProduct:product+100,avg30:eur,'avg30-holo':999999}};
    return {id,name:'Test',localId:'1',set:{id:'test',name:'Fixture'},
      image:'https://assets.tcgdex.net/en/test/'+id,
      variants_detailed:[{type:'normal',size:'standard',thirdParty:{tcgplayer:product,cardmarket:product+100},pricing}],pricing};
  };
  window.fixtureCards=[make('test-1',12.34,56.78,101),make('test-2',999.99,999.99,102),
    make('test-3',12345678.78,987654321.21,103),make('test-4',null,null,104),...${JSON.stringify(snapshots)}];
  const classic=(id,name)=>({id,name,localId:id.slice(id.lastIndexOf('-')+1),image:null,
    set:{id:'30th-c',name:'30th Classic Collection',cardCount:{official:0,total:30}},
    variants_detailed:[{type:'normal',size:'standard',variantId:'generated'}],pricing:{tcgplayer:null,cardmarket:null}});
  const anniversary=(tcgId,marketId,usd,eur)=>({type:'holo',size:'standard',stamp:['30th-anniversary'],
    thirdParty:{tcgplayer:tcgId,cardmarket:marketId},pricing:{
      tcgplayer:{unit:'USD',updated:'2026-10-01T10:33:06.947Z',holofoil:{productId:tcgId,marketPrice:usd}},
      cardmarket:{unit:'EUR',updated:'2026-10-01T10:33:06.947Z',idProduct:marketId,avg30:eur}
    }});
  const reprint=classic('30th-c-026','Mew VMAX');
  reprint.variants_detailed=[anniversary(716207,907966,20,21)];
  const celebration={id:'30th-029',name:'Pikachu',localId:'029',image:'https://assets.tcgdex.net/en/me/30th/029',
    set:{id:'30th',name:'30th Celebration',cardCount:{official:128,total:158}},
    variants_detailed:[anniversary(716311,907636,30,31)]};
  const stampedOnly=make('test-5',25,26,105);
  stampedOnly.variants_detailed[0].stamp=['pokemon-center'];
  const unpricedRegular=make('test-6',null,null,106);
  const stampedAlternative=make('test-6',500,501,107).variants_detailed[0];
  stampedAlternative.stamp=['worlds-2024'];
  unpricedRegular.variants_detailed.unshift(stampedAlternative);
  window.fixtureCards.push(classic('30th-c-001','Charizard'),reprint,celebration,stampedOnly,unpricedRegular);
  window.fetch=async(input,options)=>{
    const url=String(input);
    if(url.startsWith('https://assets.tcgdex.net/'))return originalFetch('/assets/icon-192.png');
    if(!url.startsWith('https://api.tcgdex.net/'))return originalFetch(input,options);
    const parsed=new URL(url);
    if(parsed.pathname.endsWith('/sets'))return Response.json([{id:'test',name:'Fixture'}]);
    if(parsed.pathname.endsWith('/cards'))return Response.json(fixtureCards);
    const card=fixtureCards.find(card=>parsed.pathname.endsWith('/'+card.id));
    detailRequests.push(card.id);
    return Response.json(card);
  };
`;

async function layout() {
  const boxes = await c.evaluate(`(()=>{
    const selectors=['#tcgplayer-price','#cardmarket-price','#card-action','#star-card','#viewer-close','#card-info-toggle','#viewer-previous','#viewer-next','#card-note-toggle'];
    return selectors.map(selector=>{
      const element=document.querySelector(selector),r=element.getBoundingClientRect(),s=getComputedStyle(element);
      const text=element.firstElementChild?.getBoundingClientRect();
      return {selector,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,
        hidden:element.hidden,available:element.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight),
        textWidth:selector.includes('price')?text.width:0};
    });
  })()`);
  const width = await c.evaluate('innerWidth');
  const height = await c.evaluate('innerHeight');
  for (const box of boxes.filter(box => !box.hidden)) {
    assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, JSON.stringify(box));
    assert.ok(box.width >= 44 && box.height >= 44, 'Every control retains a usable touch target');
    assert.ok(box.textWidth <= box.available + 0.5, 'The complete price fits: ' + JSON.stringify(box));
  }
  assert.equal(boxes[0].top, boxes[1].top, 'Prices stay side by side');
  assert.equal(boxes[0].width, boxes[1].width, 'Both buttons keep equal widths');
  assert.ok(boxes[1].right <= boxes[0].left, 'Cardmarket stays to the left of TCGplayer');
  assert.equal(boxes[0].top, boxes[4].top, 'Prices align with Close at the top');
  assert.equal(boxes[0].right, width - boxes[4].left, 'Prices sit at the right inset');
  assert.equal(boxes[5].bottom, boxes[2].bottom, 'Info aligns with Add/Remove at the bottom');
  assert.equal(boxes[5].right, width - boxes[2].left, 'Info sits at the right inset');
  if (!boxes[3].hidden) {
    assert.equal(boxes[3].bottom, boxes[5].bottom, 'Star stays beside Info at every width');
    assert.equal(boxes[5].left - boxes[3].right, 12, 'Star keeps the existing control spacing');
  }
  if (!boxes[8].hidden) {
    assert.equal(boxes[8].bottom, boxes[3].bottom, 'Note stays beside Star');
    assert.equal(boxes[3].left - boxes[8].right, 12, 'Note keeps the existing control spacing');
  }
  for (const box of boxes.slice(6,8).filter(box => !box.hidden)) {
    assert.equal((box.top + box.bottom) / 2, height / 2, 'Navigation arrows stay centered');
  }
  const visible = boxes.filter(box => !box.hidden);
  for (let i = 0; i < visible.length; i++) for (let j = i + 1; j < visible.length; j++) {
    const a = visible[i], b = visible[j];
    assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
      'Viewer controls do not overlap: ' + a.selector + ', ' + b.selector);
  }
}

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: fixture });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate('document.fonts.ready');
  await c.evaluate(`(async()=>{
    const blob=await (await fetch('/assets/icon-192.png')).blob();
    const records=[];
    for(const [order,data] of fixtureCards.entries()){
      const card=await ChaseCards.detail({id:data.id,language:'en'});
      records.push({id:ChaseCards.key(card),card,blob,order,starred:false,note:'',createdAt:1});
    }
    records.push({id:'en:old-1',card:{id:'old-1',language:'en',name:'Old',localId:'1',image:null,setName:'',
      tcgplayerPrice:{amount:10,productId:1,updated:null}},blob,starred:false,note:'',order:fixtureCards.length,createdAt:1});
    await ChaseDB.restoreBackup(records);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===${snapshots.length + 10}`);
  await open('test-1');
  let shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['€57', '$12']);
  assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=201');
  assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/101');
  assert.ok(shown[0].label.includes('30-day average price'));
  console.log('PASS both currencies and marketplace links use the selected printing');
  await close();

  await open('test-2');
  for (const [width,height] of [[320,568],[360,740],[374,812],[375,812],[376,812],[390,844],[414,896],[568,320],[1280,900]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 640 });
    await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
    await layout();
    assert.equal(await c.evaluate(`document.querySelector('#star-card').getBoundingClientRect().top === document.querySelector('#card-action').getBoundingClientRect().top`),
      true, 'Star stays on the bottom row even on narrow phones');
    assert.deepEqual((await values()).map(value => value.text), ['€1000', '$1000']);
    assert.deepEqual((await values()).map(value => value.font), [20,20], '$1000 and €1000 retain the normal font');
  }
  console.log('PASS rounded four-digit prices fit at the normal font with no control collisions from 320px to desktop');
  await close();

  await open('test-3');
  for (const width of [320,390,1280]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width < 640 });
    await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
    await layout();
    shown = await values();
    assert.deepEqual(shown.map(value => value.text), ['€987654321', '$12345679']);
    assert.ok(shown.every(value => value.font < 20 && value.font % 2 === 0), 'Large amounts use an even font size');
  }
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#tcgplayer-price').closest('[inert]')?.id`), 'viewer-prices');
  assert.equal(await c.evaluate(`document.querySelector('#cardmarket-price').closest('[inert]')?.id`), 'viewer-prices');
  await c.click('#card-info-close');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo`);
  await close();
  await open('test-1');
  assert.deepEqual((await values()).map(value => value.font), [20,20], 'A smaller price restores the normal font');
  console.log('PASS large amounts shrink without truncation, reset on navigation, and both links pause under card information');
  await close();

  await open('test-4');
  assert.deepEqual((await values()).map(value => value.text), ['N/A','N/A']);
  await close();
  await c.evaluate(`ChaseCards.detail=async card=>card`);
  await open('old-1');
  assert.deepEqual((await values()).map(value => value.text), ['N/A','$10']);
  assert.ok((await values())[0].href.includes('/Products/Search?searchString=Old%201'));
  await close();
  console.log('PASS unavailable prices remain explicit and old saved cards keep their existing price');

  await open('30th-c-001');
  shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['N/A', 'N/A']);
  const marketSearch = new URL(shown[0].href);
  assert.equal(marketSearch.searchParams.get('searchString'), 'Charizard');
  assert.equal(marketSearch.searchParams.get('idExpansion'), '6601');
  assert.equal(new URL(shown[1].href).searchParams.get('q'), 'Charizard 30th Celebration');
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
  assert.equal(new URL(await c.evaluate(`document.querySelector('#view-pricecharting').href`))
    .searchParams.get('q'), 'Charizard 30th Celebration');
  await c.click('#card-info-close');
  await c.wait(`!history.state?.chaseInfo`);
  await close();
  await open('30th-c-026');
  shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['€21', '$20']);
  assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=907966');
  assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/716207');
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
  assert.equal(new URL(await c.evaluate(`document.querySelector('#view-pricecharting').href`))
    .searchParams.get('q'), 'Mew VMAX 30th Celebration');
  await c.click('#card-info-close');
  await c.wait(`!history.state?.chaseInfo`);
  await close();
  console.log('PASS Classic Collection fallbacks identify the expansion and published anniversary mappings supply prices and direct links');

  await open('30th-029');
  shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['€31', '$30']);
  assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=907636');
  assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/716311');
  await close();
  console.log('PASS the main 30th set accepts its anniversary stamp and displays the mapped printing prices and links');

  await open('test-5');
  shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['€26', '$25']);
  assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=205');
  assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/105');
  await close();
  await open('test-6');
  shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['N/A', 'N/A']);
  assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=206');
  assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/106');
  await close();
  console.log('PASS stamped-only cards use a general fallback while missing regular prices retain the unstamped product');

  for (const [id, eur, usd, marketId, tcgId] of [
    ['sv01-207','€16','$15',702503,487060],
    ['sv01-210','€48','$49',702506,490070],
    ['sv01-001','€0.06','$0.13',702298,487828]
  ]) {
    await open(id);
    shown = await values();
    assert.deepEqual(shown.map(value => value.text), [eur, usd], id);
    assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=' + marketId);
    assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/' + tcgId);
    await close();
  }
  console.log('PASS captured Dondozo, Drowzee and Pineco responses display prices and direct product links');

  await c.evaluate(`
    window.pendingPrices = {};
    ChaseCards.search = async () => ['unavailable', 'failed', 'zero'].map(kind => ({ id: 'en:pending-' + kind,
      card: { id: 'pending-' + kind, language: 'en', name: 'Pending ' + kind, localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: null } }));
    ChaseCards.imageURL = () => '/assets/icon-192.png';
    ChaseCards.fallbackURL = () => '';
    ChaseCards.detail = card => new Promise((resolve, reject) => {
      pendingPrices[card.id] = { resolve: () => resolve({ ...card,
        tcgplayerPrice: { amount: card.id === 'pending-zero' ? 0 : null, productId: null, updated: null },
        cardmarketPrice: { amount: card.id === 'pending-zero' ? 0 : null, productId: null, updated: null } }), reject };
    });
    document.querySelector('#search').value = 'pending';
    document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();
  `);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 3`);
  for (const kind of ['unavailable', 'failed', 'zero']) {
    await open('pending-' + kind);
    assert.deepEqual((await values()).map(value => value.text), ['€', '$']);
    await c.wait(`!!pendingPrices['pending-${kind}']`);
    await c.evaluate(`pendingPrices['pending-${kind}'].${kind === 'failed' ? "reject(new Error('Fixture outage'))" : 'resolve()'}`);
    const expected = kind === 'zero' ? ['€0.00', '$0.00'] : ['N/A', 'N/A'];
    await c.wait(`document.querySelector('#tcgplayer-price').textContent === ${JSON.stringify(expected[1])}`);
    assert.deepEqual((await values()).map(value => value.text), expected);
    assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('.price-button')).every(button => button.getAttribute('aria-busy') === 'false')`), true);
    await close();
  }
  await c.click('#search-clear');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === ${snapshots.length + 10}`);
  console.log('PASS currency-only loading prices resolve to N/A on missing data or failure and preserve real zero prices');

  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype,'onLine',{get:()=>false});` });
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===${snapshots.length + 10}`);
  await open('test-1');
  assert.deepEqual((await values()).map(value => value.text), ['€57','$12']);
  assert.equal(await c.evaluate('detailRequests.length'), 0, 'Offline opening needs no marketplace requests');
  await close();
  await open('30th-c-026');
  assert.deepEqual((await values()).map(value => value.text), ['€21', '$20']);
  assert.equal((await values())[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=907966');
  await close();
  await open('30th-029');
  shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['€31', '$30']);
  assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=907636');
  assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/716311');
  await close();
  await open('test-5');
  assert.deepEqual((await values()).map(value => value.text), ['€26', '$25']);
  await close();
  await open('test-6');
  shown = await values();
  assert.deepEqual(shown.map(value => value.text), ['N/A', 'N/A']);
  assert.equal(shown[0].href, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=206');
  assert.equal(shown[1].href, 'https://www.tcgplayer.com/product/106');
  console.log('PASS both saved prices survive reopening and display offline without requests');
  assert.deepEqual(c.errors, []);
} finally { await c.close(); }
