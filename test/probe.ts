import http from 'node:http';
import { app } from '../src/server.js';

async function probe() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`Probe server running at ${baseUrl}`);

  const endpoints = [
    { method: 'GET', path: '/api/health' },
    { method: 'GET', path: '/api/classes' },
    { method: 'GET', path: '/api/shop/items' },
    { method: 'GET', path: '/api/subjects' },
    { method: 'GET', path: '/api/topics' },
    { method: 'GET', path: '/api/subtopics' },
    { method: 'GET', path: '/api/learning/topics' },
    { method: 'GET', path: '/api/learning/sensei' },
    { method: 'GET', path: '/api/islands' },
    { method: 'GET', path: '/api/learning/content' },
    { method: 'POST', path: '/api/learning/content', body: { subject: 'Mathematics' } },
  ];

  for (const ep of endpoints) {
    try {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: ep.body ? { 'Content-Type': 'application/json' } : {},
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      const data = await res.json().catch(() => null);
      console.log(`[${ep.method}] ${ep.path} -> ${res.status}:`, JSON.stringify(data).slice(0, 100));
    } catch (e: any) {
      console.log(`[${ep.method}] ${ep.path} -> ERROR:`, e.message);
    }
  }

  server.close();
}

probe().catch(console.error);
