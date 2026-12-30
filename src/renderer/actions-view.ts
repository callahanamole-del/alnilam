let reading = false, disconnecting = false;
/// Disable inputs when reading is changed.
function updateControls() {
  $('database').disabled = reading || disconnecting || !$('database').value;
  $('read-schema').disabled = reading || disconnecting || !$('database').value;
  $('disconnect').disabled = disconnecting;
}
/// When database is changed.
$('database').addEventListener('change', () => {
  $('schema-results').hidden = true;
  $('schema-rows').replaceChildren();
  setStatus('');
  updateControls();
});
$('read-schema').addEventListener('click', async () => {
  if (reading || disconnecting || !$('database').value) return;
  const database = $('database').value;
  reading = true;
  updateControls();
  $('schema-results').hidden = true;
  setStatus('Reading schema...');
  try {
    const result = await window.connection.readSchema(database);
    debugger;
    if (disconnecting) return;
    if (!result.ok) { setStatus(result.message, true); return; }
    $('schema-caption').textContent = `Schema for ${database} (up to 100 columns)`;
    $('schema-results').hidden = result.tables.length === 0;
    $('schema-rows').innerHTML += "reads ok";
    setStatus(result.tables.length ? `Read ${result.tables.length} tables from ${database}.` : 'No visible tables found in this database.');
  } catch { if (!disconnecting) setStatus('Unable to read schema. Please try again.', true); }
  finally { reading = false; updateControls(); }
});
$('disconnect').addEventListener('click', async () => {
  if (disconnecting) return;
  disconnecting = true;
  updateControls();
  setStatus('Disconnecting...');
  try { await window.connection.disconnect(); }
  catch { disconnecting = false; updateControls(); setStatus('Unable to disconnect. Please try again.', true); }
});
/// Page load.
(async () => {
  try {
    const { connection } = await window.connection.getActiveSession();
    if (!connection) return;
    $('connection-summary').textContent = `${connection.serverName} \u00b7 ${connection.username}`;
    $('actions-title').focus();
    /// Read list of databases. and set that as the value of the database select.
    const result = await window.connection.listDatabases();
    if (disconnecting) return;
    $('database').replaceChildren();
    if (!result.ok) { setStatus(result.message, true); return; }
    setOptions($('database'), result.databases);
    if (!result.databases.length) setStatus('No accessible databases found.');
    updateControls();
  } catch {
    setStatus('Unable to load databases. Disconnect and reconnect to try again.', true);
  }
})();
