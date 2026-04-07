'use strict';
/**
 * Wandra — MongoDB Database Layer
 * Drop-in replacement for db/database.js (SQLite).
 * Exports the EXACT same function signatures so server.js needs zero changes.
 *
 * Usage:
 *   Set MONGODB_URI in .env, then in server.js change:
 *     const db = require('../db/database');       // SQLite
 *   to:
 *     const db = require('../db/mongo-database'); // MongoDB
 */


const { connect, col, toDoc, toId, ObjectId } = require('./mongo/connection');
const crypto = require('crypto');
// Ensure MongoDB is connected before any function is called
connect().catch(err => { console.error('MongoDB connection failed:', err); process.exit(1); });

// ── Initialise (call once at startup) ────────────────────────────────────────
async function init() {
  await connect();
}

// ── Password helpers ─────────────────────────────────────────────────────────
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(pw, stored) {
  try {
    const [salt, hash] = stored.split(':');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), crypto.scryptSync(pw, salt, 64));
  } catch { return false; }
}

// ── Timestamp helpers ────────────────────────────────────────────────────────
function now()  { return new Date(); }
function nowTs(){ return Math.floor(Date.now() / 1000); } // unix seconds (compat with SQLite callers)

// ══════════════════════════════════════════════════════════════════════════════
// USERS
// ══════════════════════════════════════════════════════════════════════════════
async function createUser({ full_name, email, password, phone, country }) {
  const token = crypto.randomBytes(32).toString('hex');
  const result = await col('users').insertOne({
    full_name,
    email:          email.toLowerCase().trim(),
    password:       hashPassword(password),
    phone:          phone   || null,
    country:        country || null,
    avatar:         null,
    bio:            null,
    points:         0,
    tier:           'Explorer',
    role:           'user',
    email_verified: false,
    verify_token:   token,
    reset_token:    null,
    reset_expires:  null,
    is_active:      true,
    login_attempts: 0,
    locked_until:   null,
    created_at:     now(),
    last_login:     null,
  });
  return { id: result.insertedId.toHexString(), verify_token: token };
}

async function getUserByEmail(email) {
  const doc = await col('users').findOne(
    { email: email.toLowerCase().trim() },
    { collation: { locale: 'en', strength: 2 } }
  );
  return toDoc(doc);
}

async function getUserById(id) {
  const oid = toId(id);
  if (!oid) return null;
  return toDoc(await col('users').findOne({ _id: oid }));
}

async function getAllUsers({ limit = 50, offset = 0, search = '' } = {}) {
  const q = search ? { $or: [
    { full_name: { $regex: search, $options: 'i' } },
    { email:     { $regex: search, $options: 'i' } },
  ]} : {};
  const docs = await col('users')
    .find(q, { projection: { password: 0, verify_token: 0, reset_token: 0 } })
    .sort({ created_at: -1 })
    .skip(offset)
    .limit(limit)
    .toArray();
  return docs.map(toDoc);
}

async function getUserCount() {
  return col('users').countDocuments();
}

async function updateLastLogin(id, ip) {
  const oid = toId(id);
  await col('users').updateOne(
    { _id: oid },
    { $set: { last_login: now(), login_attempts: 0, locked_until: null } }
  );
  logActivity(id, 'login', 'users', id, ip);
}

async function updateUser(id, fields) {
  const allowed = ['full_name', 'phone', 'country', 'bio', 'avatar'];
  const update  = {};
  Object.keys(fields).forEach(k => { if (allowed.includes(k)) update[k] = fields[k]; });
  if (!Object.keys(update).length) return;
  await col('users').updateOne({ _id: toId(id) }, { $set: update });
}

async function setUserActive(id, active) {
  await col('users').updateOne({ _id: toId(id) }, { $set: { is_active: !!active } });
}

async function addPoints(userId, pts) {
  await col('users').updateOne({ _id: toId(userId) }, { $inc: { points: pts } });
  const user = await getUserById(userId);
  if (!user) return;
  const tier = user.points + pts >= 20000 ? 'Elite'
             : user.points + pts >=  5000 ? 'Voyager'
             : 'Explorer';
  await col('users').updateOne({ _id: toId(userId) }, { $set: { tier } });
}

async function verifyEmail(token) {
  const result = await col('users').findOneAndUpdate(
    { verify_token: token },
    { $set: { email_verified: true, verify_token: null } },
    { returnDocument: 'after' }
  );
  if (!result) return false;
  const user = toDoc(result);
  if (user) await addNotification(user.id, 'success', 'Email Verified ✓', 'Welcome to Wandra! Your account is fully active.', '/dashboard');
  return true;
}

async function setResetToken(email) {
  const token   = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 3600 * 1000);
  const result  = await col('users').updateOne(
    { email: email.toLowerCase().trim() },
    { $set: { reset_token: token, reset_expires: expires } },
    { collation: { locale: 'en', strength: 2 } }
  );
  return result.modifiedCount > 0 ? token : null;
}

async function resetPassword(token, newPw) {
  const user = await col('users').findOne({ reset_token: token, reset_expires: { $gt: now() } });
  if (!user) return false;
  await col('users').updateOne(
    { _id: user._id },
    { $set: { password: hashPassword(newPw), reset_token: null, reset_expires: null } }
  );
  await addNotification(user._id.toHexString(), 'warning', 'Password Changed', 'Your password was just changed. Contact support if this wasn\'t you.', null);
  return true;
}

async function recordFailedLogin(email) {
  const user = await getUserByEmail(email);
  if (!user) return;
  const attempts = (user.login_attempts || 0) + 1;
  const lockedUntil = attempts >= 5 ? new Date(Date.now() + 900 * 1000) : null;
  await col('users').updateOne(
    { _id: toId(user.id) },
    { $set: { login_attempts: attempts, locked_until: lockedUntil } }
  );
}

function isLocked(user) {
  if (!user?.locked_until) return false;
  return new Date(user.locked_until) > now();
}

// ══════════════════════════════════════════════════════════════════════════════
// SESSIONS
// ══════════════════════════════════════════════════════════════════════════════
async function createSession(userId, ip, userAgent) {
  const id      = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000); // 30 days
  await col('sessions').insertOne({
    session_id: id,
    user_id:    userId,
    ip,
    user_agent: userAgent,
    created_at: now(),
    expires_at: expires, // TTL index auto-deletes after expiry
  });
  return { id, expires: Math.floor(expires.getTime() / 1000) };
}

async function getSession(id) {
  const sess = await col('sessions').findOne({ session_id: id, expires_at: { $gt: now() } });
  if (!sess) return null;
  const user = await col('users').findOne({ _id: toId(sess.user_id), is_active: true });
  if (!user) return null;
  return { ...sess, user_id: sess.user_id, uid: sess.user_id };
}

async function deleteSession(id) {
  await col('sessions').deleteOne({ session_id: id });
}

async function deleteUserSessions(userId) {
  await col('sessions').deleteMany({ user_id: userId });
}

async function cleanExpiredSessions() {
  // MongoDB TTL index handles this automatically — this is a no-op
  return 0;
}

async function getActiveSessions(userId) {
  const docs = await col('sessions')
    .find({ user_id: userId, expires_at: { $gt: now() } })
    .sort({ created_at: -1 })
    .toArray();
  return docs.map(d => ({
    id:         d.session_id,
    ip:         d.ip,
    user_agent: d.user_agent,
    created_at: Math.floor(new Date(d.created_at).getTime() / 1000),
    expires_at: Math.floor(new Date(d.expires_at).getTime() / 1000),
  }));
}

// ══════════════════════════════════════════════════════════════════════════════
// TRIPS
// ══════════════════════════════════════════════════════════════════════════════
async function getUserTrips(userId, status = null) {
  const q = status ? { user_id: userId, status } : { user_id: userId };
  const trips = await col('trips').find(q).sort({ created_at: -1 }).toArray();
  return trips.map(t => ({
    ...toDoc(t),
    total_spent: t.total_spent || 0,
  }));
}

async function getTripById(id, userId) {
  const oid = toId(id);
  if (!oid) return null;
  return toDoc(await col('trips').findOne({
    _id: oid,
    $or: [{ user_id: userId }, { is_public: true }],
  }));
}

async function createTrip(userId, data) {
  const result = await col('trips').insertOne({
    user_id:     userId,
    title:       data.title,
    destination: data.destination,
    start_date:  data.start_date  || null,
    end_date:    data.end_date    || null,
    travelers:   data.travelers   || 1,
    budget:      data.budget      || 0,
    total_spent: 0,
    status:      'planning',
    cover_image: null,
    notes:       data.notes       || null,
    is_public:   false,
    created_at:  now(),
    updated_at:  now(),
  });
  await addPoints(userId, 100);
  await addNotification(userId, 'success', 'Trip Created ✦', `Your trip to ${data.destination} is all set!`, '/dashboard');
  await logActivity(userId, 'create_trip', 'trips', result.insertedId.toHexString());
  return { lastInsertRowid: result.insertedId.toHexString() };
}

async function updateTrip(id, userId, data) {
  const allowed = ['title','destination','start_date','end_date','travelers','budget','status','notes','is_public'];
  const update  = { updated_at: now() };
  Object.keys(data).forEach(k => { if (allowed.includes(k)) update[k] = data[k]; });
  await col('trips').updateOne({ _id: toId(id), user_id: userId }, { $set: update });
}

async function deleteTrip(id, userId) {
  await logActivity(userId, 'delete_trip', 'trips', id);
  return col('trips').deleteOne({ _id: toId(id), user_id: userId });
}

async function getAllTrips({ limit = 50, offset = 0 } = {}) {
  const pipeline = [
    { $sort: { created_at: -1 } },
    { $skip:  offset },
    { $limit: limit },
    { $lookup: { from: 'users', localField: 'user_id', foreignField: '_id', as: '_user' } },
    { $unwind: { path: '$_user', preserveNullAndEmptyArrays: true } },
    { $addFields: { full_name: '$_user.full_name', email: '$_user.email' } },
    { $project: { _user: 0 } },
  ];
  const docs = await col('trips').aggregate(pipeline).toArray();
  return docs.map(toDoc);
}

async function getTripCount() {
  return col('trips').countDocuments();
}

// ══════════════════════════════════════════════════════════════════════════════
// EXPENSES
// ══════════════════════════════════════════════════════════════════════════════
async function getTripExpenses(tripId) {
  const docs = await col('expenses').find({ trip_id: tripId }).sort({ date: -1, created_at: -1 }).toArray();
  return docs.map(toDoc);
}

async function addExpense(userId, tripId, { category, description, amount, currency, date }) {
  const result = await col('expenses').insertOne({
    trip_id:     tripId,
    user_id:     userId,
    category,
    description,
    amount:      parseFloat(amount),
    currency:    currency || 'INR',
    date:        date     || null,
    created_at:  now(),
  });
  // Update trip's total_spent
  const total = await col('expenses').aggregate([
    { $match: { trip_id: tripId } },
    { $group: { _id: null, sum: { $sum: '$amount' } } },
  ]).toArray();
  await col('trips').updateOne({ _id: toId(tripId) }, { $set: { total_spent: total[0]?.sum || 0 } });
  await logActivity(userId, 'add_expense', 'expenses', result.insertedId.toHexString());
  return result;
}

async function deleteExpense(id, userId) {
  return col('expenses').deleteOne({ _id: toId(id), user_id: userId });
}

async function getExpenseSummary(tripId) {
  return col('expenses').aggregate([
    { $match: { trip_id: tripId } },
    { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    { $project: { category: '$_id', total: 1, count: 1, _id: 0 } },
    { $sort: { total: -1 } },
  ]).toArray();
}

// ══════════════════════════════════════════════════════════════════════════════
// WISHLIST
// ══════════════════════════════════════════════════════════════════════════════
async function getUserWishlist(userId) {
  const docs = await col('wishlist').find({ user_id: userId }).sort({ added_at: -1 }).toArray();
  return docs.map(toDoc);
}

async function addWishlistItem(userId, destination, price, imageUrl, notes) {
  try {
    await col('wishlist').insertOne({
      user_id:     userId,
      destination,
      price:       price    || null,
      image_url:   imageUrl || null,
      notes:       notes    || null,
      added_at:    now(),
    });
    await addPoints(userId, 10);
    await logActivity(userId, 'add_wishlist', 'wishlist', null, null, destination);
    return true;
  } catch (e) {
    if (e.code === 11000) return false; // duplicate
    throw e;
  }
}

async function removeWishlistItem(userId, destination) {
  return col('wishlist').deleteOne({ user_id: userId, destination });
}

// ══════════════════════════════════════════════════════════════════════════════
// BOOKINGS
// ══════════════════════════════════════════════════════════════════════════════
async function createBooking(userId, data) {
  const ref = 'WDR-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const result = await col('bookings').insertOne({
    user_id:       userId,
    trip_id:       data.trip_id    || null,
    booking_ref:   ref,
    type:          data.type,
    destination:   data.destination,
    provider:      data.provider   || null,
    amount:        parseFloat(data.amount),
    currency:      data.currency   || 'INR',
    status:        'confirmed',
    checkin_date:  data.checkin_date  || null,
    checkout_date: data.checkout_date || null,
    travelers:     data.travelers  || 1,
    confirmation:  null,
    notes:         data.notes      || null,
    created_at:    now(),
  });
  await addPoints(userId, 200);
  await addNotification(userId, 'success', 'Booking Confirmed 🎉',
    `${data.type} to ${data.destination} confirmed. Ref: ${ref}`, '/dashboard');
  await logActivity(userId, 'create_booking', 'bookings', result.insertedId.toHexString());
  return { id: result.insertedId.toHexString(), ref };
}

async function getUserBookings(userId) {
  const docs = await col('bookings').find({ user_id: userId }).sort({ created_at: -1 }).toArray();
  return docs.map(toDoc);
}

async function getAllBookings({ limit = 50, offset = 0 } = {}) {
  const pipeline = [
    { $sort: { created_at: -1 } },
    { $skip:  offset },
    { $limit: limit },
    { $lookup: { from: 'users', localField: 'user_id', foreignField: '_id', as: '_u' } },
    { $unwind: { path: '$_u', preserveNullAndEmptyArrays: true } },
    { $addFields: { full_name: '$_u.full_name' } },
    { $project: { _u: 0 } },
  ];
  return (await col('bookings').aggregate(pipeline).toArray()).map(toDoc);
}

async function getBookingCount() { return col('bookings').countDocuments(); }

async function getTotalRevenue() {
  const result = await col('bookings').aggregate([
    { $match: { status: 'confirmed' } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]).toArray();
  return result[0]?.total || 0;
}

// ══════════════════════════════════════════════════════════════════════════════
// REVIEWS
// ══════════════════════════════════════════════════════════════════════════════
async function addReview(userId, { destination, rating, title, body, trip_date }) {
  const result = await col('reviews').insertOne({
    user_id:     userId,
    destination,
    rating:      parseInt(rating),
    title:       title     || null,
    body:        body      || null,
    trip_date:   trip_date || null,
    helpful:     0,
    created_at:  now(),
  });
  await addPoints(userId, 50);
  await logActivity(userId, 'add_review', 'reviews', result.insertedId.toHexString());
  return result;
}

async function getDestinationReviews(destination) {
  const pipeline = [
    { $match: { destination: { $regex: destination, $options: 'i' } } },
    { $sort: { created_at: -1 } },
    { $lookup: { from: 'users', localField: 'user_id', foreignField: '_id', as: '_u' } },
    { $unwind: { path: '$_u', preserveNullAndEmptyArrays: true } },
    { $addFields: { full_name: '$_u.full_name' } },
    { $project: { _u: 0 } },
  ];
  return (await col('reviews').aggregate(pipeline).toArray()).map(toDoc);
}

async function getUserReviews(userId) {
  const docs = await col('reviews').find({ user_id: userId }).sort({ created_at: -1 }).toArray();
  return docs.map(toDoc);
}

// ══════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS
// ══════════════════════════════════════════════════════════════════════════════
async function addNotification(userId, type, title, message, link) {
  await col('notifications').insertOne({
    user_id:    userId,
    type,
    title,
    message,
    link:       link || null,
    is_read:    false,
    created_at: now(),
  });
}

async function getUserNotifications(userId, limit = 20) {
  const docs = await col('notifications').find({ user_id: userId }).sort({ created_at: -1 }).limit(limit).toArray();
  return docs.map(toDoc);
}

async function markNotificationsRead(userId) {
  await col('notifications').updateMany({ user_id: userId }, { $set: { is_read: true } });
}

async function getUnreadCount(userId) {
  return col('notifications').countDocuments({ user_id: userId, is_read: false });
}

// ══════════════════════════════════════════════════════════════════════════════
// ACTIVITY LOG
// ══════════════════════════════════════════════════════════════════════════════
async function logActivity(userId, action, entity, entityId, ip, meta) {
  try {
    await col('activity_log').insertOne({
      user_id:   userId || null,
      action,
      entity:    entity   || null,
      entity_id: entityId || null,
      ip:        ip       || null,
      meta:      meta     ? JSON.stringify(meta) : null,
      created_at: now(),
    });
  } catch {} // non-critical, swallow errors
}

async function getUserActivity(userId, limit = 30) {
  const docs = await col('activity_log').find({ user_id: userId }).sort({ created_at: -1 }).limit(limit).toArray();
  return docs.map(toDoc);
}

async function getAllActivity({ limit = 100, offset = 0 } = {}) {
  const pipeline = [
    { $sort: { created_at: -1 } },
    { $skip:  offset },
    { $limit: limit },
    { $lookup: { from: 'users', localField: 'user_id', foreignField: '_id', as: '_u' } },
    { $unwind: { path: '$_u', preserveNullAndEmptyArrays: true } },
    { $addFields: { full_name: '$_u.full_name', email: '$_u.email' } },
    { $project: { _u: 0 } },
  ];
  return (await col('activity_log').aggregate(pipeline).toArray()).map(toDoc);
}

// ══════════════════════════════════════════════════════════════════════════════
// RATE LIMITING (in-DB)
// ══════════════════════════════════════════════════════════════════════════════
async function checkRateLimit(key, maxHits = 10, windowSecs = 3600) {
  const windowStart = new Date(Date.now() - windowSecs * 1000);
  const doc = await col('rate_limits').findOne({ key });

  if (!doc || new Date(doc.window_start) < windowStart) {
    await col('rate_limits').updateOne(
      { key },
      { $set: { hits: 1, window_start: now() } },
      { upsert: true }
    );
    return { allowed: true, remaining: maxHits - 1 };
  }

  if (doc.hits >= maxHits) {
    const retryAfter = Math.ceil((new Date(doc.window_start).getTime() + windowSecs * 1000 - Date.now()) / 1000);
    return { allowed: false, remaining: 0, retryAfter };
  }

  await col('rate_limits').updateOne({ key }, { $inc: { hits: 1 } });
  return { allowed: true, remaining: maxHits - doc.hits - 1 };
}

// ══════════════════════════════════════════════════════════════════════════════
// CHAT MESSAGES
// ══════════════════════════════════════════════════════════════════════════════
async function saveChatMessage(sessionId, userId, role, content) {
  await col('chat_messages').insertOne({
    session_id: sessionId,
    user_id:    userId || null,
    role,
    content:    String(content).slice(0, 4000),
    created_at: now(),
  });
}

async function getChatHistory(sessionId, userId, limit = 40) {
  const docs = await col('chat_messages')
    .find({ session_id: sessionId })
    .sort({ created_at: 1 })
    .limit(limit)
    .toArray();
  return docs.map(d => ({
    role:       d.role,
    content:    d.content,
    created_at: Math.floor(new Date(d.created_at).getTime() / 1000),
  }));
}

async function getUserChatSessions(userId, limit = 20) {
  return col('chat_messages').aggregate([
    { $match: { user_id: userId } },
    { $sort:  { created_at: 1 } },
    { $group: {
      _id:           '$session_id',
      started:       { $first: '$created_at' },
      msg_count:     { $sum: 1 },
      first_message: { $first: { $cond: [{ $eq: ['$role', 'user'] }, '$content', '$$REMOVE'] } },
    }},
    { $project: { session_id: '$_id', started: 1, msg_count: 1, first_message: 1, _id: 0 } },
    { $sort:  { started: -1 } },
    { $limit: limit },
  ]).toArray();
}

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN ANALYTICS
// ══════════════════════════════════════════════════════════════════════════════
async function getAdminStats() {
  const dayAgo  = new Date(Date.now() -   86400 * 1000);
  const weekAgo = new Date(Date.now() - 7 * 86400 * 1000);

  const [users, usersToday, usersWeek, trips, tripsToday,
         bookings, revenue, activeSessions, reviews, wishlistItems] = await Promise.all([
    col('users').countDocuments(),
    col('users').countDocuments({ created_at: { $gt: dayAgo  } }),
    col('users').countDocuments({ created_at: { $gt: weekAgo } }),
    col('trips').countDocuments(),
    col('trips').countDocuments({ created_at: { $gt: dayAgo } }),
    col('bookings').countDocuments(),
    col('bookings').aggregate([
      { $match: { status: 'confirmed' } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]).toArray().then(r => r[0]?.total || 0),
    col('sessions').countDocuments({ expires_at: { $gt: new Date() } }),
    col('reviews').countDocuments(),
    col('wishlist').countDocuments(),
  ]);

  return { users, users_today: usersToday, users_week: usersWeek,
    trips, trips_today: tripsToday, bookings, revenue,
    active_sessions: activeSessions, reviews, wishlist_items: wishlistItems };
}

async function getSignupsByDay(days = 30) {
  const since = new Date(Date.now() - days * 86400 * 1000);
  return col('users').aggregate([
    { $match: { created_at: { $gt: since } } },
    { $group: {
      _id:   { $dateToString: { format: '%Y-%m-%d', date: '$created_at' } },
      count: { $sum: 1 },
    }},
    { $project: { day: '$_id', count: 1, _id: 0 } },
    { $sort: { day: 1 } },
  ]).toArray();
}

async function getTopDestinations(limit = 10) {
  return col('trips').aggregate([
    { $group:   { _id: '$destination', count: { $sum: 1 } } },
    { $project: { destination: '$_id', count: 1, _id: 0 } },
    { $sort:    { count: -1 } },
    { $limit:   limit },
  ]).toArray();
}

// ══════════════════════════════════════════════════════════════════════════════
// EXPORTS — same surface as db/database.js
// ══════════════════════════════════════════════════════════════════════════════

module.exports = {
  init,
  // Keep getDb() export for compat (returns the raw mongo db object)
  getDb: () => require('./connection').getDb(),
  verifyPassword,

  // Users
  createUser, getUserByEmail, getUserById, getAllUsers, getUserCount,
  updateLastLogin, updateUser, setUserActive, addPoints,
  verifyEmail, setResetToken, resetPassword, recordFailedLogin, isLocked,

  // Sessions
  createSession, getSession, deleteSession, deleteUserSessions,
  cleanExpiredSessions, getActiveSessions,

  // Trips
  getUserTrips, getTripById, createTrip, updateTrip, deleteTrip,
  getAllTrips, getTripCount,

  // Expenses
  getTripExpenses, addExpense, deleteExpense, getExpenseSummary,

  // Wishlist
  getUserWishlist, addWishlistItem, removeWishlistItem,

  // Bookings
  createBooking, getUserBookings, getAllBookings, getBookingCount, getTotalRevenue,

  // Reviews
  addReview, getDestinationReviews, getUserReviews,

  // Notifications
  addNotification, getUserNotifications, markNotificationsRead, getUnreadCount,

  // Activity
  logActivity, getUserActivity, getAllActivity,

  // Rate limit
  checkRateLimit,

  // Admin
  getAdminStats, getTopDestinations, getSignupsByDay,

  // Chat
  saveChatMessage, getChatHistory, getUserChatSessions,
};