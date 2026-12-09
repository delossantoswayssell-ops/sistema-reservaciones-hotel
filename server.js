'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const Database = require('better-sqlite3');
const queries = require('./consultas');

const root = __dirname;
const config = require('./config.json');
const dataDirectory = path.join(root, 'data');
const databasePath = path.join(root, config.databasePath);
const backupDirectory = path.join(root, config.backupDirectory);
const reportDirectory = path.join(root, config.reportDirectory);
const publicDirectory = path.join(root, 'public');

for (const directory of [dataDirectory, backupDirectory, reportDirectory]) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
}

function openDatabase() {
  const connection = new Database(databasePath);
  connection.pragma('foreign_keys = ON');
  connection.pragma('journal_mode = WAL');
  connection.pragma('busy_timeout = 5000');
  connection.exec(fs.readFileSync(path.join(root, 'database.sql'), 'utf8'));
  return connection;
}

let db = openDatabase();
const secretPath = path.join(dataDirectory, 'session.secret');
if (!fs.existsSync(secretPath)) {
  fs.writeFileSync(secretPath, crypto.randomBytes(48), { mode: 0o600, flag: 'wx' });
}
const sessionSecret = fs.readFileSync(secretPath);

function passwordHash(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function passwordMatches(password, storedHash) {
  const [saltHex, hashHex] = String(storedHash).split(':');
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

function seedDemoData() {
  if (db.prepare('SELECT COUNT(*) AS count FROM guests').get().count === 0) {
    const addGuest = db.prepare(`
      INSERT INTO guests (document, name, phone, email) VALUES (?, ?, ?, ?)
    `);
    const guests = [
      ['DOC-1001', 'Valeria Montes', '555-0101', 'valeria@example.test'],
      ['DOC-1002', 'Mateo Rivas', '555-0102', 'mateo@example.test'],
      ['DOC-1003', 'Camila Duarte', '555-0103', 'camila@example.test'],
      ['DOC-1004', 'Andrés Pineda', '555-0104', 'andres@example.test'],
      ['DOC-1005', 'Sofía Beltrán', '555-0105', 'sofia@example.test']
    ];
    db.transaction((rows) => rows.forEach((row) => addGuest.run(...row)))(guests);
  }

  if (db.prepare('SELECT COUNT(*) AS count FROM rooms').get().count === 0) {
    const addRoom = db.prepare(`
      INSERT INTO rooms (number, type, price, status) VALUES (?, ?, ?, ?)
    `);
    const rooms = [
      ['101', 'Individual', 72, 'Disponible'],
      ['102', 'Doble', 105, 'Ocupada'],
      ['201', 'Suite', 185, 'Disponible'],
      ['202', 'Familiar', 160, 'Mantenimiento'],
      ['301', 'Doble', 118, 'Disponible']
    ];
    db.transaction((rows) => rows.forEach((row) => addRoom.run(...row)))(rooms);
  }

  const guestByDocument = (document) =>
    db.prepare('SELECT id FROM guests WHERE document = ?').get(document).id;
  const roomByNumber = (number) =>
    db.prepare('SELECT id FROM rooms WHERE number = ?').get(number).id;
  if (db.prepare('SELECT COUNT(*) AS count FROM reservations').get().count === 0) {
    const today = new Date();
    const dateOffset = (days) => {
      const date = new Date(today);
      date.setDate(date.getDate() + days);
      return date.toISOString().slice(0, 10);
    };
    const reservations = [
      ['DOC-1001', '101', -35, -32, 'Finalizada', 'Salida temprana solicitada'],
      ['DOC-1002', '102', -2, 2, 'En curso', 'Llegada después de las 18:00'],
      ['DOC-1003', '201', 4, 8, 'Confirmada', 'Cuna solicitada'],
      ['DOC-1004', '301', 8, 11, 'Confirmada', ''],
      ['DOC-1005', '101', 13, 16, 'Confirmada', ''],
      ['DOC-1001', '202', -60, -57, 'Cancelada', 'Cancelación por cambio de planes'],
      ['DOC-1003', '102', -20, -17, 'Finalizada', ''],
      ['DOC-1004', '201', 20, 23, 'Confirmada', 'Celebración especial']
    ];
    const insert = db.prepare(`
      INSERT INTO reservations (guest_id, room_id, check_in, check_out, status, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    db.transaction((rows) => rows.forEach(([document, number, start, end, status, notes]) =>
      insert.run(guestByDocument(document), roomByNumber(number), dateOffset(start), dateOffset(end), status, notes)
    ))(reservations);
  }

  const guestId = guestByDocument('DOC-1001');
  const upsertUser = db.prepare(`
    INSERT INTO users (username, password_hash, role, guest_id)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(username) DO UPDATE SET
      password_hash = excluded.password_hash,
      role = excluded.role,
      guest_id = excluded.guest_id
  `);
  const accounts = [
    ['admin', 'wayssell01010', 'Administrador', null],
    ['recepcion', 'wayssell01010', 'Recepcionista', null],
    ['huesped', 'wayssell01010', 'Huésped', guestId]
  ];
  db.transaction((rows) => rows.forEach(([username, password, role, linkedGuest]) =>
    upsertUser.run(username, passwordHash(password), role, linkedGuest)
  ))(accounts);
}

seedDemoData();

const app = express();
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, hsts: false }));
app.use(express.json({ limit: '100kb' }));
app.use(session({
  name: 'hotel.sid',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: false,
    maxAge: config.sessionMaxAgeHours * 60 * 60 * 1000
  }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.' }
});

function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  next();
}

function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.session.user || !roles.includes(req.session.user.role)) {
      return res.status(403).json({ error: 'No tienes permiso para realizar esta acción.' });
    }
    next();
  };
}

function text(value, maxLength = 200) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function handleDatabaseError(error, res) {
  if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
    return res.status(409).json({ error: 'Ya existe un registro con ese dato único.' });
  }
  if (error.code && error.code.startsWith('SQLITE_CONSTRAINT')) {
    return res.status(409).json({ error: 'No se puede completar la operación por una relación o regla de datos.' });
  }
  console.error(error);
  return res.status(500).json({ error: 'Ocurrió un error interno.' });
}

app.post('/api/login', loginLimiter, (req, res, next) => {
  const username = text(req.body?.username, 60);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = db.prepare(`
    SELECT id, username, password_hash, role, guest_id
    FROM users WHERE username = ? COLLATE NOCASE
  `).get(username);

  if (!user || !passwordMatches(password, user.password_hash)) {
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }
  req.session.regenerate((error) => {
    if (error) return next(error);
    req.session.user = {
      id: user.id,
      username: user.username,
      role: user.role,
      guestId: user.guest_id
    };
    return res.json({ user: req.session.user });
  });
});

app.post('/api/logout', (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('hotel.sid', { httpOnly: true, sameSite: 'strict' });
    res.json({ ok: true });
  });
});

app.get('/api/me', requireAuth, (req, res) => res.json({ user: req.session.user }));

app.post('/api/sql', requireAuth, allowRoles('Administrador'), (req, res) => {
  const validated = validateSqlConsoleQuery(req.body?.query);
  if (validated.error) return res.status(400).json({ error: validated.error });
  try {
    const statement = db.prepare(`SELECT * FROM (${validated.query}) AS sql_result LIMIT 201`);
    if (!statement.reader) return res.status(400).json({ error: 'Solo se permiten consultas de lectura.' });
    const result = statement.all();
    const columns = statement.columns().map((column) => column.name);
    res.json({ columns, rows: result.slice(0, 200), truncated: result.length > 200 });
  } catch (error) {
    res.status(400).json({ error: `No se pudo ejecutar la consulta: ${error.message}` });
  }
});

app.get('/api/guests', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  res.json(queries.getGuests(db));
});

app.post('/api/guests', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const guest = {
    document: text(req.body?.document, 50),
    name: text(req.body?.name, 120),
    phone: text(req.body?.phone, 40),
    email: text(req.body?.email, 160)
  };
  if (!guest.document || !guest.name) return res.status(400).json({ error: 'Documento y nombre son obligatorios.' });
  try {
    const result = db.prepare(`
      INSERT INTO guests (document, name, phone, email) VALUES (?, ?, ?, ?)
    `).run(guest.document, guest.name, guest.phone, guest.email);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch (error) { handleDatabaseError(error, res); }
});

app.put('/api/guests/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const id = validId(req.params.id);
  const { document, name, phone, email } = req.body || {};
  if (!id || !text(document, 50) || !text(name, 120)) {
    return res.status(400).json({ error: 'Documento y nombre válidos son obligatorios.' });
  }
  try {
    const result = db.prepare(`
      UPDATE guests SET document = ?, name = ?, phone = ?, email = ? WHERE id = ?
    `).run(text(document, 50), text(name, 120), text(phone, 40), text(email, 160), id);
    if (!result.changes) return res.status(404).json({ error: 'Huésped no encontrado.' });
    res.json({ ok: true });
  } catch (error) { handleDatabaseError(error, res); }
});

app.delete('/api/guests/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  try {
    const result = db.prepare('DELETE FROM guests WHERE id = ?').run(id);
    if (!result.changes) return res.status(404).json({ error: 'Huésped no encontrado.' });
    res.json({ ok: true });
  } catch (error) { handleDatabaseError(error, res); }
});

app.get('/api/rooms', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  res.json(queries.getRooms(db));
});

app.post('/api/rooms', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const number = text(req.body?.number, 20);
  const type = text(req.body?.type, 30);
  const price = Number(req.body?.price);
  const status = text(req.body?.status, 30);
  if (!number || !['Individual', 'Doble', 'Suite', 'Familiar'].includes(type) ||
      !Number.isFinite(price) || price < 0 ||
      !['Disponible', 'Ocupada', 'Mantenimiento'].includes(status)) {
    return res.status(400).json({ error: 'Revisa número, tipo, precio y estado de la habitación.' });
  }
  try {
    const result = db.prepare(`
      INSERT INTO rooms (number, type, price, status) VALUES (?, ?, ?, ?)
    `).run(number, type, price, status);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch (error) { handleDatabaseError(error, res); }
});

app.put('/api/rooms/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const id = validId(req.params.id);
  const number = text(req.body?.number, 20);
  const type = text(req.body?.type, 30);
  const price = Number(req.body?.price);
  const status = text(req.body?.status, 30);
  if (!id || !number || !['Individual', 'Doble', 'Suite', 'Familiar'].includes(type) ||
      !Number.isFinite(price) || price < 0 ||
      !['Disponible', 'Ocupada', 'Mantenimiento'].includes(status)) {
    return res.status(400).json({ error: 'Revisa número, tipo, precio y estado de la habitación.' });
  }
  try {
    const result = db.prepare(`
      UPDATE rooms SET number = ?, type = ?, price = ?, status = ? WHERE id = ?
    `).run(number, type, price, status, id);
    if (!result.changes) return res.status(404).json({ error: 'Habitación no encontrada.' });
    res.json({ ok: true });
  } catch (error) { handleDatabaseError(error, res); }
});

app.delete('/api/rooms/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  try {
    const result = db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
    if (!result.changes) return res.status(404).json({ error: 'Habitación no encontrada.' });
    res.json({ ok: true });
  } catch (error) { handleDatabaseError(error, res); }
});

function reservationInput(body, reservationId = null) {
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
  const room = db.prepare('SELECT status FROM rooms WHERE id = ?').get(roomId);
  if (!room) return { error: 'La habitación seleccionada no existe.' };
  if (room.status === 'Mantenimiento' && status !== 'Cancelada') {
    return { error: 'No se puede reservar una habitación en mantenimiento.' };
  }
  const overlap = db.prepare(`
    SELECT id FROM reservations
    WHERE room_id = ? AND status != 'Cancelada'
      AND check_in < ? AND check_out > ? AND id != ?
  `).get(roomId, checkOut, checkIn, reservationId || 0);
  if (overlap && status !== 'Cancelada') {
    return { error: 'La habitación ya tiene una reservación en esas fechas.' };
  }
  if (!db.prepare('SELECT id FROM guests WHERE id = ?').get(guestId)) {
    return { error: 'El huésped seleccionado no existe.' };
  }
  return { guestId, roomId, checkIn, checkOut, status, notes };
}

app.get('/api/reservations', requireAuth, (req, res) => {
  if (req.session.user.role === 'Huésped') {
    if (!req.session.user.guestId) return res.json([]);
    return res.json(queries.getReservations(db, req.session.user.guestId));
  }
  if (!['Administrador', 'Recepcionista'].includes(req.session.user.role)) {
    return res.status(403).json({ error: 'No tienes permiso para consultar reservaciones.' });
  }
  res.json(queries.getReservations(db));
});

app.post('/api/reservations', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const input = reservationInput(req.body);
  if (input.error) return res.status(400).json({ error: input.error });
  try {
    const result = db.prepare(`
      INSERT INTO reservations (guest_id, room_id, check_in, check_out, status, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(input.guestId, input.roomId, input.checkIn, input.checkOut, input.status, input.notes);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch (error) { handleDatabaseError(error, res); }
});

app.put('/api/reservations/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  const input = reservationInput(req.body, id);
  if (input.error) return res.status(400).json({ error: input.error });
  try {
    const result = db.prepare(`
      UPDATE reservations SET guest_id = ?, room_id = ?, check_in = ?, check_out = ?, status = ?, notes = ?
      WHERE id = ?
    `).run(input.guestId, input.roomId, input.checkIn, input.checkOut, input.status, input.notes, id);
    if (!result.changes) return res.status(404).json({ error: 'Reservación no encontrada.' });
    res.json({ ok: true });
  } catch (error) { handleDatabaseError(error, res); }
});

app.delete('/api/reservations/:id', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  const result = db.prepare('DELETE FROM reservations WHERE id = ?').run(id);
  if (!result.changes) return res.status(404).json({ error: 'Reservación no encontrada.' });
  res.json({ ok: true });
});

app.get('/api/users', requireAuth, allowRoles('Administrador'), (req, res) => {
  res.json(db.prepare(`
    SELECT u.id, u.username, u.role, u.guest_id, g.name AS guest_name, u.created_at
    FROM users u LEFT JOIN guests g ON g.id = u.guest_id
    ORDER BY u.username COLLATE NOCASE
  `).all());
});

app.post('/api/users', requireAuth, allowRoles('Administrador'), (req, res) => {
  const username = text(req.body?.username, 60);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = text(req.body?.role, 30);
  let guestId = req.body?.guest_id ? validId(req.body.guest_id) : null;
  if (!/^[\p{L}\p{N}_.-]{3,60}$/u.test(username) || password.length < 8 ||
      !['Administrador', 'Recepcionista', 'Huésped'].includes(role)) {
    return res.status(400).json({ error: 'Usuario: 3-60 caracteres. Contraseña: mínimo 8. Elige un rango válido.' });
  }
  if (role === 'Huésped') {
    if (!guestId || !db.prepare('SELECT id FROM guests WHERE id = ?').get(guestId)) {
      return res.status(400).json({ error: 'Vincula la cuenta de huésped con un huésped existente.' });
    }
  } else {
    guestId = null;
  }
  try {
    const result = db.prepare(`
      INSERT INTO users (username, password_hash, role, guest_id) VALUES (?, ?, ?, ?)
    `).run(username, passwordHash(password), role, guestId);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch (error) { handleDatabaseError(error, res); }
});

app.put('/api/users/:id/password', requireAuth, allowRoles('Administrador'), (req, res) => {
  const id = validId(req.params.id);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!id || password.length < 8) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
  const result = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .run(passwordHash(password), id);
  if (!result.changes) return res.status(404).json({ error: 'Usuario no encontrado.' });
  res.json({ ok: true });
});

app.delete('/api/users/:id', requireAuth, allowRoles('Administrador'), (req, res) => {
  const id = validId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Identificador inválido.' });
  if (id === req.session.user.id) return res.status(400).json({ error: 'No puedes eliminar tu propia cuenta.' });
  const count = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (count <= 1) return res.status(400).json({ error: 'Debe quedar al menos una cuenta.' });
  const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  if (!result.changes) return res.status(404).json({ error: 'Usuario no encontrado.' });
  res.json({ ok: true });
});

const reportNames = {
  status: 'Reservaciones por estado',
  agenda: 'Agenda de reservaciones',
  room: 'Reservaciones por habitación',
  guests: 'Huéspedes registrados'
};

app.get('/api/reports/:type', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  if (!reportNames[req.params.type]) return res.status(404).json({ error: 'Reporte no encontrado.' });
  res.json({ title: reportNames[req.params.type], rows: queries.getReport(db, req.params.type) });
});

app.post('/api/reports/:type/json', requireAuth, allowRoles('Administrador', 'Recepcionista'), (req, res) => {
  if (!reportNames[req.params.type]) return res.status(404).json({ error: 'Reporte no encontrado.' });
  try {
    const report = {
      report: reportNames[req.params.type],
      generatedAt: new Date().toISOString(),
      rows: queries.getReport(db, req.params.type)
    };
    const filename = `${req.params.type}_${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.json`;
    fs.writeFileSync(path.join(reportDirectory, filename), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    res.status(201).json({ filename });
  } catch (error) { handleDatabaseError(error, res); }
});

function listFiles(directory, extension) {
  return fs.readdirSync(directory)
    .filter((name) => name.endsWith(extension) && fs.statSync(path.join(directory, name)).isFile())
    .sort()
    .reverse();
}

app.get('/api/files', requireAuth, allowRoles('Administrador'), (req, res) => {
  res.json({
    reports: listFiles(reportDirectory, '.json'),
    backups: listFiles(backupDirectory, '.sqlite').filter((name) => /^respaldo_[\dTZ-]+\.sqlite$/.test(name))
  });
});

function timestampSlug() {
  return new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
}

app.post('/api/backups', requireAuth, allowRoles('Administrador'), async (req, res) => {
  const filename = `respaldo_${timestampSlug()}.sqlite`;
  try {
    const backupPath = path.join(backupDirectory, filename);
    await db.backup(backupPath);
    const backupDb = new Database(backupPath);
    backupDb.pragma('journal_mode = DELETE');
    backupDb.close();
    res.status(201).json({ filename });
  } catch (error) { handleDatabaseError(error, res); }
});

app.post('/api/backups/restore', requireAuth, allowRoles('Administrador'), async (req, res) => {
  const filename = text(req.body?.filename, 100);
  if (!/^respaldo_[\dTZ-]+\.sqlite$/.test(filename)) {
    return res.status(400).json({ error: 'Nombre de respaldo inválido.' });
  }
  const sourcePath = path.join(backupDirectory, filename);
  if (!fs.existsSync(sourcePath)) return res.status(404).json({ error: 'No se encontró el respaldo.' });
  let verification;
  try {
    verification = new Database(sourcePath, { readonly: true, fileMustExist: true });
    const integrity = verification.pragma('quick_check', { simple: true });
    const required = ['guests', 'rooms', 'reservations', 'users'];
    const tables = verification.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
    verification.close();
    verification = null;
    if (integrity !== 'ok' || required.some((table) => !tables.includes(table))) {
      return res.status(400).json({ error: 'El archivo no es un respaldo válido de esta aplicación.' });
    }
    const safety = path.join(backupDirectory, `respaldo_${timestampSlug()}.sqlite`);
    await db.backup(safety);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    try {
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${databasePath}${suffix}`;
        if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
      }
      fs.copyFileSync(sourcePath, databasePath);
      db = openDatabase();
    } catch (error) {
      if (db.open) db.close();
      fs.copyFileSync(safety, databasePath);
      db = openDatabase();
      throw error;
    }
    res.json({ ok: true });
  } catch (error) {
    if (verification && verification.open) verification.close();
    handleDatabaseError(error, res);
  }
});

app.use(express.static(publicDirectory, {
  etag: true,
  maxAge: 0,
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-store');
  }
}));
app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'Ocurrió un error interno.' });
});

const server = app.listen(config.port, '127.0.0.1', () => {
  console.log(`Sistema de Reservaciones Hoteleras disponible en http://localhost:${config.port}`);
  console.log('Las credenciales iniciales de demostración se encuentran en README.md');
});

function shutdown() {
  server.close(() => {
    if (db.open) db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
