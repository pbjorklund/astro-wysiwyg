# Astro WYSIWYG

Edit Astro pages in the browser and save changes directly to `.astro`, `.md`, and `.mdx` files. `WYSIWYG` means "what you see is what you get": click rendered content, change it in place, and keep working without switching to a source editor.

[![Watch Astro WYSIWYG edit rendered content and save it to Markdown](https://raw.githubusercontent.com/pbjorklund/astro-wysiwyg/main/.github/assets/astro-wysiwyg-demo.gif)](https://github.com/pbjorklund/astro-wysiwyg/blob/main/.github/assets/astro-wysiwyg-demo.mp4)

## Quick start

Add the integration to an existing Astro project:

```sh
npx astro add astro-wysiwyg
```

Start the development server:

```sh
npm run dev
```

1. Open your local Astro site.
2. Click any outlined text to start editing.
3. Change the content and formatting in place. Changes save to the source file automatically.

Open **Page editor** in Astro's development toolbar to turn editing, autosave, or editable outlines on and off, edit supported frontmatter fields, or create an entry in a writable local content collection. The in-page toolbar groups formatting by task, keeps common actions in reach, and uses named **Text style**, **Insert**, and **Replace block** menus. The content picker can add a paragraph, heading, bulleted or numbered list, blockquote, code block, divider, image, video, or iframe. Select a supported static block to replace its type without re-entering text. The editor confirms changes that remove formatting, list structure, quoted or code semantics, or content, and **Undo** restores the prior source-backed block. Media replacement preserves compatible source markup, while iframe editing requires a validated preview before saving. The toolbar wraps at narrow widths and supports arrow-key navigation from `Alt+F10`. The **Save** button presses down while a write is in progress, then turns into a clear **Saved** confirmation. Saving keeps the active block, selection, scroll position, and toolbar in place, while external source changes still reload normally. Article body blocks remain editable in place. Clicking a rendered title, description, tag, or other value that matches the current content file opens the frontmatter editor at that field. Other dynamic content shows one compact, dismissible notice without moving the page. Inline text links inside unresolved Astro blocks still navigate. To edit a supported block around an inline link, start editing from its surrounding text or with the keyboard.

The **Page editor** panel scrolls on short screens and wraps its action rows on narrow screens so the last actions stay reachable.

## Explore and develop

The maintained [`demo/`](demo/) site shows Astro, Markdown, MDX, formatting, links, context-aware static content types, local content collection creation, images, native video, safe iframes, frontmatter, navigation, interactive-content guards, and recovery behavior.

To run it against the current package source:

```sh
npm ci
npm run dev
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the demo routes, isolated Playwright workflow, production check, and feature-fixture conventions.

## Manual setup

Install the package:

```sh
npm install --save-dev astro-wysiwyg
```

Add it to `astro.config.mjs`:

```js
import { defineConfig } from 'astro/config';
import wysiwyg from 'astro-wysiwyg';

export default defineConfig({
  integrations: [wysiwyg()],
});
```

## Configuration

```js
wysiwyg({
  saveDelay: 800,
  endpoint: '/_astro-wysiwyg/save',
  imageDirectory: 'assets',
  videoDirectory: 'assets',
  iframeOrigins: ['self', 'https://www.youtube-nocookie.com'],
});
```

| Option | Default | Description |
| --- | --- | --- |
| `saveDelay` | `500` | Delay before autosaving, in milliseconds. |
| `endpoint` | `/_astro-wysiwyg/save` | Origin-relative development endpoint for edits and uploads. Do not prepend Astro's `base` path. |
| `imageDirectory` | `assets` | Relative directory under Astro's configured `publicDir` for uploaded images. |
| `videoDirectory` | `assets` | Relative directory under Astro's configured `publicDir` for uploaded videos. |
| `iframeOrigins` | `['self']` | Approved iframe sources. Use `self` for root-relative local paths and exact HTTPS origins for external providers. Wildcards are rejected. |
| `contentBindings` | `{}` | Explicit mappings from rendered elements to editable strings in project JSON files. |
| `htmlSources` | `[]` | Project-relative paths to trusted local HTML files that can be edited. |

## Bind generated content to source data

For copy that comes from component props or localized data, register the original JSON fields in `astro.config.mjs`:

```js
wysiwyg({
  contentBindings: {
    'hero-link': {
      file: 'src/data/home.json',
      fields: [
        { label: 'Link text', path: ['hero', 'label'], kind: 'text' },
        { label: 'Destination', path: ['hero', 'href'], kind: 'link' },
      ],
    },
  },
});
```

Render the values from that file and attach the binding ID in development:

```astro
<a href={data.hero.href} data-astro-wysiwyg-binding={import.meta.env.DEV ? 'hero-link' : undefined}>
  {data.hero.label}
</a>
```

Click the bound element or focus it and press Enter to open its fields. Use numeric path segments for array indexes. Register `media` fields for image or video references, and `text` fields for copy and alt text. Link references accept relative paths, HTTP(S), `mailto:`, and `tel:`; media references accept relative paths and HTTPS. Use `route-path` when a component appends subpaths or fragments to a root-relative route such as `/policy/upcoming/`. It requires a trailing slash and rejects queries, fragments, and external URLs. For data-backed iframes, use `iframe-url` and `iframe-title`. Bound iframe URLs must use an exact HTTPS origin in `iframeOrigins`; same-origin URLs are not allowed because the binding cannot check the frame's sandbox. Click **Edit iframe** to open the bound fields. Use the dedicated iframe editor for supported source-markup embeds. The source file must be valid JSON inside Astro's configured `srcDir`, and each field must point to one existing string. Saves reject conflicting edits and leave unrelated JSON untouched. To enforce a rule across fields, add a server-side `validate(document)` to the binding. It receives the proposed JSON document after all field edits. Return a message to reject the entire save or return nothing to accept it. Bindings do not change component layout or behavior. To keep a navigation toggle or another behavior-only control out of the editor, apply `data-astro-wysiwyg-ignore={import.meta.env.DEV ? '' : undefined}` to the control or its container. See the complete example at [`demo/src/pages/bound-content.astro`](demo/src/pages/bound-content.astro).

Bound `text` fields use full-width text areas that grow as copy wraps, then scroll once they reach their height limit. In browsers without CSS `field-sizing` support, resize the text area manually. URL and media reference fields keep their compact inputs.

### Add development-only edit controls

Use `EditControl` when the public element needs to keep its normal behavior, such as a form submit button. The component renders nothing in a production build. In development it supplies the badge and keyboard focus style, and appears only while editing is enabled.

```astro
---
import EditControl from 'astro-wysiwyg/EditControl.astro';
---
<EditControl label="Edit submit label" binding="inquiry-submit" />

<EditControl label="Edit legacy redirects">
  <EditControl label="Edit /old-route/" binding="old-route-redirect" />
</EditControl>
```

Pass a registered binding ID to render a button. Omit `binding` to render a disclosure for related controls. Keep the public form, links, and other visitor controls separate. Remove any site CSS for styling or hiding the old editor-only buttons after migrating them.

### Put page metadata in the Astro toolbar

To expose a registered metadata binding under **Page editor > Edit page metadata**, give the page one development-only marker. Its binding should point to the same source as the page title, description, or sharing fields.

```astro
{import.meta.env.DEV && (
  <span hidden data-astro-wysiwyg-page-metadata data-astro-wysiwyg-binding="page-metadata"></span>
)}
```

The marker adds no on-page button. Pages without a marker don't show this action.

### Bind article frontmatter

Use `data-astro-wysiwyg-frontmatter` to name the Markdown or MDX fields that supply an element, including generated breadcrumbs and cover images. Pass comma-separated field names to open only those fields. The editor uses the current Markdown body as context unless you supply a source path relative to the project root, such as an Astro collection entry's `filePath`:

```astro
<img
  src={entry.data.image}
  alt={entry.data.imageAlt}
  data-astro-wysiwyg-frontmatter={import.meta.env.DEV ? 'image, imageAlt' : undefined}
  data-astro-wysiwyg-frontmatter-file={import.meta.env.DEV ? entry.filePath : undefined}
/>
```

The fields must already exist in a supported format. Changes write back to the original content file, not the layout. If the image's alt text comes from `title`, bind `image, title` instead.

## Edit trusted HTML source files

If an Astro component already renders a trusted local HTML fragment, list its project-relative `.html` path in `htmlSources`. Import the file with `?raw` so Vite can reload it after a save. In development, pass the original string and the same path to `annotateHtmlSource(html, file)` before rendering it with `set:html`. Render the unmodified string in production. See [`demo/src/pages/trusted-html.astro`](demo/src/pages/trusted-html.astro).

The fields dialog edits text and references in the original file without serializing the surrounding HTML. The integration only writes registered files under `srcDir`, and the annotation helper does not sanitize HTML. Use it only for trusted project files, never for request input or remote HTML.

## Supported content

Astro WYSIWYG supports static paragraphs, headings, bulleted and numbered lists, blockquotes, fenced code blocks, dividers, common inline formatting, links, raster image uploads, and supported frontmatter values. Markdown and MDX article bodies use the same in-place editor. Editing prose around a supported inline image keeps its original source markup; use the image editor to change the image itself. Clicking a source-backed inline Markdown link places the caret in that link. When only its destination changes, the editor keeps the surrounding Markdown's line breaks, images, and formatting. For a reference link such as `[Guide][help]`, the fields dialog edits its label and the shared definition; changing that destination updates every link that uses it. Editing adjacent prose keeps the reference syntax and inline HTML comments intact. Inline MDX components stay intact during prose edits; editable values inside the component can use explicit content bindings. You can edit prose around Markdown footnote references and edit the footnote copy or links; the source reference labels and generated return links are preserved. Rendered metadata opens the frontmatter dialog when its text maps uniquely to a scalar field or an item in a string list. The same explicit content registry drives context filtering, default values, source serialization, replacement compatibility, toolbar metadata, and the image, video, and iframe dialog registrations.

Use **Insert** after any source-backed block to add a valid type for that Astro, Markdown, or MDX context. Use **Replace block** on a recognized static block to keep its text while changing its type. Paragraphs and headings convert directly. Changes that flatten inline formatting, list structure, blockquotes, code blocks, multiline headings, or all content require confirmation. **Undo** removes a new insertion or restores the prior type, heading level, structure, and safe inline formatting through another conflict-checked source write. Dynamic expressions, components, ambiguous nested structures, and unsupported source forms remain read-only.

Use **Page editor > Create entry** to create a Markdown or MDX file in a recognized local `glob()` content collection. The editor reads literal `base` and `pattern` settings plus a static `z.object()` schema from `src/content.config.*`. It supports required and optional string, number, boolean, coerced date, and string-array fields. Required unsupported field types, dynamic schemas, custom loaders, remote loaders, and collection roots outside `src/content` are listed with the reason they cannot be created.

The create form requires a lowercase hyphenated slug, validates every supported schema field, and adds a bounded starter body. It follows the collection's existing flat-file or `slug/index` style and preferred `.md` or `.mdx` extension. Creation never replaces an existing Markdown or MDX entry. After creation, the dialog links to a route only when a non-prerendered collection route can accept the new slug immediately. Static `getStaticPaths()` routes receive the exact file, restart step, and suggested URL instead.

Uploaded images are limited to 5 MB, saved under `public/assets` by default, and inserted as native Astro or Markdown syntax with required alt text. Select an inserted image block and use **Delete** to remove its source reference; the uploaded asset remains available for reuse.

Image replacement supports one recognized image in a source-backed block:

- Markdown and MDX image syntax can use an existing public URL path or a relative image under `src`.
- Astro `<img>` elements with a static public `src` can use another public asset.
- Astro `<img>` elements using a dedicated default import such as `src={photo.src}` can switch to another relative source asset while keeping the import name. Shared imports remain read-only.

The image replacement picker keeps compatible markup and changes only the image reference and alt text. It does not handle remote URLs, SVG files, generated expressions, ambiguous blocks with several images, or framework image components.

To follow a link without turning editing off, Ctrl-click it (Command-click on Mac). The link opens in another tab, leaving the editor and any unsaved text in the original tab.

For links written directly in an `.astro` template with a quoted `href`, click a standalone link to edit its destination, accessible label, or existing text. For a link beside generated copy, focus the link and press Enter to edit; clicking it still navigates. For links inside editable prose, open the block, place the cursor inside the link, then use the Link toolbar button. Changing only the destination of a quoted link preserves the surrounding source. Use `data-astro-wysiwyg-ignore` for a control that should keep its native action while editing is on.

For existing native HTML in Markdown or MDX, click a supported image, caption, or link to edit its source fields. Use `Alt+↑` or `Alt+↓` to focus a link that wraps an image, then press Enter. The fields dialog edits quoted image references, alt text, link destinations, accessible labels, and plain text without rewriting dimensions, styles, or nested markup. It accepts relative paths and HTTPS image URLs; it does not upload or replace the files themselves.

Video insertion accepts H.264 video in an MP4 container up to 100 MB. Astro, Markdown, and MDX receive portable native `<figure>` and `<video>` markup with a typed `<source>`, native controls, an accessible label, a visible `<figcaption>`, a download fallback, and optional public poster image. Authors can choose preload, muted, loop, and autoplay settings. Autoplay requires muted playback. Spoken prerecorded content still needs captions added in source.

Video replacement supports a source-backed native `<figure>` containing one static public MP4 `<source>`, explicit controls, preload and accessible label, and one plain-text `<figcaption>`. Authors can upload a new H.264 MP4 or choose a validated MP4 already under Astro's public directory. Replacement can update the public poster, label, description, preload, muted, loop, and autoplay settings. Compatible figure and video attributes, caption tracks, fallback markup, and nearby source remain in place; matching fallback download links follow the new video URL. Existing video and poster files are never deleted automatically. For a native Markdown or MDX video outside that figure pattern, use **Edit video fields** next to the player to change existing source URLs, poster, accessible label, and text-track URLs or labels. This fields dialog leaves playback controls and settings unchanged.

Iframe insertion and editing support one static native `<iframe>` in Astro, Markdown, or MDX. Authors must preview the iframe before saving and provide a same-origin root-relative path or a URL from an exact HTTPS origin in `iframeOrigins`. The editor requires an accessible title and bounded integer dimensions, and exposes fixed loading, referrer-policy, permission-policy, sandbox, and fullscreen choices. Saved source contains only the native iframe, with no editor component or runtime wrapper. Existing static iframes remain editable through an editor-only **Edit iframe** button over the live frame. For existing Markdown and MDX iframes with custom markup, the editor changes only the quoted URL and accessible title. Both the current and replacement URLs must use configured external HTTPS origins. Layout, captions, and player attributes stay untouched.

Relative iframe paths reject traversal, query strings, and fragments. External URLs reject credentials, non-HTTPS schemes, protocol-relative forms, and unapproved origins. Same-origin iframes cannot combine `allow-scripts` with `allow-same-origin`. Dynamic iframe expressions, unknown attributes or policy tokens, iframe fallback children, wildcard providers, dynamic media expressions, remote media, several video sources in one player, nested caption markup, custom players, unsupported media formats, and other constructs that cannot be mapped safely to one source value remain read-only.

## Requirements

- Astro 5, 6, or 7
- Node.js 22.23.4 or newer. The repository uses Node.js 24 LTS in CI.
- A current desktop version of Chromium, Firefox, or Safari

## Safety

The editor runs under `astro dev` and is not added to production builds. Source writes are limited to supported files inside `src`. Content collection creation is limited to statically recognized local glob roots under `src/content`; slugs, schemas, fields, extensions, naming conventions, collisions, symlinks, and route guidance are checked before a file appears. Image and video writes are limited to their configured directories under Astro's `publicDir`; file names, declared types, container signatures, codecs, sizes, collisions, and symlink boundaries are checked before a new asset appears. Existing image and video assets are confined to their approved project roots and checked before preview or replacement. Iframe insertion and full replacement revalidate the complete attribute policy before preview and save. Edits to the URL and title of existing Markdown, MDX, and data-backed embeds require configured external HTTPS origins and leave the other attributes untouched. Requests must come from the local site.

Keep the development server local. Do not expose the editor through a public tunnel, LAN host, or reverse proxy.

## Support

Found a bug or have a feature request? [Open an issue](https://github.com/pbjorklund/astro-wysiwyg/issues).

---

Supported by [AmpliFlow](https://www.ampliflow.com/).
