// Where recordings are sent. Leave LIVE_API empty and the site says it isn't open yet.
const LIVE_API = 'https://knack.knack.workers.dev';

const local = ['localhost', '127.0.0.1'].includes(location.hostname);
export const API = local ? 'http://localhost:8787' : LIVE_API;
export const MAX_SECONDS = 180;
