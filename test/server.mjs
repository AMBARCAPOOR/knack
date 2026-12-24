// Runs the real Worker on this computer, with a stand-in for the transcription service.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

export const CURATOR_KEY = 'local-test-key';

export const startApi = ({ port = 0, origins = 'http://localhost:8080', addLimit = 1000, ai = true, persist } = {}) =>
  new Miniflare(convertV4MiniflareOptions({
    ...(persist ? { d1Persist: `${persist}/d1`, kvPersist: `${persist}/kv` } : {}),
    port,
    workers: [
      {
        name: 'knack',
        modules: true,
        scriptPath: 'worker/index.js',
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat'],
        bindings: { SITE_ORIGINS: origins, CURATOR_KEY },
        d1Databases: ['DB'],
        kvNamespaces: ['AUDIO'],
        ratelimits: {
          ADD_LIMIT: { namespace_id: '4101', simple: { limit: addLimit, period: 60 } },
          DESK_LIMIT: { namespace_id: '4102', simple: { limit: 1000, period: 60 } },
        },
        ...(ai ? { serviceBindings: { AI: { name: 'fake-ai', entrypoint: 'AI' } } } : {}),
      },
      {
        name: 'fake-ai',
        modules: true,
        compatibilityDate: '2026-12-01',
        script: `import { WorkerEntrypoint } from 'cloudflare:workers';
          export class AI extends WorkerEntrypoint {
            async run(model, input) { return { text: 'Stand-in transcript, ' + input.audio.length + ' characters of audio.' }; }
          }
          export default { fetch: () => new Response('ok') };`,
      },
    ],
  }));
