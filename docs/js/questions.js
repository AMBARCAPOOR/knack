// Add, remove or reword questions here. The id goes in links, so don't change an id once it's been shared.
export const QUESTIONS = [
  { id: 'miss', text: 'What can you tell by touch, sound or smell that a beginner would miss?' },
  { id: 'ready', text: 'How do you know when it’s ready?' },
  { id: 'wrong', text: 'What does it sound like just before something goes wrong?' },
  { id: 'hands', text: 'What do your hands do now without you thinking about it?' },
  { id: 'nobody', text: 'What did you have to learn that nobody could explain to you?' },
  { id: 'beginner', text: 'What mistake does every beginner make, and how do you spot it?' },
  { id: 'recipe', text: 'What do you make by feel, with no recipe?' },
  { id: 'fix', text: 'What fix works every time but isn’t in any manual?' },
  { id: 'tool', text: 'Which tool do you trust most, and how do you know when it’s off?' },
  { id: 'outside', text: 'What do you notice about weather, plants or animals that other people walk past?' },
  { id: 'people', text: 'What can you tell about a person in the first minute, because of your work?' },
  { id: 'last', text: 'What do you know how to do that hardly anyone does any more?' },
];

export const questionText = (id) => QUESTIONS.find((q) => q.id === id)?.text ?? '';

// Links look like  …/knack/#ready  or  …/knack/#ready/Maya
export function readAsk(hash = location.hash) {
  const [id, ...rest] = hash.replace(/^#/, '').split('/');
  let from = '';
  try { from = decodeURIComponent(rest.join('/')).replace(/\s+/g, ' ').trim().slice(0, 30); } catch { /* a mangled link still works */ }
  const known = QUESTIONS.some((q) => q.id === id);
  return { id: known ? id : QUESTIONS[0].id, from: known ? from : '' };
}

export function askLink(id, from = '') {
  const url = new URL('./', location.href);
  url.search = '';
  url.hash = from.trim() ? `${id}/${encodeURIComponent(from.trim().slice(0, 30))}` : id;
  return url.href;
}
