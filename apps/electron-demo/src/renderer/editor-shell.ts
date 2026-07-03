import {
  createEditor,
  createWikilinksPlugin,
  type EditorAPI,
} from "@floatboat/nexus-core";
import { createGfmPreset } from "@floatboat/nexus-preset-gfm";
import { createHistoryPlugin } from "@floatboat/nexus-plugin-history";
import { createToolbarPlugin, createToolbarUI, type ToolbarUI } from "@floatboat/nexus-plugin-toolbar";
import { createSearchPlugin } from "@floatboat/nexus-plugin-search";
import { createSlashMenuUI, type SlashMenuUI } from "@floatboat/nexus-plugin-slash";
import {
  attachWordCountPlugin,
  createWordCountPlugin,
  type WordCountPlugin
} from "@floatboat/nexus-plugin-wordcount";
import type { AppState } from "./state";
import { type EditorSettings, settingsToTheme } from "./settings";
import { createImageRenderer } from "./image-renderer";

export interface EditorShellOptions {
  container: HTMLElement;
  state: AppState;
  settings: EditorSettings;
  onStateChange: () => void;
  /** Called when the user clicks a wiki link. */
  onWikilinkNavigate?(target: string, opts: { unresolved: boolean }): void;
  /** Resolves a wiki-link name to an absolute target path; null = unresolved. */
  resolveWikilink?(name: string): string | null;
  /** Returns autocomplete candidates for the query after `[[`. */
  suggestWikilinks?(query: string): string[];
}

export interface EditorShell {
  editor: EditorAPI;
  toolbar: ToolbarUI;
  /** The floating slash-command menu mounted on document.body. */
  slashMenu: SlashMenuUI;
  /** Markdown-aware word-count plugin (handle + status bar). */
  wordcount: WordCountPlugin;
  applySettings(settings: EditorSettings): void;
  loadDocument(content: string): void;
  destroy(): void;
}

export function createEditorShell(options: EditorShellOptions): EditorShell {
  const {
    container,
    state,
    settings,
    onStateChange,
    onWikilinkNavigate,
    resolveWikilink,
    suggestWikilinks,
  } = options;

  // Forward ref so the image renderer (built BEFORE createEditor returns)
  // can dispatch selection changes through the editor API after it exists.
  const editorRef: { current: EditorAPI | null } = { current: null };

  const wikilinksPlugin = createWikilinksPlugin({
    resolve: resolveWikilink ? (name) => resolveWikilink(name) : undefined,
    onNavigate: onWikilinkNavigate,
    suggest: suggestWikilinks ? (q) => suggestWikilinks(q) : undefined,
  });

  // The wordcount plugin reads `editor.getAst()` on each (debounced)
  // change — no double parsing — and mounts an ARIA-live status bar in
  // the editor container's footer. Bound to the editor instance via
  // `attachWordCountPlugin` once `createEditor` returns.
  const wordcount = createWordCountPlugin({
    statusBar: { container, classPrefix: "nexus-wordcount" },
  });

  // No more parser worker. Live-preview drives off `syntaxTree(state)` from
  // @codemirror/lang-markdown (incremental, intrinsic to EditorState), and
  // editor.ts builds mdast for `getAst()` / `change` events synchronously
  // via the Lezer→mdast adapter — no off-thread parse, no remark/micromark
  // hot path.

  const editor = createEditor({
    container,
    initialValue: state.content,
    // Debounce the onChange pipeline — each keystroke would otherwise trigger
    // a full mdast walk AND linkIndex.updateFile (which rebuilds all reverse
    // edges across the vault). 150ms is imperceptible for typing UX but
    // batches bursts of keystrokes into one parse.
    parseDelayMs: 150,
    // Multi-cursor editing: Alt-click adds a cursor, Mod-d selects the next
    // occurrence, Mod-Alt-ArrowUp/Down stacks cursors (ROADMAP #6).
    multiCursor: true,
    plugins: [
      createGfmPreset(),
      createHistoryPlugin(),
      createToolbarPlugin(),
      createSearchPlugin(),
      wikilinksPlugin,
      wordcount,
    ],
    livePreview: settings.livePreview
      ? {
          enabled: true,
          renderers: {
            image: createImageRenderer({
              getEditor: () => editorRef.current,
              getActiveFile: () => state.activeFile,
              getVaultPath: () => state.vaultPath,
            }),
          },
        }
      : false,
    theme: settingsToTheme(settings),
    tabSize: settings.tabSize,
    direction: settings.direction,
    indentGuides: settings.indentGuides,
    onChange(doc) {
      state.content = doc;
      state.dirty = true;
      // Keep the link index in sync with the buffer so the backlinks panel
      // reacts immediately when the user types `[[...]]`.
      if (state.linkIndex && state.activeFile) {
        state.linkIndex.updateFile(state.activeFile, doc);
      }
      onStateChange();
    },
  });

  editorRef.current = editor;

  const toolbar = createToolbarUI(editor);
  container.insertBefore(toolbar.element, container.firstChild);

  // The slash menu owns its own DOM root mounted on document.body so
  // it can overflow the editor's clipping context (panels, scroll
  // ancestors). Its lifecycle is tied to the shell — destroyed below.
  const slashMenu = createSlashMenuUI(editor);

  // Bind the wordcount plugin now that the editor is fully constructed.
  // The plugin's status-bar widget mounts on its first emission (next
  // microtask), so it's already wired by the time the user sees the
  // first paint.
  attachWordCountPlugin(wordcount, editor);

  return {
    editor,
    toolbar,
    slashMenu,
    wordcount,
    applySettings(next: EditorSettings) {
      editor.setTheme(settingsToTheme(next));
    },
    loadDocument(content: string) {
      // Load from disk is NOT a user edit — use silent mode to skip the
      // onChange pipeline (avoids redundant parse + link-index rebuild on
      // every file open). Caller owns state.content / dirty below and the
      // link index is re-seeded as part of vault open.
      const t0 = performance.now();
      editor.setDocument(content, { silent: true });
      const t1 = performance.now();
      state.content = content;
      state.dirty = false;
      onStateChange();
      // Surfaced here because editor.setDocument triggers the whole CM6
      // decoration rebuild chain (live-preview buildDecorations), so this
      // number is the practical "time to render the opened file".
      // eslint-disable-next-line no-console
      console.log("%c[perf]", "color:#0aa;font-weight:bold", "editor.setDocument",
        `${(t1 - t0).toFixed(1)}ms`, { bytes: content.length });
    },
    destroy() {
      wordcount.destroy();
      slashMenu.destroy();
      toolbar.destroy();
      editor.destroy();
    },
  };
}
