import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const longTag = 'averylongtagname'.repeat(12);
const longLabel = 'A longer action label with multiple words '.repeat(5).trim();

async function setFixtureCounts(selector) {
  await c.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).forEach((row, index) => {
    row.querySelector('output').textContent = String([7, 42, 888, 1234, 12345][index]);
  })`);
}

async function countsFit(selector) {
  const rows = await c.evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}), row => {
    const output = row.querySelector('output');
    const range = document.createRange();
    range.selectNodeContents(output);
    const count = range.getBoundingClientRect();
    const counter = output.getBoundingClientRect();
    const button = row.getBoundingClientRect();
    const label = (row.querySelector('.sheet-option-text') || row.querySelector('.sheet-option-label')).getBoundingClientRect();
    return { text: output.textContent, lines: range.getClientRects().length, width: counter.width,
      aligned: Math.abs(count.right - counter.right) < 0.1,
      fits: count.left >= button.left && count.right <= button.right &&
        count.top >= button.top && count.bottom <= button.bottom && label.right <= count.left,
      overflow: row.scrollWidth > row.clientWidth };
  })`);
  assert.ok(rows.length >= 4);
  const threeDigitWidth = rows[2].width;
  for (const row of rows) {
    assert.equal(row.lines, 1, 'A formatted card count stays on one line: ' + JSON.stringify(row));
    assert.equal(row.aligned, true, 'A card count aligns to the end of its counter');
    if (row.text.length <= 3) {
      assert.ok(Math.abs(row.width - threeDigitWidth) < 0.1, 'One- to three-digit counts reserve the same width: ' + JSON.stringify(rows));
    } else {
      assert.ok(row.width > threeDigitWidth, 'Larger counts can expand the counter');
    }
    assert.equal(row.fits, true, 'Labels and messages leave room for the complete count');
    assert.equal(row.overflow, false, 'A row stays inside its sheet');
  }
}

async function checkTwoLineLabel(selector) {
  const layout = await c.evaluate(`(() => {
    const label = document.querySelector(${JSON.stringify(selector)});
    const style = getComputedStyle(label);
    const button = label.closest('.sheet-option').getBoundingClientRect();
    const text = (label.closest('.sheet-option-text') || label).getBoundingClientRect();
    return { clamp: style.webkitLineClamp, ellipsis: style.textOverflow,
      twoLines: Math.abs(label.getBoundingClientRect().height - 2 * parseFloat(style.lineHeight)) < 0.1,
      room: text.top - button.top >= 16 && button.bottom - text.bottom >= 16,
      clipped: label.scrollHeight > label.clientHeight };
  })()`);
  assert.deepEqual(layout, { clamp: '2', ellipsis: 'ellipsis', twoLines: true, room: true, clipped: true }, selector);
}

async function mouseClick(selector) {
  const point = await c.evaluate(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
}

async function checkFocus(selector, container = selector, { textField = false, offset = '-2px', pointerCheck = true } = {}) {
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0, button: 'none', buttons: 0, clickCount: 0 });
  const setup = await c.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    const container = document.querySelector(${JSON.stringify(container)});
    const appearance = node => {
      const style = getComputedStyle(node);
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.boxShadow, style.borderColor, style.backgroundColor, style.color, style.borderWidth];
    };
    element.blur();
    const before = [appearance(element), appearance(container)];
    const probe = document.createElement('span');
    probe.style.outlineColor = 'var(--color-focus-ring)';
    document.body.append(probe);
    const ringColor = getComputedStyle(probe).outlineColor;
    probe.remove();
    const box = element.getBoundingClientRect();
    return { before, ringColor, point: { x: box.x + box.width / 2, y: box.y + box.height / 2 } };
  })()`);
  const expectedRing = structuredClone(setup.before);
  if (textField) {
    expectedRing[1][0] = 'solid';
    expectedRing[1][1] = '2px';
    expectedRing[1][2] = offset;
    if (selector === container) {
      expectedRing[0][0] = 'solid';
      expectedRing[0][1] = '2px';
      expectedRing[0][2] = offset;
    }
  } else {
    expectedRing[0][0] = 'solid';
    expectedRing[0][1] = '2px';
    expectedRing[0][2] = offset;
    if (selector === container) {
      expectedRing[1][0] = 'solid';
      expectedRing[1][1] = '2px';
      expectedRing[1][2] = offset;
    }
  }
  if (pointerCheck) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...setup.point, button: 'none', buttons: 0, clickCount: 0 });
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...setup.point, button: 'left', buttons: 1, clickCount: 1 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0, button: 'left', buttons: 1, clickCount: 0 });
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 0, y: 0, button: 'left', buttons: 0, clickCount: 1 });
    const pointer = await c.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      const container = document.querySelector(${JSON.stringify(container)});
      const appearance = node => {
        const style = getComputedStyle(node);
        return [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.boxShadow, style.borderColor, style.backgroundColor, style.color, style.borderWidth];
      };
      const result = {
        focused: document.activeElement === element,
        visible: element.matches(':focus-visible'),
        outlineColor: getComputedStyle(container).outlineColor,
        after: [appearance(element), appearance(container)]
      };
      element.blur();
      return result;
    })()`);
    assert.equal(pointer.focused, true, 'Pointer focus still works: ' + selector);
    if (textField) {
      assert.equal(pointer.outlineColor, setup.ringColor, 'Pointer focus on a text field uses --color-focus-ring: ' + selector);
      assert.deepEqual(pointer.after, expectedRing, 'Pointer focus on a text field shows the 2px inset ring: ' + selector);
    } else {
      assert.equal(pointer.visible, false, 'Pointer focus does not trigger :focus-visible: ' + selector);
      assert.deepEqual(pointer.after, setup.before, 'Pointer focus adds no focus ring: ' + selector);
    }
  }
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  const keyboard = await c.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    const container = document.querySelector(${JSON.stringify(container)});
    const appearance = node => {
      const style = getComputedStyle(node);
      return [style.outlineStyle, style.outlineWidth, style.outlineOffset, style.boxShadow, style.borderColor, style.backgroundColor, style.color, style.borderWidth];
    };
    element.focus();
    const after = [appearance(element), appearance(container)];
    const focused = document.activeElement === element;
    const visible = element.matches(':focus-visible');
    const outlineColor = getComputedStyle(${textField ? 'container' : 'element'}).outlineColor;
    element.blur();
    const blurred = [appearance(element), appearance(container)];
    return { after, focused, visible, outlineColor, blurred };
  })()`);
  assert.equal(keyboard.focused, true, 'Keyboard focus still works: ' + selector);
  assert.equal(keyboard.visible, true, 'Keyboard focus matches :focus-visible: ' + selector);
  assert.equal(keyboard.outlineColor, setup.ringColor, 'Keyboard focus uses --color-focus-ring: ' + selector);
  assert.deepEqual(keyboard.after, expectedRing, 'Keyboard focus applies only the unified 2px ring: ' + selector);
  assert.deepEqual(keyboard.blurred, setup.before, 'Leaving a control restores its original styling: ' + selector);
}

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  ` });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  await c.evaluate(`(async () => {
    await document.fonts.ready;
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(Array.from({ length: 3 }, (_, order) => ({
      id: 'en:layout-' + order,
      card: { id: 'layout-' + order, language: 'en', name: 'Poliwhirl', localId: String(order + 1),
        image: null, setName: ${JSON.stringify(longLabel)}, artist: 'Fixture Artist', tcgplayerPrice: null },
      note: order === 0 ? '' : '#${longTag} #trade', starred: true, blob, order, createdAt: 1
    })));
    ChasePokemon.species = () => ({ name: 'Poliwhirl', query: 'Poliwhirl ',
      sprite: new URL('/assets/icon-192.png', location.href).href });
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 3`);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.evaluate(`ChaseShare.createSnapshot = () => {
    throw new ChaseShare.Error('This list is too large to share. Choose fewer cards or use another list.');
  }`);
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 260, height: 640, deviceScaleFactor: 1, mobile: true });
  assert.equal(await c.evaluate(`(() => {
    const title = document.querySelector('#menu-title');
    if (title.textContent !== 'Chase by\u00a0Bifflo') return false;
    const node = title.firstChild;
    const chase = document.createRange();
    chase.setStart(node, 0);
    chase.setEnd(node, 5);
    const author = document.createRange();
    author.setStart(node, 6);
    author.setEnd(node, node.length);
    return author.getClientRects().length === 1 &&
      author.getBoundingClientRect().top > chase.getBoundingClientRect().top;
  })()`), true, 'Menu heading wraps "by Bifflo" together on one line at narrow widths');
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('button.sheet-option, a.sheet-option'))
    .every(button => button.querySelectorAll('.sheet-option-label').length === 1)`), true);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#menu-dialog .sheet-options'), group => Array.from(group.children, button => button.id))`),
    [['explore-sets', 'explore-pokedex'], ['share-list', 'refresh-saved'], ['save-backup', 'restore-backup'], ['about-chase']]);
  const menuLabel = '#explore-sets .sheet-option-label';
  await c.evaluate(`document.querySelector('${menuLabel}').textContent = ${JSON.stringify(longLabel)}`);
  for (const [width, height] of [[320, 640], [390, 844], [1280, 900]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 640 });
    await checkTwoLineLabel(menuLabel);
    const gaps = await c.evaluate(`(() => {
      const groups = Array.from(document.querySelectorAll('#menu-dialog .sheet-options'));
      return {
        within: groups.flatMap(group => Array.from(group.children).slice(1).map(button => button.getBoundingClientRect().top - button.previousElementSibling.getBoundingClientRect().bottom)),
        between: groups.slice(1).map(group => group.firstElementChild.getBoundingClientRect().top - group.previousElementSibling.lastElementChild.getBoundingClientRect().bottom),
        uniform: groups.flatMap(group => Array.from(group.children)).every(button => {
          const icon = button.querySelector('.icon');
          const style = getComputedStyle(button);
          return icon.offsetWidth === 24 && icon.offsetHeight === 24 &&
            style.columnGap === '16px' && style.paddingInline === '16px' && style.paddingBlock === '16px';
        }),
        overflow: document.querySelector('#menu-dialog').scrollWidth > document.querySelector('#menu-dialog').clientWidth
      };
    })()`);
    assert.equal(gaps.within.length, 3);
    assert.ok(gaps.within.every(gap => Math.abs(gap - 8) < 0.1), JSON.stringify(gaps));
    assert.equal(gaps.between.length, 3);
    assert.ok(gaps.between.every(gap => Math.abs(gap - 20) < 0.1), JSON.stringify(gaps));
    assert.equal(gaps.uniform, true);
    assert.equal(gaps.overflow, false);
    assert.equal(await c.evaluate(`document.querySelector('#explore-sets').offsetHeight > 64 &&
      document.querySelector('#about-chase').offsetHeight === 64`), true, 'Two-line menu buttons grow and single-line buttons stay compact');
  }
  console.log('PASS Menu groups preserve order and use 20px group gaps with 8px row gaps at phone and desktop widths');
  await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  await setFixtureCounts('#share-dialog .sheet-option');
  const shareTag = `#share-tag-options button[data-tag="${longTag}"]`;
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#share-dialog .sheet-option-message')).every(message => !message.hidden)`), true);
  for (const width of [320, 360, 390, 520, 1280]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 640 });
    await countsFit('#share-dialog .sheet-option');
    await checkTwoLineLabel(`${shareTag} .sheet-option-label`);
    const gaps = await c.evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('#share-dialog .sheet-option'), row => row.getBoundingClientRect());
      return rows.slice(1).map((row, index) => row.top - rows[index].bottom);
    })()`);
    assert.equal(gaps.length, 4);
    assert.ok(gaps.every(gap => Math.abs(gap - 8) < 0.1), JSON.stringify(gaps));
    assert.equal(await c.evaluate(`document.querySelector('#share-dialog').scrollWidth <= document.querySelector('#share-dialog').clientWidth`), true);
    assert.ok(await c.evaluate(`document.querySelector('#share-dialog').getBoundingClientRect().height <= 680`),
      'Share List respects the shared 680px maximum sheet height');
    assert.equal(await c.evaluate(`(() => {
      const button = document.querySelector(${JSON.stringify(shareTag)});
      const message = button.querySelector('.sheet-option-message');
      const style = getComputedStyle(message);
      const lines = message.clientHeight / parseFloat(style.lineHeight);
      return style.webkitLineClamp === 'none' && message.scrollHeight === message.clientHeight &&
        (innerWidth > 320 || lines > 2) &&
        message.getBoundingClientRect().bottom <= button.getBoundingClientRect().bottom;
    })()`), true, 'Share messages are fully visible even when they take more than two lines');
  }
  await c.evaluate(`(() => {
    const body = document.querySelector('#share-dialog .sheet-body');
    const filler = document.createElement('div');
    filler.id = 'share-scroll-filler';
    filler.style.height = '1000px';
    body.append(filler);
    body.scrollTop = 300;
  })()`);
  assert.ok(await c.evaluate(`document.querySelector('#share-dialog .sheet-body').scrollTop > 0`));
  await checkFocus('#share-close');
  await c.wait(`document.querySelector('#share-dialog').getAnimations().every(animation => animation.playState === 'finished')`);
  const closePoint = await c.evaluate(`(() => {
    const box = document.querySelector('#share-close').getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  const searchBorder = await c.evaluate(`getComputedStyle(document.querySelector('#search-submit')).border`);
  const closeColors = state => c.evaluate(`(() => {
    const button = document.querySelector('#share-close:${state}');
    const style = getComputedStyle(button);
    return { background: style.backgroundColor, border: style.border, icon: getComputedStyle(button.querySelector('.icon')).color };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...closePoint });
  assert.deepEqual(await closeColors('hover'), { background: 'rgb(45, 52, 68)', border: searchBorder, icon: 'rgb(154, 162, 181)' });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...closePoint, button: 'left', buttons: 1, clickCount: 1 });
  assert.deepEqual(await closeColors('active'), { background: 'rgb(45, 52, 68)', border: searchBorder, icon: 'rgb(154, 162, 181)' });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...closePoint, button: 'left', buttons: 0, clickCount: 1 });
  await c.wait(`!document.querySelector('#share-dialog').open`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
  await c.click('#menu-toggle');
  await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog .sheet-body').scrollTop`), 0, 'Reopening Share List starts at the top');
  await c.evaluate(`document.querySelector('#share-scroll-filler').remove()`);
  await c.click('#share-close');
  await c.wait(`!document.querySelector('#share-dialog').open && !history.state?.chaseSheet`);
  console.log('PASS Share List clamps long labels and keeps full messages and single-line counts at phone and desktop widths');

  await c.click('#list-filter');
  await c.wait(`document.querySelector('#lists-dialog').open`);
  await setFixtureCounts('#lists-options .sheet-option');
  for (const width of [320, 360, 390, 520, 1280]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 640 });
    await countsFit('#lists-options .sheet-option');
    await checkTwoLineLabel(`#lists-options button[data-tag="${longTag}"] .sheet-option-label`);
    assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#lists-options button')).every(button =>
      button.dataset.tag === '${longTag}' ? button.offsetHeight > 64 : button.offsetHeight === 64)`), true);
    assert.equal(await c.evaluate(`document.querySelector('#lists-dialog').scrollWidth <= document.querySelector('#lists-dialog').clientWidth`), true);
    assert.ok(await c.evaluate(`document.querySelector('#lists-dialog').getBoundingClientRect().height <= 680`),
      'Lists respects the shared 680px maximum sheet height');
  }
  assert.deepEqual(await c.evaluate(`(() => {
    const dialog = document.querySelector('#lists-dialog');
    const body = dialog.querySelector('.sheet-body');
    const filler = document.createElement('div');
    filler.id = 'list-scroll-filler';
    filler.style.height = '1000px';
    body.append(filler);
    return { height: dialog.offsetHeight, scrolls: body.scrollHeight > body.clientHeight };
  })()`), { height: 680, scrolls: true }, 'Tall Lists sheets cap at 680px and scroll inside the body');
  await checkFocus('#lists-options button');
  await checkFocus('#lists-close');
  await c.evaluate(`document.querySelector('#lists-dialog .sheet-body').scrollTop = 300`);
  assert.ok(await c.evaluate(`document.querySelector('#lists-dialog .sheet-body').scrollTop > 0`), 'Lists is scrolled before closing');
  await c.click('#lists-close');
  await c.wait(`!document.querySelector('#lists-dialog').open && !history.state?.chaseSheet`);
  await c.click('#list-filter');
  await c.wait(`document.querySelector('#lists-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#lists-dialog .sheet-body').scrollTop`), 0, 'Reopening Lists starts at the top');
  await c.evaluate(`document.querySelector('#list-scroll-filler').remove()`);
  await c.click('#lists-close');
  await c.wait(`!document.querySelector('#lists-dialog').open && !history.state?.chaseSheet`);
  console.log('PASS Lists keeps short rows compact and gives two-line tag labels room beside full counts');

  await checkFocus('#search', '#search-form', { textField: true });
  await c.evaluate(`document.querySelector('#search-clear').hidden = false;
    document.querySelector('#search-submit').disabled = false`);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#search-form button')).every(button => {
    const style = getComputedStyle(button);
    return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderRadius === '999px' &&
      style.width === '40px' && style.height === '40px';
  })`), true);
  for (const selector of ['#search-clear', '#search-submit']) await checkFocus(selector, '#search-form');
  await c.evaluate(`document.querySelector('#search-clear').hidden = true;
    document.querySelector('#search-submit').disabled = true`);
  await c.evaluate(`document.querySelector('#search').focus()`);
  const mainTabOrder = [];
  for (let step = 0; step < 4; step++) {
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    mainTabOrder.push(await c.evaluate(`document.activeElement.id || ('tile:' + document.activeElement.dataset.id)`));
  }
  assert.deepEqual(mainTabOrder, ['menu-toggle', 'list-filter', 'starred-filter', 'tile:en:layout-0'],
    'Main Tab order visits collection actions before the card grid');
  await checkFocus('#grid .card-tile', '#grid .card-tile', { offset: '2px', pointerCheck: false });
  for (const selector of ['#list-filter', '#starred-filter', '#menu-toggle']) await checkFocus(selector);
  await mouseClick('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.wait(`document.querySelector('#menu-dialog').getAnimations().every(animation => animation.playState === 'finished')`);
  assert.equal(await c.evaluate(`document.activeElement.id === 'menu-close' && !document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement).outlineStyle === 'none'`), true,
    'Opening Menu by mouse click does not show a focus ring on Close');
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
  assert.equal(await c.evaluate(`document.activeElement.id`), 'about-chase', 'Shift+Tab from Menu Close wraps to the last Menu item');
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await c.evaluate(`document.activeElement.id`), 'menu-close', 'Tab from the last Menu item wraps back to Menu Close');
  for (const selector of ['#menu-close', '#share-list', '#save-backup', '#restore-backup']) {
    await checkFocus(selector);
  }
  await mouseClick('#about-chase');
  await c.wait(`document.querySelector('#about-dialog').open`);
  await c.wait(`document.querySelector('#about-dialog').getAnimations().every(animation => animation.playState === 'finished')`);
  assert.equal(await c.evaluate(`document.activeElement.id === 'about-close' && !document.activeElement.matches(':focus-visible')`), true,
    'Opening About by mouse click does not show a focus ring on Close');
  await checkFocus('#about-description a', '#about-description a', { offset: '2px' });
  assert.equal(await c.evaluate(`(() => {
    const body = document.querySelector('#about-dialog .sheet-body').getBoundingClientRect();
    const link = document.querySelector('#about-description a').getBoundingClientRect();
    return link.top - body.top >= 4;
  })()`), true, 'First About link leaves room above it for its outer focus ring');
  await mouseClick('#about-close');
  await c.wait(`!document.querySelector('#about-dialog').open && !history.state?.chaseSheet`);
  assert.equal(await c.evaluate(`document.activeElement.id === 'menu-toggle' && !document.activeElement.matches(':focus-visible')`), true,
    'Closing a sheet by mouse click restores focus without showing a focus ring');
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 280, deviceScaleFactor: 1, mobile: true });
  await c.click('#refresh-saved');
  await c.wait(`document.querySelector('#refresh-dialog').open`);
  assert.deepEqual(await c.evaluate(`({
    active: document.activeElement.id,
    scrollTop: document.querySelector('#refresh-dialog .sheet-body').scrollTop
  })`), { active: 'refresh-close', scrollTop: 0 }, 'Confirmation sheets open at the top with focus on the visible Close button');
  await c.click('#refresh-close');
  await c.wait(`!document.querySelector('#refresh-dialog').open && !history.state?.chaseSheet`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  // Open a middle card by mouse so both navigation controls stay enabled and pointer modality stays active.
  await mouseClick('#grid .card-tile:nth-child(2)');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.activeElement.id === 'viewer-close' && !document.activeElement.matches(':focus-visible')`), true,
    'Opening the viewer by mouse click does not show a focus ring on Close');
  const viewerTabOrder = [];
  for (let step = 0; step < 8; step++) {
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    viewerTabOrder.push(await c.evaluate(`document.activeElement.id`));
  }
  assert.deepEqual(viewerTabOrder, [
    'cardmarket-price', 'tcgplayer-price', 'viewer-previous', 'viewer-next',
    'card-action', 'card-note-toggle', 'star-card', 'card-info-toggle'
  ], 'Viewer Tab order follows top-to-bottom, left-to-right reading order');
  for (const selector of ['#viewer-close', '#card-info-toggle', '#card-note-toggle', '#viewer-previous', '#viewer-next', '#card-action', '#star-card', '#tcgplayer-price']) await checkFocus(selector);
  await mouseClick('#card-info-toggle');
  await c.wait(`!document.querySelector('#view-pokemon').hidden`);
  assert.equal(await c.evaluate(`document.activeElement.id === 'card-info-close' && !document.activeElement.matches(':focus-visible')`), true,
    'Opening Card Info by mouse click does not show a focus ring on Close');
  const infoTabOrder = [];
  for (let step = 0; step < 5; step++) {
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    infoTabOrder.push(await c.evaluate(`document.activeElement.id`));
  }
  assert.deepEqual(infoTabOrder, ['view-pokemon', 'view-set', 'view-artist', 'view-pricecharting', 'card-info-close'],
    'Card Info Tab order moves from Close to Pokémon sprite, then Set, Artist, and PriceCharting');
  await checkTwoLineLabel('#card-info-set');
  assert.equal(await c.evaluate(`document.querySelector('#view-set').offsetHeight > 80 &&
    document.querySelector('#view-artist').offsetHeight === 80 && document.querySelector('#view-pricecharting').offsetHeight === 80`), true,
    'Card Info starts at 80px and grows when the main label wraps');
  await c.wait(`document.querySelector('#card-info-sheet').getAnimations().every(animation => animation.playState === 'finished')`);
  const pokemonPoint = await c.evaluate(`(() => {
    const box = document.querySelector('#view-pokemon').getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pokemonPoint });
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#view-pokemon:hover')).backgroundColor`), 'rgb(45, 52, 68)');
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pokemonPoint, button: 'left', buttons: 1, clickCount: 1 });
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#view-pokemon:active')).backgroundColor`), 'rgb(45, 52, 68)');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0, buttons: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 0, y: 0, button: 'left', buttons: 0, clickCount: 1 });
  for (const selector of ['#view-pokemon', '#view-set', '#view-artist', '#card-info-close']) {
    await checkFocus(selector);
  }
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 320, deviceScaleFactor: 1, mobile: true });
  await c.wait(`(() => { const b = document.querySelector('#card-info-sheet .sheet-body'); return b.scrollHeight > b.clientHeight; })()`);
  await c.evaluate(`document.querySelector('#card-info-sheet .sheet-body').scrollTop = 120`);
  assert.ok(await c.evaluate(`document.querySelector('#card-info-sheet .sheet-body').scrollTop > 0`));
  await c.click('#card-info-close');
  await c.wait(`!history.state?.chaseInfo`);
  await c.click('#card-info-toggle');
  await c.wait(`history.state?.chaseInfo`);
  assert.equal(await c.evaluate(`document.querySelector('#card-info-sheet .sheet-body').scrollTop`), 0, 'Reopening Card Info starts at the top');
  await c.click('#card-info-close');
  await c.wait(`!history.state?.chaseInfo`);
  await c.click('#card-note-toggle');
  await c.wait(`history.state?.chaseNote`);
  await c.evaluate(`document.querySelector('#card-note-sheet .sheet-body').scrollTop = 120`);
  assert.ok(await c.evaluate(`document.querySelector('#card-note-sheet .sheet-body').scrollTop > 0`));
  await c.click('#card-note-close');
  await c.wait(`!history.state?.chaseNote`);
  await c.click('#card-note-toggle');
  await c.wait(`history.state?.chaseNote`);
  assert.equal(await c.evaluate(`document.querySelector('#card-note-sheet .sheet-body').scrollTop`), 0, 'Reopening Card Note starts at the top');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.wait(`document.querySelector('#card-note-sheet').getAnimations().every(animation => animation.playState === 'finished')`);
  await checkFocus('#card-note', '#card-note-field', { textField: true });
  await checkFocus('#card-note-close');
  await checkFocus('#card-note-cancel');

  // Pointer-opened Card Note saved with Enter on desktop or Save/Back/Cancel on mobile keeps logical focus without a stray focus ring.
  await mouseClick('#card-note-cancel');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  await mouseClick('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88 });
  await c.send('Input.dispatchKeyEvent', { type: 'char', text: 'x', unmodifiedText: 'x', key: 'x' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88 });
  await c.wait(`!document.querySelector('#card-note-save').disabled`);
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  assert.deepEqual(await c.evaluate(`({
    id: document.activeElement.id,
    outline: getComputedStyle(document.activeElement).outlineStyle,
    pointer: document.body.classList.contains('is-pointer-focus')
  })`), { id: 'card-note-toggle', outline: 'none', pointer: true },
    'Desktop Enter-save from a pointer-opened Card Note restores focus without showing a focus ring');

  const touchTap = async selector => {
    const pt = await c.evaluate(`(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
    await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await touchTap('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.wait(`document.querySelector('#card-note-sheet').getAnimations().every(animation => animation.playState === 'finished')`);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#card-note-field')).outlineStyle`), 'solid',
    'Card Note text field still shows its 2px ring on touch focus');
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'y', code: 'KeyY', windowsVirtualKeyCode: 89 });
  await c.send('Input.dispatchKeyEvent', { type: 'char', text: 'y', unmodifiedText: 'y', key: 'y' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'y', code: 'KeyY', windowsVirtualKeyCode: 89 });
  await c.wait(`!document.querySelector('#card-note-save').disabled`);
  await touchTap('#card-note-save');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  assert.deepEqual(await c.evaluate(`({
    id: document.activeElement.id,
    outline: getComputedStyle(document.activeElement).outlineStyle
  })`), { id: 'card-note-toggle', outline: 'none' },
    'Touch-saving Card Note after typing shows no focus ring on the Note button');
  await touchTap('#card-info-toggle');
  await c.wait(`!document.querySelector('#card-info-sheet').hidden`);
  await c.wait(`document.querySelector('#card-info-sheet').getAnimations().every(animation => animation.playState === 'finished')`);
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 10, y: 10 }] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo`);
  assert.deepEqual(await c.evaluate(`({
    id: document.activeElement.id,
    outline: getComputedStyle(document.activeElement).outlineStyle
  })`), { id: 'card-info-toggle', outline: 'none' },
    'Dismissing Card Info by touch after editing a note shows no focus ring on the Info button');
  await touchTap('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 });
  await c.send('Input.dispatchKeyEvent', { type: 'char', text: 'w', unmodifiedText: 'w', key: 'w' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 });
  await c.evaluate(`(() => {
    window.nativeFocus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function({ preventScroll } = {}) {
      return window.nativeFocus.call(this, { preventScroll });
    };
    history.back();
  })()`);
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  assert.deepEqual(await c.evaluate(`(() => {
    HTMLElement.prototype.focus = window.nativeFocus;
    delete window.nativeFocus;
    const button = document.querySelector('#card-note-toggle');
    return {
      id: document.activeElement.id,
      matchesVisible: button.matches(':focus-visible'),
      outline: getComputedStyle(button).outlineStyle
    };
  })()`), { id: 'card-note-toggle', matchesVisible: true, outline: 'none' },
    'Back dismissal in touch mode suppresses outlines via body.is-pointer-focus even when the browser ignores focusVisible: false');
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  // Viewer shortcut I and Safari Option+Tab restore visible keyboard focus rings after pointer usage.
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'i', code: 'KeyI', windowsVirtualKeyCode: 73 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'i', code: 'KeyI', windowsVirtualKeyCode: 73 });
  await c.wait(`!document.querySelector('#card-info-sheet').hidden`);
  assert.deepEqual(await c.evaluate(`({
    id: document.activeElement.id,
    outline: getComputedStyle(document.activeElement).outlineStyle
  })`), { id: 'card-info-close', outline: 'solid' },
    'Opening Card Info with the I shortcut after pointer input restores visible focus rings');
  await mouseClick('#card-info-close');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo`);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 1 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 1 });
  assert.equal(await c.evaluate(`document.body.classList.contains('is-pointer-focus')`), false,
    'Safari Option+Tab clears pointer focus modality');

  // Keyboard navigation from Card Note restores visible rings when returning to the Note button.
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.evaluate(`document.querySelector('#card-note-toggle').focus()`);
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.send('Input.dispatchKeyEvent', { type: 'char', text: '\r', unmodifiedText: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
  await c.send('Input.dispatchKeyEvent', { type: 'char', text: 'z', unmodifiedText: 'z', key: 'z' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
  await c.wait(`!document.querySelector('#card-note-save').disabled`);
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  assert.deepEqual(await c.evaluate(`({
    id: document.activeElement.id,
    outline: getComputedStyle(document.activeElement).outlineStyle,
    width: getComputedStyle(document.activeElement).outlineWidth
  })`), { id: 'card-note-toggle', outline: 'solid', width: '2px' },
    'Keyboard-opened Card Note saved with Enter preserves the 2px focus ring on the Note button');
  assert.deepEqual(await c.evaluate(`(() => {
    const prettySelectors = ['.feedback-message', '.about-copy p', '#share-explanation', '#share-message', '#refresh-explanation', '#restore-explanation', '#reorder-explanation', '#explore-status', '#card-note-error', '#share-dialog .sheet-option-message'];
    const autoSelectors = ['#empty', '#card-note', '#explore-sets .sheet-option-label'];
    const status = document.querySelector('#explore-status');
    const wasSrOnly = status.classList.contains('sr-only');
    status.classList.add('sr-only');
    const srOnlyWrapMode = getComputedStyle(status).textWrapMode;
    status.classList.toggle('sr-only', wasSrOnly);
    return {
      pretty: prettySelectors.every(selector => {
        const nodes = Array.from(document.querySelectorAll(selector));
        return nodes.length > 0 && nodes.every(node => getComputedStyle(node).textWrapStyle === 'pretty');
      }),
      auto: autoSelectors.every(selector => {
        const nodes = Array.from(document.querySelectorAll(selector));
        return nodes.length > 0 && nodes.every(node => getComputedStyle(node).textWrapStyle === 'auto');
      }),
      srOnlyWrapMode
    };
  })()`), { pretty: true, auto: true, srOnlyWrapMode: 'nowrap' },
    'Sheet prose and option messages use pretty wrapping without leaking to clamped labels, empty states, inputs, or sr-only nowrap');
  console.log('PASS all focusable controls share the unified 2px focus ring (text fields on focus, other controls on :focus-visible only)');
  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
