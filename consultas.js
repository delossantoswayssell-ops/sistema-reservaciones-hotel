'use strict';

function getGuests(db) {
  return db.prepare(`
    SELECT id, document, name, phone, email, created_at
    FROM guests ORDER BY name COLLATE NOCASE
  `).all();
}

function getRooms(db) {
  return db.prepare(`
    SELECT id, number, type, price, status, created_at
    FROM rooms ORDER BY number COLLATE NOCASE
  `).all();
}

function getReservations(db, guestId) {
  const query = `
    SELECT r.id, r.guest_id, r.room_id, g.name AS guest_name,
      rm.number AS room_number, rm.type AS room_type, rm.price AS room_price,
      r.check_in, r.check_out, r.status, r.notes
    FROM reservations r
    JOIN guests g ON g.id = r.guest_id
    JOIN rooms rm ON rm.id = r.room_id
  `;
  if (guestId !== undefined) {
    return db.prepare(`${query} WHERE r.guest_id = ? ORDER BY r.check_in DESC`).all(guestId);
  }
  return db.prepare(`${query} ORDER BY r.check_in DESC, r.id DESC`).all();
}

function getReport(db, reportType) {
  if (reportType === 'status') {
    return db.prepare(`
      SELECT status, COUNT(*) AS total
      FROM reservations GROUP BY status ORDER BY status
    `).all();
  }
  if (reportType === 'agenda') {
    return db.prepare(`
      SELECT r.id, g.name AS guest, rm.number AS room, rm.type AS room_type,
        r.check_in, r.check_out, r.status
      FROM reservations r
      JOIN guests g ON g.id = r.guest_id
      JOIN rooms rm ON rm.id = r.room_id
      ORDER BY r.check_in, rm.number
    `).all();
  }
  if (reportType === 'room') {
    return db.prepare(`
      SELECT rm.number AS room, rm.type AS room_type, COUNT(r.id) AS reservations,
        COALESCE(SUM(CASE WHEN r.status != 'Cancelada' THEN
          (julianday(r.check_out) - julianday(r.check_in)) * rm.price ELSE 0 END), 0) AS estimated_revenue
      FROM rooms rm LEFT JOIN reservations r ON r.room_id = rm.id
      GROUP BY rm.id ORDER BY rm.number
    `).all();
  }
  if (reportType === 'guests') {
    return db.prepare(`
      SELECT g.document, g.name, g.phone, g.email,
        COUNT(r.id) AS reservations
      FROM guests g LEFT JOIN reservations r ON r.guest_id = g.id
      GROUP BY g.id ORDER BY g.name COLLATE NOCASE
    `).all();
  }
  throw new Error('Reporte no válido');
}

module.exports = { getGuests, getRooms, getReservations, getReport };
