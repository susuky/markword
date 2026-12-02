# Markword

**English** | [繁體中文](README.zh-TW.md)

Markword is a visual editor for HTML documents generated with AI, with Markdown writing in the same workspace. Paste a page, edit its text and tables directly, operate its interactive controls, and save a complete HTML file for offline use. Split view keeps the source available when you need it.

![Markword single-page writing workspace](assets/markword-writing.png)

## Features

- **Paste AI-generated HTML**: paste a complete HTML page or an HTML code block into an empty document, or choose **Paste HTML**. Referenced scripts, styles, fonts, and images are downloaded into the document workspace for editing and portable export.
- **Single-page writing**: start in **Write**, edit text in place, press Enter to keep writing, and use `/` or **Add content** for headings, lists, quotes, code, tables, and dividers.
- **Source and preview together**: switch to split editing with synchronized scrolling, a document outline, and search. Both views edit the same document and share undo/redo.
- **HTML editing**: format text, merge and split table cells, drag blocks into columns, resize layouts, and edit embedded JSON data. Five note templates and six diagram types provide ready-to-edit starting points.
- **Rich content**: editable code blocks with syntax highlighting, task checkboxes, a table editor, Mermaid diagrams, and math.
- **Import and export**: open Markdown, text, Mermaid, HTML, Word (`.docx`), and project or workspace ZIP files. Export source, **Portable HTML**, **Project ZIP**, or **All documents ZIP**; the full edition also exports PDF and Word.
- **Document organization**: search titles and full text with matching snippets, then open a result at the matching passage and keep editing; organize documents with folders, tags, favorites, and links between documents.
- **Quick capture and backups**: the local edition shares documents, revision history, and attachments in one database. Press `Ctrl/Cmd+S` to save immediately, or download a project backup.
- **Workspace controls**: a collapsible toolbar, eight preview themes, focus mode, word counts, mobile layouts, and English/Traditional Chinese interfaces.

## Get started

You need Git, Docker, and Docker Compose. This repository is available for viewing and evaluation only; obtain the author's prior written permission before running or deploying it.

```bash
git clone https://github.com/susuky/markword.git
cd markword
docker compose up --build -d
```

Once the build finishes, open [http://localhost:27860](http://localhost:27860). The first start downloads and installs the required packages. Run `docker compose down` to stop the service.

For installation without Docker, see the [local installation and deployment guide](docs/development.md) (Traditional Chinese).

The local service has no sign-in; anyone who can reach port 27860 can read and change its workspace. Restrict network access or use an authenticated reverse proxy before sharing it. See the [security review](docs/security-review-2026-11-12.md).

### Full edition and Pages edition

| Feature | Local full edition | Pages edition |
| --- | --- | --- |
| Single-page / split editing, diagrams, and math | Supported | Supported |
| HTML formatting, tables, layout, diagrams, and templates | Supported | Supported |
| Documents, revisions, and attachments | Shared local database | Separate browser storage |
| Source, Portable HTML, Project ZIP, and All documents ZIP | Supported | Supported |
| Direct PDF / Word export | Supported | Unavailable |

In the Pages edition, download portable HTML and use your browser to print it as PDF. Use the local full edition for direct PDF or Word export. See the [deployment guide](docs/development.md#github-pages-建置) for Pages configuration and publishing.

## Writing and editing

### Markdown: single-page or split editing

The left navigation rail opens documents, the outline, attachments, and revision history. **+** creates a document; language and keyboard shortcuts are at the bottom. On mobile, these actions move to the bottom navigation bar. Search in **Documents** matches titles and readable Markdown or HTML text, shows matching snippets and counts, and works with folder, tag, and favorites filters. Use a document’s **… → Organize** menu to set its folder, tags, and favorite status; **Copy document link** gives you a link to insert in another note. Rename, duplicate, and trash controls are in the same menu.

Click **Open**, drop a document into the workspace, or start writing. HTML files open in the HTML editor with their original layout. Word files convert to Markdown; review the result because complex layouts may change.

Generic HTML project ZIPs keep their HTML, scripts, styles, and local resources. **Import summary** names missing files and external scripts blocked by the isolated preview. Switching between Markdown and HTML converts headings, tasks, tables, math, and Mermaid source; converting styled or interactive HTML creates a Markdown copy while keeping the original HTML. Rich-text paste retains font family, size, and line spacing.

The workspace starts in **Write**, with an editable page and the source hidden. Choose **Split** to keep the source alongside it; your view preference is remembered. The shared toolbar holds the document format, preview theme, font size, and **Add content** controls. On mobile, use the **Editor** and **Preview** tabs; the arrow keys, Home, and End also switch tabs. The toolbar button beside **Export** collapses or expands these controls and remembers your choice.

[Desktop split view](assets/markword_preview.png) · [Mobile preview](assets/markword-mobile.png)

![Single-page writing with the Add content menu](assets/markword-block-editor.png)

| To… | In the preview… |
| --- | --- |
| Write or change text | Click a paragraph or heading and type; empty documents are editable too |
| Continue writing | Press `Enter` for a new paragraph or list item; press `Enter` on an empty item to leave the list |
| Insert a block | Type `/` on an empty line or click **+** in the shared toolbar to open **Add content** |
| Insert between blocks | Use the **+** beside a block to insert after it; **Add content** at the bottom continues the document |
| Edit code | Click the code block; type or paste multiple lines, then press `Escape` or `Ctrl/Cmd+Enter` to finish |
| Edit links, tasks, or tables | Select a link to change its address, toggle a checkbox, or choose **Edit table** to change cells, rows, and columns |
| Undo or redo | Open the **…** editing tools menu |

The block menu includes paragraphs, four heading levels, bulleted/numbered/task lists, quotes, code, tables, and dividers. Paste or drop images and attachments into the workspace to add them.

In the Markdown source editor, type `[] ` or `[ ] ` for a checkbox, `> ` for a toggle, or `" ` for a quote. Headings use `# ` through `#### `; lists use `- ` or `1. `. Legacy `[] Task` lines also render as clickable checkboxes. In the visual editor, Enter splits a block at the caret and Shift+Enter adds a line break inside the block.

Edits update the same source and browser draft. Code highlighting returns when you leave a code block. Blocks containing formulas, footnote references, or media still use the source editor. Editing a block in the preview may normalize its Markdown, including list indentation, emphasis markers, or reference links; other blocks keep their original source.

### Edit HTML without writing markup

Open or drop an `.html`/`.htm` file to create an HTML document in the current workspace. Your document list and other documents stay available. To edit HTML already in the source pane, choose **HTML editor** from the document mode menu; switching modes keeps the current content.

![HTML source and visual page editing](assets/markword-html-editor.png)

1. **Open a page**: paste a complete HTML page or a fenced HTML code block into an empty document. Use **Paste HTML** for a page or fragment while keeping your current document, or open/drop an `.html`/`.htm` file.
2. **Edit the page**: click text or form fields to edit them. Use the text toolbar, table tools, canvas handles, or block settings to change the document. Changes share the source editor’s undo history.
3. **Save or download**: `Ctrl/Cmd+S` saves the document. Use **Export** to download source HTML, **Portable HTML**, or a **Project ZIP**.

| To… | In the HTML editor… |
| --- | --- |
| Format text | Select text for bold, italic, underline, strikethrough, text and highlight colors, or links; choose a heading style and paragraph alignment |
| Edit tables | Add or delete rows and columns, select cells to merge or split, paste spreadsheet cells, and adjust column width, row height, alignment, and background |
| Arrange the page | Drag block handles to reorder, nest, or place blocks side by side; drag the resize handle to adjust block width or column proportions |
| Add a diagram | Choose **Column chart**, **Bar chart**, **Line chart**, **Pie chart**, **Timeline**, or **Flowchart**; edit labels, values, events, and connections in the form |

**Templates** creates a new HTML document from **Class notes**, **Comparison**, **Reading notes**, **Study plan**, or **Essay outline**. Fill in the page directly. Charts also accept two columns pasted from a spreadsheet, and diagrams remain editable after saving and reopening.

Imported pages retain their styles and scripts. Referenced external resources are downloaded during HTML import and run in the isolated preview. Use **Data** to edit embedded JSON fields and recalculate the page, or **Interactive preview** to operate its controls. The editable preview waits for initial chart animations, with a bounded capture time for continuously animated pages. Runtime API calls and navigation remain blocked.

Use **Create static copy** to turn the current rendered page into a separate editable document, including generated text and tables. The copy removes scripts and interactive buttons; the original document remains in the workspace.

Use a project ZIP to keep HTML together with its local images, styles, scripts, and referenced resources. **Portable HTML** and HTML **Save as…** embed local resources in one file for offline use. Imports follow nested stylesheet and module references; **Import summary** names resources that could not be downloaded so you can include them in a project ZIP. **Download source** retains the editable source with separate local resources. Visual edits may normalize markup whitespace and quoting.

On phones, table editing keeps row and column actions in one compact toolbar. Expand **More table tools** for merge, split, sizing, and appearance controls.

Markword portable HTML restores its embedded editable source and document mode. Existing drafts from the former separate HTML page appear in the document list.

## Saving and exporting

In the local workspace, your computers and phones connected to the same service can keep the same document open. Changes merge automatically and appear on your other devices within about a second. **Save** or `Ctrl/Cmd+S` syncs immediately to the shared database. Unsent edits stay in the browser across reloads and sync when the connection returns; undo preserves changes made on another device. Interactive HTML fields sync individually, so changes to different fields survive reconnection and simultaneous numeric edits remain complete values. The document sidebar stays open on desktop; selecting a document on mobile closes it to make room for editing. Use **Export → Save as…** to write a file, or download a format below. The Pages edition retains browser file saving and downloads.

| Format | Use it for |
| --- | --- |
| Markdown / text / Mermaid / HTML | Editable source; local attachments are separate |
| Project ZIP | Back up the current document, its folder, tags, favorites, and referenced local attachments |
| All documents ZIP | Back up all documents outside Trash, their organization and links, and the workspace’s local attachments |
| Portable HTML | Share one offline-readable file with editable source and local resources; HTML pages retain their styles and scripts |
| PDF / Word | Print or deliver a document; Word uses a fixed layout |

### Useful shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd+S` | Save the current document |
| `Ctrl/Cmd+F` | Find and replace in the writing page or source editor |
| `Ctrl/Cmd+K` | Open the workspace command palette |

### Drafts and backups

The local edition stores documents, trash, revisions, and attachments in `data/markword.sqlite3`, shared by browsers connected to that Markword service. Existing browser data is imported on first use; different documents with the same ID are kept as separate copies. The Pages edition retains separate browser storage.

For a full local backup, stop the service and copy the `data` directory; Docker uses the `markword-data` volume. **Export → Project ZIP** backs up the current Markdown or HTML document with its organization and referenced local attachments. Reopening it creates a new editable copy.

**Export → All documents ZIP** saves all documents outside Trash as ordinary `.md` and `.html` files under `docs/`, organized by folder, plus local attachments and a manifest. Links between archived documents become relative paths. Open the ZIP in Markword to create new copies with their folders, tags, favorites, and links restored; links point to the imported copies.

Editing and format conversion run in the browser. The local edition saves documents, revisions, and attachments to the connected Markword service and its SQLite database. That service also handles PDF/Word export.

## Learn more

See the [development and deployment guide](docs/development.md) (Traditional Chinese) for local development, configuration, API details, and export limits.

## Bug reports and feature suggestions

This project accepts bug reports and feature suggestions through [GitHub Issues](https://github.com/susuky/markword/issues) only. External pull requests are not accepted. See the [reporting guide](CONTRIBUTING.md) (Traditional Chinese) for details.

## Copyright

Third-party dependencies retain their respective licenses.

```less
Copyright © 2026 Hao-Ping Lin (@susuky). All rights reserved.

This repository is publicly accessible for viewing and evaluation only.
No license is granted to use, copy, modify, redistribute, sublicense, or use this software commercially without prior written permission.
```
