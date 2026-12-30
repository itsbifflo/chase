import { ENGAGEMENT_EVENTS, trackEngagementEvent } from './analytics.js';
import { ChaseBackup } from './backup.js';
import { ChaseCards } from './cards.js';
import { ChaseDB } from './db.js';
import { ChaseShare, ChaseSharedCache } from './share.js';
import { collectionLists, matchesTag } from './tags.js';

// Menu, About, sharing, saved-card refresh, backups, and restore hydration.
export function createTransfers(app) {
  const $ = app.$;

  // State and shared helpers

  let shareSnapshot = [];
  let shareLink = '';
  let shareSession = 0;
  let shareBusySession = 0;
  let menuSession = 0;
  let shareOpeningMenu = -1;
  const shareLinks = new Map();
  let savedRefresh = null;
  let activeRestore = null;
  let pendingHydration = false;
  let restorePendingSync = false;
  let backupBusy = false;
  let backupActivity = '';

  const isShareBusy = () => shareBusySession !== 0 && shareBusySession === shareSession;
  const restoreMenuFocus = () => app.navigation.restoreSheetFocus?.($('menu-toggle'), $('menu-controls'));

  function isMobileDevice() {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  }

  function syncJobStatus() {
    if (backupActivity) app.showJob(backupActivity);
    else if (activeRestore?.showProgress) app.showJob(`Restoring cards… ${activeRestore.completed}/${activeRestore.total}`);
    else if (savedRefresh) app.showJob(`Refreshing cards… ${savedRefresh.completed}/${savedRefresh.total}`);
    else app.clearJob();
  }

  function setBackupActivity(message) {
    backupActivity = message;
    syncJobStatus();
  }

  function hydrating(id) {
    return !!activeRestore?.pendingIds.has(id);
  }

  function updateRefreshControls() {
    const busy = !!savedRefresh || !!activeRestore?.showProgress || backupBusy;
    $('refresh-saved').disabled = $('refresh-confirm').disabled = busy || !app.collection.savedItems.length;
  }

  function cancelActiveJobs() {
    savedRefresh = null;
    activeRestore = null;
    pendingHydration = false;
    restorePendingSync = false;
    syncJobStatus();
    updateRefreshControls();
  }

  function matchingSaved(cards) {
    return cards.map(item => {
      const latest = app.collection.savedItem(item.id);
      return latest && latest.createdAt === item.createdAt ? latest : null;
    }).filter(Boolean);
  }

  async function persistUpdatedCard(item, card, current, onUpdated) {
    let failed = false;
    await app.run(async () => {
      if (!current()) return;
      try {
        const result = await ChaseDB.updateCard(card, item.createdAt);
        if (!current()) return;
        if (result.value) {
          app.collection.updateCardMetadata(item.id, card);
          app.changed(result);
          onUpdated?.(result);
        }
      } catch { failed = true; }
    });
    return !failed;
  }

  async function runRetryBatch({ job, current, processItem, shouldRetry = () => true }) {
    const runBatch = async pending => {
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
        while (index < pending.length && current()) {
          const item = pending[index++];
          await processItem(item);
          if (!current()) return;
          job.completed++;
          syncJobStatus();
        }
      }));
    };
    await runBatch(job.cards);
    if (!current() || !shouldRetry()) return;
    const failed = matchingSaved(job.cards).filter(item => job.failures.has(item.id));
    // Retry failed items once while online before reporting an error.
    if (failed.length && navigator.onLine !== false) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (!current()) return;
      const retry = matchingSaved(job.cards).filter(item => job.failures.has(item.id));
      if (retry.length && navigator.onLine !== false) {
        job.completed = Math.max(0, job.total - retry.length);
        syncJobStatus();
        await runBatch(retry);
      }
    }
  }

  // Main menu

  function setMenuOpen(open) {
    const sheet = $('menu-dialog');
    if (open) {
      if (app.navigation.isPending('sheet')) {
        app.navigation.afterSheetNavigation(() => setMenuOpen(true));
        return;
      }
      if (backupBusy || $('menu-controls').hidden) return;
      if (!sheet.open) { menuSession++; app.navigation.showSheet(sheet); }
    } else {
      app.navigation.closeSheet(sheet);
    }
    $('menu-toggle').setAttribute('aria-expanded', String(sheet.open));
    $('menu-toggle').querySelector('.icon').textContent = backupBusy ? 'progress_activity' : 'menu';
  }

  // Refresh and restore hydration

  async function refreshSavedCards() {
    if (savedRefresh || activeRestore?.showProgress || backupBusy || !app.collection.savedItems.length) return;
    if (activeRestore) { activeRestore = null; syncJobStatus(); }
    const job = {
      generation: app.collection.savedGeneration,
      cards: app.collection.savedItems.slice(),
      failures: new Set(),
      completed: 0,
      total: 0
    };
    const current = () => savedRefresh === job && app.collection.savedGeneration === job.generation;
    savedRefresh = job;
    app.pauseSprites?.();
    updateRefreshControls();
    try {
      await app.finishCardActions();
      if (!current()) return;
      job.cards = app.collection.savedItems.slice();
      job.total = job.cards.length;
      syncJobStatus();
      await runRetryBatch({
        job,
        current,
        async processItem(item) {
          try {
            const card = await app.prepareCard(() => current() ? app.getDetail(item.card, true) : null);
            if (!current()) return;
            const ok = await persistUpdatedCard(item, card, current, result => {
              if (result.item && !result.item.hasImage) app.collection.retryArtwork(result.item);
            });
            if (ok) job.failures.delete(item.id);
            else job.failures.add(item.id);
          } catch { job.failures.add(item.id); }
        }
      });
    } catch {
      for (const item of job.cards) job.failures.add(item.id);
    } finally {
      if (current()) {
        const failures = matchingSaved(job.cards).filter(item => job.failures.has(item.id)).length;
        savedRefresh = null;
        syncJobStatus();
        updateRefreshControls();
        if (failures) app.toast(`Couldn't refresh ${failures} ${failures === 1 ? 'card' : 'cards'}.`, { tone: 'error' });
        else app.toast('All cards refreshed.');
        if (pendingHydration) hydrateIncompleteCards();
        app.syncPokemonCatalog?.();
      }
    }
  }

  async function hydrateCards(items, { showProgress = false, announce = false, offlineOnly = false } = {}) {
    if (!items.length) return;
    if (activeRestore && !showProgress) return;
    const job = {
      generation: app.collection.savedGeneration,
      cards: items.slice(),
      pendingIds: new Set(items.map(item => item.id)),
      failures: new Set(),
      completed: 0,
      total: items.length,
      showProgress
    };
    const current = () => activeRestore === job && app.collection.savedGeneration === job.generation;
    const hydrateOne = async item => {
      let card = item.card;
      if (!ChaseCards.valid(card)) {
        card = offlineOnly
          ? await app.getDetail(card, false)
          : await app.prepareCard(() => current() ? app.getDetail(card, true) : null);
        if (!current()) return;
        if (!ChaseCards.valid(card) || ChaseCards.key(card) !== item.id) throw new Error('Invalid card');
        if (!await persistUpdatedCard(item, card, current)) throw new Error('Storage unavailable');
      }
      const savedEntry = app.collection.savedItem(item.id);
      const latest = savedEntry && savedEntry.createdAt === item.createdAt ? savedEntry : null;
      if (latest && !latest.hasImage && current()) {
        // Artwork is optional; keep the validated card if downloading or saving artwork fails.
        let blob = null;
        try {
          blob = offlineOnly
            ? await ChaseSharedCache.image(card, 'high', { remember: false })
            : await app.prepareCard(() => current() ? ChaseSharedCache.image(card, 'high', { remember: false }) : null);
        } catch {}
        if (blob && current()) {
          await app.run(async () => {
            if (!current()) return;
            try {
              const saved = await ChaseDB.saveImage(item.id, blob, item.createdAt);
              if (saved.value) {
                const readyImages = (app.collection.wantsReadyImage?.(item.id) ?? true)
                  ? new Map([[item.id, URL.createObjectURL(blob)]]) : undefined;
                app.changed(saved, false, readyImages);
              }
            } catch {}
          });
        }
      }
    };
    activeRestore = job;
    app.pauseSprites?.();
    updateRefreshControls();
    syncJobStatus();
    if (!offlineOnly) app.collection.render(app.collection.savedItems);
    try {
      await runRetryBatch({
        job,
        current,
        shouldRetry: () => !offlineOnly,
        async processItem(item) {
          try {
            await hydrateOne(item);
            if (!current()) return;
            job.failures.delete(item.id);
            job.pendingIds.delete(item.id);
          } catch {
            if (!current()) return;
            job.failures.add(item.id);
          }
        }
      });
    } finally {
      if (current()) {
        const currentItems = matchingSaved(job.cards);
        const failures = currentItems.filter(item => job.failures.has(item.id)).length;
        const runPending = pendingHydration || (offlineOnly && navigator.onLine !== false);
        const missingImages = !runPending && navigator.onLine !== false
          ? currentItems.filter(item => ChaseCards.valid(item.card) && !item.hasImage) : [];
        pendingHydration = false;
        activeRestore = null;
        syncJobStatus();
        updateRefreshControls();
        if (failures || offlineOnly) app.collection.render(app.collection.savedItems);
        for (const item of missingImages) app.collection.retryArtwork(item);
        if (announce) {
          if (offlineOnly || !failures) app.toast(`${job.total} ${job.total === 1 ? 'card' : 'cards'} restored.`);
          else app.toast(`Couldn't load ${failures} ${failures === 1 ? 'card' : 'cards'}.`, { tone: 'error' });
        }
        if (runPending) hydrateIncompleteCards();
        if (!backupBusy) {
          restorePendingSync = false;
          app.syncPokemonCatalog?.();
        }
      }
    }
  }

  function hydrateIncompleteCards() {
    if (navigator.onLine === false || !app.collection.collectionLoaded || app.collection.sharedIds !== null) return;
    if (activeRestore || savedRefresh || backupBusy) {
      pendingHydration = true;
      return;
    }
    pendingHydration = false;
    const incomplete = app.collection.savedItems.filter(item => !ChaseCards.valid(item.card));
    const missingImages = app.collection.savedItems.filter(item => ChaseCards.valid(item.card) && !item.hasImage);
    if (incomplete.length) hydrateCards(incomplete);
    for (const item of missingImages) app.collection.retryArtwork(item);
  }

  // Share list

  function resetShareFeedback() {
    shareLink = '';
    $('share-message').hidden = true;
    $('share-link').hidden = true;
  }

  function nativeShareAvailable() {
    if (!isMobileDevice()) return false;
    try { return typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ url: shareLink || location.href })); }
    catch { return false; }
  }

  function updateShareOption(scope, selected, button, messageElement) {
    let message = '';
    if (selected.length) {
      try {
        const { url, count } = ChaseShare.createSnapshot(location.origin, selected.map(item => item.card.id));
        shareLinks.set(scope, url);
        if (count < selected.length) message = `Too many cards. Only the first ${count} will be shared.`;
      } catch (error) { message = error instanceof ChaseShare.Error ? error.message : 'This share link is broken.'; }
    }
    messageElement.textContent = message;
    messageElement.hidden = !message;
    button.disabled = !shareLinks.has(scope) || isShareBusy();
  }

  function updateShareDialog() {
    const starred = shareSnapshot.filter(item => item.starred === true);
    const starredText = String(starred.length);
    if ($('share-starred-count').textContent !== starredText) $('share-starred-count').textContent = starredText;
    const allText = String(shareSnapshot.length);
    if ($('share-all-count').textContent !== allText) $('share-all-count').textContent = allText;
    shareLinks.clear();
    for (const [scope, selected] of [['starred', starred], ['all', shareSnapshot]]) {
      updateShareOption(scope, selected, $(`share-${scope}`), $(`share-${scope}-message`));
    }
    const tags = collectionLists(shareSnapshot).slice(1);
    const options = $('share-tag-options');
    options.hidden = !tags.length;
    app.reconcileKeyedChildren(options, tags, {
      keyOf: ([tag]) => tag,
      childKey: button => button.dataset.tag,
      create: ([tag]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sheet-option';
        button.dataset.tag = tag;
        button.dataset.shareScope = `tag:${tag}`;
        const text = document.createElement('span');
        text.className = 'sheet-option-text';
        const name = document.createElement('span');
        name.className = 'sheet-option-label';
        name.textContent = tag;
        const message = document.createElement('span');
        message.className = 'sheet-option-message';
        text.append(name, message);
        const countOutput = document.createElement('output');
        countOutput.setAttribute('aria-live', 'off');
        button.append(app.createIcon('tag'), text, countOutput);
        return button;
      },
      update: (button, [tag, count]) => {
        const countOutput = button.querySelector('output');
        const formatted = String(count);
        if (countOutput.textContent !== formatted) countOutput.textContent = formatted;
        const selected = shareSnapshot.filter(item => matchesTag(item, tag));
        updateShareOption(`tag:${tag}`, selected, button, button.querySelector('.sheet-option-message'));
      }
    });
    $('share-close').disabled = isShareBusy();
    if (!$('share-dialog').open || $('share-link').hidden || !shareLink || ![...shareLinks.values()].includes(shareLink)) {
      resetShareFeedback();
    }
  }

  function updateShareSnapshot() {
    shareSnapshot = app.collection.savedItems.slice();
    const opening = !$('share-dialog').open;
    if (opening) shareSession++;
    if (opening || !isShareBusy()) updateShareDialog();
  }

  async function shareSelection(scope, trigger) {
    const url = shareLinks.get(scope) || '';
    if (!url || isShareBusy()) return;
    const session = shareSession;
    shareLink = url;
    const returnFocus = $('share-dialog').contains(trigger) ? trigger : null;
    shareBusySession = session;
    let fallbackUrl = '';
    $('share-close').disabled = true;
    for (const button of $('share-dialog').querySelectorAll('.sheet-option')) button.disabled = true;
    $('share-message').hidden = $('share-link').hidden = true;
    try {
      if (nativeShareAvailable()) {
        try {
          await navigator.share({ title: 'Pokémon TCG Wishlist', url });
          trackEngagementEvent(ENGAGEMENT_EVENTS.LIST_SHARED);
          if (session === shareSession && $('share-dialog').open) app.navigation.closeSheet($('share-dialog'));
          return;
        } catch (error) {
          if (error.name === 'AbortError') return;
        }
      }
      if (session !== shareSession || !$('share-dialog').open) return;
      try {
        await navigator.clipboard.writeText(url);
        trackEngagementEvent(ENGAGEMENT_EVENTS.LIST_SHARED);
        if (session === shareSession && $('share-dialog').open) app.navigation.closeSheet($('share-dialog'));
        app.toast('Link copied to clipboard.');
      } catch {
        if (session !== shareSession || !$('share-dialog').open) return;
        fallbackUrl = url;
      }
    } finally {
      if (shareBusySession === session) shareBusySession = 0;
      if (session === shareSession && $('share-dialog').open) {
        updateShareDialog();
        if (fallbackUrl) {
          const manualUrl = shareLinks.get(scope) || fallbackUrl;
          shareLink = manualUrl;
          $('share-link').value = manualUrl;
          $('share-link').hidden = false;
          $('share-message').textContent = "Couldn't copy link. Copy it manually below.";
          $('share-message').hidden = false;
          $('share-link').focus();
          $('share-link').select();
        } else if ($('share-link').hidden && returnFocus &&
            $('share-dialog').contains(returnFocus) && !returnFocus.hidden && !returnFocus.disabled) {
          if (app.focusElement) app.focusElement(returnFocus);
          else returnFocus.focus({ preventScroll: true });
        }
      } else if (!$('share-dialog').open) {
        $('share-close').disabled = false;
      }
    }
  }

  // Backup and restore

  function closeOtherDialogs(exclude = null) {
    if (typeof document === 'undefined') return;
    for (const dialog of document.querySelectorAll('dialog[open]')) {
      if (dialog === exclude) continue;
      if (dialog.id === 'menu-dialog') setMenuOpen(false);
      else app.navigation.closeSheet(dialog);
    }
  }

  async function withBackup(work, failure) {
    if (backupBusy) return;
    backupBusy = true;
    updateRefreshControls();
    app.viewer.showAction();
    closeOtherDialogs();
    setMenuOpen(false);
    $('menu-toggle').disabled = true;
    $('menu-toggle').classList.add('is-busy');
    $('save-backup').disabled = true;
    $('restore-backup').disabled = true;
    try { await work(); }
    catch (error) { app.toast(error instanceof ChaseBackup.Error ? error.message : failure, { tone: 'error' }); }
    finally {
      backupBusy = false;
      setBackupActivity('');
      updateRefreshControls();
      app.viewer.showAction();
      $('menu-toggle').disabled = false;
      $('menu-toggle').classList.remove('is-busy');
      setMenuOpen(false);
      $('save-backup').disabled = !app.collection.savedItems.length;
      $('restore-backup').disabled = false;
      restoreMenuFocus();
      if (pendingHydration) hydrateIncompleteCards();
      if (restorePendingSync && !activeRestore) {
        restorePendingSync = false;
        app.syncPokemonCatalog?.();
      }
    }
  }

  async function saveBackupFile(backup, fileName) {
    if (isMobileDevice() && typeof File === 'function' &&
        typeof navigator.canShare === 'function' && typeof navigator.share === 'function') {
      const file = new File([backup], fileName, { type: 'text/plain' });
      let canShareFile = false;
      try { canShareFile = navigator.canShare({ files: [file] }); }
      catch {}
      if (canShareFile) {
        try {
          await navigator.share({ files: [file] });
          return 'shared';
        } catch (error) {
          if (error?.name === 'AbortError') return '';
        }
      }
    }

    const url = URL.createObjectURL(backup);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    try { link.click(); }
    finally {
      link.remove();
      // Delay revocation because downloads can start asynchronously in installed apps.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    return 'downloaded';
  }

  async function confirmRestore(records, forceConfirm = false) {
    await app.finishCardActions();
    if (!forceConfirm && !(await ChaseDB.list()).length) return 'empty';
    const dialog = $('restore-dialog');
    $('restore-explanation').textContent = records.length
      ? `Replace your current list with ${records.length} ${records.length === 1 ? 'card' : 'cards'} from the backup? This can't be undone.`
      : "The backup is empty. Replace your current list anyway? This can't be undone.";
    dialog.returnValue = '';
    const waitForNavigation = app.navigation.afterNavigation || app.navigation.afterSheetNavigation;
    return new Promise(resolve => {
      let settled = false;
      const finish = value => { if (!settled) { settled = true; resolve(value); } };
      const openDialog = () => {
        if (app.navigation.isNavigating()) {
          waitForNavigation(openDialog);
          return;
        }
        closeOtherDialogs(dialog);
        if (app.navigation.isNavigating()) {
          waitForNavigation(openDialog);
          return;
        }
        const onClose = () => app.navigation.afterSheetNavigation(() => finish(dialog.returnValue === 'restore' ? 'confirmed' : 'canceled'));
        dialog.addEventListener('close', onClose, { once: true });
        app.navigation.showSheet(dialog);
        if (!dialog.open) {
          dialog.removeEventListener?.('close', onClose);
          finish('canceled');
        }
      };
      openDialog();
    });
  }

  // Event bindings

  $('menu-toggle').addEventListener('click', () => {
    const opening = !$('menu-dialog').open;
    if (opening) {
      if (app.focusElement) app.focusElement($('menu-toggle'));
      else $('menu-toggle').focus({ preventScroll: true });
    }
    setMenuOpen(opening);
  });
  $('menu-close').addEventListener('click', () => setMenuOpen(false));
  app.navigation.bindSheetDismissal($('menu-dialog'), () => setMenuOpen(false));
  $('menu-dialog').addEventListener('close', () => {
    if ($('menu-dialog').open) return;
    menuSession++;
    $('menu-toggle').setAttribute('aria-expanded', 'false');
    restoreMenuFocus();
  });

  $('about-chase').addEventListener('click', () => {
    app.navigation.showSheet($('about-dialog'));
    setMenuOpen(false);
  });
  $('about-close').addEventListener('click', () => app.navigation.closeSheet($('about-dialog')));
  app.navigation.bindSheetDismissal($('about-dialog'), () => app.navigation.closeSheet($('about-dialog')));
  $('about-dialog').addEventListener('close', () => { if (!$('about-dialog').open) restoreMenuFocus(); });

  $('refresh-saved').addEventListener('click', () => {
    if ($('refresh-saved').disabled) return;
    app.navigation.showSheet($('refresh-dialog'));
    setMenuOpen(false);
  });
  $('refresh-confirm').addEventListener('click', () => {
    if ($('refresh-confirm').disabled) return;
    app.navigation.closeSheet($('refresh-dialog'), '', () => refreshSavedCards());
  });
  for (const id of ['refresh-cancel', 'refresh-close']) $(id).addEventListener('click', () => app.navigation.closeSheet($('refresh-dialog')));
  app.navigation.bindSheetDismissal($('refresh-dialog'), () => app.navigation.closeSheet($('refresh-dialog')));
  $('refresh-dialog').addEventListener('close', () => { if (!$('refresh-dialog').open) restoreMenuFocus(); });

  $('share-list').addEventListener('click', async () => {
    if (backupBusy || shareOpeningMenu === menuSession || app.collection.sharedIds !== null || !app.collection.savedItems.length) return;
    const openingMenu = menuSession;
    shareOpeningMenu = openingMenu;
    try {
      await app.finishCardActions();
      const snapshot = await ChaseDB.list();
      if (openingMenu !== menuSession || app.collection.sharedIds !== null || !$('menu-dialog').open) return;
      shareSnapshot = snapshot;
      if (!shareSnapshot.length) { app.collection.render(shareSnapshot); return; }
      if (!$('share-dialog').open) shareSession++;
      updateShareDialog();
      // Keep the menu backdrop until sharing is ready, then swap without a paint gap.
      if (!$('share-dialog').open) app.navigation.showSheet($('share-dialog'));
      setMenuOpen(false);
    } catch {
      if (openingMenu !== menuSession) return;
      setMenuOpen(false);
      app.toast("Couldn't open sharing.", { tone: 'error' });
    } finally {
      if (shareOpeningMenu === openingMenu) shareOpeningMenu = -1;
    }
  });
  $('share-close').addEventListener('click', () => { if (!isShareBusy()) app.navigation.closeSheet($('share-dialog')); });
  app.navigation.bindSheetDismissal($('share-dialog'), () => app.navigation.closeSheet($('share-dialog')), () => !isShareBusy());
  $('share-dialog').addEventListener('close', () => {
    if ($('share-dialog').open) return;
    shareSession++;
    resetShareFeedback();
    restoreMenuFocus();
  });
  $('share-link').addEventListener('click', () => $('share-link').select());
  for (const scope of ['starred', 'all']) $(`share-${scope}`).addEventListener('click', event => shareSelection(scope, event.currentTarget));
  $('share-tag-options').addEventListener('click', event => {
    const button = event.target.closest('button[data-share-scope]');
    if (button && !button.disabled) shareSelection(button.dataset.shareScope, button);
  });
  $('shared-home').addEventListener('click', () => {
    app.navigation.pushHome();
    app.collection.syncSharedView();
  });
  window.addEventListener('hashchange', app.collection.syncSharedView);

  $('save-backup').addEventListener('click', () => withBackup(async () => {
    setBackupActivity('Preparing backup…');
    // Flush queued edits before reading the backup snapshot.
    await app.finishCardActions();
    const saved = await ChaseDB.list();
    if (!saved.length) { app.collection.render(saved); return; }
    const backup = await ChaseBackup.create(saved);
    setBackupActivity('');
    const now = new Date();
    const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    const outcome = await saveBackupFile(backup, `chase-backup-${date}.txt`);
    if (!outcome) return;
    app.toast(outcome === 'shared' ? 'Backup saved.' : 'Backup download started.');
  }, "Couldn't save backup."));

  $('restore-backup').addEventListener('click', () => {
    if (backupBusy) return;
    setMenuOpen(false);
    // The native file picker is not a transfer and emits no reliable cancel
    // event; hold busy only while reading or restoring a selected file.
    $('backup-file').value = '';
    try { $('backup-file').click(); }
    catch {
      app.toast("Couldn't restore from backup.", { tone: 'error' });
    }
  });
  $('restore-confirm').addEventListener('click', () => app.navigation.closeSheet($('restore-dialog'), 'restore'));
  for (const id of ['restore-cancel', 'restore-close']) $(id).addEventListener('click', () => app.navigation.closeSheet($('restore-dialog'), 'cancel'));
  app.navigation.bindSheetDismissal($('restore-dialog'), () => app.navigation.closeSheet($('restore-dialog'), 'cancel'));
  $('restore-dialog').addEventListener('close', () => { if (!$('restore-dialog').open) restoreMenuFocus(); });

  $('backup-file').addEventListener('change', () => {
    const file = $('backup-file').files[0];
    $('backup-file').value = '';
    if (!file) return;
    withBackup(async () => {
      setBackupActivity('Checking backup…');
      const records = await ChaseBackup.read(file);
      setBackupActivity('');
      let decision = await confirmRestore(records);
      if (decision === 'canceled') return;
      await app.finishCardActions();
      let result = await ChaseDB.restoreBackup(records, { requireEmpty: decision === 'empty' });
      if (result.value === false) {
        decision = await confirmRestore(records, true);
        if (decision !== 'confirmed') return;
        await app.finishCardActions();
        result = await ChaseDB.restoreBackup(records);
      }
      app.changed(result, true);
      if (!result.items.length) {
        app.pauseSprites?.();
        app.toast('0 cards restored.');
        return;
      }
      navigator.storage?.persist?.().catch(() => {});
      restorePendingSync = true;
      hydrateCards(result.items, {
        showProgress: navigator.onLine !== false,
        announce: true,
        offlineOnly: navigator.onLine === false
      });
    }, "Couldn't restore from backup.");
  });

  return {
    updateShareSnapshot,
    cancelActiveJobs,
    hydrating,
    hydrateIncompleteCards,
    get refreshing() { return !!savedRefresh; },
    get restoring() { return !!activeRestore?.showProgress; },
    get hydratingAny() { return !!activeRestore; },
    get backupBusy() { return backupBusy; },
    setMenuOpen,
    updateRefreshControls,
    isMobileDevice
  };
}
