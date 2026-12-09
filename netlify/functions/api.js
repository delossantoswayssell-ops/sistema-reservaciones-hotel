'use strict';

const crypto = require('node:crypto');
const express = require('express');
const cookieSession = require('cookie-session');
const serverless = require('serverless-http');
const { createClient } = require('@libsql/client');

const app = express();
const passwordHash = (password) => {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
};

function passwordMatches(password, storedHash) {
  const [saltHex, hashHex] = String(storedHash || '').split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function validateSqlConsoleQuery(input) {
  if (typeof input !== 'string' || input.length > 2000) {
    return { error: 'La consulta debe tener menos de 2000 caracteres.' };
  }
  let query = input.trim();
  if (query.endsWith(';')) query = query.slice(0, -1).trimEnd();
  if (!/^SELECT\b/i.test(query)) {
    return { error: 'Solo se permiten consultas SELECT de lectura.' };
  }
  const scan = query.replace(/'(?:''|[^'])*'/g, "''");
  if (/[;]|--|\/\*|\*\//.test(scan)) {
    return { error: 'No se permiten varias instrucciones ni comentarios SQL.' };
  }
  const sourceKeywords = [...scan.matchAll(/\b(?:FROM|JOIN)\b/gi)];
  const sources = [...scan.matchAll(/\b(?:FROM|JOIN)\s+(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([a-z_][a-z0-9_]*))/gi)];
  const allowedTables = new Set(['guests', 'rooms', 'reservations']);
  if (sources.length !== sourceKeywords.length ||
      sources.some((match) => !allowedTables.has((match[1] || match[2] || match[3] || match[4]).toLowerCase()))) {
    return { error: 'Solo puedes consultar las tablas guests, rooms y reservations.' };
  }
  const fromSegments = [...scan.matchAll(/\bFROM\b([\s\S]*?)(?=\bWHERE\b|\bGROUP\s+BY\b|\bHAVING\b|\bORDER\s+BY\b|\bLIMIT\b|\bUNION\b|\bEXCEPT\b|\bINTERSECT\b|$)/gi)];
  if (fromSegments.some((match) => match[1].includes(','))) {
    return { error: 'Relaciona las tablas con JOIN en lugar de separarlas con comas.' };
  }
  return { query };
}

function text(value, maxLength = 200) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function validId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const asyncRoute = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function requireAuth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  next();
}

function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.session?.user || !roles.includes(req.session.user.role)) {
      return res.status(403).json({ error: 'No tienes permiso para realizar esta acción.' });
    }
    next();
  };
}

let client;
let initialization;

function configuredClient() {
  if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN || !process.env.SESSION_SECRET) {
    throw new Error('Configura TURSO_DATABASE_URL, TURSO_AUTH_TOKEN y SESSION_SECRET en las variables de entorno de Netlify.');
  }
  if (!client) {
    client = createClient({
      url: process.env.TURSO_DATABASE_URL,
      authToken: process.env.TURSO_AUTH_TOKEN
    });
  }
  return client;
}

async function execute(sql, args = []) {
  if (typeof sql === 'object') {
    return configuredClient().execute(sql);
  }
  return configuredClient().execute({ sql, args });
}

async function rows(sql, args = []) {
  const result = await execute(sql, args);
  return result.rows.map((row) => ({ ...row }));
}

async function one(sql, args = []) {
  return (await rows(sql, args))[0];
}

async function initialize() {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS guests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, document TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK (type IN ('Individual','Doble','Suite','Familiar')),
      price REAL NOT NULL CHECK (price >= 0),
      status TEXT NOT NULL CHECK (status IN ('Disponible','Ocupada','Mantenimiento')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE RESTRICT,
      room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE RESTRICT,
      check_in TEXT NOT NULL, check_out TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Confirmada','En curso','Finalizada','Cancelada')),
      notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (check_out > check_in)
    )`,
    `CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('Administrador','Recepcionista','Huésped')),
      guest_id INTEGER REFERENCES guests(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS report_files (
      filename TEXT PRIMARY KEY, content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS backups (
      filename TEXT PRIMARY KEY, content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS idx_reservations_room_dates ON reservations(room_id, check_in, check_out)',
    'CREATE INDEX IF NOT EXISTS idx_reservations_guest ON reservations(guest_id)'
  ];
  for (const statement of ddl) await execute(statement);
  await seedDemoData();
}

async function seedDemoData() {
  const seeded = await one("SELECT value FROM app_meta WHERE key = 'demo_seeded'");
  if (seeded?.value !== '1') {

  const guests = [
    ['DOC-1001', 'Valeria Montes', '555-0101', 'valeria@example.test'],
    ['DOC-1002', 'Mateo Rivas', '555-0102', 'mateo@example.test'],
    ['DOC-1003', 'Camila Duarte', '555-0103', 'camila@example.test'],
    ['DOC-1004', 'Andrés Pineda', '555-0104', 'andres@example.test'],
    ['DOC-1005', 'Sofía Beltrán', '555-0105', 'sofia@example.test']
  ];
  for (const guest of guests) {
    await execute({
      sql: 'INSERT OR IGNORE INTO guests (document, name, phone, email) VALUES (?, ?, ?, ?)',
      args: guest
    });
  }

  const roomList = [
    ['101', 'Individual', 72, 'Disponible'], ['102', 'Doble', 105, 'Ocupada'],
    ['201', 'Suite', 185, 'Disponible'], ['202', 'Familiar', 160, 'Mantenimiento'],
    ['301', 'Doble', 118, 'Disponible']
  ];
  for (const room of roomList) {
    await execute({
      sql: 'INSERT OR IGNORE INTO rooms (number, type, price, status) VALUES (?, ?, ?, ?)',
      args: room
    });
  }

  const guestId = async (document) => {
    const guest = await one('SELECT id FROM guests WHERE document = ?', [document]);
    if (!guest) throw new Error(`No se encontró el huésped de demostración ${document}.`);
    return Number(guest.id);
  };
  const roomId = async (number) => {
    const room = await one('SELECT id FROM rooms WHERE number = ?', [number]);
    if (!room) throw new Error(`No se encontró la habitación de demostración ${number}.`);
    return Number(room.id);
  };

  const userCount = Number((await one('SELECT COUNT(*) AS count FROM users')).count);
  if (userCount === 0) {
    const initialUsers = [
      ['admin', 'wayssell01010', 'Administrador', null],
      ['recepcion', 'wayssell01010', 'Recepcionista', null],
      ['huesped', 'wayssell01010', 'Huésped', await guestId('DOC-1001')]
    ];
    for (const [username, password, role, linkedGuest] of initialUsers) {
      await execute({
        sql: 'INSERT OR IGNORE INTO users (username, password_hash, role, guest_id) VALUES (?, ?, ?, ?)',
        args: [username, passwordHash(password), role, linkedGuest]
      });
    }
  }

  const reservationCount = Number((await one('SELECT COUNT(*) AS count FROM reservations')).count);
  if (reservationCount === 0) {
    const today = new Date();
    const offsetDate = (offset) => {
      const date = new Date(today);
      date.setDate(date.getDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    const demoReservations = [
      ['DOC-1001', '101', -35, -32, 'Finalizada', 'Salida temprana solicitada'],
      ['DOC-1002', '102', -2, 2, 'En curso', 'Llegada después de las 18:00'],
      ['DOC-1003', '201', 4, 8, 'Confirmada', 'Cuna solicitada'],
      ['DOC-1004', '301', 8, 11, 'Confirmada', ''],
      ['DOC-1005', '101', 13, 16, 'Confirmada', ''],
      ['DOC-1001', '202', -60, -57, 'Cancelada', 'Cancelación por cambio de planes'],
      ['DOC-1003', '102', -20, -17, 'Finalizada', ''],
      ['DOC-1004', '201', 20, 23, 'Confirmada', 'Celebración especial']
    ];
    for (const [document, number, start, end, status, notes] of demoReservations) {
      await execute({
        sql: `INSERT INTO reservations (guest_id, room_id, check_in, check_out, status, notes)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [await guestId(document), await roomId(number), offsetDate(start), offsetDate(end), status, notes]
      });
    }
  }

  await execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('demo_seeded', '1')");
  }

  const guest = await one("SELECT id FROM guests WHERE document = 'DOC-1001'");
  const guestId = guest ? Number(guest.id) : null;
  const accounts = [
    ['admin', 'Administrador', null],
    ['recepcion', 'Recepcionista', null],
    ['huesped', 'Huésped', guestId]
  ];
  for (const [username, role, linkedGuest] of accounts) {
    await execute(
      `INSERT INTO users (username, password_hash, role, guest_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET
         password_hash = excluded.password_hash,
         role = excluded.role,
         guest_id = excluded.guest_id`,
      [username, passwordHash('wayssell01010'), role, linkedGuest]
    );
  }
}

function ensureInitialized() {
  if (!initialization) {
    initialization = initialize().catch((error) => {
      initialization = null;
      throw error;
    });
  }
  return initialization;
}

app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(cookieSession({
  name: 'hotel.sid',
  keys: [process.env.SESSION_SECRET || 'missing-netlify-session-secret'],
  httpOnly: true,
  sameSite: 'strict',
  secure: Boolean(process.env.CONTEXT && process.env.CONTEXT !== 'dev'),
  maxAge: 8 * 60 * 60 * 1000
}));

const reportNames = {
  status: 'Reservaciones por estado',
  agenda: 'Agenda de reservaciones',
  room: 'Reservaciones por habitación',
  guests: 'Huéspedes registrados'
};

function reportRows(type) {
  if (type === 'status') {
    return rows('SELECT status, COUNT(*) AS total FROM reservations GROUP BY status ORDER BY status');
  }
  if (type === 'agenda') {
    return rows(`SELECT r.id, g.name AS guest, rm.number AS room, rm.type AS room_type,
      r.check_in, r.check_out, r.status FROM reservations r
      JOIN guests g ON g.id = r.guest_id JOIN rooms rm ON rm.id = r.room_id
      ORDER BY r.check_in, rm.number`);
  }
  if (type === 'room') {
    return rows(`SELECT rm.number AS room, rm.type AS room_type, COUNT(r.id) AS reservations,
      COALESCE(SUM(CASE WHEN r.status != 'Cancelada' THEN
        (julianday(r.check_out) - julianday(r.check_in)) * rm.price ELSE 0 END), 0) AS estimated_revenue
      FROM rooms rm LEFT JOIN reservations r ON r.room_id = rm.id
      GROUP BY rm.id ORDER BY rm.number`);
  }
  if (type === 'guests') {
    return rows(`SELECT g.document, g.name, g.phone, g.email, COUNT(r.id) AS reservations
      FROM guests g LEFT JOIN reservations r ON r.guest_id = g.id
      GROUP BY g.id ORDER BY g.name COLLATE NOCASE`);
  }
  throw new Error('Reporte no válido');
}

app.use('/api', (req, res, next) => {
  ensureInitialized().then(next).catch(next);
});

app.post('/api/login', asyncRoute(async (req, res) => {
  const username = text(req.body?.username, 60);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = await one(`SELECT id, username, password_hash, role, guest_id
    FROM users WHERE username = ? COLLATE NOCASE`, [username]);
  if (!user || !passwordMatches(password, user.password_hash)) {
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }
  req.session = {
    user: {
      id: Number(user.id),
      username: user.username,
      role: user.role,
      guestId: user.guest_id === null ? null : Number(user.guest_id)
    }
  };
  res.json({ user: req.session.user });
}));

app.post('/api/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => res.json({ user: req.session.user }));

app.post('/api/sql', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  const validated = validateSqlConsoleQuery(req.body?.query);
  if (validated.error) return res.status(400).json({ error: validated.error });
  const result = await execute(`SELECT * FROM (${validated.query}) AS sql_result LIMIT 201`);
  const rows = result.rows.slice(0, 200).map((row) => ({ ...row }));
  res.json({
    columns: result.columns,
    rows,
    truncated: result.rows.length > 200
  });
}));

app.get('/api/guests', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  res.json(await rows('SELECT id, document, name, phone, email, created_at FROM guests ORDER BY name COLLATE NOCASE'));
}));

app.post('/api/guests', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const guest = [text(req.body?.document, 50), text(req.body?.name, 120), text(req.body?.phone, 40), text(req.body?.email, 160)];
  if (!guest[0] || !guest[1]) return res.status(400).json({ error: 'Documento y nombre son obligatorios.' });
  const result = await execute('INSERT INTO guests (document, name, phone, email) VALUES (?, ?, ?, ?)', guest);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
}));

app.put('/api/guests/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  const guest = [text(req.body?.document, 50), text(req.body?.name, 120), text(req.body?.phone, 40), text(req.body?.email, 160)];
  if (!id || !guest[0] || !guest[1]) return res.status(400).json({ error: 'Documento y nombre válidos son obligatorios.' });
  const result = await execute('UPDATE guests SET document = ?, name = ?, phone = ?, email = ? WHERE id = ?', [...guest, id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Huésped no encontrado.' });
  res.json({ ok: true });
}));

app.delete('/api/guests/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  const result = await execute('DELETE FROM guests WHERE id = ?', [id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Huésped no encontrado.' });
  res.json({ ok: true });
}));

app.get('/api/rooms', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  res.json(await rows('SELECT id, number, type, price, status, created_at FROM rooms ORDER BY number COLLATE NOCASE'));
}));

function roomInput(body) {
  const number = text(body?.number, 20);
  const type = text(body?.type, 30);
  const price = Number(body?.price);
  const status = text(body?.status, 30);
  if (!number || !['Individual', 'Doble', 'Suite', 'Familiar'].includes(type) ||
      !Number.isFinite(price) || price < 0 ||
      !['Disponible', 'Ocupada', 'Mantenimiento'].includes(status)) return null;
  return [number, type, price, status];
}

app.post('/api/rooms', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const room = roomInput(req.body);
  if (!room) return res.status(400).json({ error: 'Revisa número, tipo, precio y estado de la habitación.' });
  const result = await execute('INSERT INTO rooms (number, type, price, status) VALUES (?, ?, ?, ?)', room);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
}));

app.put('/api/rooms/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  const room = roomInput(req.body);
  if (!id || !room) return res.status(400).json({ error: 'Revisa número, tipo, precio y estado de la habitación.' });
  const result = await execute('UPDATE rooms SET number = ?, type = ?, price = ?, status = ? WHERE id = ?', [...room, id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Habitación no encontrada.' });
  res.json({ ok: true });
}));

app.delete('/api/rooms/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  const result = await execute('DELETE FROM rooms WHERE id = ?', [id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Habitación no encontrada.' });
  res.json({ ok: true });
}));

async function reservationInput(body, reservationId = 0) {
  const guestId = validId(body?.guest_id);
  const roomId = validId(body?.room_id);
  const checkIn = text(body?.check_in, 10);
  const checkOut = text(body?.check_out, 10);
  const status = text(body?.status, 30);
  const notes = text(body?.notes, 1000);
  if (!guestId || !roomId || !validDate(checkIn) || !validDate(checkOut) || checkOut <= checkIn ||
      !['Confirmada', 'En curso', 'Finalizada', 'Cancelada'].includes(status)) {
    return { error: 'Completa huésped, habitación, fechas válidas y estado.' };
  }
  const room = await one('SELECT status FROM rooms WHERE id = ?', [roomId]);
  if (!room) return { error: 'La habitación seleccionada no existe.' };
  if (room.status === 'Mantenimiento' && status !== 'Cancelada') {
    return { error: 'No se puede reservar una habitación en mantenimiento.' };
  }
  const overlap = await one(`SELECT id FROM reservations WHERE room_id = ? AND status != 'Cancelada'
    AND check_in < ? AND check_out > ? AND id != ?`, [roomId, checkOut, checkIn, reservationId]);
  if (overlap && status !== 'Cancelada') return { error: 'La habitación ya tiene una reservación en esas fechas.' };
  if (!await one('SELECT id FROM guests WHERE id = ?', [guestId])) return { error: 'El huésped seleccionado no existe.' };
  return { guestId, roomId, checkIn, checkOut, status, notes };
}

app.get('/api/reservations', requireAuth, asyncRoute(async (req, res) => {
  if (req.session.user.role === 'Huésped') {
    if (!req.session.user.guestId) return res.json([]);
    return res.json(await rows(`SELECT r.id, r.guest_id, r.room_id, g.name AS guest_name,
      rm.number AS room_number, rm.type AS room_type, rm.price AS room_price,
      r.check_in, r.check_out, r.status, r.notes
      FROM reservations r JOIN guests g ON g.id = r.guest_id JOIN rooms rm ON rm.id = r.room_id
      WHERE r.guest_id = ? ORDER BY r.check_in DESC`, [req.session.user.guestId]));
  }
  if (!['Administrador', 'Recepcionista'].includes(req.session.user.role)) {
    return res.status(403).json({ error: 'No tienes permiso para consultar reservaciones.' });
  }
  res.json(await rows(`SELECT r.id, r.guest_id, r.room_id, g.name AS guest_name,
    rm.number AS room_number, rm.type AS room_type, rm.price AS room_price,
    r.check_in, r.check_out, r.status, r.notes
    FROM reservations r JOIN guests g ON g.id = r.guest_id JOIN rooms rm ON rm.id = r.room_id
    ORDER BY r.check_in DESC, r.id DESC`));
}));

app.post('/api/reservations', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const value = await reservationInput(req.body);
  if (value.error) return res.status(400).json({ error: value.error });
  const result = await execute(`INSERT INTO reservations (guest_id, room_id, check_in, check_out, status, notes)
    VALUES (?, ?, ?, ?, ?, ?)`, [value.guestId, value.roomId, value.checkIn, value.checkOut, value.status, value.notes]);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
}));

app.put('/api/reservations/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  const value = await reservationInput(req.body, id);
  if (value.error) return res.status(400).json({ error: value.error });
  const result = await execute(`UPDATE reservations SET guest_id = ?, room_id = ?, check_in = ?, check_out = ?, status = ?, notes = ?
    WHERE id = ?`, [value.guestId, value.roomId, value.checkIn, value.checkOut, value.status, value.notes, id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Reservación no encontrada.' });
  res.json({ ok: true });
}));

app.delete('/api/reservations/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  const result = await execute('DELETE FROM reservations WHERE id = ?', [id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Reservación no encontrada.' });
  res.json({ ok: true });
}));

app.get('/api/users', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  res.json(await rows(`SELECT u.id, u.username, u.role, u.guest_id, g.name AS guest_name, u.created_at
    FROM users u LEFT JOIN guests g ON g.id = u.guest_id ORDER BY u.username COLLATE NOCASE`));
}));

app.post('/api/users', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  const username = text(req.body?.username, 60);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = text(req.body?.role, 30);
  let guestId = req.body?.guest_id ? validId(req.body.guest_id) : null;
  if (!/^[\p{L}\p{N}_.-]{3,60}$/u.test(username) || password.length < 12 ||
      !['Administrador', 'Recepcionista', 'Huésped'].includes(role)) {
    return res.status(400).json({ error: 'El usuario debe tener 3-60 caracteres y la contraseña al menos 12.' });
  }
  if (role === 'Huésped') {
    if (!guestId || !await one('SELECT id FROM guests WHERE id = ?', [guestId])) {
      return res.status(400).json({ error: 'Vincula la cuenta con un huésped existente.' });
    }
  } else guestId = null;
  const result = await execute('INSERT INTO users (username, password_hash, role, guest_id) VALUES (?, ?, ?, ?)',
    [username, passwordHash(password), role, guestId]);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
}));

app.put('/api/users/:id/password', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!id || password.length < 12) return res.status(400).json({ error: 'La contraseña debe tener al menos 12 caracteres.' });
  const result = await execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash(password), id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Usuario no encontrado.' });
  res.json({ ok: true });
}));

app.delete('/api/users/:id', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  if (id === req.session.user.id) return res.status(400).json({ error: 'No puedes eliminar tu propia cuenta.' });
  const count = Number((await one('SELECT COUNT(*) AS count FROM users')).count);
  if (count <= 1) return res.status(400).json({ error: 'Debe quedar al menos una cuenta.' });
  const result = await execute('DELETE FROM users WHERE id = ?', [id]);
  if (!result.rowsAffected) return res.status(404).json({ error: 'Usuario no encontrado.' });
  res.json({ ok: true });
}));

app.get('/api/reports/:type', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  if (!reportNames[req.params.type]) return res.status(404).json({ error: 'Reporte no encontrado.' });
  res.json({ title: reportNames[req.params.type], rows: await reportRows(req.params.type) });
}));

app.post('/api/reports/:type/json', requireAuth, allowRoles('Administrador', 'Recepcionista'), asyncRoute(async (req, res) => {
  const type = req.params.type;
  if (!reportNames[type]) return res.status(404).json({ error: 'Reporte no encontrado.' });
  const report = { report: reportNames[type], generatedAt: new Date().toISOString(), rows: await reportRows(type) };
  const filename = `${type}_${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.json`;
  await execute('INSERT INTO report_files (filename, content) VALUES (?, ?)', [filename, JSON.stringify(report)]);
  res.status(201).json({ filename });
}));

app.get('/api/files', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  const [reports, backups] = await Promise.all([
    rows('SELECT filename FROM report_files ORDER BY created_at DESC'),
    rows('SELECT filename FROM backups ORDER BY created_at DESC')
  ]);
  res.json({ reports: reports.map((file) => file.filename), backups: backups.map((file) => file.filename) });
}));

async function createSnapshot() {
  const [guests, rooms, users, reservations, reportFiles] = await Promise.all([
    rows('SELECT * FROM guests'), rows('SELECT * FROM rooms'), rows('SELECT * FROM users'),
    rows('SELECT * FROM reservations'), rows('SELECT * FROM report_files')
  ]);
  return { version: 1, createdAt: new Date().toISOString(), guests, rooms, users, reservations, reportFiles };
}

app.post('/api/backups', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  const filename = `respaldo_${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.json`;
  const snapshot = await createSnapshot();
  await execute('INSERT INTO backups (filename, content) VALUES (?, ?)', [filename, JSON.stringify(snapshot)]);
  res.status(201).json({ filename });
}));

app.post('/api/backups/restore', requireAuth, allowRoles('Administrador'), asyncRoute(async (req, res) => {
  const filename = text(req.body?.filename, 100);
  if (!/^respaldo_[\dTZ-]+\.json$/.test(filename)) return res.status(400).json({ error: 'Nombre de respaldo inválido.' });
  const backup = await one('SELECT content FROM backups WHERE filename = ?', [filename]);
  if (!backup) return res.status(404).json({ error: 'No se encontró el respaldo.' });
  const snapshot = JSON.parse(backup.content);
  if (snapshot.version !== 1 || !['guests', 'rooms', 'users', 'reservations', 'reportFiles']
    .every((key) => Array.isArray(snapshot[key]))) {
    return res.status(400).json({ error: 'El archivo no es un respaldo válido de esta aplicación.' });
  }
  const safetyName = `respaldo_${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.json`;
  await execute('INSERT INTO backups (filename, content) VALUES (?, ?)', [safetyName, JSON.stringify(await createSnapshot())]);
  const tx = await configuredClient().transaction('write');
  try {
    for (const table of ['reservations', 'users', 'report_files', 'guests', 'rooms']) {
      await tx.execute(`DELETE FROM ${table}`);
    }
    for (const guest of snapshot.guests) {
      await tx.execute(`INSERT INTO guests (id, document, name, phone, email, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [guest.id, guest.document, guest.name, guest.phone, guest.email, guest.created_at]);
    }
    for (const room of snapshot.rooms) {
      await tx.execute(`INSERT INTO rooms (id, number, type, price, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [room.id, room.number, room.type, room.price, room.status, room.created_at]);
    }
    for (const user of snapshot.users) {
      await tx.execute(`INSERT INTO users (id, username, password_hash, role, guest_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [user.id, user.username, user.password_hash, user.role, user.guest_id, user.created_at]);
    }
    for (const reservation of snapshot.reservations) {
      await tx.execute(`INSERT INTO reservations (id, guest_id, room_id, check_in, check_out, status, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [reservation.id, reservation.guest_id, reservation.room_id,
        reservation.check_in, reservation.check_out, reservation.status, reservation.notes, reservation.created_at]);
    }
    for (const report of snapshot.reportFiles) {
      await tx.execute('INSERT INTO report_files (filename, content, created_at) VALUES (?, ?, ?)',
        [report.filename, report.content, report.created_at]);
    }
    await tx.commit();
    res.json({ ok: true });
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}));

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  if (error.code?.startsWith('SQLITE_CONSTRAINT') || error.code === 'SERVER_ERROR') {
    return res.status(409).json({ error: 'No se puede completar la operación por un dato duplicado o una relación inválida.' });
  }
  res.status(500).json({ error: error.message || 'Ocurrió un error interno.' });
});

const expressHandler = serverless(app);

exports.handler = async (event, context) => {
  try {
    await ensureInitialized();
  } catch (error) {
    console.error(error);
    return {
      statusCode: 503,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ error: error.message || 'No se pudo inicializar la base de datos.' })
    };
  }

  const functionPrefix = '/.netlify/functions/api';
  let requestPath = event.path || '/';
  if (requestPath.startsWith(functionPrefix)) requestPath = requestPath.slice(functionPrefix.length) || '/';
  if (!requestPath.startsWith('/api/')) requestPath = `/api${requestPath === '/' ? '' : requestPath}`;
  const normalizedEvent = { ...event, path: requestPath };
  return expressHandler(normalizedEvent, context);
};
