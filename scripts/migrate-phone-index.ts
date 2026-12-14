/**
 * Replace the non-unique `phoneNumber_1` index with the unique partial
 * `phoneNumber_unique` index. Run once per database, before deploying.
 *
 *   npm run users:migrate-phone-index
 *   npm run users:migrate-phone-index -- --apply
 *
 * Dry run is the default. Nothing is written while duplicate numbers exist.
 */
import { config } from 'dotenv';
import mongoose from 'mongoose';
import { resolve } from 'path';

config({ path: resolve(__dirname, '../.env') });

const OLD_INDEX = 'phoneNumber_1';
const NEW_INDEX = 'phoneNumber_unique';

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error('MONGODB_URI is required');
  }

  await mongoose.connect(uri);
  try {
    const databaseName = mongoose.connection.db?.databaseName;
    if (!databaseName) {
      throw new Error('Could not read the database name from MONGODB_URI');
    }

    const users = mongoose.connection.collection('users');
    const duplicates = await users
      .aggregate<{
        userIds: unknown[];
      }>([{ $match: { phoneNumber: { $type: 'string' } } }, { $group: { _id: '$phoneNumber', userIds: { $push: '$_id' } } }, { $match: { 'userIds.1': { $exists: true } } }])
      .toArray();
    const names = (await users.indexes()).map(index => index.name);
    let applied = false;

    if (apply && duplicates.length === 0) {
      if (names.includes(OLD_INDEX)) {
        await users.dropIndex(OLD_INDEX);
      }
      await users.createIndex(
        { phoneNumber: 1 },
        {
          name: NEW_INDEX,
          unique: true,
          partialFilterExpression: { phoneNumber: { $type: 'string' } },
        },
      );
      applied = true;
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? 'apply' : 'dry-run',
          database: databaseName,
          indexesBefore: names,
          duplicateNumbers: duplicates.length,
          // Account ids only: phone numbers are personal data.
          duplicateAccounts: duplicates.map(entry => entry.userIds.map(String)),
          applied,
        },
        null,
        2,
      ),
    );
    if (duplicates.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
