const crypto = require('crypto');

// ── Password helpers ─────────────────────────────────────────────────────────
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
'use strict';
/**
 * Wandra — MongoDB Connection & Schema Definitions
 * Uses the official `mongodb` driver (no Mongoose).
 * Collections: users, sessions, trips, expenses, wishlist,
 *              bookings, reviews, notifications, activity_log,
 *              rate_limits, chat_messages
 */

const { MongoClient, ObjectId } = require('mongodb');

// ── Connection ──────────────────────────────────────────────────────────────
const MONGO_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/wandra';
let client = null;
let _db    = null;

async function connect() {
  if (_db) return _db;

  client = new MongoClient(MONGO_URI, {
    maxPoolSize:       10,
    minPoolSize:       2,
    connectTimeoutMS:  8000,
    serverSelectionTimeoutMS: 8000,
    socketTimeoutMS:   30000,
  });

  await client.connect();
  _db = client.db(); // uses db name from URI, or 'wandra' as fallback
  console.log(`✦ MongoDB connected → ${MONGO_URI.replace(/:\/\/.*@/, '://***@')}`);

  await ensureIndexes(_db);
  await seedAdmin(_db);

  // Graceful shutdown
  process.on('SIGINT',  () => client.close().then(() => process.exit(0)));
  process.on('SIGTERM', () => client.close().then(() => process.exit(0)));

  return _db;
}

function getDb() {
  if (!_db) throw new Error('MongoDB not connected. Call connect() first.');
  return _db;
}

function col(name) {
  return getDb().collection(name);
}

// ── Indexes ─────────────────────────────────────────────────────────────────
async function ensureIndexes(db) {
  // users
  await db.collection('users').createIndexes([
    { key: { email: 1 }, unique: true, collation: { locale: 'en', strength: 2 } },
    { key: { role: 1 } },
    { key: { created_at: -1 } },
    { key: { verify_token: 1 }, sparse: true },
    { key: { reset_token: 1 }, sparse: true },
  ]);

  // sessions
  await db.collection('sessions').createIndexes([
    { key: { session_id: 1 }, unique: true },
    { key: { user_id: 1 } },
    { key: { expires_at: 1 }, expireAfterSeconds: 0 }, // TTL — MongoDB auto-deletes expired
  ]);

  // trips
  await db.collection('trips').createIndexes([
    { key: { user_id: 1, created_at: -1 } },
    { key: { destination: 'text', title: 'text' } }, // full-text search
  ]);

  // expenses
  await db.collection('expenses').createIndexes([
    { key: { trip_id: 1 } },
    { key: { user_id: 1 } },
  ]);

  // wishlist
  await db.collection('wishlist').createIndexes([
    { key: { user_id: 1, destination: 1 }, unique: true },
  ]);

  // bookings
  await db.collection('bookings').createIndexes([
    { key: { booking_ref: 1 }, unique: true },
    { key: { user_id: 1, created_at: -1 } },
  ]);

  // reviews
  await db.collection('reviews').createIndexes([
    { key: { destination: 'text' } },
    { key: { user_id: 1 } },
    { key: { rating: -1 } },
  ]);

  // notifications
  await db.collection('notifications').createIndexes([
    { key: { user_id: 1, created_at: -1 } },
    { key: { user_id: 1, is_read: 1 } },
  ]);

  // activity_log
  await db.collection('activity_log').createIndexes([
    { key: { user_id: 1, created_at: -1 } },
    { key: { action: 1 } },
  ]);

  // rate_limits — TTL of 1 hour
  await db.collection('rate_limits').createIndexes([
    { key: { key: 1 }, unique: true },
    { key: { window_start: 1 }, expireAfterSeconds: 3600 },
  ]);

  // chat_messages
  await db.collection('chat_messages').createIndexes([
    { key: { session_id: 1, created_at: 1 } },
    { key: { user_id: 1 } },
  ]);

  console.log('✦ MongoDB indexes ensured');
}

// ── Seed admin ───────────────────────────────────────────────────────────────
async function seedAdmin(db) {
  const existing = await db.collection('users').findOne({ role: 'admin' });
  if (!existing) {
    await db.collection('users').insertOne({
      full_name:      'Admin',
      email:          'admin@wandra.com',
      password:       hashPassword('Admin@Wandra1'),
      role:           'admin',
      email_verified: true,
      points:         99999,
      tier:           'Elite',
      is_active:      true,
      login_attempts: 0,
      created_at:     new Date(),
      last_login:     null,
    });
    console.log('✦ Admin user seeded (admin@wandra.com / Admin@Wandra1)');
  }
}

// ── Helper: convert MongoDB _id to numeric-compatible id ─────────────────────
// We keep _id as ObjectId internally but expose .id as hex string for API compat.
function toDoc(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: _id.toHexString(), _id, ...rest };
}

function toId(id) {
  if (!id) return null;
  if (id instanceof ObjectId) return id;
  try { return new ObjectId(String(id)); } catch { return null; }
}

module.exports = { connect, getDb, col, toDoc, toId, ObjectId };