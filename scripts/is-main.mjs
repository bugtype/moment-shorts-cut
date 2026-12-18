import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isMain(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  // Older Node versions resolve links in the module URL but can leave them
  // intact in argv (including macOS /var → /private/var).
  const entry = process.argv[1];
  if (!entry) return false;
  if (meta.url === pathToFileURL(entry).href) return true;
  try {
    return meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false; // e.g. an argument passed to node --eval
  }
}
