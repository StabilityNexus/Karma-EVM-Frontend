import {
  assertBrowser,
  BACKUP_VERSION,
  downloadJSON,
  exportDB,
  importDB,
  readFileAsJSON,
  type ExportFormat,
} from "@aossie-org/idb-backup";
import { isAddress, isAddressEqual, type Address } from "viem";
import { DATABASE_CONFIG } from "@/lib/indexeddb/config";
import { logger } from "@/lib/logger";

// Only these three hold data the user owns. The other six are RPC caches, where refetching from
// the chain beats restoring a stale copy.
export const BACKUP_STORE_NAMES = [
  "portfolioPositions",
  "portfolioTransactions",
  "portfolioCache",
] as const;

export const countBackupRows = (backup: ExportFormat): number =>
  BACKUP_STORE_NAMES.reduce(
    (total, store) => total + (backup.stores[store]?.length ?? 0),
    0
  );

const backupFilename = (): string =>
  `karma-portfolio-backup-${new Date().toISOString().slice(0, 10)}.json`;

export interface ExportResult {
  rows: number;
  filename: string;
}

export const exportPortfolioBackup = async (): Promise<ExportResult> => {
  assertBrowser("exportPortfolioBackup");

  const backup = await exportDB({
    dbName: DATABASE_CONFIG.name,
    storeNames: [...BACKUP_STORE_NAMES],
  });

  const rows = countBackupRows(backup);
  const filename = backupFilename();

  logger.debug("exportPortfolioBackup: built backup", {
    rows,
    databaseVersion: backup.databaseVersion,
    stores: Object.keys(backup.stores),
  });

  downloadJSON(backup, filename);
  return { rows, filename };
};

// The next two helpers exist only because ImportOptions has neither `storeNames` nor
// `onBeforeImport`. Both are filed upstream (#67, #68); delete them once those ship.

// TODO(#67). Filter `schema` as well as `stores`: merge creates whatever the schema declares, so a
// full nine-store backup would otherwise rebuild the six cache stores we just excluded.
export const keepOnlyBackupStores = (backup: ExportFormat): ExportFormat => {
  const keep = <T,>(source: Record<string, T>): Record<string, T> =>
    Object.fromEntries(
      BACKUP_STORE_NAMES.filter((name) => name in source).map((name) => [
        name,
        source[name],
      ])
    );

  return { ...backup, schema: keep(backup.schema), stores: keep(backup.stores) };
};

// TODO(#68). Reading straight out of record values is the envelope coupling that hook removes.
export const backupWalletAddresses = (backup: ExportFormat): Address[] => {
  const seen = new Map<string, Address>();
  for (const store of BACKUP_STORE_NAMES) {
    for (const record of backup.stores[store] ?? []) {
      const address = (record.value as { userAddress?: unknown } | null)?.userAddress;
      if (typeof address === "string" && isAddress(address)) {
        seen.set(address.toLowerCase(), address as Address);
      }
    }
  }
  return [...seen.values()];
};

export interface BackupSummary {
  backup: ExportFormat;
  exportedAt: string;
  databaseVersion: number;
  rowsByStore: Record<string, number>;
  totalRows: number;
  wallets: Address[];
}

// Every field read below is checked here. `typeof null === "object"`, and an absent
// `databaseVersion` would make the newer-schema comparison silently false, so both are explicit.
const isExportFormat = (value: unknown): value is ExportFormat => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ExportFormat>;
  return (
    typeof candidate.databaseName === "string" &&
    typeof candidate.databaseVersion === "number" &&
    typeof candidate.exportedAt === "string" &&
    typeof candidate.stores === "object" &&
    candidate.stores !== null &&
    Object.values(candidate.stores).every(Array.isArray)
  );
};

const restoreObjectPrototypes = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => restoreObjectPrototypes(item)) as T;
  }

  if (value === null || typeof value !== "object") return value;

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      restoreObjectPrototypes(item),
    ])
  ) as T;
};

/** The backup library deserialises records with Object.create(null); repair them at the store boundary. */
export const normalizeRestoredRecords = async (backup: ExportFormat): Promise<void> => {
  if (typeof indexedDB === "undefined") return;

  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_CONFIG.name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open the database"));
  });

  try {
    const storeNames = Object.keys(backup.stores).filter((name) => db.objectStoreNames.contains(name));
    if (storeNames.length === 0) return;

    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeNames, "readwrite");
      let failure: unknown;

      for (const name of storeNames) {
        const request = transaction.objectStore(name).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          cursor.update(restoreObjectPrototypes(cursor.value));
          cursor.continue();
        };
      }

      transaction.onerror = () => {
        failure = transaction.error ?? new Error("Could not normalize restored records");
      };
      transaction.onabort = () => {
        failure = failure ?? transaction.error ?? new Error("Could not normalize restored records");
        reject(failure);
      };
      transaction.oncomplete = () => {
        if (failure) reject(failure);
        else resolve();
      };
    });
  } finally {
    db.close();
  }
};

// All of this runs before the first write, so a bad file is rejected outright rather than merged
// halfway into a state nobody can reason about.
export const readBackupFile = async (file: File): Promise<BackupSummary> => {
  assertBrowser("readBackupFile");

  let parsed: unknown;
  try {
    parsed = await readFileAsJSON<unknown>(file);
  } catch {
    throw new Error("That file is not valid JSON.");
  }

  if (!isExportFormat(parsed)) {
    throw new Error("That file is not a Karma backup.");
  }

  const backup = parsed;

  if (backup.databaseName !== DATABASE_CONFIG.name) {
    throw new Error(
      `This backup is for a different database (${backup.databaseName}), not ${DATABASE_CONFIG.name}.`
    );
  }

  if (typeof backup.backupVersion !== "number" || backup.backupVersion > BACKUP_VERSION) {
    throw new Error(
      `This backup uses format version ${backup.backupVersion}, newer than this app supports (${BACKUP_VERSION}).`
    );
  }

  // Older schemas merge fine. A newer one may carry stores and fields this build cannot interpret.
  if (backup.databaseVersion > DATABASE_CONFIG.version) {
    throw new Error(
      `This backup came from a newer version of Karma (database v${backup.databaseVersion}, this app is v${DATABASE_CONFIG.version}). Update the app before restoring it.`
    );
  }

  const present = BACKUP_STORE_NAMES.filter((name) => name in backup.stores);
  if (present.length === 0) {
    throw new Error("This backup contains no portfolio data to restore.");
  }

  const rowsByStore = Object.fromEntries(
    BACKUP_STORE_NAMES.map((name) => [name, backup.stores[name]?.length ?? 0])
  );

  return {
    backup,
    exportedAt: backup.exportedAt,
    databaseVersion: backup.databaseVersion,
    rowsByStore,
    totalRows: countBackupRows(backup),
    wallets: backupWalletAddresses(backup),
  };
};

export const walletMismatch = (
  summary: BackupSummary,
  connected: Address | undefined
): Address[] => {
  if (!connected) return summary.wallets;
  return summary.wallets.filter((address) => !isAddressEqual(address, connected));
};

// Blocking beats warning here: every store is keyed by address, merge never deletes, and there is
// no undo, so a restore of someone else's data can only be cleaned by wiping the portfolio. An
// unreadable wallet is refused too, so a hand-edited file cannot pass by yielding no address.
export const restorePortfolioBackup = async (
  summary: BackupSummary,
  connected: Address | undefined
): Promise<number> => {
  assertBrowser("restorePortfolioBackup");

  if (!connected) {
    throw new Error("Connect the wallet this backup belongs to before restoring.");
  }

  if (summary.wallets.length === 0) {
    throw new Error(
      "This backup does not say which wallet it belongs to, so it cannot be matched to yours. Restoring it could mix another wallet's history into your portfolio."
    );
  }

  const foreign = walletMismatch(summary, connected);
  if (foreign.length > 0) {
    throw new Error(
      `This backup belongs to ${foreign[0]}, not the connected wallet ${connected}. Restoring it would report balances and returns that are not yours.`
    );
  }

  // Never overwrite: that drops and recreates the database, taking the six cache stores with it.
  await importDB({
    dbName: DATABASE_CONFIG.name,
    backupData: keepOnlyBackupStores(summary.backup),
    strategy: "merge",
  });
  await normalizeRestoredRecords(summary.backup);

  logger.debug("restorePortfolioBackup: merged backup", {
    rows: summary.totalRows,
    rowsByStore: summary.rowsByStore,
  });

  return summary.totalRows;
};
