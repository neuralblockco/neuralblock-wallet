/**
 * The interface never shows a full filesystem path (node binary, data folder, lane file, cookie): only the file or
 * folder name. Full paths go to the log file. `hidePaths` shortens every absolute path in a message (POSIX
 * `/a/b/c`, `~/a/b`, Windows `C:\a\b`) to its last part; URLs are left alone.
 */
// Folder names may hold spaces ("Application Support") when a further `/` follows; the last part may not.
const POSIX = /(?<![\w:/.\\-])~?\/(?:[^\s'"`/\\:,;()]+(?: [^\s'"`/\\:,;()]+)*\/)+([^\s'"`/\\:,;()]+)/g;
const WINDOWS = /\b[A-Za-z]:\\(?:[^\s'"`\\:,;()]+\\)*([^\s'"`\\:,;()]+)/g;

export function hidePaths(text: string): string {
  return text.replace(WINDOWS, '$1').replace(POSIX, '$1');
}

/** The last part of a path ('' for an empty one). */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? '';
}
