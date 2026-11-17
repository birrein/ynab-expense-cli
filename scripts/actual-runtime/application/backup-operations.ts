import assert from 'node:assert/strict';

export interface BackupConfig {
  dailyDir: string;
  serverDataDir: string;
  serverFilesDir: string;
  userFilesDir: string;
  backupDest: string;
}

export interface BackupPorts {
  owner: {
    acquire(): Promise<{ waitedForIdleMs: number; proceededWithActiveRun: boolean }>;
    isBusy(): Promise<boolean>;
  };
  budgets(): Readonly<Record<string, { syncId: string }>>;
  resolveActiveFileIds(accountDbPath: string, activeGroupIds: string[]): { id: string; group_id: string; name: string }[];
  collectCleanupCandidates(referenceTimeMs: number): Promise<{
    localBackupsToDelete: string[]; staleClientsToDelete: string[]; staleSnapshotsToDelete: string[];
  }>;
  collectDriveRotationCandidates(dailyRoot: string, monthlyRoot: string, keepDaily: number, keepMonthly: number): Promise<{
    dailyToDelete: string[]; monthlyToDelete: string[];
  }>;
  exportActiveBudgets(destDir: string): Promise<void>;
  sqliteVacuumInto(srcPath: string, destPath: string): void;
  buildManifest(baseDir: string, dateStr: string, relativeFiles: string[]): Promise<unknown>;
  join(...parts: string[]): string;
  now(): number;
  exists(path: string): boolean;
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>;
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: string | Uint8Array, options: { mode: number }): Promise<void>;
  copyFile(src: string, dest: string): Promise<void>;
  cp(src: string, dest: string, options: { recursive: true }): Promise<void>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
}

export async function runBackup(
  { dailyDir, serverDataDir, serverFilesDir, userFilesDir, backupDest }: BackupConfig,
  io: BackupPorts,
  { commit, force, dateStr }: { commit: boolean; force: boolean; dateStr: string },
) {
  assert(/^\d{4}-\d{2}-\d{2}$/.test(dateStr), `Invalid --date: ${dateStr}`);
  const monthStr = dateStr.slice(0, 7);
  const referenceTimeMs = Date.parse(`${dateStr}T23:59:59Z`);

  const idleStatus = commit
    ? await io.owner.acquire()
    : { waitedForIdleMs: 0, proceededWithActiveRun: await io.owner.isBusy() };

  const activeGroupIds = Object.values(io.budgets()).map(b => b.syncId);
  const accountDbPath = io.join(serverFilesDir, 'account.sqlite');
  const activeFiles = io.resolveActiveFileIds(accountDbPath, activeGroupIds);

  const dailyRoot = io.join(backupDest, 'daily');
  const monthlyRoot = io.join(backupDest, 'monthly');
  const dayTargetDir = io.join(dailyRoot, dateStr);
  const monthTargetDir = io.join(monthlyRoot, monthStr);

  const cleanup = await io.collectCleanupCandidates(referenceTimeMs);

  if (!commit) {
    const rotation = await io.collectDriveRotationCandidates(dailyRoot, monthlyRoot, 30, 12);
    return {
      mode: 'dry-run',
      date: dateStr,
      targetDailyDir: dayTargetDir,
      targetMonthlyDir: monthTargetDir,
      activeFiles,
      cleanup: {
        localBackupsCount: cleanup.localBackupsToDelete.length,
        staleClientsCount: cleanup.staleClientsToDelete.length,
        staleSnapshotsCount: cleanup.staleSnapshotsToDelete.length,
      },
      rotation,
    };
  }

  await io.mkdir(dailyRoot, { recursive: true, mode: 0o700 });
  await io.mkdir(monthlyRoot, { recursive: true, mode: 0o700 });

  let created = false;
  const manifestPath = io.join(dayTargetDir, 'manifest.json');
  const monthlyManifestPath = io.join(monthTargetDir, 'manifest.json');
  if (force) assert(!io.exists(dayTargetDir) && !io.exists(monthTargetDir), 'Refusing to overwrite existing backup');
  assert(!io.exists(dayTargetDir) || io.exists(manifestPath), 'Existing daily backup incomplete');
  assert(!io.exists(monthTargetDir) || io.exists(monthlyManifestPath), 'Existing monthly backup incomplete');
  if (!io.exists(manifestPath) || force) {
    const stagingDir = `${dayTargetDir}.tmp-${io.now()}`;
    await io.mkdir(io.join(stagingDir, 'server-files'), { recursive: true, mode: 0o700 });
    await io.mkdir(io.join(stagingDir, 'user-files'), { recursive: true, mode: 0o700 });

    try {
      const relativeFiles: string[] = [];

      // The server migration registry must accompany the account database.
      let migrationBytes;
      try {
        migrationBytes = await io.readFile(io.join(serverDataDir, '.migrate'));
        const migration = JSON.parse(migrationBytes.toString('utf8'));
        assert(typeof migration.lastRun === 'string' && migration.lastRun.length > 0);
        assert(Array.isArray(migration.migrations) && migration.migrations.length > 0);
      } catch (cause) {
        throw new Error('Missing or invalid Actual server migration marker', { cause });
      }
      await io.mkdir(io.join(stagingDir, 'data'), { recursive: true, mode: 0o700 });
      await io.writeFile(io.join(stagingDir, 'data', '.migrate'), migrationBytes, { mode: 0o600 });
      relativeFiles.push('data/.migrate');

      // 1. Export Finanzas CLP & Finanzas USD (.zip)
      await io.exportActiveBudgets(stagingDir);
      relativeFiles.push('Finanzas-CLP.zip', 'Finanzas-USD.zip');

      // 2. Copy state.json
      const stateSrc = io.join(dailyDir, 'state.json');
      assert(io.exists(stateSrc), `Missing state.json at ${stateSrc}`);
      await io.copyFile(stateSrc, io.join(stagingDir, 'state.json'));
      relativeFiles.push('state.json');

      // 3. Consistent SQLite copy of server-files/account.sqlite
      io.sqliteVacuumInto(accountDbPath, io.join(stagingDir, 'server-files', 'account.sqlite'));
      relativeFiles.push('server-files/account.sqlite');

      // 4. Consistent SQLite copy of active group-*.sqlite and file-*.blob in user-files
      for (const groupId of activeGroupIds) {
        const groupName = `group-${groupId}.sqlite`;
        const groupSrc = io.join(userFilesDir, groupName);
        assert(io.exists(groupSrc), `Missing ${groupName} in ${userFilesDir}`);
        io.sqliteVacuumInto(groupSrc, io.join(stagingDir, 'user-files', groupName));
        relativeFiles.push(`user-files/${groupName}`);
      }

      for (const f of activeFiles) {
        const blobName = `file-${f.id}.blob`;
        const blobSrc = io.join(userFilesDir, blobName);
        if (io.exists(blobSrc)) {
          await io.copyFile(blobSrc, io.join(stagingDir, 'user-files', blobName));
          relativeFiles.push(`user-files/${blobName}`);
        }
      }

      // 5. Write manifest.json
      const manifest = await io.buildManifest(stagingDir, dateStr, relativeFiles);
      await io.writeFile(io.join(stagingDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });

      await io.cp(stagingDir, dayTargetDir, { recursive: true });
      created = true;
    } finally {
      await io.rm(stagingDir, { recursive: true, force: true });
    }
  }

  // Promote to monthly backup if current month doesn't have one yet (or if forced)
  let monthlyCreated = false;
  if (!io.exists(monthlyManifestPath) || force) {
    await io.cp(dayTargetDir, monthTargetDir, { recursive: true });
    monthlyCreated = true;
  }

  // Retention requires separate reference-aware review and independent remote verification.
  return {
    mode: 'commit',
    date: dateStr,
    created,
    monthlyCreated,
    waitedForIdleMs: idleStatus.waitedForIdleMs,
    proceededWithActiveRun: idleStatus.proceededWithActiveRun,
    dailyDir: dayTargetDir,
    monthlyDir: monthTargetDir,
    prunedLocal: {
      backups: 0,
      staleClients: 0,
      staleSnapshots: 0,
    },
    rotatedDrive: {
      daily: 0,
      monthly: 0,
    },
  };
}
