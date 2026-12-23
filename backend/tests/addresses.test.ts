import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import { config } from '../src/config';
import { createServer } from '../src/server';

describe('floqapp.in addresses', () => {
  const app = createServer();
  const at = (host: string, path: string) => request(app).get(path).set('Host', host);
  afterEach(() => { config.orderUrl = ''; });

  it('opens a shop straight after order.floqapp.in/', async () => {
    const page = await at('order.floqapp.in', '/sachin-hotels').expect(200);
    expect(page.text).toContain('/api/public');
    expect((await at('order.floqapp.in', '/admin').expect(200)).text).toBe(page.text);
    await at('order.floqapp.in', '/').expect(302).expect('Location', 'https://floqapp.in');
    await at('order.floqapp.in', '/favicon.ico').expect(404);
    await at('order.floqapp.in', '/api/health').expect(200);
    await at('floq.onrender.com', '/sachin-hotels').expect(404);
  });

  it('keeps printed /o/ links working', async () => {
    expect((await at('floq.onrender.com', '/o/sachin-hotels').expect(200)).text).toContain('/api/public');
    config.orderUrl = 'https://order.floqapp.in';
    await at('floq.onrender.com', '/o/sachin-hotels').expect(302).expect('Location', 'https://order.floqapp.in/sachin-hotels');
    await at('floq.onrender.com', '/o/%2F%2Fevil.com').expect(302).expect('Location', 'https://order.floqapp.in/%2F%2Fevil.com');
  });

  it('opens the dashboard at admin.floqapp.in', async () => {
    const page = await at('admin.floqapp.in', '/').expect(200);
    expect(page.text).toContain('floq admin');
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect((await at('floq.onrender.com', '/admin').expect(200)).text).toBe(page.text);
    await at('floq.onrender.com', '/').expect(404);
    await at('admin.floqapp.in', '/api/dashboard').expect(401);
  });
});
