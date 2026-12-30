import { ENGAGEMENT_EVENTS, trackEngagementEvent } from './analytics.js';
import { ChaseDB } from './db.js';
import { collectionLists, noteTags } from './tags.js';

// Card-note drafts, tags, persistence, and keyboard viewport handling.
export function createNoteEditor(app, host) {
  const $ = app.$;
  const viewer = $('viewer');
  const sheetLayer = $('viewer-sheet-layer');
  const noteSheet = $('card-note-sheet');
  const noteToggle = $('card-note-toggle');
  const noteClose = $('card-note-close');
  const noteForm = $('card-note-form');
  const noteField = $('card-note');
  const noteTagsRow = $('card-note-tags');
  const noteError = $('card-note-error');
  const noteSave = $('card-note-save');
  const noteCancel = $('card-note-cancel');
  const keyboardViewport = window.visualViewport;
  let noteEditor = null;
  let noteViewport = null;
  let noteTagDrag = null;

  // Draft and tag controls

  function currentNoteItem() {
    return app.collection.savedItem(host.currentId);
  }

  function noteValue() {
    const value = noteField.value;
    return value.trim() ? value : '';
  }

  function noteWithTag(tag) {
    const value = noteField.value;
    return value + (value && !/\s$/u.test(value) ? ' ' : '') + `#${tag} `;
  }

  function updateNoteTags() {
    const tags = noteEditor ? collectionLists(app.collection.savedItems).slice(1).filter(([tag]) => tag !== 'untagged') : [];
    const revealing = noteTagsRow.hidden && tags.length > 0;
    noteTagsRow.hidden = tags.length === 0;
    const present = noteTags(noteField.value);
    app.reconcileKeyedChildren(noteTagsRow, tags, {
      keyOf: ([tag]) => tag,
      childKey: button => button.dataset.tag,
      create: ([tag]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.tag = tag;
        button.textContent = `#${tag}`;
        return button;
      },
      update: (button, [tag]) => {
        const selected = present.has(tag);
        const tooLong = noteWithTag(tag).length > noteField.maxLength;
        button.setAttribute('aria-pressed', String(selected));
        button.setAttribute('aria-label', selected ? `#${tag}, already in note`
          : tooLong ? `#${tag}, exceeds note limit` : `Add #${tag}`);
        button.disabled = selected || tooLong || noteField.disabled || noteToggle.disabled;
      }
    });
    if (revealing) noteTagsRow.scrollLeft = 0;
  }

  function updateNoteControls() {
    const saved = currentNoteItem();
    const busy = app.transfers.backupBusy || app.cardActions.has(host.currentId);
    noteToggle.classList.toggle('has-note', !!saved?.note);
    noteToggle.setAttribute('aria-label', saved?.note ? 'Edit card note' : 'Add card note');
    noteToggle.hidden = !saved;
    noteToggle.disabled = busy;
    noteForm.hidden = !noteEditor;
    noteField.disabled = !!noteEditor?.saving;
    noteClose.disabled = !!noteEditor?.saving;
    noteCancel.disabled = !!noteEditor?.saving;
    noteSave.disabled = !noteEditor || noteEditor.saving || busy ||
      noteValue() === noteEditor.original || noteField.value.length > noteField.maxLength;
    updateNoteTags();
  }

  function resetNoteEditor() {
    noteEditor = null;
    noteTagDrag = null;
    noteForm.hidden = true;
    noteField.value = '';
    noteField.disabled = false;
    noteClose.disabled = false;
    noteCancel.disabled = false;
    noteTagsRow.replaceChildren();
    noteTagsRow.hidden = true;
    noteTagsRow.classList.remove('is-dragging');
    noteError.hidden = true;
  }

  function prepareNoteEditor() {
    const saved = currentNoteItem();
    if (!saved) return false;
    if (!noteEditor) {
      noteEditor = { id: host.currentId, original: saved.note || '', createdAt: saved.createdAt, saving: false };
      noteField.value = noteEditor.original;
      noteError.hidden = true;
    }
    return true;
  }

  async function saveNote() {
    if (!noteEditor || noteSave.disabled) return;
    const editor = noteEditor;
    const note = noteValue();
    const returnFocus = noteSheet.contains(document.activeElement) ? document.activeElement : null;
    let saved = false;
    await app.cardOperation(editor.id, 'note', () => {
      editor.saving = true;
      updateNoteControls();
      return app.run(async () => {
        try {
          const result = await ChaseDB.setNote(editor.id, note, editor.createdAt);
          if (result.value) trackEngagementEvent(ENGAGEMENT_EVENTS.NOTE_ADDED);
          app.changed(result);
          saved = true;
        } catch {
          if (noteEditor === editor) {
            noteError.textContent = "Couldn't save note. Try again.";
            noteError.hidden = false;
          } else {
            app.toast("Couldn't save changes.", { tone: 'error' });
          }
        } finally { editor.saving = false; }
      });
    });
    if (noteEditor === editor) {
      if (saved) host.close();
      else {
        updateNoteControls();
        const target = returnFocus && !returnFocus.hidden && !returnFocus.disabled ? returnFocus : noteField;
        if (!noteSheet.hidden && !target.disabled) app.focusElement(target);
      }
    }
  }

  // Keyboard viewport hold and sheet layout

  function holdNoteViewport() {
    app.releaseResumeViewport();
    if (noteViewport) {
      clearTimeout(noteViewport.timer);
      noteViewport.timer = 0;
      return;
    }
    noteViewport = { width: innerWidth, height: viewer.clientHeight, pageHeight: $('main').clientHeight, baseHeight: viewer.clientHeight, timer: 0 };
    document.body.classList.add('note-viewport-locked');
    document.body.style.setProperty('--note-viewer-height', `${noteViewport.height}px`);
    document.body.style.setProperty('--note-page-height', `${noteViewport.pageHeight}px`);
  }

  function releaseNoteViewport() {
    if (!noteViewport) return;
    clearTimeout(noteViewport.timer);
    noteViewport = null;
    document.body.classList.remove('note-viewport-locked');
    for (const property of ['--note-viewer-height', '--note-page-height', '--note-viewport-top']) document.body.style.removeProperty(property);
    if (host.currentId) host.fitImage();
    if (!sheetLayer.hidden) fitViewerSheets();
  }

  function fitViewerSheets() {
    if ((!noteViewport && sheetLayer.hidden) || app.resumeViewportHeld) return;
    const zoomed = (keyboardViewport?.scale || 1) > 1.01;
    const height = keyboardViewport?.height
      ? (zoomed ? Math.min(innerHeight, Math.round(keyboardViewport.height * keyboardViewport.scale)) : keyboardViewport.height)
      : innerHeight;
    const top = !zoomed && keyboardViewport ? Math.max(0, keyboardViewport.offsetTop) : 0;
    if (noteViewport) {
      const noteOpen = !noteSheet.hidden;
      const desktop = !app.hasTouchPointer();
      // Orientation changes, desktop resizes, and taller viewports update the held viewer while open.
      if (innerWidth !== noteViewport.width || (noteOpen && (innerHeight > noteViewport.height || (desktop && innerHeight !== noteViewport.height)))) {
        clearTimeout(noteViewport.timer);
        const baseHeight = innerWidth !== noteViewport.width || desktop ? innerHeight : noteViewport.baseHeight;
        noteViewport = { width: innerWidth, height: innerHeight, pageHeight: innerHeight, baseHeight, timer: 0 };
        document.body.style.setProperty('--note-viewer-height', `${noteViewport.height}px`);
        document.body.style.setProperty('--note-page-height', `${noteViewport.pageHeight}px`);
        if (host.currentId) host.fitImage();
      }
      if (noteOpen) {
        clearTimeout(noteViewport.timer);
        noteViewport.timer = 0;
      }
      // Keep the hold after Save, Cancel, or Back until both viewports recover or settle.
      if (!noteOpen && height >= noteViewport.baseHeight - 80 && innerHeight >= noteViewport.baseHeight - 1 && top < 1) {
        releaseNoteViewport();
        return;
      }
      document.body.style.setProperty('--note-viewport-top', `${top}px`);
      if (!noteOpen) {
        clearTimeout(noteViewport.timer);
        noteViewport.timer = setTimeout(releaseNoteViewport, 600);
      }
    }
    if (sheetLayer.hidden) return;
    // The held viewer follows viewport panning, so only its lost visible height
    // belongs in the sheet bottom inset.
    const offset = noteViewport ? Math.max(0, noteViewport.height - height)
      : Math.max(0, innerHeight - height - top);
    for (const id of ['card-info-sheet', 'card-note-sheet']) {
      $(id).style.setProperty('--viewer-sheet-viewport-height', `${height}px`);
      $(id).style.setProperty('--viewer-sheet-keyboard-offset', `${offset}px`);
    }
  }

  // Event bindings

  keyboardViewport?.addEventListener('resize', fitViewerSheets);
  keyboardViewport?.addEventListener('scroll', fitViewerSheets);

  noteToggle.addEventListener('click', () => {
    if (!host.currentId || noteToggle.disabled || app.navigation.isNavigating() || !currentNoteItem()) return;
    if (!sheetLayer.hidden) return;
    app.navigation.pushViewerSheet('note');
    host.setVisible(true);
  });
  noteField.addEventListener('input', () => { noteError.hidden = true; updateNoteControls(); });
  noteField.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || app.isComposing(event) || app.transfers.isMobileDevice()) return;
    event.preventDefault();
    if (!event.repeat && !noteSave.disabled) noteForm.requestSubmit(noteSave);
  });
  noteCancel.addEventListener('click', host.close);
  noteForm.addEventListener('submit', event => {
    event.preventDefault();
    saveNote();
  });

  // Keep the textarea focused without blocking native touch scrolling.
  noteTagsRow.addEventListener('pointerdown', event => {
    noteTagDrag = null;
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    if (event.pointerType === 'mouse') {
      noteTagDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: noteTagsRow.scrollLeft, moved: false };
    }
  });
  document.addEventListener('pointermove', event => {
    if (noteTagDrag?.id !== event.pointerId || noteTagDrag.ended) return;
    const dx = event.clientX - noteTagDrag.x;
    if (!noteTagDrag.moved && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(event.clientY - noteTagDrag.y)) {
      noteTagDrag.moved = true;
      noteTagsRow.setPointerCapture(event.pointerId);
      noteTagsRow.classList.add('is-dragging');
    }
    if (noteTagDrag.moved) noteTagsRow.scrollLeft = noteTagDrag.left - dx;
  });
  document.addEventListener('pointerup', event => {
    if (noteTagDrag?.id !== event.pointerId) return;
    noteTagDrag.ended = true;
    noteTagsRow.classList.remove('is-dragging');
  });
  document.addEventListener('pointercancel', event => {
    if (noteTagDrag?.id !== event.pointerId) return;
    noteTagDrag = null;
    noteTagsRow.classList.remove('is-dragging');
  });
  noteTagsRow.addEventListener('click', event => {
    const button = event.target.closest('button[data-tag]');
    if (!button || button.disabled || !noteEditor || (event.detail > 0 && (noteTagDrag?.moved || host.pointerMoved()))) return;
    const value = noteWithTag(button.dataset.tag);
    if (noteTags(noteField.value).has(button.dataset.tag) || value.length > noteField.maxLength) return;
    noteField.value = value;
    noteField.focus({ preventScroll: true });
    noteField.setSelectionRange(value.length, value.length);
    noteField.scrollTop = noteField.scrollHeight;
    noteError.hidden = true;
    updateNoteControls();
  });

  return {
    updateControls: updateNoteControls,
    reset: resetNoteEditor,
    prepare: prepareNoteEditor,
    holdViewport: holdNoteViewport,
    fit: fitViewerSheets,
    currentItem: currentNoteItem,
    get editor() { return noteEditor; },
    get viewportHeld() { return !!noteViewport; }
  };
}
