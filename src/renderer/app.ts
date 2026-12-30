let saved: import('../shared/connection-api').SavedProfile | null = null;
let pending = false, lostDuringAttempt = false;
const fields = ['server', 'username', 'password'] as const;
$('server').addEventListener('input', () => { 
  $('trust-certificate').checked = false; 
});
function matchesSaved() { 
  return !!saved?.hasSavedPassword && $('server').value.trim() === saved.serverName && $('username').value.trim() === saved.username;
}
function updateHint() { $('saved-hint').hidden = !matchesSaved(); }

for (const id of fields) $(id).addEventListener('input', () => { $(id).removeAttribute('aria-invalid'); $(`${id}-error`).textContent = ''; updateHint(); });
window.connection.onProgress(text => { if (pending) { setStatus(text); $('connect').textContent = text; } });
window.connection.onConnectionLost(result => {
  lostDuringAttempt = true;
  setStatus(result.message, true);
  if (!pending) $('server').focus();
});
$('connection-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (pending) return;
  const invalid: string[] = [];
  for (const id of fields) {
    const missing = id === 'password' ? !$(id).value && !matchesSaved() : !$(id).value.trim();
    $(`${id}-error`).textContent = missing ? 'This field is required.' : '';
    $(id).setAttribute('aria-invalid', String(missing));
    if (missing) invalid.push(id);
  }
  if (invalid.length) { setStatus('Complete the required fields.', true); $(invalid[0]).focus(); return; }
  pending = true; lostDuringAttempt = false; $('fields').disabled = true; setStatus('Connecting...');
  try {
    const result = await window.connection.connect({ serverName: $('server').value, username: $('username').value, password: $('password').value, trustServerCertificate: $('trust-certificate').checked });
    if (result.ok && !lostDuringAttempt) {
      $('password').value = '';
      saved = { ...result.connection, hasSavedPassword: true }; updateHint();
      $('server').value = saved.serverName; updateHint();
      const navigation = await window.connection.openActions();
      if (!navigation.ok) setStatus(navigation.message, true);
    } else { setStatus(!result.ok ? result.message : 'Connection lost. Please try again.', true); }
  } catch { setStatus('Unable to connect. Please try again.', true); }
  finally { pending = false; $('fields').disabled = false; $('connect').textContent = 'Connect'; }
});
(async () => {
  try {
    const result = await window.connection.loadSavedProfile();
    saved = result.profile;
    if (saved) { $('server').value = saved.serverName; $('username').value = saved.username; $('trust-certificate').checked = saved.trustServerCertificate === true; }
    updateHint(); if (result.notice || result.warning) setStatus(result.notice || result.warning || '', true);
  } catch { setStatus('Saved connection is unavailable. Enter your credentials.', true); }
  finally { $('fields').disabled = false; $('server').focus(); }
})();
