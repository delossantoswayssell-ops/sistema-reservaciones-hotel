'use strict';

const appState = { user: null, section: 'dashboard', cache: {}, report: null };
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const roleSections = {
  Administrador: [
    ['dashboard', 'Resumen'], ['guests', 'Huéspedes'], ['rooms', 'Habitaciones'],
    ['reservations', 'Reservaciones'], ['reports', 'Reportes'], ['sql', 'Consultas SQL'],
    ['files', 'Respaldos'], ['users', 'Usuarios']
  ],
  Recepcionista: [
    ['dashboard', 'Resumen'], ['guests', 'Huéspedes'], ['rooms', 'Habitaciones'],
    ['reservations', 'Reservaciones'], ['reports', 'Reportes']
  ],
  Huésped: [['my-reservation', 'Mi Reservación']]
};

const labels = {
  dashboard: 'Resumen', guests: 'Huéspedes', rooms: 'Habitaciones',
  reservations: 'Reservaciones', reports: 'Reportes', sql: 'Consultas SQL', files: 'Respaldos',
  users: 'Usuarios', 'my-reservation': 'Mi Reservación'
};
const sectionIcons = {
  dashboard: '⌂', guests: '♙', rooms: '▰', reservations: '▦',
  reports: '▥', sql: '▤', files: '⬡', users: '♧', 'my-reservation': '▣'
};

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && url !== '/api/login') showLogin();
    throw new Error(data?.error || 'No se pudo completar la operación.');
  }
  return data;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

function toast(message) {
  const element = $('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove('show'), 3200);
}

function showLogin() {
  appState.user = null;
  $('#app').hidden = true;
  $('#loginScreen').hidden = false;
}

function enterWorkspace(user) {
  appState.user = user;
  $('#loginScreen').hidden = true;
  $('#app').hidden = false;
  $('#userLabel').textContent = user.role;
  $('#userAvatar').textContent = user.username.slice(0, 1).toUpperCase();
  $('#nav').innerHTML = (roleSections[user.role] || []).map(([id, title]) =>
    `<button class="nav-item" data-section="${id}"><span class="nav-icon" aria-hidden="true">${sectionIcons[id]}</span><span>${id === 'dashboard' ? 'Inicio' : title}</span></button>`
  ).join('');
  $('#nav').onclick = (event) => {
    const button = event.target.closest('[data-section]');
    if (button) renderSection(button.dataset.section);
  };
  $('[data-home]').onclick = (event) => {
    event.preventDefault();
    renderSection(roleSections[user.role]?.[0]?.[0] || 'dashboard');
  };
  renderSection(roleSections[user.role]?.[0]?.[0] || 'dashboard');
}

function renderSection(section) {
  appState.section = section;
  appState.report = null;
  $$('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.section === section));
  $('.eyebrow').textContent = `ROYAL HOTEL / ${appState.user.role.toUpperCase()}`;
  $('#viewTitle').textContent = labels[section] || 'Sistema';
  $('#viewDesc').textContent = {
    dashboard: 'Resumen operativo y actividad reciente del hotel.',
    guests: 'Información de contacto y documentos registrados.',
    rooms: 'Control de tipos, tarifas y estado operativo.',
    reservations: 'Consulta estancias y controla estados de reservación.',
    reports: 'Visualiza información operativa y exporta resultados.',
    sql: 'Explora datos del hotel con consultas de solo lectura.',
    files: 'Protege los datos y administra respaldos y archivos exportados.',
    users: 'Crea cuentas y controla el acceso al sistema.',
    'my-reservation': 'Reservaciones vinculadas a tu cuenta.'
  }[section] || '';
  $('#toolbar').innerHTML = '';
  const content = $('#content');
  content.innerHTML = '';
  if (section === 'dashboard') return renderDashboard(content);
  if (section === 'guests') return loadAndRender('guests', '/api/guests', renderGuests);
  if (section === 'rooms') return loadAndRender('rooms', '/api/rooms', renderRooms);
  if (section === 'reservations') return loadAndRender('reservations', '/api/reservations', renderReservations);
  if (section === 'reports') return renderReportsHome(content);
  if (section === 'sql') return renderSqlConsole(content);
  if (section === 'files') return renderFiles(content);
  if (section === 'users') return loadAndRender('users', '/api/users', renderUsers);
  if (section === 'my-reservation') return loadAndRender('reservations', '/api/reservations', renderMyReservation);
}

async function loadAndRender(key, endpoint, render) {
  $('#content').innerHTML = '<div class="panel table-empty">Cargando información…</div>';
  try {
    appState.cache[key] = await api(endpoint);
    if (key === 'reservations' && appState.user.role !== 'Huésped') {
      [appState.cache.guests, appState.cache.rooms] = await Promise.all([
        api('/api/guests'), api('/api/rooms')
      ]);
    }
    if (appState.section === key || (key === 'reservations' && appState.section === 'my-reservation')) {
      render($('#content'), appState.cache[key]);
    }
  } catch (error) { toast(error.message); }
}

function renderDashboard(content) {
  if (appState.user.role === 'Huésped') return renderSection('my-reservation');
  content.innerHTML = `
    <div class="welcome-card"><h2>Buen día, ${escapeHtml(appState.user.username)}.</h2>
      <p>Administra la operación diaria y consulta la actividad de tu hotel desde un solo lugar.</p></div>
    <div class="metric-grid" id="dashboard-metrics"><div class="metric"><span>Huéspedes registrados</span><strong>—</strong></div>
      <div class="metric"><span>Habitaciones</span><strong>—</strong></div><div class="metric"><span>Reservaciones</span><strong>—</strong></div>
      <div class="metric"><span>Por confirmar / en curso</span><strong>—</strong></div></div>
    <div class="quick-grid">
      <article class="quick-card"><h3>Recepción organizada</h3><p>Consulta disponibilidad, datos de huéspedes y el calendario de estancias desde Reservaciones.</p></article>
      <article class="quick-card"><h3>Control y seguimiento</h3><p>Revisa reportes operativos y mantén respaldos actualizados de la base de datos.</p></article>
    </div>`;
  Promise.all([api('/api/guests'), api('/api/rooms'), api('/api/reservations')]).then(([guests, rooms, reservations]) => {
    if (appState.section !== 'dashboard') return;
    const active = reservations.filter((row) => ['Confirmada', 'En curso'].includes(row.status)).length;
    $('#dashboard-metrics').innerHTML = [
      ['Huéspedes registrados', guests.length], ['Habitaciones', rooms.length],
      ['Reservaciones', reservations.length], ['Por confirmar / en curso', active]
    ].map(([label, count]) => `<div class="metric"><span>${label}</span><strong>${count}</strong></div>`).join('');
  }).catch((error) => toast(error.message));
}

function pageHeading(title, description, button = '') {
  return `<div class="page-heading"><div><h2>${title}</h2><p>${description}</p></div>${button}</div>`;
}

function tableMarkup(headers, rows, emptyMessage = 'No hay registros para mostrar.') {
  return `<div class="panel table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead>
    <tbody>${rows || `<tr><td class="table-empty" colspan="${headers.length}">${emptyMessage}</td></tr>`}</tbody></table></div>`;
}

function statusBadge(status) {
  return `<span class="badge" data-status="${escapeHtml(status)}">${escapeHtml(status)}</span>`;
}

function renderGuests(content, rows) {
  content.innerHTML = `${pageHeading('Directorio de huéspedes', 'Información de contacto y documentos registrados.',
    '<button class="primary-button" data-action="add">Agregar huésped</button>')}
    <div class="toolbar no-print"><input id="guest-search" placeholder="Buscar por nombre, documento o correo" aria-label="Buscar huéspedes"></div>
    <div id="guest-table">${guestTable(rows)}</div>`;
  $('#guest-search').addEventListener('input', (event) => {
    const term = event.target.value.toLocaleLowerCase();
    $('#guest-table').innerHTML = guestTable(rows.filter((row) => [row.name, row.document, row.email, row.phone].join(' ').toLocaleLowerCase().includes(term)));
  });
  content.onclick = async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    const id = Number(event.target.closest('[data-id]')?.dataset.id);
    if (action === 'add') return openRecordDialog('guest');
    if (action === 'edit') return openRecordDialog('guest', rows.find((row) => row.id === id));
    if (action === 'delete') return removeRecord('guests', id, '¿Eliminar este huésped? Las reservaciones asociadas impiden eliminarlo.');
  };
}

function guestTable(rows) {
  return tableMarkup(['Documento', 'Nombre', 'Teléfono', 'Correo', 'Acciones'], rows.map((row) => `
    <tr><td>${escapeHtml(row.document)}</td><td><strong>${escapeHtml(row.name)}</strong></td><td>${escapeHtml(row.phone)}</td>
    <td>${escapeHtml(row.email)}</td><td class="actions"><button class="icon-button" data-action="edit" data-id="${row.id}">Editar</button>
    <button class="icon-button" data-action="delete" data-id="${row.id}">Eliminar</button></td></tr>`).join(''));
}

function renderRooms(content, rows) {
  content.innerHTML = `${pageHeading('Inventario de habitaciones', 'Controla tipos, tarifas y estado operativo.',
    '<button class="primary-button" data-action="add">Agregar habitación</button>')}
    <div class="toolbar no-print"><input id="room-search" placeholder="Buscar por número o tipo" aria-label="Buscar habitaciones"></div>
    <div id="room-table">${roomTable(rows)}</div>`;
  $('#room-search').addEventListener('input', (event) => {
    const term = event.target.value.toLocaleLowerCase();
    $('#room-table').innerHTML = roomTable(rows.filter((row) => `${row.number} ${row.type} ${row.status}`.toLocaleLowerCase().includes(term)));
  });
  content.onclick = async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    const id = Number(event.target.closest('[data-id]')?.dataset.id);
    if (action === 'add') return openRecordDialog('room');
    if (action === 'edit') return openRecordDialog('room', rows.find((row) => row.id === id));
    if (action === 'delete') return removeRecord('rooms', id, '¿Eliminar esta habitación? No se puede eliminar si tiene reservaciones.');
  };
}

function roomTable(rows) {
  if (!rows.length) return '<div class="panel table-empty">No hay habitaciones para mostrar.</div>';
  return `<div class="room-grid">${rows.map((row) => `
    <article class="room-card">
      <div class="room-art" aria-hidden="true"><span>♜</span></div>
      <div class="room-card-body">
        <div class="room-card-title"><div><span class="room-kicker">HABITACIÓN ${escapeHtml(row.number)}</span>
          <h3>${escapeHtml(row.type)}</h3></div>${statusBadge(row.status)}</div>
        <strong class="room-price">${currency(row.price)} <small>/ noche</small></strong>
        <div class="room-actions"><button class="secondary-button" data-action="edit" data-id="${row.id}">Ver / editar</button>
          <button class="icon-button" data-action="delete" data-id="${row.id}">Eliminar</button></div>
      </div>
    </article>`).join('')}</div>`;
}

function currency(value) {
  return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 }).format(Number(value || 0));
}

function renderReservations(content, rows) {
  content.innerHTML = `${pageHeading('Gestión de reservaciones', 'Consulta estancias, controla estados y evita cruces de habitación.',
    '<button class="primary-button" data-action="add">Nueva reservación</button>')}
    <div class="toolbar no-print"><input id="reservation-search" placeholder="Buscar huésped o habitación" aria-label="Buscar reservaciones">
    <select id="reservation-filter" aria-label="Filtrar por estado"><option value="">Todos los estados</option>
      ${['Confirmada', 'En curso', 'Finalizada', 'Cancelada'].map((status) => `<option>${status}</option>`).join('')}</select></div>
    <div id="reservation-table">${reservationTable(rows)}</div>`;
  const filter = () => {
    const term = $('#reservation-search').value.toLocaleLowerCase();
    const status = $('#reservation-filter').value;
    $('#reservation-table').innerHTML = reservationTable(rows.filter((row) =>
      (!status || row.status === status) &&
      `${row.guest_name} ${row.room_number} ${row.room_type}`.toLocaleLowerCase().includes(term)));
  };
  $('#reservation-search').addEventListener('input', filter);
  $('#reservation-filter').addEventListener('change', filter);
  content.onclick = async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    const id = Number(event.target.closest('[data-id]')?.dataset.id);
    if (action === 'add') return openRecordDialog('reservation');
    if (action === 'edit') return openRecordDialog('reservation', rows.find((row) => row.id === id));
    if (action === 'delete') return removeRecord('reservations', id, '¿Eliminar esta reservación? Esta acción no se puede deshacer.');
  };
}

function reservationTable(rows, guestView = false) {
  const headers = guestView ? ['Habitación', 'Entrada', 'Salida', 'Estado', 'Notas'] :
    ['Huésped', 'Habitación', 'Entrada', 'Salida', 'Estado', 'Acciones'];
  return tableMarkup(headers, rows.map((row) => guestView ? `
    <tr><td><strong>${escapeHtml(row.room_number)}</strong> · ${escapeHtml(row.room_type)}</td><td>${escapeHtml(row.check_in)}</td>
    <td>${escapeHtml(row.check_out)}</td><td>${statusBadge(row.status)}</td><td>${escapeHtml(row.notes || '—')}</td></tr>` : `
    <tr><td><strong>${escapeHtml(row.guest_name)}</strong></td><td>${escapeHtml(row.room_number)} · ${escapeHtml(row.room_type)}</td>
    <td>${escapeHtml(row.check_in)}</td><td>${escapeHtml(row.check_out)}</td><td>${statusBadge(row.status)}</td>
    <td class="actions"><button class="icon-button" data-action="edit" data-id="${row.id}">Editar</button>
    <button class="icon-button" data-action="delete" data-id="${row.id}">Eliminar</button></td></tr>`).join(''));
}

function renderMyReservation(content, rows) {
  const user = appState.user;
  content.innerHTML = `<div class="welcome-card"><h2>Hola, ${escapeHtml(user.username)}.</h2>
    <p>Este espacio muestra únicamente las reservaciones vinculadas a tu cuenta.</p></div>
    ${rows.length ? `<div class="guest-reservation">${reservationTable(rows, true)}</div>` :
      '<div class="panel table-empty">No tienes reservaciones vinculadas. Contacta con recepción para obtener asistencia.</div>'}`;
}

function renderReportsHome(content) {
  const reports = [
    ['status', 'Reservaciones por estado', 'Distribución de reservaciones agrupadas por su estado actual.'],
    ['agenda', 'Agenda de reservaciones', 'Calendario de entradas y salidas con huésped y habitación.'],
    ['room', 'Reservaciones por habitación', 'Uso de habitaciones y estimación de ingresos por estancia.'],
    ['guests', 'Huéspedes registrados', 'Directorio de huéspedes con su historial resumido.']
  ];
  content.innerHTML = `${pageHeading('Centro de reportes', 'Visualiza información operativa y exporta los resultados.')}
    <div class="report-grid">${reports.map(([id, title, description]) => `
      <article class="report-card"><div><h3>${title}</h3><p>${description}</p></div>
      <button class="primary-button" data-report="${id}">Visualizar</button></article>`).join('')}</div>
    <div id="report-result"></div>`;
  content.onclick = async (event) => {
    const button = event.target.closest('[data-report]');
    if (button) await showReport(button.dataset.report);
  };
}

function renderSqlConsole(content) {
  const presets = [
    ['Huéspedes recientes', 'Consulta el directorio de huéspedes.',
      'SELECT id, name, document, phone, email FROM guests ORDER BY created_at DESC LIMIT 10'],
    ['Reservaciones recientes', 'Huésped, habitación y fechas de estancia.',
      'SELECT r.id, g.name AS huesped, rm.number AS habitacion, r.check_in, r.check_out, r.status FROM reservations r JOIN guests g ON g.id = r.guest_id JOIN rooms rm ON rm.id = r.room_id ORDER BY r.check_in DESC LIMIT 10'],
    ['Estado de habitaciones', 'Consulta disponibilidad y tarifas.',
      'SELECT number, type, status, price FROM rooms ORDER BY number']
  ];
  content.innerHTML = `${pageHeading('Explorador de datos', 'Consultas de solo lectura para huéspedes, habitaciones y reservaciones.')}
    <div class="sql-layout">
      <section class="sql-library">
        <div class="sql-panel-title"><span aria-hidden="true">▤</span> Consultas guardadas</div>
        <div class="sql-presets">${presets.map(([title, description, query], index) => `
          <button class="sql-preset" type="button" data-query-index="${index}">
            <span class="sql-preset-icon" aria-hidden="true">✓</span>
            <span><strong>${title}</strong><small>${description}</small></span>
          </button>`).join('')}</div>
        <p class="sql-safety">Acceso de lectura. Solo permite consultar huéspedes, habitaciones y reservaciones; máximo 200 filas.</p>
      </section>
      <section class="sql-workspace">
        <div class="sql-editor-bar"><span><i></i><i></i><i></i> Consulta personalizada</span>
          <button id="sqlRun" class="primary-button" type="button">▶ Ejecutar</button></div>
        <label class="sr-only" for="sqlEditor">Consulta SQL de solo lectura</label>
        <div class="sql-editor-frame"><pre id="sqlLines" aria-hidden="true"></pre>
          <textarea id="sqlEditor" spellcheck="false" autocapitalize="off" autocomplete="off">${escapeHtml(presets[0][2])}</textarea></div>
        <div id="sqlStatus" class="sql-status" role="status">Lista para ejecutar · Solo se permiten consultas SELECT.</div>
        <div class="sql-results">
          <div class="sql-panel-title"><span aria-hidden="true">▦</span> Resultados</div>
          <div id="sqlResult" class="sql-result-empty">Ejecuta una consulta para ver los resultados.</div>
        </div>
      </section>
    </div>`;
  content.onclick = async (event) => {
    const presetButton = event.target.closest('[data-query-index]');
    if (presetButton) {
      $('#sqlEditor').value = presets[Number(presetButton.dataset.queryIndex)][2];
      syncSqlLineNumbers();
      $('#sqlStatus').textContent = 'Consulta cargada. Presiona Ejecutar para ver los resultados.';
      $('#sqlStatus').classList.remove('is-error');
      return;
    }
    if (event.target.closest('#sqlRun')) await runSqlQuery();
  };
  $('#sqlEditor').addEventListener('input', syncSqlLineNumbers);
  syncSqlLineNumbers();
}

function syncSqlLineNumbers() {
  const lineCount = $('#sqlEditor').value.split('\n').length;
  $('#sqlLines').textContent = Array.from({ length: lineCount }, (_, index) => index + 1).join('\n');
}

async function runSqlQuery() {
  const button = $('#sqlRun');
  const status = $('#sqlStatus');
  const result = $('#sqlResult');
  const query = $('#sqlEditor').value;
  button.disabled = true;
  status.textContent = 'Ejecutando consulta…';
  status.classList.remove('is-error');
  result.innerHTML = '<div class="sql-result-empty">Consultando la base de datos…</div>';
  try {
    const data = await api('/api/sql', { method: 'POST', body: JSON.stringify({ query }) });
    const values = data.rows.map((row) =>
      `<tr>${data.columns.map((column) => `<td>${escapeHtml(row[column] ?? '—')}</td>`).join('')}</tr>`
    ).join('');
    result.innerHTML = data.rows.length
      ? tableMarkup(data.columns.map(escapeHtml), values, 'La consulta no devolvió filas.')
      : '<div class="sql-result-empty">La consulta se ejecutó correctamente, pero no devolvió filas.</div>';
    status.textContent = `${data.rows.length} fila${data.rows.length === 1 ? '' : 's'}${data.truncated ? ' · Resultado limitado a 200 filas' : ''}`;
  } catch (error) {
    result.innerHTML = '<div class="sql-result-empty">No se pudo completar la consulta.</div>';
    status.textContent = error.message;
    status.classList.add('is-error');
  } finally {
    button.disabled = false;
  }
}

function reportRows(type, rows) {
  const cols = {
    status: [['Estado', 'status'], ['Total', 'total']],
    agenda: [['#', 'id'], ['Huésped', 'guest'], ['Habitación', 'room'], ['Tipo', 'room_type'], ['Entrada', 'check_in'], ['Salida', 'check_out'], ['Estado', 'status']],
    room: [['Habitación', 'room'], ['Tipo', 'room_type'], ['Reservaciones', 'reservations'], ['Ingreso estimado', 'estimated_revenue']],
    guests: [['Documento', 'document'], ['Nombre', 'name'], ['Teléfono', 'phone'], ['Correo', 'email'], ['Reservaciones', 'reservations']]
  }[type];
  return tableMarkup(cols.map(([label]) => label), rows.map((row) =>
    `<tr>${cols.map(([, key]) => `<td>${key === 'status' ? statusBadge(row[key]) :
      key === 'estimated_revenue' ? currency(row[key]) : escapeHtml(row[key] ?? '—')}</td>`).join('')}</tr>`
  ).join(''));
}

async function showReport(type) {
  const target = $('#report-result');
  target.innerHTML = '<div class="panel table-empty">Generando reporte…</div>';
  try {
    const report = await api(`/api/reports/${type}`);
    appState.report = { type, ...report };
    target.innerHTML = `${pageHeading(report.title, `Generado el ${new Date().toLocaleString('es-MX')}`,
      '<div class="toolbar no-print"><button class="secondary-button" data-export="csv">Exportar CSV</button><button class="secondary-button" data-export="json">Guardar JSON</button><button class="secondary-button" data-export="pdf">Imprimir / PDF</button></div>')}
      <div class="print-only"><h2>${escapeHtml(report.title)}</h2><p>Generado: ${new Date().toLocaleString('es-MX')}</p></div>
      <div class="report-output">${reportRows(type, report.rows)}</div>`;
    target.onclick = async (event) => {
      const action = event.target.closest('[data-export]')?.dataset.export;
      if (!action) return;
      if (action === 'csv') return exportCsv(appState.report);
      if (action === 'pdf') return window.print();
      try {
        const saved = await api(`/api/reports/${type}/json`, { method: 'POST', body: '{}' });
        toast(`JSON guardado: ${saved.filename}`);
      } catch (error) { toast(error.message); }
    };
  } catch (error) {
    target.innerHTML = `<div class="panel table-empty">${escapeHtml(error.message)}</div>`;
  }
}

function exportCsv(report) {
  if (!report?.rows?.length) return toast('No hay filas para exportar.');
  const headers = Object.keys(report.rows[0]);
  const quote = (value) => {
    let safeValue = String(value ?? '');
    if (/^[\t\r\n ]*[=+\-@]/.test(safeValue)) safeValue = `'${safeValue}`;
    return `"${safeValue.replaceAll('"', '""')}"`;
  };
  const csv = [headers.map(quote).join(','), ...report.rows.map((row) => headers.map((header) => quote(row[header])).join(','))].join('\r\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${report.type}_${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function renderFiles(content) {
  content.innerHTML = `${pageHeading('Archivos y respaldo', 'Protege los datos y administra los archivos exportados.',
    '<button class="primary-button" data-action="backup">Respaldar BD</button>')}
    <p class="hint">Los respaldos y reportes se guardan localmente dentro de la carpeta data/.</p>
    <h2 class="section-title">Respaldos de base de datos</h2><div id="backup-list" class="panel table-empty">Cargando…</div>
    <h2 class="section-title">Reportes JSON guardados</h2><div id="json-list" class="panel table-empty">Cargando…</div>`;
  content.onclick = async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    if (button.dataset.action === 'backup') {
      try {
        const result = await api('/api/backups', { method: 'POST', body: '{}' });
        toast(`Respaldo creado: ${result.filename}`);
        await renderFiles($('#content'));
      } catch (error) { toast(error.message); }
    }
    if (button.dataset.action === 'restore') {
      const filename = button.dataset.filename;
      if (!confirm(`Restaurar ${filename}? Los datos actuales serán reemplazados. Se conservará un respaldo previo automático.`)) return;
      try {
        await api('/api/backups/restore', { method: 'POST', body: JSON.stringify({ filename }) });
        toast('Base de datos restaurada correctamente.');
        await renderFiles($('#content'));
      } catch (error) { toast(error.message); }
    }
  };
  try {
    const files = await api('/api/files');
    $('#backup-list').innerHTML = files.backups.length ? `<ul class="file-list">${files.backups.map((filename) => `
      <li><span>${escapeHtml(filename)}</span><button class="secondary-button" data-action="restore" data-filename="${escapeHtml(filename)}">Restaurar</button></li>`).join('')}</ul>` :
      '<div class="table-empty">Aún no hay respaldos.</div>';
    $('#json-list').innerHTML = files.reports.length ? `<ul class="file-list">${files.reports.map((filename) => `
      <li><span>${escapeHtml(filename)}</span><span class="badge">JSON</span></li>`).join('')}</ul>` :
      '<div class="table-empty">Aún no hay reportes JSON guardados.</div>';
  } catch (error) { toast(error.message); }
}

function renderUsers(content, rows) {
  content.innerHTML = `${pageHeading('Administración de usuarios', 'Crea cuentas y controla su acceso al sistema.',
    '<button class="primary-button" data-action="add">Agregar usuario</button>')}
    <div id="users-table">${usersTable(rows)}</div>`;
  content.onclick = async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    const id = Number(event.target.closest('[data-id]')?.dataset.id);
    if (action === 'add') return openRecordDialog('user');
    if (action === 'password') {
      const password = prompt('Nueva contraseña (mínimo 12 caracteres):');
      if (password === null) return;
      try {
        await api(`/api/users/${id}/password`, { method: 'PUT', body: JSON.stringify({ password }) });
        toast('Contraseña actualizada.');
      } catch (error) { toast(error.message); }
    }
    if (action === 'delete') return removeRecord('users', id, '¿Eliminar esta cuenta de usuario?');
  };
}

function usersTable(rows) {
  return tableMarkup(['Usuario', 'Rango', 'Huésped vinculado', 'Creado', 'Acciones'], rows.map((row) => `
    <tr><td><strong>${escapeHtml(row.username)}</strong></td><td>${escapeHtml(row.role)}</td><td>${escapeHtml(row.guest_name || '—')}</td>
    <td>${escapeHtml(row.created_at)}</td><td class="actions"><button class="icon-button" data-action="password" data-id="${row.id}">Restablecer contraseña</button>
    <button class="icon-button" data-action="delete" data-id="${row.id}">Eliminar</button></td></tr>`).join(''));
}

async function openRecordDialog(type, record = {}) {
  if (type === 'reservation' || type === 'user') {
    if (!appState.cache.guests) appState.cache.guests = await api('/api/guests');
    if (type === 'reservation' && !appState.cache.rooms) appState.cache.rooms = await api('/api/rooms');
  }
  const dialog = $('#modal');
  const isEdit = Boolean(record.id);
  const title = { guest: 'Huésped', room: 'Habitación', reservation: 'Reservación', user: 'Usuario nuevo' }[type];
  let fields = '';
  if (type === 'guest') fields = `
    <div class="form-grid"><label>Documento<input name="document" required maxlength="50" value="${escapeHtml(record.document)}"></label>
      <label>Nombre completo<input name="name" required maxlength="120" value="${escapeHtml(record.name)}"></label></div>
    <div class="form-grid"><label>Teléfono<input name="phone" maxlength="40" value="${escapeHtml(record.phone)}"></label>
      <label>Correo<input name="email" type="email" maxlength="160" value="${escapeHtml(record.email)}"></label></div>`;
  if (type === 'room') fields = `
    <div class="form-grid"><label>Número<input name="number" required maxlength="20" value="${escapeHtml(record.number)}"></label>
      <label>Tipo<select name="type" required>${options(['Individual', 'Doble', 'Suite', 'Familiar'], record.type || 'Individual')}</select></label></div>
    <div class="form-grid"><label>Precio por noche<input name="price" type="number" min="0" step="0.01" required value="${escapeHtml(record.price ?? '')}"></label>
      <label>Estado<select name="status" required>${options(['Disponible', 'Ocupada', 'Mantenimiento'], record.status || 'Disponible')}</select></label></div>`;
  if (type === 'reservation') fields = `
    <label>Huésped<select name="guest_id" required><option value="">Selecciona un huésped</option>
      ${(appState.cache.guests || []).map((guest) => `<option value="${guest.id}" ${Number(record.guest_id) === guest.id ? 'selected' : ''}>${escapeHtml(guest.name)} · ${escapeHtml(guest.document)}</option>`).join('')}</select></label>
    <label>Habitación<select name="room_id" required><option value="">Selecciona una habitación</option>
      ${(appState.cache.rooms || []).map((room) => `<option value="${room.id}" ${Number(record.room_id) === room.id ? 'selected' : ''}>${escapeHtml(room.number)} · ${escapeHtml(room.type)} (${escapeHtml(room.status)})</option>`).join('')}</select></label>
    <div class="form-grid"><label>Fecha entrada<input name="check_in" type="date" required value="${escapeHtml(record.check_in || '')}"></label>
      <label>Fecha salida<input name="check_out" type="date" required value="${escapeHtml(record.check_out || '')}"></label></div>
    <div class="form-grid"><label>Estado<select name="status" required>${options(['Confirmada', 'En curso', 'Finalizada', 'Cancelada'], record.status || 'Confirmada')}</select></label>
      <label>Notas<input name="notes" maxlength="1000" value="${escapeHtml(record.notes)}"></label></div>`;
  if (type === 'user') fields = `
    <div class="form-grid"><label>Usuario nuevo<input name="username" required minlength="3" maxlength="60" autocomplete="off"></label>
      <label>Contraseña<input name="password" type="password" required minlength="12" autocomplete="new-password"></label></div>
    <label>Rango<select name="role" required><option>Huésped</option><option>Recepcionista</option><option>Administrador</option></select></label>
    <label>Vincular a Huésped<select name="guest_id" required><option value="">Selecciona el huésped</option>
      ${(appState.cache.guests || []).map((guest) => `<option value="${guest.id}">${escapeHtml(guest.name)} · ${escapeHtml(guest.document)}</option>`).join('')}</select></label>
    <p class="hint">Para rangos distintos de Huésped, no se guardará el vínculo seleccionado.</p>`;
  $('#modalTitle').textContent = `${isEdit ? 'Editar' : 'Agregar'} ${title.toLocaleLowerCase()}`;
  $('#formFields').innerHTML = `${fields}<p class="form-error" id="dialog-error" role="alert"></p>`;
  dialog.classList.remove('hidden');
  const roleSelect = $('select[name="role"]', dialog);
  if (roleSelect) roleSelect.onchange = () => {
    const guestSelect = $('select[name="guest_id"]', dialog);
    guestSelect.disabled = roleSelect.value !== 'Huésped';
    guestSelect.required = roleSelect.value === 'Huésped';
  };
  $('#recordForm').onsubmit = async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const payload = Object.fromEntries(formData.entries());
    if (type === 'room') payload.price = Number(payload.price);
    if (type === 'reservation' || type === 'user') {
      payload.guest_id = payload.guest_id ? Number(payload.guest_id) : null;
    }
    const endpoint = type === 'user' ? '/api/users' : `/api/${type === 'guest' ? 'guests' : type === 'room' ? 'rooms' : 'reservations'}${isEdit ? `/${record.id}` : ''}`;
    try {
      await api(endpoint, { method: isEdit ? 'PUT' : 'POST', body: JSON.stringify(payload) });
      closeRecordDialog();
      toast(`${title} ${isEdit ? 'actualizado' : 'agregado'} correctamente.`);
      appState.cache = {};
      renderSection(appState.section);
    } catch (error) { $('#dialog-error', dialog).textContent = error.message; }
  };
}

function closeRecordDialog() {
  $('#modal').classList.add('hidden');
  $('#recordForm').reset();
}

function options(values, selected) {
  return values.map((value) => `<option ${value === selected ? 'selected' : ''}>${value}</option>`).join('');
}

async function removeRecord(resource, id, confirmation) {
  if (!id || !confirm(confirmation)) return;
  try {
    await api(`/api/${resource}/${id}`, { method: 'DELETE' });
    toast('Registro eliminado.');
    appState.cache = {};
    renderSection(appState.section);
  } catch (error) { toast(error.message); }
}

$('#loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#loginError').textContent = '';
  const form = new FormData(event.currentTarget);
  try {
    const result = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: form.get('username'), password: form.get('password') })
    });
    enterWorkspace(result.user);
  } catch (error) { $('#loginError').textContent = error.message; }
});

$('#logout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch (error) { toast(error.message); }
  showLogin();
});

$('#close').addEventListener('click', closeRecordDialog);

$('#modal').addEventListener('click', (event) => {
  if (event.target === $('#modal')) closeRecordDialog();
});

$('#backup').addEventListener('click', async () => {
  try {
    await api('/api/backups', { method: 'POST' });
    toast('Respaldo creado correctamente.');
  } catch (error) { toast(error.message); }
});

$('#saved').addEventListener('click', () => renderSection('files'));

api('/api/me').then(({ user }) => enterWorkspace(user)).catch(() => showLogin());
