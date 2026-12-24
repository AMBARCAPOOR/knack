import { $, call } from './common.js';

const [, id, key] = /^#([a-f0-9]{16})\.([a-f0-9]{32})$/.exec(location.hash) || [];

function say(title, text) {
  $('#title').textContent = title;
  $('#text').textContent = text;
  $('#actions').hidden = true;
  $('#title').focus();
}

if (!id) say('This link isn’t complete', 'Open the full private link you were given when you added your piece. It may have been cut short when it was copied.');

$('#erase').onclick = async () => {
  $('#problem').hidden = true;
  $('#erase').disabled = true;
  try {
    await call(`/api/pieces/${id}`, { method: 'DELETE', headers: { 'X-Remove-Key': key } });
    say('It’s gone', 'The recording and everything with it have been erased.');
  } catch (error) {
    if (error.status === 404) return say('It’s already gone', 'There’s nothing in the museum under this link.');
    $('#problem').textContent = error.message;
    $('#problem').hidden = false;
  } finally {
    $('#erase').disabled = false;
  }
};
