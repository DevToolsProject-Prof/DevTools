const DATABASE_NAME = "neyy-inspector-network";
const DATABASE_VERSION = 1;
let databasePromise;

function openDatabase() {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("bodies")) {
        const store = database.createObjectStore("bodies", { keyPath: "key" });
        store.createIndex("tabId", "tabId", { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databasePromise = undefined;
      reject(request.error || new Error("Unable to open the network body database."));
    };
    request.onblocked = () => reject(new Error("The network body database is blocked by another extension context."));
  });

  return databasePromise;
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Network body transaction failed."));
    transaction.onabort = () => reject(transaction.error || new Error("Network body transaction was aborted."));
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

export async function mergeNetworkBody(tabId, requestKey, patch) {
  const database = await openDatabase();
  const transaction = database.transaction("bodies", "readwrite");
  const store = transaction.objectStore("bodies");
  const key = `${Number(tabId)}:${String(requestKey)}`;
  const done = transactionDone(transaction);

  await new Promise((resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => {
      store.put({
        ...(request.result || {}),
        ...patch,
        key,
        tabId: Number(tabId),
        requestKey: String(requestKey),
        updatedAt: Date.now()
      });
      resolve();
    };
    request.onerror = () => reject(request.error || new Error("Unable to read the existing network body."));
  });

  await done;
}

export async function getNetworkBody(tabId, requestKey) {
  const database = await openDatabase();
  const transaction = database.transaction("bodies", "readonly");
  const done = transactionDone(transaction);
  const result = await requestValue(transaction.objectStore("bodies").get(`${Number(tabId)}:${String(requestKey)}`));
  await done;
  if (!result) return null;
  const { key, tabId: storedTabId, requestKey: storedRequestKey, updatedAt, ...body } = result;
  return body;
}

export async function deleteTabNetworkBodies(tabId) {
  const database = await openDatabase();
  const transaction = database.transaction("bodies", "readwrite");
  const store = transaction.objectStore("bodies");
  const index = store.index("tabId");
  const done = transactionDone(transaction);
  await new Promise((resolve, reject) => {
    const request = index.openKeyCursor(IDBKeyRange.only(Number(tabId)));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve();
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
    request.onerror = () => reject(request.error || new Error("Unable to clear tab network bodies."));
  });
  await done;
}
