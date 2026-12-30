import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const center = selector => c.evaluate(`(() => {
  const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
  return {x:box.x + box.width / 2, y:box.y + box.height / 2};
})()`);
const touch = (type, point) => c.send('Input.dispatchTouchEvent', {type, touchPoints:point ? [point] : []});
const tap = async selector => {
  await touch('touchStart', await center(selector));
  await touch('touchEnd');
};
const swipe = async (direction = 1, distance = 250, vertical = 0, ending = 'touchEnd') => {
  const x = direction > 0 ? 350 : 100;
  await touch('touchStart', {x, y:400});
  await touch('touchMove', {x:x - direction * distance, y:400 + vertical});
  await touch(ending);
};
const close = async () => {
  await tap('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const viewport = () => c.evaluate(`({x:visualViewport.offsetLeft, y:visualViewport.offsetTop, scale:visualViewport.scale})`);
const artworkRow = async box => {
  const {data} = await c.send('Page.captureScreenshot', {format:'png'});
  return c.evaluate(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(data)}), character => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
    const canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d');
    context.drawImage(image, 0, 0); image.close();
    const pixels = context.getImageData(${Math.round(box.x)}, ${Math.round(box.y + box.height / 2)}, ${Math.floor(box.width)}, 1).data;
    return Array.from({length:pixels.length / 4}, (_, index) => Array.from(pixels.slice(index * 4, index * 4 + 3)));
  })()`);
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:'delete Navigator.prototype.serviceWorker;'});
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*', 'https://assets.tcgdex.net/*']});
  await c.send('Emulation.setDeviceMetricsOverride', {width:448, height:875, deviceScaleFactor:1, mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:2});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async () => {
    localStorage.setItem('chase-filtered-reorder-confirmed', 'true');
    // Bright rectangular artwork makes uncovered square corners visible in pixel checks.
    const colors = ['#ffcc00', '#00ccff', '#ff4488', '#88ff44'];
    await ChaseDB.restoreBackup(colors.map((color, i) => ({
      id:'en:gesture-' + i, order:i, createdAt:1, starred:false, note:'#gestures',
      card:{id:'gesture-' + i, language:'en', name:'Gesture ' + i, localId:String(i), image:null, setName:'', tcgplayerPrice:null},
      blob:new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="600" height="825"><rect width="600" height="825" fill="' + color + '"/></svg>'], {type:'image/svg+xml'})
    })));
    ChaseCards.detail = async card => card;
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===4 && Array.from(document.querySelectorAll('#grid img')).every(image => image.complete && image.naturalWidth)`);

  for (const tag of ['', 'gestures']) {
    await c.selectList(tag);
    for (const hold of [0, 375]) for (const direction of [-1, 1]) {
      const point = await center('#grid .card-tile');
      await touch('touchStart', point);
      if (hold) await pause(hold);
      await touch('touchMove', {x:point.x + direction * 65, y:point.y});
      await touch('touchEnd');
      assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true, 'A list swipe must leave the viewer closed');
      await tap('#grid .card-tile');
      assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), false,
        'The first tap after a list swipe must open the card: ' + JSON.stringify({tag, hold, direction}));
      await close();
    }
  }
  console.log('PASS first tap after left/right swipes and held drags in All and tagged lists');
  await c.selectList();
  await tap('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-content').dataset.loading==='false'`);
  for (const distance of [24, 32]) for (const direction of [1, -1]) {
    const before = await c.evaluate(`history.state.chaseViewer`);
    await swipe(direction, distance, 4);
    const expected = Number(before.split('-').at(-1)) + direction;
    assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:gesture-' + expected,
      'A short horizontal swipe must navigate exactly one card: ' + JSON.stringify({distance, direction}));
  }
  const unchanged = await c.evaluate(`history.state.chaseViewer`);
  for (const direction of [1, -1]) {
    for (const [distance, vertical] of [[0,0], [10,0], [20,0], [0,60], [30,40], [40,40]]) {
      await swipe(direction, distance, vertical);
      assert.equal(await c.evaluate(`history.state.chaseViewer`), unchanged,
        'Taps, small movements and vertical/diagonal gestures must keep the card: ' + JSON.stringify({distance, vertical, direction}));
    }
    await swipe(direction, 32, 0, 'touchCancel');
    assert.equal(await c.evaluate(`history.state.chaseViewer`), unchanged, 'A canceled short swipe must keep the card');
  }
  console.log('PASS short left/right swipes navigate once; taps, small movements, vertical/diagonal gestures and cancellation keep the card');
  const card = await c.evaluate(`history.state.chaseViewer`);
  await c.send('Input.synthesizePinchGesture', {x:224, y:430, scaleFactor:2, relativeSpeed:800, gestureSourceType:'touch'});
  await c.wait(`visualViewport.scale > 1.5`);
  for (const [axis, distance] of [['x', -60], ['y', -60], ['x', 60], ['y', 60]]) {
    const before = await viewport();
    await c.send('Input.synthesizeScrollGesture', {x:100, y:200, xDistance:axis === 'x' ? distance : 0,
      yDistance:axis === 'y' ? distance : 0, speed:400, gestureSourceType:'touch'});
    const after = await viewport();
    assert.ok((after[axis] - before[axis]) * -Math.sign(distance) > 30,
      'Zoomed artwork pans in both directions on ' + axis + ': ' + JSON.stringify({before, after}));
    assert.equal(await c.evaluate(`history.state.chaseViewer`), card, 'Panning must keep the current card');
  }
  console.log('PASS native pinch zoom and panning in all four directions without card navigation');
  await c.send('Input.synthesizePinchGesture', {x:100, y:200, scaleFactor:0.4, relativeSpeed:800, gestureSourceType:'touch'});
  await c.wait(`visualViewport.scale <= 1.01`);
  await swipe();
  assert.notEqual(await c.evaluate(`history.state.chaseViewer`), card, 'Zooming out restores card swipes');
  await c.wait(`document.querySelectorAll('.viewer-outgoing').length===0 && document.querySelector('#viewer-content').dataset.loading==='false'`);
  console.log('PASS card swipes resume after native zoom-out');

  for (const direction of [1, -1]) {
    const before = await c.evaluate(`document.querySelector('#viewer-content').getBoundingClientRect().toJSON()`);
    const colors = [[255,204,0], [0,204,255], [255,68,136], [136,255,68]];
    const previous = colors[await c.evaluate(`Number(document.querySelector('#viewer-image').dataset.id.split('-').at(-1))`)];
    await swipe(direction);
    const reveal = await c.evaluate(`(() => {
      const content = document.querySelector('#viewer-content');
      for (const layer of [content, ...document.querySelectorAll('.viewer-outgoing')]) {
        for (const animation of layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation))) {
          animation.pause(); animation.currentTime = 50;
        }
      }
      const box = content.getBoundingClientRect();
      const outgoing = [...document.querySelectorAll('.viewer-outgoing')];
      return {box:box.toJSON(), card:Number(content.querySelector('img').dataset.id.split('-').at(-1)),
        opaque:[content, ...outgoing].every(layer => getComputedStyle(layer).opacity === '1'),
        outgoingHidden:outgoing.length > 0 && outgoing.every(layer => layer.getAttribute('aria-hidden') === 'true' && layer.inert)};
    })()`);
    assert.deepEqual(reveal.box, before, 'The wipe must keep the card in place');
    assert.ok(reveal.opaque, 'Both artworks retain full opacity');
    assert.ok(reveal.outgoingHidden, 'Outgoing wipe clones stay hidden from assistive technology');
    const next = colors[reveal.card], pixels = await artworkRow(reveal.box);
    const closeColor = (pixel, color) => pixel.every((value, channel) => Math.abs(value - color[channel]) <= 2);
    assert.ok(closeColor(pixels[Math.floor(pixels.length / 4)], direction < 0 ? next : previous), 'The left region stays at its original brightness');
    assert.ok(closeColor(pixels[Math.floor(pixels.length * .75)], direction > 0 ? next : previous), 'The right region stays at its original brightness');
    const mixed = pixels.filter(pixel => !closeColor(pixel, previous) && !closeColor(pixel, next));
    assert.ok(mixed.length > 10 && mixed.length < 40, 'Only a narrow feather blends the artwork: ' + mixed.length + ' pixels');
    const channel = [0,1,2].sort((a,b) => Math.abs(next[b] - previous[b]) - Math.abs(next[a] - previous[a]))[0];
    for (const pixel of pixels.slice(4,-4)) {
      const alpha = (pixel[channel] - previous[channel]) / (next[channel] - previous[channel]);
      for (let component = 0; component < 3; component++) {
        const expected = previous[component] + (next[component] - previous[component]) * alpha;
        assert.ok(Math.abs(pixel[component] - expected) <= 3, 'The blend must not darken the artwork');
      }
    }
    await c.evaluate(`document.querySelectorAll('#viewer-content, .viewer-outgoing').forEach(layer =>
      layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation)).forEach(animation => animation.play()))`);
    await c.wait(`document.querySelectorAll('.viewer-outgoing').length===0`);
    assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#viewer-content')).maskImage`), 'none');
  }
  console.log('PASS screenshot pixels verify directional feathered wipes, steady brightness, and fixed card geometry');

  for (const firstDirection of [-1, 1]) {
    const reveal = await c.evaluate(`(() => {
      const content = document.querySelector('#viewer-content');
      document.querySelector(${JSON.stringify(firstDirection > 0 ? '#viewer-next' : '#viewer-previous')}).click();
      const interrupted = content.getAnimations().find(animation => !(animation instanceof CSSAnimation));
      interrupted.pause(); interrupted.currentTime = 65;
      // Flush the unfinished reveal before reversing in the same task.
      getComputedStyle(content).maskPosition;
      document.querySelector(${JSON.stringify(firstDirection > 0 ? '#viewer-previous' : '#viewer-next')}).click();
      for (const layer of [content, ...document.querySelectorAll('.viewer-outgoing')]) {
        for (const animation of layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation))) {
          animation.pause();
          // Keep the incoming wipe unfinished and its outgoing layers almost revealed.
          animation.currentTime = layer === content ? 130 : Number(animation.effect.getTiming().duration) - 1;
        }
      }
      return {box:content.getBoundingClientRect().toJSON(),
        card:Number(content.querySelector('img').dataset.id.split('-').at(-1))};
    })()`);
    const colors = [[255,204,0], [0,204,255], [255,68,136], [136,255,68]];
    const pixels = await artworkRow(reveal.box);
    const revealedPixel = pixels[Math.floor(pixels.length * (firstDirection < 0 ? .8 : .2))];
    assert.ok(revealedPixel.every((value, channel) => Math.abs(value - colors[reveal.card][channel]) <= 2),
      'An interrupted reversal must reveal the current card from the new direction: ' + firstDirection);
    await c.evaluate(`document.querySelectorAll('#viewer-content, .viewer-outgoing').forEach(layer =>
      layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation)).forEach(animation => animation.play()))`);
    await c.wait(`document.querySelectorAll('.viewer-outgoing').length===0`);
  }
  console.log('PASS screenshot pixels verify the new wipe direction after interrupted reversals in both directions');

  await c.evaluate(`
    window.wipeSamples = [];
    let sample;
    document.querySelector('#viewer').addEventListener('pointerup', () => {
      const layers = [document.querySelector('#viewer-content'), ...document.querySelectorAll('.viewer-outgoing')];
      sample = {before:layers.map(layer => ({id:layer.querySelector('img').dataset.id, maskImage:getComputedStyle(layer).maskImage,
        maskPosition:getComputedStyle(layer).maskPosition})), outgoing:[]};
      wipeSamples.push(sample);
    }, {capture:true});
    const animate = Element.prototype.animate;
    Element.prototype.animate = function(frames, options) {
      if (sample && this.classList.contains('viewer-outgoing')) {
        sample.outgoing.push({id:this.querySelector('img').dataset.id, maskPosition:frames[0].maskPosition});
      }
      return animate.call(this, frames, options);
    };
  `);
  let burst = 0;
  for (const direction of [1, 1, -1, 1, -1, -1, 1, 1]) {
    await swipe(direction);
    await pause(35);
    const clipping = await c.evaluate(`Array.from(document.querySelectorAll('#viewer-content, .viewer-outgoing'), layer => ({
      clipped:getComputedStyle(layer).overflowX === 'hidden', radius:getComputedStyle(layer).borderTopLeftRadius,
      transform:getComputedStyle(layer).transform, opacity:getComputedStyle(layer).opacity
    }))`);
    assert.ok(clipping.every(layer => layer.clipped && layer.radius === '32px'), 'All artwork retains its rounded clipping');
    assert.ok(clipping.every(layer => layer.transform === 'none' && layer.opacity === '1'), 'Artwork stays still and opaque');
    assert.ok(clipping.length <= 8, 'Older reveals finish and release obsolete artwork during continuous navigation');
    if (++burst === 3 || burst === 7) {
      await c.evaluate(`document.querySelectorAll('#viewer-content, .viewer-outgoing').forEach(layer =>
        layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation)).forEach(animation => animation.pause()))`);
      const box = await c.evaluate(`document.querySelector('#viewer-content').getBoundingClientRect().toJSON()`);
      const pixels = await artworkRow(box);
      // Every fixture color sums to 459; any opaque blend retains that brightness.
      assert.ok(pixels.slice(4,-4).every(pixel => Math.abs(pixel.reduce((sum,value) => sum + value, 0) - 459) <= 6),
        'Interrupted reveals must not introduce dark regions');
      await c.evaluate(`document.querySelectorAll('#viewer-content, .viewer-outgoing').forEach(layer =>
        layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation)).forEach(animation => animation.play()))`);
    }
  }
  const samples = await c.evaluate(`wipeSamples`);
  assert.ok(samples.some(sample => sample.before[0].maskImage !== 'none' &&
    parseFloat(sample.before[0].maskPosition) > 0 && parseFloat(sample.before[0].maskPosition) < 100), 'The burst must interrupt an unfinished wipe');
  for (const sample of samples) for (const layer of sample.outgoing) {
    const before = sample.before.find(previous => previous.id === layer.id);
    assert.ok(before && Math.abs(parseFloat(before.maskPosition) - parseFloat(layer.maskPosition)) < .02,
      'An interrupted image must preserve its visible reveal: ' + JSON.stringify({before, layer}));
  }
  await c.wait(`document.querySelectorAll('.viewer-outgoing').length===0`);
  await close();
  assert.equal(await c.evaluate(`document.querySelector('#viewer-content').getAnimations().length`), 0);

  await c.evaluate(`(async () => {
    const svg = color => new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="600" height="825"><rect width="600" height="825" fill="' + color + '"/></svg>'], {type:'image/svg+xml'});
    await ChaseDB.restoreBackup([
      {id:'en:unavail-prev', order:0, createdAt:1, starred:false, note:'',
        card:{id:'unavail-prev', language:'en', name:'Prev Card', localId:'1', image:null, setName:'', tcgplayerPrice:null}, blob:svg('#00ccff')},
      {id:'en:unavail-mid', order:1, createdAt:2, starred:false, note:'',
        card:{id:'unavail-mid', language:'en', name:'Unavailable Card', localId:'2', image:null, setName:'', tcgplayerPrice:null}, blob:null},
      {id:'en:unavail-next', order:2, createdAt:3, starred:false, note:'',
        card:{id:'unavail-next', language:'en', name:'Next Card', localId:'3', image:null, setName:'', tcgplayerPrice:null}, blob:svg('#ffcc00')}
    ]);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===3 && document.querySelectorAll('#grid img')[0].naturalWidth && document.querySelectorAll('#grid img')[2].naturalWidth`);
  for (const [direction, color] of [[1, [255, 204, 0]], [-1, [0, 204, 255]]]) {
    await tap('#grid .card-tile:nth-child(2)');
    await c.wait(`document.querySelector('#viewer-status').textContent==='Image unavailable' && document.querySelector('#viewer-content').dataset.loading==='false'`);
    assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#viewer-content')).isolation`), 'isolate');
    await swipe(direction);
    const rects = await c.evaluate(`(() => {
      const content = document.querySelector('#viewer-content');
      for (const layer of [content, ...document.querySelectorAll('.viewer-outgoing')]) {
        for (const animation of layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation))) {
          animation.pause();
          animation.currentTime = 140;
        }
      }
      const outgoing = document.querySelector('.viewer-outgoing');
      return Array.from(outgoing.querySelectorAll('.viewer-placeholder > *'), element => element.getBoundingClientRect().toJSON());
    })()`);
    assert.equal(rects.length, 2, 'Outgoing unavailable placeholder keeps both name and status nodes during the wipe');
    const { data } = await c.send('Page.captureScreenshot', { format: 'png' });
    const leaked = await c.evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(data)}), character => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
      const canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d');
      context.drawImage(image, 0, 0); image.close();
      let count = 0;
      for (const rect of ${JSON.stringify(rects)}) {
        const pixels = context.getImageData(Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)).data;
        for (let i = 0; i < pixels.length; i += 4) {
          if (Math.abs(pixels[i] - ${color[0]}) > 3 || Math.abs(pixels[i + 1] - ${color[1]}) > 3 || Math.abs(pixels[i + 2] - ${color[2]}) > 3) count++;
        }
      }
      return count;
    })()`);
    assert.equal(leaked, 0, 'Outgoing Image unavailable text must not paint over incoming artwork in direction ' + direction);
    await c.evaluate(`document.querySelectorAll('#viewer-content, .viewer-outgoing').forEach(layer =>
      layer.getAnimations().filter(animation => !(animation instanceof CSSAnimation)).forEach(animation => animation.play()))`);
    await c.wait(`document.querySelectorAll('.viewer-outgoing').length===0`);
    await close();
  }
  assert.deepEqual(c.errors, []);
  console.log('PASS rapid swipes and reversals preserve reveals, brightness, stationary artwork, rounded corners, and animation cleanup');
  console.log('PASS leaving an unavailable card never draws its placeholder text over the incoming card artwork');
} finally {
  await c.close();
}
