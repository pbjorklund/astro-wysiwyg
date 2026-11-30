import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import {
  CREATE_COLLECTION_ENTRY_EVENT,
  DEFAULT_PREFERENCES,
  FRONTMATTER_EVENT,
  PAGE_METADATA_EVENT,
  pageMetadataBinding,
  PREFERENCES_EVENT,
  PREFERENCES_KEY,
  readPreferences,
  updatePreferences,
} from '../src/preferences.ts';
import toolbarApp from '../src/toolbar-app.ts';

function installWindow(): Window {
  const window = new Window({ url: 'http://localhost/' });
  Object.assign(globalThis, {
    window,
    document: window.document,
    localStorage: window.localStorage,
    CustomEvent: window.CustomEvent,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
  });
  class ToolbarToggle extends window.HTMLElement {
    input = window.document.createElement('input');
    toggleStyle = '';

    constructor() {
      super();
      this.input.type = 'checkbox';
      this.append(this.input);
    }
  }
  window.customElements.define('astro-dev-toolbar-toggle', ToolbarToggle);
  return window;
}

test('reads defaults, invalid storage, and each partial preference fallback', () => {
  const window = installWindow();
  assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES);
  window.localStorage.setItem(PREFERENCES_KEY, '{invalid');
  assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES);
  window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ enabled: 'yes', autosave: 1, highlights: null }));
  assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES);
  window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ enabled: false, autosave: false, highlights: false }));
  assert.deepEqual(readPreferences(), { enabled: false, autosave: false, highlights: false });
});

test('updates preferences and dispatches changes even when storage fails', () => {
  const window = installWindow();
  let detail: unknown;
  window.document.addEventListener(PREFERENCES_EVENT, (event) => { detail = (event as CustomEvent).detail; });
  assert.deepEqual(updatePreferences({ enabled: false }), { enabled: false, autosave: true, highlights: true });
  assert.deepEqual(detail, { enabled: false, autosave: true, highlights: true });

  const stored = window.localStorage.getItem(PREFERENCES_KEY);
  Object.assign(globalThis, {
    localStorage: {
      getItem: () => stored,
      setItem: () => { throw new Error('unavailable'); },
    },
  });
  assert.deepEqual(updatePreferences({ autosave: false }), { enabled: false, autosave: false, highlights: true });
});

test('toolbar app renders settings, opens authoring actions, and follows placement', () => {
  const window = installWindow();
  const canvas = window.document.createElement('div');
  let placementHandler: ((event: { placement: 'bottom-left' }) => void) | undefined;
  let toggled: (() => void) | undefined;
  toolbarApp.init(canvas as never, {
    onToolbarPlacementUpdated(handler: typeof placementHandler) { placementHandler = handler; },
    onToggled(handler: typeof toggled) { toggled = handler; },
  } as never);

  const toolbarWindow = canvas.querySelector<HTMLElement>('astro-dev-toolbar-window');
  assert.ok(toolbarWindow);
  assert.equal((toolbarWindow as HTMLElement & { placement: string }).placement, 'bottom-center');
  const mark = toolbarWindow.querySelector<SVGElement>('.mark svg');
  assert.equal(mark?.getAttribute('data-icon'), 'file-pen-line');
  assert.equal(mark?.getAttribute('aria-hidden'), 'true');
  assert.equal(toolbarWindow.querySelector('h1')?.textContent, 'Page editor');
  const toggles = [...canvas.querySelectorAll<HTMLElement>('astro-dev-toolbar-toggle')]
    .map((toggle) => (toggle as HTMLElement & { input: HTMLInputElement }).input);
  assert.equal(toggles.length, 3);
  toggles[1].checked = false;
  toggles[1].dispatchEvent(new window.Event('change'));
  assert.equal(readPreferences().autosave, false);

  let frontmatterOpened = false;
  let collectionEntryOpened = false;
  window.document.addEventListener(FRONTMATTER_EVENT, () => { frontmatterOpened = true; });
  window.document.addEventListener(CREATE_COLLECTION_ENTRY_EVENT, () => { collectionEntryOpened = true; });
  canvas.querySelector<HTMLButtonElement>('.frontmatter button')?.click();
  canvas.querySelector<HTMLButtonElement>('.collection-entry button')?.click();
  assert.equal(frontmatterOpened, true);
  assert.equal(collectionEntryOpened, true);
  assert.match(canvas.querySelector('.collection-entry p')?.textContent ?? '', /local content collection/i);

  const metadata = canvas.querySelector<HTMLElement>('.page-metadata')!;
  assert.equal(metadata.hidden, true);
  const marker = window.document.createElement('span');
  marker.setAttribute('data-astro-wysiwyg-page-metadata', '');
  marker.setAttribute('data-astro-wysiwyg-binding', '  ');
  window.document.body.append(marker);
  assert.equal(pageMetadataBinding(), undefined);
  marker.setAttribute('data-astro-wysiwyg-binding', ' page-metadata ');
  toggled?.();
  assert.equal(metadata.hidden, false);
  assert.equal(pageMetadataBinding(), 'page-metadata');
  let metadataOpened = false;
  window.document.addEventListener(PAGE_METADATA_EVENT, () => { metadataOpened = true; });
  metadata.querySelector<HTMLButtonElement>('button')?.click();
  assert.equal(metadataOpened, true);
  marker.remove();
  window.document.dispatchEvent(new window.Event('astro:page-load'));
  assert.equal(metadata.hidden, true);

  placementHandler?.({ placement: 'bottom-left' });
  assert.equal((toolbarWindow as HTMLElement & { placement: string }).placement, 'bottom-left');
});

test('toolbar app uses the current Astro toolbar placement', () => {
  const window = installWindow();
  (window as Window & { __astro_dev_toolbar__?: { placement: string } }).__astro_dev_toolbar__ = {
    placement: 'bottom-right',
  };
  const canvas = window.document.createElement('div');
  toolbarApp.init(canvas as never, { onToolbarPlacementUpdated() {}, onToggled() {} } as never);
  const toolbarWindow = canvas.querySelector<HTMLElement>('astro-dev-toolbar-window');
  assert.equal((toolbarWindow as HTMLElement & { placement: string }).placement, 'bottom-right');
});
