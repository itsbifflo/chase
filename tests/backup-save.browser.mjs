import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const fixture = `
  delete Navigator.prototype.serviceWorker;
  window.backupURLs=new Map();
  const originalURL=URL.createObjectURL.bind(URL);
  URL.createObjectURL=blob=>{
    const url=originalURL(blob);
    backupURLs.set(url,blob);
    return url;
  };
  const originalClick=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){
    if(!this.download)return originalClick.call(this);
    backupDownloads.push({name:this.download,blob:backupURLs.get(this.href)});
    if(failDownload)throw new Error('Fixture download failure');
  };
  window.originalFile=File;
  window.fixtureCanShare=data=>{
    shareChecks.push(data);
    if(shareSupport==='throws')throw new TypeError('Fixture support failure');
    return shareSupport!=='unsupported' && data.files?.length===1;
  };
  window.fixtureShare=async data=>{
    nativeShares.push(data);
    if(shareError)throw new DOMException('Fixture share failure',shareError);
    if(holdShare)await new Promise(resolve=>{window.releaseShare=resolve;});
  };
`;
const configure = (support = 'available', error = '') => c.evaluate(`
  window.backupDownloads=[];window.nativeShares=[];window.shareChecks=[];
  window.shareSupport=${JSON.stringify(support)};window.shareError=${JSON.stringify(error)};
  window.holdShare=false;window.failDownload=false;window.releaseShare=null;
  window.File=shareSupport==='no-file'?undefined:originalFile;
  Object.defineProperty(navigator,'canShare',{configurable:true,value:shareSupport==='no-can-share'?undefined:fixtureCanShare});
  Object.defineProperty(navigator,'share',{configurable:true,value:shareSupport==='no-share'?undefined:fixtureShare});
`);
const platform = (agent, touches = 0) => c.evaluate(`
  Object.defineProperty(navigator,'userAgent',{configurable:true,value:${JSON.stringify(agent)}});
  Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:${touches}});
`);
const startSave = async () => {
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.click('#save-backup');
};
const finished = () => c.wait(`!document.querySelector('#menu-toggle').disabled && !document.querySelector('#save-backup').disabled`);
const counts = () => c.evaluate(`({shared:nativeShares.length,downloaded:backupDownloads.length,checked:shareChecks.length})`);
const payload = source => c.evaluate(`(async()=>{
  const file=${source};
  return {name:file.name,type:file.type,data:JSON.parse(await file.text()),
    restored:(await ChaseBackup.read(file)).map(item=>({id:item.id,starred:item.starred,note:item.note}))};
})()`);
const android = 'Mozilla/5.0 (Linux; Android 15)';
const expectedCards = [{id:'backup-A',starred:true,note:'Target €40 #151'}, {id:'backup-B',starred:false,note:''}];

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:fixture});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`document.querySelector('#grid')?.dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(${JSON.stringify(expectedCards)}.map((item,order)=>({
      id:'en:'+item.id,card:{id:item.id,language:'en',name:'Card '+item.id,localId:'1',image:null,setName:'Fixture',tcgplayerPrice:null},
      blob,starred:item.starred,note:item.note,order,createdAt:1
    })));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);

  const toast = () => c.evaluate(`({ hidden: document.querySelector('#toast').hidden, message: document.querySelector('#toast-message').textContent })`);
  const resetToast = () => c.evaluate(`document.querySelector('#toast').hidden=true;document.querySelector('#toast-message').textContent=''`);
  for (const [agent,touches] of [
    [android,5],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',5],
    ['Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)',5],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)',5]
  ]) {
    await resetToast(); await platform(agent,touches); await configure(); await startSave(); await finished();
    assert.deepEqual(await counts(), {shared:1,downloaded:0,checked:1});
    const file = await payload('nativeShares[0].files[0]');
    assert.match(file.name, /^chase-backup-\d{4}-\d{2}-\d{2}\.txt$/);
    assert.equal(file.type, 'text/plain');
    assert.deepEqual(file.data, {format:'chase-cards-backup',version:1,cards:expectedCards});
    assert.deepEqual(file.restored, expectedCards.map(item=>({...item,id:'en:'+item.id})));
    assert.deepEqual(await toast(), { hidden: false, message: 'Backup saved.' });
  }
  console.log('PASS Android, iPhone and both iPad modes share a restorable TXT backup with order, stars and private notes');

  for (const [agent,touches] of [
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)',0],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)',5]
  ]) {
    await resetToast(); await platform(agent,touches); await configure(); await startSave(); await finished();
    assert.deepEqual(await counts(), {shared:0,downloaded:1,checked:0});
    const download = await c.evaluate(`(async()=>({name:backupDownloads[0].name,data:JSON.parse(await backupDownloads[0].blob.text())}))()`);
    assert.match(download.name, /^chase-backup-\d{4}-\d{2}-\d{2}\.txt$/);
    assert.deepEqual(download.data, {format:'chase-cards-backup',version:1,cards:expectedCards});
    assert.equal(await c.evaluate(`document.querySelector('a[download]')`), null);
    assert.deepEqual(await toast(), { hidden: false, message: 'Backup download started.' });
  }
  console.log('PASS desktop and Windows touchscreen browsers retain ordinary downloads');

  await platform(android,5);
  for (const support of ['unsupported','throws','no-can-share','no-share','no-file']) {
    await resetToast(); await configure(support); await startSave(); await finished();
    const count = await counts();
    assert.equal(count.shared, 0, support);
    assert.equal(count.downloaded, 1, support);
    assert.deepEqual(await toast(), { hidden: false, message: 'Backup download started.' }, support);
  }
  await resetToast(); await configure('available','NotAllowedError'); await startSave(); await finished();
  assert.deepEqual(await counts(), {shared:1,downloaded:1,checked:1});
  assert.deepEqual(await toast(), { hidden: false, message: 'Backup download started.' });
  console.log('PASS unsupported files, missing APIs, support errors and failed native sharing fall back to downloading');

  await resetToast();
  await configure('available','AbortError'); await startSave(); await finished();
  assert.deepEqual(await counts(), {shared:1,downloaded:0,checked:1});
  assert.equal(await c.evaluate(`document.querySelector('#toast').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#toast-message').textContent`), '');
  assert.equal(await c.evaluate(`document.querySelector('#restore-backup').disabled`), false);
  console.log('PASS canceling native sharing neither downloads nor reports a successful backup');

  await configure(); await c.evaluate(`holdShare=true`); await startSave();
  await c.wait(`typeof releaseShare==='function'`);
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle').disabled && document.querySelector('#save-backup').disabled && document.querySelector('#restore-backup').disabled`), true);
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle .icon').textContent`), 'progress_activity');
  await c.click('#save-backup');
  assert.equal((await counts()).shared, 1, 'A pending share cannot start a second export');
  await c.evaluate(`releaseShare()`); await finished();
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle .icon').textContent`), 'menu');

  const historyIndex = async () => (await c.send('Page.getNavigationHistory')).currentIndex;
  const baselineIndex = await historyIndex();
  await configure('unsupported');
  await c.evaluate(`(() => {
    const originalList = ChaseDB.list;
    ChaseDB.list = async () => {
      ChaseDB.list = originalList;
      window.backupReadStarted = true;
      await new Promise(resolve => { window.releaseBackupRead = resolve; });
      return originalList();
    };
  })()`);
  await startSave();
  await c.wait(`window.backupReadStarted && !document.querySelector('#menu-dialog').open && !history.state?.chaseSheet`);
  assert.equal(await historyIndex(), baselineIndex);
  await c.evaluate(`new Promise(resolve => {
    let seen = 0;
    const onPop = () => { if (++seen === 2) { window.removeEventListener('popstate', onPop); setTimeout(resolve, 0); } };
    window.addEventListener('popstate', onPop);
    history.forward();
  })`);
  assert.equal(await historyIndex(), baselineIndex, 'Forward during backup bounces back off the unavailable menu entry');
  assert.equal(await c.evaluate(`!document.querySelector('#menu-dialog').open && !history.state?.chaseSheet`), true);
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle').getAttribute('aria-expanded')`), 'false');
  await c.evaluate(`releaseBackupRead()`);
  await finished();
  assert.equal(await historyIndex(), baselineIndex, 'Completing backup leaves no empty Back step in history');
  assert.equal(await c.evaluate(`!history.state?.chaseSheet && !document.querySelector('#menu-dialog').open`), true);
  await c.evaluate(`history.forward()`);
  await c.wait(`document.querySelector('#menu-dialog').open && document.querySelector('#menu-toggle').getAttribute('aria-expanded') === 'true'`);
  await c.click('#menu-close');
  await c.wait(`!document.querySelector('#menu-dialog').open && !history.state?.chaseSheet`);
  assert.equal(await historyIndex(), baselineIndex);
  console.log('PASS Forward during backup keeps the menu closed, leaves no stale history step, and Forward works again once finished');

  await configure('unsupported'); await c.evaluate(`failDownload=true`); await startSave(); await finished();
  assert.equal(await c.evaluate(`document.querySelector('#toast-message').textContent`), "Couldn't save backup.");
  assert.equal(await c.evaluate(`document.querySelector('a[download]')`), null);
  assert.deepEqual(await c.evaluate(`ChaseDB.list().then(items=>items.map(item=>({id:item.card.id,starred:item.starred,note:item.note})))`), expectedCards);
  assert.deepEqual(c.errors, []);
  console.log('PASS backup controls recover after sharing or download failure and saved cards remain intact');
} finally { await c.close(); }
