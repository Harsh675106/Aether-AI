/**
 * Version of the data this app keeps in browser storage. Bumping it wipes
 * every "aether.*" key once on the next launch (e.g. the fresh start that
 * came with user accounts), so no data from before is carried over.
 */
const DATA_VERSION = "2-accounts";
const VERSION_KEY = "aether.dataVersion";

function clearAetherKeys(storage: Storage): void {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && key.startsWith("aether.")) keys.push(key);
  }
  keys.forEach((key) => storage.removeItem(key));
}

export function resetLocalDataIfOutdated(): void {
  try {
    if (window.localStorage.getItem(VERSION_KEY) === DATA_VERSION) return;
    clearAetherKeys(window.localStorage);
    clearAetherKeys(window.sessionStorage);
    window.localStorage.setItem(VERSION_KEY, DATA_VERSION);
  } catch {
    /* storage unavailable: nothing persisted to reset */
  }
}
