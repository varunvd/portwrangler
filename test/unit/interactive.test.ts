import { describe, expect, it, vi } from 'vitest';

// Ink decides from the environment whether to draw: with CI set it draws nothing until the
// screen closes. PortWrangler only opens its screens in a terminal, so they must say so.
const render = vi.hoisted(() => vi.fn(() => ({ waitUntilExit: async () => undefined, unmount: () => {} })));
vi.mock('ink', async (importOriginal) => ({ ...(await importOriginal<typeof import('ink')>()), render }));

const { mountApp } = await import('../../src/ui/App.js');
const { mountClean } = await import('../../src/ui/Clean.js');

describe('the interactive screens', () => {
  it('draw even when a CI variable is set', () => {
    mountApp({} as Parameters<typeof mountApp>[0], { alternateScreen: true });
    mountClean({} as Parameters<typeof mountClean>[0]);
    expect(render).toHaveBeenCalledTimes(2);
    for (const [, options] of render.mock.calls as unknown as [unknown, object][]) {
      expect(options).toMatchObject({ interactive: true });
    }
  });
});
