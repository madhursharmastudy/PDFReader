Ye ZIP pichle (named colors) wala badlav + Dictionary dono rakhta hai.
Folio fork me in files ko SAME folder path ke saath replace/upload karo:

  src/highlightLabels.ts     (nayi)
  src/dictionary.ts          (nayi)
  electron/dictionary.cjs    (nayi)
  .github/workflows/build-exe.yml (nayi)
  src/App.tsx, src/Selection.tsx, src/SettingsDialog.tsx, src/NotesPanel.tsx,
  src/noteExport.ts, src/desktop.d.ts, src/reading-tools.css,
  electron/main.cjs, electron/preload.cjs

Upload: GitHub -> Add file -> Upload files (folders ke saath drag-drop) -> Commit.
Build: Actions -> Build Windows exe -> Run workflow -> Artifacts se Folio-windows.
