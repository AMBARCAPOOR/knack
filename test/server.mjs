// Runs the real Worker on this computer, with a stand-in for the transcription service.
import { buildSync } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

// One file, bundled the way the real deploy does it.
const bundle = () => buildSync({
  entryPoints: ['worker/index.js'], bundle: true, format: 'esm', target: 'es2024', external: ['node:*', 'cloudflare:*'], write: false,
}).outputFiles[0].text;

export const CURATOR_KEY = 'local-test-key';

export const startApi = ({ port = 0, origins = 'http://localhost:8080', addLimit = 1000, ai = true, autoPublish = 'yes', reportLimit = 1000, persist } = {}) =>
  new Miniflare(convertV4MiniflareOptions({
    ...(persist ? { d1Persist: `${persist}/d1`, kvPersist: `${persist}/kv` } : {}),
    port,
    workers: [
      {
        name: 'knack',
        modules: true,
        script: bundle(),
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat'],
        bindings: { SITE_ORIGINS: origins, CURATOR_KEY, AUTO_PUBLISH: autoPublish },
        d1Databases: ['DB'],
        kvNamespaces: ['AUDIO'],
        ratelimits: {
          ADD_LIMIT: { namespace_id: '4101', simple: { limit: addLimit, period: 60 } },
          DESK_LIMIT: { namespace_id: '4102', simple: { limit: 1000, period: 60 } },
          REPORT_LIMIT: { namespace_id: '4103', simple: { limit: reportLimit, period: 60 } },
        },
        ...(ai ? { serviceBindings: { AI: { name: 'fake-ai', entrypoint: 'AI' } } } : {}),
      },
      {
        name: 'fake-ai',
        modules: true,
        compatibilityDate: '2026-12-01',
        script: `import { WorkerEntrypoint } from 'cloudflare:workers';
          export class AI extends WorkerEntrypoint {
            // Plays all three models. Words in capitals steer it, so tests can ask for trouble.
            async run(model, input) {
              if (model.includes('whisper')) return { text: 'Stand-in transcript, ' + input.audio.length + ' characters of audio.' };
              const words = input.messages.at(-1).content;
              if (words.includes('OUTAGE') && !globalThis.recovered) throw new Error('AI is down');
              if (model.includes('guard')) return { response: words.includes('HARM') ? 'unsafe\\nS1' : words.includes('ADVICE') ? 'unsafe\\nS6' : 'safe' };
              const { label } = JSON.parse(words);
              if (label) return { response: { why: '', kind: label.includes('ADVERT') ? 'advert' : 'title' } };
              if (words.includes('GARBLED')) return { response: 'I would rather not.' };
              if (!words.includes('question') || !words.includes('?')) throw new Error('no question text');
              return { response: { language: 'English', title: '"dough springs back slowly."', answers: !words.includes('NONSENSE'), private: words.includes('PHONE'), abusive: false } };
            }
            async recover(on) { globalThis.recovered = on; }
          }
          export default { fetch: () => new Response('ok') };`,
      },
    ],
  }));
