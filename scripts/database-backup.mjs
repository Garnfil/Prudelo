import { spawnSync } from 'node:child_process';
import { closeSync, openSync, unlinkSync, writeFileSync } from 'node:fs';

// Keep the decrypted archive in memory until GnuPG has authenticated the entire file.
const archiveLimit = 256 * 1024 * 1024;
const gpg = process.env.PRUDELO_GPG || 'gpg';

function run(program, args, { input, stdout = 'pipe', inspectStatus = false } = {}) {
  const result = spawnSync(program, args, {
    input,
    maxBuffer: archiveLimit,
    stdio: [input === undefined ? 'inherit' : 'pipe', stdout, inspectStatus ? 'pipe' : 'inherit'],
  });
  if (result.error) {
    if (result.error.code === 'ENOBUFS')
      throw new Error('Archive exceeds the 256 MiB buffer limit.');
    throw result.error;
  }
  if (result.status !== 0) throw new Error(`${program} failed. Check the command and try again.`);
  if (inspectStatus && !/^\[GNUPG:\] DECRYPTION_OKAY\r?$/m.test(result.stderr.toString())) {
    throw new Error('GnuPG did not confirm successful decryption of an encrypted archive.');
  }
  return result.stdout;
}

const [action, container, file, database, ...extra] = process.argv.slice(2);

try {
  if (
    !container ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container) ||
    !file ||
    extra.length ||
    (action !== 'backup' && action !== 'restore') ||
    !database ||
    !/^[a-z][a-z0-9_]{0,62}$/.test(database)
  ) {
    throw new Error(
      'Usage: node scripts/database-backup.mjs backup CONTAINER FILE.gpg SOURCE_DATABASE\n' +
        '       node scripts/database-backup.mjs restore CONTAINER FILE.gpg NEW_DATABASE',
    );
  }

  if (action === 'backup') {
    const archive = run('docker', [
      'exec',
      container,
      'sh',
      '-ec',
      'exec pg_dump --username="$POSTGRES_USER" --dbname="$1" ' +
        '--format=custom --no-privileges --exclude-table-data=public.sessions',
      'sh',
      database,
    ]);
    const encrypted = run(
      gpg,
      ['--no-symkey-cache', '--cipher-algo', 'AES256', '--output', '-', '--symmetric'],
      { input: archive },
    );
    const fileDescriptor = openSync(file, 'wx', 0o600);
    try {
      try {
        writeFileSync(fileDescriptor, encrypted);
      } finally {
        closeSync(fileDescriptor);
      }
    } catch (error) {
      unlinkSync(file);
      throw error;
    }
    console.log(`Wrote encrypted backup to ${file}`);
  } else {
    const archive = run(
      gpg,
      ['--no-symkey-cache', '--status-fd', '2', '--output', '-', '--decrypt', '--', file],
      { inspectStatus: true },
    );
    if (archive.toString('ascii', 0, 5) !== 'PGDMP') {
      throw new Error('The decrypted file is not a PostgreSQL custom-format archive.');
    }

    // createdb fails if the target already exists. Never restore over an existing database.
    run(
      'docker',
      [
        'exec',
        container,
        'sh',
        '-ec',
        'exec createdb --username="$POSTGRES_USER" --maintenance-db=postgres --template=template0 -- "$1"',
        'sh',
        database,
      ],
      { stdout: 'inherit' },
    );
    run(
      'docker',
      [
        'exec',
        '-i',
        container,
        'sh',
        '-ec',
        'exec pg_restore --username="$POSTGRES_USER" --dbname="$1" ' +
          '--exit-on-error --single-transaction --no-owner --no-privileges',
        'sh',
        database,
      ],
      { input: archive, stdout: 'inherit' },
    );
    console.log(`Restored encrypted backup to ${database}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
