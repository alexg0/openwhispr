/** Intent: a dead engine fails the run at once instead of leaving it waiting for a reply. */
import { Engine } from '../engine';

it('rejects the request in flight and every later one after the engine exits', async () => {
  const engine = new Engine(process.execPath, ['-e', '']);

  await expect(engine.request('availability')).rejects.toThrow();
  await expect(engine.request('availability')).rejects.toThrow();
});

it('rejects when the engine cannot be started', async () => {
  const engine = new Engine('no-such-voice-engine');

  await expect(engine.request('availability')).rejects.toThrow('no-such-voice-engine');
});
